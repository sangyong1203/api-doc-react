import { randomUUID } from 'node:crypto'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { JsonSchemaType } from '@modelcontextprotocol/sdk/validation'
import { managedApi } from '../../src/types/desktopData.js'
import type { McpImportApproval, McpImportChoice, McpPreview, PutDocument, SharedApi, SharedField, WorkspaceSnapshot } from '../../src/types/desktopData.js'
import type { BodyField, FieldType } from '../../src/features/workspace/types.js'
import { changesBetween, collectionIdPattern, pathTemplate, routeKey, savedDetails, type Candidate, type PreviewInput } from './workspace-mcp-preview.cjs'
import { validateWorkspaceBundle, WorkspaceError } from './workspace-format.cjs'
import { stableJson } from './workspace-write-files.cjs'
import { validateHistory } from '../personal-data/personal-data-validation.cjs'

const idSchema = { type: 'string', pattern: collectionIdPattern } as const
const addChoice: JsonSchemaType = { type: 'object', required: ['candidateId', 'action'], additionalProperties: false,
  properties: { candidateId: idSchema, action: { const: 'add' } } }
const updateChoice: JsonSchemaType = { type: 'object', required: ['candidateId', 'action', 'apiId'], additionalProperties: false,
  properties: { candidateId: idSchema, action: { const: 'update' }, apiId: idSchema } }
export const importInputSchema = {
  type: 'object', additionalProperties: false, required: ['previewId'], properties: {
    previewId: idSchema,
    selections: { type: 'array', minItems: 1, maxItems: 50, items: { oneOf: [addChoice, updateChoice] } },
  },
} satisfies JsonSchemaType
export const parseImportInput = new AjvJsonSchemaValidator().getValidator<{ previewId: string; selections?: McpImportChoice[] }>(importInputSchema)

export type ImportPlan = { approval: McpImportApproval; changes: PutDocument[] }

function fieldType(type: unknown): FieldType {
  if (type === 'integer') { return 'number' }
  switch (type) {
    case 'string': case 'number': case 'boolean': case 'object': case 'array': case 'null': case 'file':
    case 'string array': case 'number array': case 'boolean array': case 'object array':
      return type
    default: throw new WorkspaceError('DOCUMENT_INVALID', '필드 타입을 확인해 주세요.')
  }
}

function mergeFields(current: BodyField[], schema: Record<string, unknown>, parentId: string | null = null, depth = 0) {
  if (depth > 10 || ['$ref', 'allOf', 'anyOf', 'oneOf'].some(key => Object.hasOwn(schema, key))) {
    throw new WorkspaceError('DOCUMENT_INVALID', '본문과 응답의 참조 또는 복합 스키마를 해석한 뒤 다시 분석해 주세요.')
  }
  const properties = schema.properties
  if (properties === undefined) { return }
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) {
    throw new WorkspaceError('DOCUMENT_INVALID', '스키마 속성을 확인해 주세요.')
  }
  const required = Array.isArray(schema.required) ? schema.required : []
  for (const [name, node] of Object.entries(properties)) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      throw new WorkspaceError('DOCUMENT_INVALID', '스키마 속성의 타입을 확인해 주세요.')
    }
    const isObjectArray = node.type === 'array' && node.items?.type === 'object'
    const itemType = node.type === 'array' && node.items?.type ? fieldType(node.items.type) : null
    const type = fieldType(itemType && ['string', 'number', 'boolean', 'object'].includes(itemType) ? `${itemType} array` : node.type)
    const existing = current.find(field => field.parentId === parentId && field.name === name)
    const field = { id: existing?.id ?? randomUUID(), parentId, name, type, required: required.includes(name),
      description: existing?.description ?? '' }
    if (existing) { Object.assign(existing, field) } else { current.push(field) }
    if (isObjectArray) {
      const items = current.filter(child => child.parentId === field.id)
      if (!items.length) {
        const item: BodyField = { id: randomUUID(), parentId: field.id, name: '0', type: 'object', required: false, description: '' }
        current.push(item)
        items.push(item)
      }
      for (const item of items) { mergeFields(current, node.items, item.id, depth + 1) }
    } else {
      mergeFields(current, node, field.id, depth + 1)
    }
  }
}

function mergeParameter(fields: SharedField[], parameter: Candidate['parameters'][number]) {
  const previous = fields.find(field => field.name === parameter.name)
  const type = fieldType(parameter.type)
  const required = parameter.in === 'path' || parameter.required
  if (previous) { Object.assign(previous, { type, required }) }
  else { fields.push({ id: randomUUID(), name: parameter.name, type, required, description: '',
    ...(parameter.in === 'query' ? { arrayFormat: 'repeat' as const } : {}) }) }
}

function mergeObjectSchema(fields: BodyField[], schema: Record<string, unknown>) {
  const root = fields.find(field => field.parentId === null)
  if (root && root.type !== 'object') {
    throw new WorkspaceError('DOCUMENT_INVALID', '기존 본문 또는 응답의 최상위 타입이 객체가 아닙니다.')
  }
  const objectRoot = root ?? { id: randomUUID(), parentId: null, name: '$', type: 'object' as const, required: false, description: '' }
  if (!root) { fields.push(objectRoot) }
  mergeFields(fields, schema, objectRoot.id)
}

