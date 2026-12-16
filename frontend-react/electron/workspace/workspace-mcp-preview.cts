import { randomUUID } from 'node:crypto'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { JsonSchemaType } from '@modelcontextprotocol/sdk/validation'
import type { McpPreview, McpPreviewChange, SharedApi, WorkspaceSnapshot } from '../../src/types/desktopData.js'
import type { BodyField, HttpMethod } from '../../src/features/workspace/types.js'

export const collectionIdPattern = '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
const schemaObject = { type: 'object' } as const
const shortText = { type: 'string', minLength: 1, maxLength: 200 } as const

export const previewInputSchema = {
  type: 'object', additionalProperties: false, required: ['collectionId', 'candidates'],
  properties: {
    collectionId: { type: 'string', pattern: collectionIdPattern },
    candidates: {
      type: 'array', minItems: 1, maxItems: 50,
      items: {
        type: 'object', additionalProperties: false, required: ['method', 'path', 'name', 'parameters', 'responses', 'source'],
        properties: {
          method: { enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] },
          path: { type: 'string', minLength: 1, maxLength: 1024, pattern: '^/(?!/)[^?#\\\\\\s]*$' },
          name: shortText,
          parameters: {
            type: 'array', maxItems: 100, items: {
              type: 'object', additionalProperties: false, required: ['in', 'name', 'type', 'required'],
              properties: { in: { enum: ['path', 'query', 'header'] }, name: shortText, type: shortText, required: { type: 'boolean' } },
            },
          },
          requestBody: {
            type: 'object', additionalProperties: false, required: ['mediaType', 'schema'],
            properties: { mediaType: shortText, schema: schemaObject },
          },
          responses: {
            type: 'array', maxItems: 30, items: {
              type: 'object', additionalProperties: false, required: ['status'],
              properties: { status: { type: 'integer', minimum: 100, maximum: 599 }, mediaType: shortText, schema: schemaObject },
            },
          },
          source: {
            type: 'object', additionalProperties: false, required: ['file', 'line'],
            properties: {
              file: { type: 'string', minLength: 1, maxLength: 512, pattern: '^(?!/|[A-Za-z]:|(?:.*/)?\\.\\.(?:/|$))[^\\\\\\x00-\\x1f]+$' },
              line: { type: 'integer', minimum: 1, maximum: 10_000_000 },
            },
          },
          reviewNotes: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 500 } },
        },
      },
    },
  },
} satisfies JsonSchemaType

export type Candidate = {
  method: HttpMethod
  path: string
  name: string
  parameters: { in: 'path' | 'query' | 'header'; name: string; type: string; required: boolean }[]
  requestBody?: { mediaType: string; schema: Record<string, unknown> }
  responses: { status: number; mediaType?: string; schema?: Record<string, unknown> }[]
  source: { file: string; line: number }
  reviewNotes?: string[]
}
export type PreviewInput = { collectionId: string; candidates: Candidate[] }
const validate = new AjvJsonSchemaValidator().getValidator<PreviewInput>(previewInputSchema)

export function pathTemplate(path: string) {
  return path.replace(/\{\{([^{}]+)\}\}/g, '{$1}')
}

export function routeKey(method: string, path: string) {
  return `${method} ${pathTemplate(path).replace(/\{[^{}]+\}/g, '{}')}`
}

function fieldType(type: string) {
  return type === 'integer' ? 'number' : type
}

function fieldLabel(type: string, required: boolean) {
  return `${fieldType(type)}${required ? ' · 필수' : ''}`
}

