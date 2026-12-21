import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { McpConnection, McpImportApproval, McpImportDecision, McpPreview, McpTestCommand, PutDocument, WorkspaceSnapshot } from '../../src/types/desktopData.js'
import { WorkspaceError } from './workspace-format.cjs'

import { collectionIdPattern, createPreview, parsePreviewInput, previewInputSchema, type PreviewInput } from './workspace-mcp-preview.cjs'

import { importInputSchema, parseImportInput, prepareImport, type ImportPlan } from './workspace-mcp-import.cjs'
import { McpTestError, parseTestInput, testInputSchema, WorkspaceMcpTests, type RunHttp } from './workspace-mcp-test.cjs'
import { stableJson } from './workspace-write-files.cjs'

export type McpIdentity = { port: number; token: string }
type SaveImport = (operationId: string, revision: WorkspaceSnapshot['revision'], changes: PutDocument[]) => Promise<void>
const nameInputSchema = {
  type: 'object' as const, properties: { name: { type: 'string', minLength: 1, maxLength: 200 } },
  required: ['name'], additionalProperties: false,
}
type ImportProposal = ImportPlan & { fingerprint: string; operationId: string }
type ReadSnapshot = () => Promise<WorkspaceSnapshot>
type Setup = {
  createWorkspace: (name: string, isCurrent: () => boolean) => Promise<{ id: string; name: string } | null>
  collectionCreated: (handle: string) => void
}
type ActiveConnection = {
  handle: string | null
  readSnapshot?: ReadSnapshot
  creatingWorkspace?: boolean
  server: ReturnType<typeof createServer>
  connection: McpConnection
  preview?: McpPreview
  input?: PreviewInput
  saveImport?: SaveImport
  proposals: Map<string, ImportProposal>
  tests: WorkspaceMcpTests
}

function result(value: Record<string, unknown>, isError = false) {
  return { structuredContent: value, content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError }
}

function failure(code: string, message: string) {
  return result({ ok: false, error: { code, message } }, true)
}