/** 새 API의 필수 입력은 개발 환경에서 채울 변수 자리표시자로 초기화합니다. */
function initializeRequiredInputs(api: SharedApi) {
  const { values } = api.presets[0]
  const placeholder = (name: string, id: string) => `{{${/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name) ? name : 'field_' + id}}}`
  for (const location of ['path', 'query'] as const) {
    for (const field of api.request[location].filter(field => field.required)) {
      values[location][field.id] = { enabled: true, value: placeholder(field.name, field.id) }
    }
  }
  for (const field of api.request.body.json.filter(field => field.required && !['object', 'array', 'object array'].includes(field.type))) {
    values.body.fields[field.id] = placeholder(field.name, field.id)
  }
}

function convertCandidate(candidate: Candidate, existing?: SharedApi): SharedApi {
  const path = pathTemplate(candidate.path).replace(/\{([^{}]+)\}/g, '{{$1}}')
  // 기존 API의 환경 참조·호스트·쿼리를 유지하면서 추출한 경로만 갱신합니다.
  const prefix = existing?.url.match(/^(?:(?:https?:)?\/\/[^/?#]+|\{\{[^{}]+\}\})(?=\/|[?#]|$)/i)?.[0] ?? (existing ? '' : '{{baseUrl}}')
  const suffix = existing?.url.match(/[?#].*$/)?.[0] ?? ''
  const info = { name: existing?.name ?? candidate.name, method: candidate.method, url: prefix + path + suffix }
  const api = existing ? { ...structuredClone(existing), ...info } : managedApi(randomUUID(), randomUUID(), info)
  if (!existing) { api.request.body.format = 'none' }
  const pathNames = new Set([...path.matchAll(/\{\{([^{}]+)\}\}/g)].map(match => match[1]))
  const removed = api.request.path.filter(field => !pathNames.has(field.name))
  if (removed.some(field => api.presets.some(preset => Object.hasOwn(preset.values.path, field.id)))) {
    throw new WorkspaceError('FILE_CONFLICT', '경로 변경으로 기존 입력 세트의 Path 값이 영향을 받습니다. 해당 입력 세트를 먼저 확인해 주세요.')
  }
  api.request.path = api.request.path.filter(field => pathNames.has(field.name))

  for (const parameter of candidate.parameters) {
    if (parameter.in === 'header') {
      if (!api.request.headers.some(field => field.name.toLowerCase() === parameter.name.toLowerCase())) {
        api.request.headers.push({ id: randomUUID(), name: parameter.name })
      }
    } else {
      if (parameter.in === 'path' && !pathNames.has(parameter.name)) {
        throw new WorkspaceError('DOCUMENT_INVALID', 'Path 파라미터가 경로 템플릿과 일치하지 않습니다.')
      }
      mergeParameter(api.request[parameter.in], parameter)
    }
  }
  for (const name of pathNames) {
    if (!api.request.path.some(field => field.name === name)) {
      mergeParameter(api.request.path, { in: 'path', name, type: 'string', required: true })
    }
  }
  if (candidate.requestBody) {
    if (candidate.method === 'GET' || candidate.method === 'HEAD' || candidate.requestBody.mediaType !== 'application/json'
      || candidate.requestBody.schema.type !== 'object') {
      throw new WorkspaceError('DOCUMENT_INVALID', '자동 반영은 본문을 보낼 수 있는 메서드의 JSON 객체 요청을 지원합니다.')
    }
    api.request.body.format = 'json'
    mergeObjectSchema(api.request.body.json, candidate.requestBody.schema)
  }
  const successful = candidate.responses.filter(response => response.status >= 200 && response.status < 300 && response.schema)
  if (successful.length > 1) {
    throw new WorkspaceError('DOCUMENT_INVALID', '성공 응답 스키마가 여러 개입니다. 대표 스키마를 확인해 주세요.')
  }
  for (const response of successful) {
    if (response.mediaType !== 'application/json' || response.schema?.type !== 'object') {
      throw new WorkspaceError('DOCUMENT_INVALID', '자동 반영은 JSON 객체 성공 응답을 지원합니다.')
    }
    mergeObjectSchema(api.response.success, response.schema)
  }
  for (const response of candidate.responses.filter(response => response.status >= 400)) {
    if (!api.response.errors.some(error => error.status === String(response.status))) {
      api.response.errors.push({ id: randomUUID(), status: String(response.status), name: `HTTP ${response.status}`, description: '', fields: [] })
    }
  }
  if (!existing) { initializeRequiredInputs(api) }
  return api
}

/** 대화에서 지정한 선택을 현재 저장 기준으로 검증하고, UI 승인 전까지 변경을 메모리에 보관합니다. */
export function prepareImport(snapshot: WorkspaceSnapshot, preview: McpPreview, input: PreviewInput, choices: McpImportChoice[],
  readPath: (url: string) => string | null): ImportPlan {
  if (snapshot.revision !== preview.revision) { throw new WorkspaceError('FILE_CONFLICT') }
  const manifest = JSON.parse(snapshot.workspace.json) as {
    collections: { id: string; apiIds: string[]; folders: { apiIds: string[] }[] }[]
  }
  const collection = manifest.collections.find(item => item.id === preview.collectionId)
  if (!collection) { throw new WorkspaceError('FILE_CONFLICT') }
  const collectionIds = new Set([...collection.apiIds, ...collection.folders.flatMap(folder => folder.apiIds)])
  const documents = new Map(snapshot.apis.filter(document => collectionIds.has(document.id)).map(document => [document.id, document]))
  const keys = new Map(snapshot.apis.filter(document => collectionIds.has(document.id)).map(document => {
    const api = JSON.parse(document.json) as SharedApi
    const path = readPath(api.url)
    return [api.id, path === null ? null : routeKey(api.method, path)]
  }))
  const proposedKeys = new Map(keys)
  const files = Object.fromEntries([
    ['workspace.json', snapshot.workspace.json],
    ...snapshot.apis.map(document => [`apis/${document.id}.json`, document.json]),
    ...snapshot.environments.map(document => [`environments/${document.id}.json`, document.json]),
  ])
  const issues: McpImportApproval['issues'] = []
  const selections: McpImportApproval['selections'] = []
  const changes: PutDocument[] = []
  const selectedCandidates = new Set<string>()
  const selectedTargets = new Set<string>()
  for (const choice of choices) {
    const index = preview.items.findIndex(item => item.candidateId === choice.candidateId)
    const candidate = input.candidates[index]
    if (!candidate || selectedCandidates.has(choice.candidateId)) { throw new WorkspaceError('INVALID_REQUEST') }
    selectedCandidates.add(choice.candidateId)
    const target = choice.action === 'update' ? documents.get(choice.apiId) : undefined
    if (choice.action === 'update' && (!target || selectedTargets.has(choice.apiId))) { throw new WorkspaceError('INVALID_REQUEST') }
    if (target) { selectedTargets.add(target.id) }
    const existing = target ? JSON.parse(target.json) as SharedApi : undefined
    try {
      const api = convertCandidate(candidate, existing)
      const existingPath = existing ? readPath(existing.url) : null
      const before = existing ? savedDetails(existing, existingPath) : new Map<string, string>()
      const actualChanges = changesBetween(before, savedDetails(api, candidate.path))
      selections.push({ candidateId: choice.candidateId, action: choice.action, apiId: api.id, changes: actualChanges.slice(0, 200),
        ...(existing ? { previousName: existing.name, previousMethod: existing.method, ...(existingPath ? { previousPath: existingPath } : {}) } : {}) })
      const key = routeKey(api.method, candidate.path)
      for (const preset of api.presets) {
        try {
          const { method, url, request, response, documentation } = api
          validateHistory(JSON.stringify({ payloadVersion: 1, common: { method, url, request, response, documentation },
            selectedPreset: { id: preset.id, name: preset.name, values: preset.values } }), api.id)
        } catch {
          throw new WorkspaceError('DOCUMENT_INVALID', `명세 변경 후 입력 세트 “${preset.name}”를 검증할 수 없습니다. 필드 형식과 필수값을 확인해 주세요.`)
        }
      }
      proposedKeys.set(api.id, key)
      const json = stableJson(api)
      if (!target) { collection.apiIds.push(api.id) }
      if (!target || json !== stableJson(existing)) {
        changes.push({ action: 'put', kind: 'api', id: api.id, expectedHash: target?.hash ?? null, json })
      }
    } catch (error) {
      if (!(error instanceof WorkspaceError)) { throw error }
      issues.push({ candidateId: choice.candidateId, message: error.message })
    }
  }
  const routeCounts = new Map<string, number>()
  for (const key of proposedKeys.values()) {
    if (key !== null) { routeCounts.set(key, (routeCounts.get(key) ?? 0) + 1) }
  }
  for (const selection of selections) {
    const key = proposedKeys.get(selection.apiId)
    if (key && keys.get(selection.apiId) !== key && (routeCounts.get(key) ?? 0) > 1) {
      issues.push({ candidateId: selection.candidateId, message: '같은 메서드와 경로의 API가 컬렉션에 있습니다. 업데이트 대상을 확인해 주세요.' })
    }
  }
  if (collection.apiIds.some(id => !collectionIds.has(id))) {
    changes.unshift({ action: 'put', kind: 'workspace', id: snapshot.workspace.id, expectedHash: snapshot.workspace.hash, json: stableJson(manifest) })
  }
  if (!issues.length && changes.length) {
    for (const change of changes) { files[change.kind === 'workspace' ? 'workspace.json' : `apis/${change.id}.json`] = change.json }
    try { validateWorkspaceBundle(files) }
    catch (error) {
      if (!(error instanceof WorkspaceError)) { throw error }
      issues.push({ candidateId: choices[0].candidateId, message: error.message })
    }
  }
  return { approval: { status: 'pending_approval', selections, issues }, changes }
}