function addSavedFields(target: Map<string, string>, section: string, fields: BodyField[], parent: string | null = null, prefix = '') {
  for (const field of fields.filter(field => field.parentId === parent)) {
    if (field.parentId === null && field.name === '$' && field.type === 'object') {
      addSavedFields(target, section, fields, field.id, prefix)
      continue
    }
    const path = prefix + '/' + field.name.replace(/~/g, '~0').replace(/\//g, '~1')
    target.set(section + path, fieldLabel(field.type, field.required))
    addSavedFields(target, section, fields, field.id, path)
  }
}

function addSchemaFields(target: Map<string, string>, section: string, schema: Record<string, unknown>, notes: Set<string>, prefix = '', depth = 0) {
  if (depth > 10 || ['$ref', 'allOf', 'anyOf', 'oneOf'].some(key => Object.hasOwn(schema, key))) {
    notes.add(`${section}${prefix} 스키마를 확인하세요.`)
    return
  }
  if (prefix === '' && schema.type && schema.type !== 'object') {
    notes.add(`${section}의 최상위 타입을 확인하세요.`)
    if (typeof schema.type === 'string') { target.set(section, schema.type) }
  }
  const properties = schema.properties
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) { return }
  const required = Array.isArray(schema.required) ? schema.required : []
  for (const [name, value] of Object.entries(properties)) {
    const path = prefix + '/' + name.replace(/~/g, '~0').replace(/\//g, '~1')
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      notes.add(`${section}${path} 스키마를 확인하세요.`)
      continue
    }
    const { type, items } = value
    const itemType = items && typeof items === 'object' && typeof items.type === 'string' ? fieldType(items.type) : undefined
    const label = type === 'array' && itemType && ['string', 'number', 'boolean', 'object'].includes(itemType) ? `${itemType} array` : type
    if (typeof label === 'string') { target.set(section + path, fieldLabel(label, required.includes(name))) }
    else { notes.add(`${section}${path} 타입을 확인하세요.`) }
    addSchemaFields(target, section, type === 'array' && items && typeof items === 'object' ? items : value, notes, path, depth + 1)
  }
}

function addParameter(target: Map<string, string>, location: string, name: string, value: string) {
  const key = `${location.toUpperCase()} ${location === 'header' ? name.toLowerCase() : name}`
  const previous = target.get(key)
  target.set(key, previous ? `${previous}, ${value}` : value)
}

export function savedDetails(api: SharedApi, path: string | null) {
  const details = new Map<string, string>([['이름', api.name], ['메서드', api.method], ['경로', path ? pathTemplate(path) : '확인 필요']])
  for (const location of ['path', 'query'] as const) {
    for (const field of api.request[location]) { addParameter(details, location, field.name, fieldLabel(field.type, field.required)) }
  }
  for (const field of api.request.headers) { addParameter(details, 'header', field.name, '헤더') }
  const { body } = api.request
  if (body.format !== 'none' && api.method !== 'GET' && api.method !== 'HEAD') {
    const media = { json: 'application/json', text: 'text/plain', urlencoded: 'application/x-www-form-urlencoded', multipart: 'multipart/form-data' }
    details.set('요청 본문', media[body.format])
    if (body.format === 'json') { addSavedFields(details, '요청 본문', body.json) }
    if (body.format === 'multipart' || body.format === 'urlencoded') {
      for (const field of body[body.format] ?? []) { details.set(`요청 본문/${field.name}`, fieldLabel(field.type, field.required)) }
    }
  }
  if (api.response.success.length) {
    details.set('응답 200', 'application/json')
    addSavedFields(details, '응답 200', api.response.success)
  }
  for (const response of api.response.errors) {
    const section = `응답 ${response.status}`
    details.set(section, '명세 등록됨')
    for (const field of response.fields) { details.set(`${section}/${field.name}`,  '예시 필드') }
  }
  return details
}

