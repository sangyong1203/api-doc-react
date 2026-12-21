import { randomUUID } from 'node:crypto'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { JsonSchemaType } from '@modelcontextprotocol/sdk/validation'
import type { ExecuteHttp, HttpResponse, McpPreparedRequest, McpTestCommand, McpTestJob, McpTestPolicy, McpTestState, SharedApi, WorkspaceSnapshot } from '../../src/types/desktopData.js'
import { collectionIdPattern } from './workspace-mcp-preview.cjs'
import { WorkspaceError } from './workspace-format.cjs'
import { stableJson } from './workspace-write-files.cjs'

type ExpectedType = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null'
type Expectation = { status?: number; fields?: { pointer: string; type?: ExpectedType }[] }
type TestInput = { requestId: string; apiId: string; environmentId: string; presetId?: string; expect?: Expectation }
type TestQuery = TestInput | { approvalId: string }
export type RunHttp = (request: Omit<ExecuteHttp, 'handle'>, revision: WorkspaceSnapshot['revision'], signal: AbortSignal) => Promise<HttpResponse>

const id = { type: 'string', pattern: collectionIdPattern } as const
const types = ['string', 'number', 'boolean', 'object', 'array', 'null']
const startInput: JsonSchemaType = {
  type: 'object', additionalProperties: false, required: ['requestId', 'apiId', 'environmentId'],
  properties: {
    requestId: id, apiId: id, environmentId: id, presetId: id,
    expect: { type: 'object', additionalProperties: false, properties: {
      status: { type: 'integer', minimum: 100, maximum: 599 },
      fields: { type: 'array', maxItems: 30, items: {
        type: 'object', additionalProperties: false, required: ['pointer'], properties: {
          pointer: { type: 'string', maxLength: 512, pattern: '^(?:/[^~]*(?:~[01][^~]*)*)?$' },
          type: { enum: types },
        },
      } },
    } },
  },
}
const statusInput: JsonSchemaType = {
  type: 'object', additionalProperties: false, required: ['approvalId'], properties: { approvalId: id },
}
export const testInputSchema = { type: 'object', oneOf: [startInput, statusInput] } satisfies JsonSchemaType
export const parseTestInput = new AjvJsonSchemaValidator().getValidator<TestQuery>(testInputSchema)

const readMethods = new Set(['GET', 'HEAD', 'OPTIONS'])
const activeStatuses = new Set<McpTestJob['status']>(['preparing', 'pending_approval', 'running'])
const preparationTimeoutMs = 60_000
const approvalTimeoutMs = 5 * 60_000

export class McpTestError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

function originOf(value: string): string {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) { throw new Error() }
    return url.origin
  } catch { throw new McpTestError('DESTINATION_DENIED', 'An HTTP(S) destination without URL credentials is required.') }
}

function valueAtPointer(root: unknown, pointer: string): unknown {
  if (!pointer) { return root }
  let value = root
  for (const part of pointer.slice(1).split('/')) {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~')
    if (!value || typeof value !== 'object' || (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) || !Object.hasOwn(value, key)) {
      return undefined
    }
    value = (value as Record<string, unknown>)[key]
  }
  return value
}

export function checkTestResponse(response: HttpResponse, expect: Expectation) {
  const checks: { field: string; expected: string | number; actual: string | number; passed: boolean }[] = []
  if (expect.status !== undefined) {
    checks.push({ field: 'status', expected: expect.status, actual: response.status, passed: response.status === expect.status })
  }
  if (expect.fields?.length) {
    let json: unknown
    try { if (response.bodyKind === 'json') { json = JSON.parse(response.body) } } catch { /* 검사 결과에 JSON 파싱 실패를 표시합니다. */ }
    for (const field of expect.fields) {
      const value = valueAtPointer(json, field.pointer)
      const actual = json === undefined ? 'not_json' : value === undefined ? 'missing' : value === null ? 'null'
        : Array.isArray(value) ? 'array' : typeof value
      checks.push({ field: field.pointer, expected: field.type ?? 'exists', actual,
        passed: value !== undefined && (!field.type || field.type === actual) })
    }
  }
  return { statusCode: response.status, durationMs: response.durationMs, passed: checks.length ? checks.every(check => check.passed) : null, checks }
}

type StoredTest = {
  job: McpTestJob
  expected: Expectation
  requestId: string
  fingerprint: string
  prepared?: McpPreparedRequest
  outcome?: ReturnType<typeof checkTestResponse>
  timer?: ReturnType<typeof setTimeout>
  controller?: AbortController
}

export class WorkspaceMcpTests {
  private policy: McpTestPolicy | null = null
  private readonly entries = new Map<string, StoredTest>()
  private current?: StoredTest

  constructor(private readonly runHttp?: RunHttp) {}

  state(): McpTestState {
    return { policy: this.policy, job: this.current?.job ?? null }
  }

  stop(): void {
    for (const entry of this.entries.values()) {
      entry.controller?.abort()
      clearTimeout(entry.timer)
      entry.prepared = undefined
    }
    this.entries.clear()
    this.current = undefined
    this.policy = null
  }

  existing(input: TestQuery) {
    if ('approvalId' in input) {
      const entry = this.entries.get(input.approvalId)
      if (!entry) { throw new McpTestError('NOT_FOUND', 'Test request expired or connection ended.') }
      return this.report(entry)
    }
    const entry = [...this.entries.values()].find(item => item.requestId === input.requestId)
    if (!entry) { return null }
    if (entry.fingerprint !== stableJson(input)) { throw new McpTestError('INVALID_INPUT', 'Use a new request ID for a different test.') }
    return this.report(entry)
  }