/** 저장된 URL에서 연결 정보와 쿼리를 제거하고 경로 템플릿만 노출합니다. */
function requestPath(url: string): string | null {
  const path = url.replace(/^(?:https?:)?\/\/[^/?#]+/i, '').replace(/^\{\{[^{}]+\}\}(?=\/|$)/, '').split(/[?#]/, 1)[0]
  return path.startsWith('/') && !path.startsWith('//') ? path : path === '' ? '/' : null
}

function listApis(snapshot: WorkspaceSnapshot, collectionId?: string) {
  const manifest = JSON.parse(snapshot.workspace.json) as {
    collections: { id: string; name: string; apiIds: string[]; folders: { apiIds: string[] }[] }[]
  }
  const collections = manifest.collections.filter(collection => !collectionId || collection.id === collectionId)
  if (collectionId && collections.length === 0) {
    return failure('NOT_FOUND', 'Collection not found.')
  }

  const apis = new Map(snapshot.apis.map(document => {
    const api = JSON.parse(document.json) as {
      id: string; name: string; method: string; url: string; presets: { id: string; name: string }[]
    }
    return [api.id, {
      id: api.id, name: api.name, method: api.method, path: requestPath(api.url),
      presets: api.presets.map(({ id, name }) => ({ id, name })),
    }]
  }))
  return result({ ok: true, data: {
    collections: collections.map(({ id, name, apiIds, folders }) => ({
      id, name, apis: [...apiIds, ...folders.flatMap(folder => folder.apiIds)].map(apiId => apis.get(apiId)),
    })),
    environments: snapshot.environments.map(document => {
      const { id, name } = JSON.parse(document.json) as { id: string; name: string }
      return { id, name }
    }),
  } })
}

export class WorkspaceMcp {
  private active?: ActiveConnection

  status(handle: string | null): McpConnection | null {
    return this.active?.handle === handle && this.active.connection.url ? this.active.connection : null
  }

  preview(handle: string): McpPreview | null {
    return this.active?.handle === handle ? this.active.preview ?? null : null
  }

  async decide(input: McpImportDecision): Promise<McpImportApproval> {
    const active = this.active
    const proposal = active?.proposals.get(input.previewId)
    if (!active || active.handle !== input.handle || active.preview?.previewId !== input.previewId || !proposal) {
      throw new WorkspaceError('FILE_CONFLICT', '최신 등록 미리보기를 다시 확인해 주세요.')
    }
    const approval = proposal.approval
    if (approval.status !== 'pending_approval') { return approval }
    if (!input.approve) {
      approval.status = 'rejected'
      return approval
    }
    if (!active.saveImport || approval.issues.length) {
      throw new WorkspaceError('INVALID_REQUEST', '반영을 막는 항목을 확인하고 미리보기를 다시 보내 주세요.')
    }
    if (approval.selections.some(item => item.action === 'update' && input.dirtyApiIds.includes(item.apiId))) {
      throw new WorkspaceError('FILE_CONFLICT', '선택한 API에 미저장 편집이 있습니다. 편집을 저장하거나 취소한 뒤 다시 확인해 주세요.')
    }
    approval.status = 'applying'
    try {
      await active.saveImport(proposal.operationId, active.preview.revision, proposal.changes)
      approval.status = 'applied'
      approval.apiIds = approval.selections.map(item => item.apiId)
    } catch (error) {
      approval.status = 'failed'
      approval.error = error instanceof WorkspaceError ? error.message : '저장을 완료하지 못했습니다. 작업 폴더 상태를 확인해 주세요.'
    }
    return approval
  }

  isTestRunning(): boolean {
    return this.active?.tests.state().job?.status === 'running'
  }

  testCommand(input: McpTestCommand) {
    if (this.active?.handle === input.handle) { return this.active.tests.command(input) }
    if (input.action === 'status') { return { policy: null, job: null } }
    throw new WorkspaceError('WORKSPACE_NOT_OPEN', '작업 공간의 MCP 연결을 먼저 켜 주세요.')
  }

  /** 연결 주소는 유지하면서 이전 작업 공간의 미리보기와 테스트 권한을 해제합니다. */
  selectWorkspace(handle: string | null, readSnapshot?: ReadSnapshot, saveImport?: SaveImport, runHttp?: RunHttp): void {
    const active = this.active
    if (!active || active.handle === handle) { return }
    active.tests.stop()
    this.active = {
      server: active.server, connection: active.connection, handle, readSnapshot, saveImport,
      proposals: new Map(), tests: new WorkspaceMcpTests(runHttp),
    }
  }

  attach(handle: string, readSnapshot: ReadSnapshot, saveImport: SaveImport, runHttp: RunHttp): void {
    if (this.active?.handle !== null) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
    this.selectWorkspace(handle, readSnapshot, saveImport, runHttp)
  }

  releaseWorkspace(handle: string): void {
    if (this.active?.handle === handle) { this.selectWorkspace(null) }
  }

  stop(handle?: string | null): void {
    const active = this.active
    if (!active || (handle !== undefined && active.handle !== handle)) { return }
    this.active = undefined
    active.tests.stop()
    const close = () => {
      active.server.close()
      active.server.closeAllConnections()
    }
    if (active.server.listening) { close() } else { active.server.once('listening', close) }
  }

  /** readSnapshot은 연결된 창과 핸들을 매 호출마다 검증하여 저장 파일을 다시 읽습니다. */
  async start(handle: string | null, initialSnapshot?: ReadSnapshot, saveImport?: SaveImport, runHttp?: RunHttp, setup?: Setup, identity?: McpIdentity): Promise<McpConnection> {
    const existing = this.status(handle)
    if (existing) { return existing }
    if (this.active?.handle === handle) { throw new WorkspaceError('BUSY') }
    this.stop()
    const token = identity?.token ?? randomBytes(32).toString('hex')
    const connection = { url: '', token }
    const expected = Buffer.from(`Bearer ${token}`)
    let previewRequest = 0
    const server = createServer(async (request, response) => {
      const endpoint = connection.url ? new URL(connection.url) : null
      if (!endpoint || this.active?.connection !== connection || request.headers.host !== endpoint.host
        || (request.headers.origin !== undefined && request.headers.origin !== endpoint.origin)) {
        response.writeHead(403).end()
        return
      }
      const supplied = Buffer.from(request.headers.authorization ?? '')
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        response.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end()
        return
      }
      if (request.url !== '/mcp') {
        response.writeHead(404).end()
        return
      }

      const scope = this.active
      const readSnapshot = async () => {
        if (this.active !== scope || !scope?.readSnapshot) {
          throw new WorkspaceError('WORKSPACE_NOT_OPEN', 'No workspace is connected. Use create_workspace to set one up.')
        }
        const snapshot = await scope.readSnapshot()
        if (this.active !== scope) { throw new WorkspaceError('WORKSPACE_NOT_OPEN', 'The connected workspace changed.') }
        return snapshot
      }
      const mcp = new Server({ name: 'apidoc', version: '1.0.0' }, { capabilities: { tools: {} } })
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      mcp.setRequestHandler(ListToolsRequestSchema, () => ({
        tools: [...(setup ? [
          { name: 'create_workspace', description: 'Create a workspace when none is connected. Apidoc asks the user to select its folder. Call only at the user’s request.', inputSchema: nameInputSchema },
          { name: 'create_collection', description: 'Create a collection in the connected workspace, or return the existing collection with the same name. Call only at the user’s request.', inputSchema: nameInputSchema },
        ] : []), {
          name: 'list_apis',
          description: 'List saved Apidoc APIs, payload presets and environments in the connected workspace.',
          inputSchema: { type: 'object', properties: { collectionId: { type: 'string', pattern: collectionIdPattern } }, additionalProperties: false },
          outputSchema: {
            type: 'object',
            oneOf: [
              {
                properties: {
                  ok: { const: true },
                  data: { type: 'object', required: ['collections', 'environments'], properties: {
                    collections: { type: 'array', items: { type: 'object', required: ['id', 'name', 'apis'] } },
                    environments: { type: 'array', items: { type: 'object', required: ['id', 'name'] } },
                  } },
                },
                required: ['ok', 'data'],
              },
              {
                properties: { ok: { const: false }, error: { type: 'object', required: ['code', 'message'] } },
                required: ['ok', 'error'],
              },
            ],
          },
          annotations: { readOnlyHint: true, openWorldHint: false },
        }, {
          name: 'preview_import',
          description: 'Compare API definitions with one Apidoc collection without saving. Use list_apis to find the collection. Prefer OpenAPI 3.1 from the target project, resolve local references, and check routes, controllers and DTOs. Send project-relative source file and line for each API. Include only confirmed parameters, body and responses. Put ambiguities in reviewNotes. Report the summary and direct the user to MCP connection > Import preview.',
          inputSchema: previewInputSchema,
          outputSchema: { type: 'object', required: ['ok'], properties: {
            ok: { type: 'boolean' },
            data: { type: 'object', required: ['previewId', 'items', 'counts'] },
            error: { type: 'object', required: ['code', 'message'] },
          } },
          annotations: { openWorldHint: false, destructiveHint: false },
        }, {
          name: 'apply_import',
          description: "Submit the user's add/update decisions for the latest preview, then ask them to approve in Apidoc. Provide candidateId and action for each selected API, and the exact existing apiId for updates. Omit selections to check the same request after approval. Never infer an ambiguous target.",
          inputSchema: importInputSchema,
          annotations: { openWorldHint: false, destructiveHint: false },
        }, {
          name: 'run_api_test',
          description: 'Run one saved API with a saved preset and an allowed Apidoc development environment. Use a fresh UUID requestId and optionally expect a status and JSON Pointer field types. Poll with only approvalId until completed, rejected, or failed. If pending_approval, tell the user to approve via Apidoc MCP connection > Test request. The result includes status, duration and checks.',
          inputSchema: testInputSchema,
          outputSchema: { type: 'object', required: ['ok'], properties: {
            ok: { type: 'boolean' },
            data: { type: 'object', required: ['approvalId', 'status'], properties: {
              approvalId: { type: 'string' },
              status: { enum: ['preparing', 'pending_approval', 'running', 'completed', 'rejected', 'failed'] },
              code: { type: 'string' }, statusCode: { type: 'integer' }, durationMs: { type: 'number' },
              passed: { type: ['boolean', 'null'] }, checks: { type: 'array', items: { type: 'object' } },
            } },
            error: { type: 'object', required: ['code', 'message'] },
          } },
          annotations: { openWorldHint: true },
        }],
      }))
      mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        if (setup && (params.name === 'create_workspace' || params.name === 'create_collection')) {
          const { name, ...extra } = params.arguments ?? {}
          if (Object.keys(extra).length || typeof name !== 'string' || !name.trim() || name.length > 200) {
            return failure('INVALID_INPUT', 'A name of up to 200 characters is required.')
          }
          const active = this.active
          if (active?.connection !== connection) { return failure('WORKSPACE_NOT_OPEN', 'Connection ended.') }
          try {
            if (params.name === 'create_workspace') {
              if (active.handle !== null) { return failure('WORKSPACE_ALREADY_EXISTS', 'A workspace is already connected.') }
              if (active.creatingWorkspace) { return failure('BUSY', 'A workspace folder is already being selected.') }
              active.creatingWorkspace = true
              try {
                const workspace = await setup.createWorkspace(name.trim(), () => this.active === active && active.handle === null)
                return result({ ok: true, data: workspace ? { status: 'created', ...workspace } : { status: 'cancelled' } })
              } finally {
                active.creatingWorkspace = false
              }
            }
            const handle = active.handle
            const save = active.saveImport
            if (!handle || !save) { return failure('WORKSPACE_NOT_OPEN', 'Use create_workspace first.') }
            const snapshot = await readSnapshot()
            if (this.active !== active) { return failure('WORKSPACE_NOT_OPEN', 'Connection ended.') }
            const manifest = JSON.parse(snapshot.workspace.json) as {
              collections: { id: string; name: string; apiIds: string[]; folders: unknown[] }[]
            }
            const normalized = name.trim()
            const existing = manifest.collections.find(item => item.name.trim().toLowerCase() === normalized.toLowerCase())
            if (existing) { return result({ ok: true, data: { status: 'existing', id: existing.id, name: existing.name } }) }
            const id = randomUUID()
            manifest.collections.push({ id, name: normalized, apiIds: [], folders: [] })
            await save(randomUUID(), snapshot.revision, [{
              action: 'put', kind: 'workspace', id: snapshot.workspace.id,
              expectedHash: snapshot.workspace.hash, json: stableJson(manifest),
            }])
            setup.collectionCreated(handle)
            return result({ ok: true, data: { status: 'created', id, name: normalized } })
          } catch (error) {
            return error instanceof WorkspaceError ? failure(error.code, error.message)
              : failure('WORKSPACE_UNAVAILABLE', 'Apidoc could not complete the setup.')
          }
        }

        if (params.name === 'run_api_test') {
          const parsed = parseTestInput(params.arguments)
          if (!parsed.valid) { return failure('INVALID_INPUT', parsed.errorMessage) }
          const active = this.active
          if (!active || active.connection !== connection) { return failure('WORKSPACE_NOT_OPEN', 'Connection ended.') }
          try {
            const prior = active.tests.existing(parsed.data)
            if (prior) { return result({ ok: true, data: prior }) }
            if ('approvalId' in parsed.data) { return failure('NOT_FOUND', 'Test request not found.') }
            const snapshot = await readSnapshot()
            if (this.active !== active) { return failure('WORKSPACE_NOT_OPEN', 'Connection ended.') }
            return result({ ok: true, data: active.tests.start(parsed.data, snapshot, requestPath) })
          } catch (error) {
            if (error instanceof McpTestError) { return failure(error.code, error.message) }
            return failure('WORKSPACE_UNAVAILABLE', 'Saved workspace could not be read.')
          }
        }
        if (params.name === 'apply_import') {
          const parsed = parseImportInput(params.arguments)
          if (!parsed.valid) { return failure('INVALID_INPUT', parsed.errorMessage) }
          const { previewId, selections } = parsed.data
          const active = this.active
          if (!active || active.connection !== connection) { return failure('WORKSPACE_NOT_OPEN', 'Connection ended.') }
          const fingerprint = selections ? stableJson([...selections].sort((a, b) => a.candidateId.localeCompare(b.candidateId))) : ''
          const prior = active.proposals.get(previewId)
          if (prior) {
            if (fingerprint && prior.fingerprint !== fingerprint) { return failure('SELECTION_CHANGED', 'Generate a new preview to change submitted selections.') }
            return result({ ok: true, data: prior.approval })
          }
          const { preview, input } = active
          if (!preview || preview.previewId !== previewId || !input) { return failure('PREVIEW_EXPIRED', 'Generate a new preview.') }
          if (!selections?.length) { return failure('INVALID_INPUT', 'Provide add or update selections on the first call.') }
          try {
            const snapshot = await readSnapshot()
            if (this.active !== active || active.preview !== preview) { return failure('PREVIEW_EXPIRED', 'Generate a new preview.') }
            const submitted = active.proposals.get(previewId)
            if (submitted) {
              return submitted.fingerprint === fingerprint ? result({ ok: true, data: submitted.approval })
                : failure('SELECTION_CHANGED', 'Selections were already submitted.')
            }
            const plan = prepareImport(snapshot, preview, input, selections, requestPath)
            if (active.proposals.size >= 50) {
              const expired = [...active.proposals].find(([, item]) => item.approval.status !== 'applying')
              if (expired) { active.proposals.delete(expired[0]) }
            }
            active.proposals.set(previewId, { ...plan, fingerprint, operationId: randomUUID() })
            preview.approval = plan.approval
            return result({ ok: true, data: plan.approval })
          } catch (error) {
            if (error instanceof WorkspaceError) {
              return failure(error.code === 'FILE_CONFLICT' ? 'CONFLICT' : error.code, error.message)
            }
            return failure('WORKSPACE_UNAVAILABLE', 'Saved workspace could not be read.')
          }
        }
        if (params.name === 'preview_import') {
          const parsed = parsePreviewInput(params.arguments)
          if (!parsed.valid) { return failure('INVALID_INPUT', parsed.errorMessage) }
          const requestNumber = ++previewRequest
          try {
            const snapshot = await readSnapshot()
            const active = this.active
            if (active?.connection !== connection) { return failure('WORKSPACE_NOT_OPEN', 'Connection ended.') }
            const preview = createPreview(snapshot, parsed.data, requestPath)
            if (!preview) { return failure('NOT_FOUND', 'Collection not found.') }
            if (requestNumber !== previewRequest) { return failure('PREVIEW_SUPERSEDED', 'A newer preview was requested.') }
            const previous = active.preview?.approval
            if (previous?.status === 'pending_approval') { previous.status = 'rejected' }
            active.preview = preview
            active.input = parsed.data
            const counts = { new: 0, changed: 0, unchanged: 0, conflict: 0 }
            for (const item of preview.items) { counts[item.status]++ }
            return result({ ok: true, data: { ...preview, counts } })
          } catch (error) {
            return error instanceof WorkspaceError && error.code === 'WORKSPACE_NOT_OPEN'
              ? failure('WORKSPACE_NOT_OPEN', error.message)
              : failure('WORKSPACE_UNAVAILABLE', 'Saved workspace could not be read.')
          }
        }
        if (params.name !== 'list_apis') { return failure('NOT_FOUND', 'Tool not found.') }
        const { collectionId, ...unknownFields } = params.arguments ?? {}
        if (Object.keys(unknownFields).length || (collectionId !== undefined && (typeof collectionId !== 'string' || !new RegExp(collectionIdPattern).test(collectionId)))) {
          return failure('INVALID_INPUT', 'Invalid collection ID or arguments.')
        }
        try {
          const snapshot = await readSnapshot()
          if (this.active?.connection !== connection) { return failure('WORKSPACE_NOT_OPEN', 'Connection ended.') }
          return listApis(snapshot, collectionId)
        } catch (error) {
          return error instanceof WorkspaceError && error.code === 'WORKSPACE_NOT_OPEN'
            ? failure('WORKSPACE_NOT_OPEN', error.message)
            : failure('WORKSPACE_UNAVAILABLE', 'Saved workspace could not be read.')
        }
      })
      response.once('close', () => { void mcp.close().catch(() => {}) })
      try {
        let body: unknown
        if (request.method === 'POST') {
          const chunks: Buffer[] = []
          let size = 0
          for await (const chunk of request.iterator({ destroyOnReturn: false })) {
            size += chunk.length
            if (size > 64 * 1024) {
              response.writeHead(413, { Connection: 'close' }).end()
              return
            }
            chunks.push(chunk)
          }
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({
              jsonrpc: '2.0', error: { code: -32700, message: 'Invalid JSON' }, id: null,
            }))
            return
          }
        }
        if (this.active !== scope) { response.writeHead(403).end(); return }
        await mcp.connect(transport)
        await transport.handleRequest(request, response, body)
      } catch {
        if (!response.headersSent) { response.writeHead(500) }
        if (!response.writableEnded) { response.end() }
      }
    })
    server.requestTimeout = 10_000
    this.active = { handle, readSnapshot: initialSnapshot, server, connection, saveImport, proposals: new Map(), tests: new WorkspaceMcpTests(runHttp) }
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(identity?.port ?? 0, '127.0.0.1', resolve)
      })
      if (this.active?.connection !== connection) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
      connection.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
      return connection
    } catch (error) {
      if (this.active?.connection === connection) { this.stop(handle) }
      throw error
    }
  }
}