function candidateDetails(candidate: Candidate, notes: Set<string>) {
  const details = new Map<string, string>([['이름', candidate.name], ['메서드', candidate.method], ['경로', pathTemplate(candidate.path)]])
  for (const parameter of candidate.parameters) {
    if (parameter.in === 'header' && (parameter.type !== 'string' || parameter.required)) {
      notes.add(`헤더 ${parameter.name}의 타입과 필수 여부를 확인하세요.`)
    }
    addParameter(details, parameter.in, parameter.name, parameter.in === 'header' ? '헤더' : fieldLabel(parameter.type, parameter.required))
  }
  if (candidate.requestBody) {
    details.set('요청 본문', candidate.requestBody.mediaType)
    addSchemaFields(details, '요청 본문', candidate.requestBody.schema, notes)
  }
  for (const response of candidate.responses) {
    const section = `응답 ${response.status}`
    details.set(section, response.mediaType ?? '명세 등록됨')
    if (response.schema) {
      addSchemaFields(details, section, response.schema, notes)
      if (response.status >= 400) { notes.add(`${section}은 상태 코드만 반영합니다. 기존 응답 예시는 유지합니다.`) }
    }
  }
  return details
}

export function changesBetween(before: Map<string, string>, after: Map<string, string>): McpPreviewChange[] {
  return [...new Set([...before.keys(), ...after.keys()])].flatMap(field => {
    const previous = before.get(field) ?? null
    const proposed = after.get(field) ?? null
    return previous === proposed ? [] : [{ field, previous, proposed }]
  })
}

export function parsePreviewInput(input: unknown) {
  return validate(input)
}

/** 후보를 저장 스냅샷과 비교합니다. readPath는 저장 URL에서 호스트·쿼리를 제외한 경로를 반환합니다. */
export function createPreview(snapshot: WorkspaceSnapshot, input: PreviewInput, readPath: (url: string) => string | null): McpPreview | null {
  const manifest = JSON.parse(snapshot.workspace.json) as {
    collections: { id: string; name: string; apiIds: string[]; folders: { apiIds: string[] }[] }[]
  }
  const collection = manifest.collections.find(item => item.id === input.collectionId)
  if (!collection) { return null }
  const ids = new Set([...collection.apiIds, ...collection.folders.flatMap(folder => folder.apiIds)])
  const saved = snapshot.apis.filter(document => ids.has(document.id)).map(document => {
    const api = JSON.parse(document.json) as SharedApi
    const path = readPath(api.url)
    return { api, path, key: path ? routeKey(api.method, path) : null }
  })
  const counts = new Map<string, number>()
  for (const candidate of input.candidates) {
    const key = routeKey(candidate.method, candidate.path)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }

  return {
    previewId: randomUUID(), collectionId: collection.id, collectionName: collection.name, revision: snapshot.revision,
    items: input.candidates.map(candidate => {
      const key = routeKey(candidate.method, candidate.path)
      const matches = saved.filter(item => item.key === key)
      const possible = matches.length ? matches : saved.filter(item => item.api.name === candidate.name)
      const notes = new Set(candidate.reviewNotes)
      const duplicate = (counts.get(key) ?? 0) > 1
      const conflict = duplicate || possible.length > 1 || (matches.length === 0 && possible.length > 0)
      if (duplicate) { notes.add('같은 메서드와 경로의 후보가 여러 개 있습니다.') }
      if (!duplicate && conflict) { notes.add('기존 API 연결 대상을 확인하세요.') }
      const before = matches.length === 1 ? savedDetails(matches[0].api, matches[0].path) : new Map<string, string>()
      const changes = changesBetween(before, candidateDetails(candidate, notes))
      if (changes.length > 200) { notes.add('미리보기에는 변경 200개까지 표시합니다.') }
      return {
        candidateId: randomUUID(), method: candidate.method, path: candidate.path, name: candidate.name,
        source: candidate.source, changes: changes.slice(0, 200), reviewNotes: [...notes],
        status: conflict ? 'conflict' : matches.length === 0 ? 'new' : changes.length || notes.size ? 'changed' : 'unchanged',
        matches: possible.map(({ api, path }) => ({ apiId: api.id, name: api.name, method: api.method, path })),
      }
    }),
  }
}