  start(input: TestInput, snapshot: WorkspaceSnapshot, readPath: (url: string) => string | null) {
    const prior = this.existing(input)
    if (prior) { return prior }
    if (!this.runHttp || this.policy?.environmentId !== input.environmentId) {
      throw new McpTestError('DESTINATION_DENIED', 'Enable this development environment in Apidoc before testing.')
    }
    if (this.current && activeStatuses.has(this.current.job.status)) {
      throw new McpTestError('BUSY', 'Finish the current Apidoc test first.')
    }
    const apiDoc = snapshot.apis.find(doc => doc.id === input.apiId)
    const envDoc = snapshot.environments.find(doc => doc.id === input.environmentId)
    if (!apiDoc || !envDoc) { throw new McpTestError('NOT_FOUND', 'Saved API or environment not found.') }
    const api = JSON.parse(apiDoc.json) as SharedApi
    const { name: environmentName } = JSON.parse(envDoc.json) as { name: string }
    const preset = api.presets.find(item => item.id === (input.presetId ?? api.defaultPresetId))
    if (!preset) { throw new McpTestError('NOT_FOUND', 'Saved payload preset not found.') }
    const approvalId = randomUUID()
    const entry: StoredTest = {
      job: { approvalId, status: 'preparing', apiId: api.id, apiName: api.name, path: readPath(api.url), method: api.method,
        environmentId: input.environmentId, environmentName, origin: this.policy.origin, presetId: preset.id, presetName: preset.name, revision: snapshot.revision },
      expected: input.expect ?? {}, requestId: input.requestId, fingerprint: stableJson(input),
    }
    if (this.entries.size >= 20) { this.entries.delete(this.entries.keys().next().value!) }
    this.entries.set(approvalId, entry)
    this.current = entry
    entry.timer = setTimeout(() => this.fail(entry, 'PREPARATION_TIMEOUT'), preparationTimeoutMs)
    return this.report(entry)
  }

  command(input: McpTestCommand): McpTestState {
    if (input.action === 'status') { return this.state() }
    const entry = this.current
    if (input.action === 'configure') {
      if (entry?.job.status === 'running') { throw new McpTestError('BUSY', 'Wait for the current test to finish.') }
      const policy = input.policy
      if (policy) {
        const origin = originOf(policy.origin)
        const url = new URL(policy.origin)
        if (url.pathname !== '/' || url.search || url.hash) {
          throw new McpTestError('DESTINATION_DENIED', 'Enter a scheme, host and optional port only.')
        }
        this.policy = { environmentId: policy.environmentId, origin }
      } else { this.policy = null }
      if (entry && activeStatuses.has(entry.job.status)) { this.fail(entry, 'POLICY_CHANGED') }
      return this.state()
    }

    if (!entry || entry.job.approvalId !== input.approvalId) {
      throw new McpTestError('NOT_FOUND', 'The test request is no longer active.')
    }
    if (input.action === 'prepared' && entry.job.status === 'preparing') {
      if (!input.request) { this.fail(entry, input.revisionChanged ? 'FILE_CONFLICT' : 'MISSING_VALUE'); return this.state() }
      try {
        if (!this.policy || this.policy.environmentId !== entry.job.environmentId || originOf(input.request.url) !== this.policy.origin) {
          throw new McpTestError('DESTINATION_DENIED', 'The resolved destination differs from the allowed origin.')
        }
      } catch {
        this.fail(entry, 'DESTINATION_DENIED')
        return this.state()
      }
      entry.prepared = input.request
      clearTimeout(entry.timer)
      if (readMethods.has(entry.job.method)) { this.run(entry) }
      else {
        entry.job.status = 'pending_approval'
        entry.timer = setTimeout(() => this.fail(entry, 'APPROVAL_EXPIRED'), approvalTimeoutMs)
      }
    } else if (input.action === 'decide' && entry.job.status === 'pending_approval') {
      if (input.approve) { this.run(entry) } else { this.fail(entry, 'APPROVAL_DENIED', 'rejected') }
    }
    return this.state()
  }

  private report(entry: StoredTest) {
    return { approvalId: entry.job.approvalId, status: entry.job.status,
      ...(entry.job.failureCode ? { code: entry.job.failureCode } : {}), ...entry.outcome }
  }

  private fail(entry: StoredTest, code: string, status: 'rejected' | 'failed' = 'failed') {
    clearTimeout(entry.timer)
    entry.job.status = status
    entry.job.failureCode = code
    entry.prepared = undefined
  }

  private run(entry: StoredTest) {
    const prepared = entry.prepared
    if (!prepared || !this.runHttp) { this.fail(entry, 'MISSING_VALUE'); return }
    clearTimeout(entry.timer)
    entry.prepared = undefined
    entry.job.status = 'running'
    const controller = new AbortController()
    entry.controller = controller
    const { approvalId, apiId, method, revision } = entry.job
    void this.runHttp({ ...prepared, apiId, executionId: approvalId, method: method as ExecuteHttp['method'] }, revision, controller.signal).then(response => {
      entry.outcome = checkTestResponse(response, entry.expected)
      entry.job.status = 'completed'
    }).catch(error => {
      this.fail(entry, error instanceof WorkspaceError ? error.code : 'HTTP_NETWORK_FAILED')
    }).finally(() => { entry.controller = undefined })
  }
}
