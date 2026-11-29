import type { RequestField, SampleRequest } from '../workspace/types'
import { createRequestUrl, getRequestBody, serializeQuery, validateRequest } from './requestSchema.ts'
import { buildRequestAuth } from './requestAuth.ts'

type Variable = Pick<RequestField, 'name' | 'enabled' | 'value'> & { secret?: true }

/** 요청 복사본에만 변수값을 한 번 치환합니다. 환경의 비밀 참조는 미입력과 구분합니다. */
export function prepareRequest(request: SampleRequest, environment: readonly Variable[] = []) {
  const variables = new Map<string, Variable>()
  for (const scope of [environment, request.apiVariables ?? [], request.presetVariables ?? []]) {
    const names = new Set<string>()
    for (const variable of scope) {
      if (scope !== environment && (!variable.name || variable.name !== variable.name.trim() || /[{}]/.test(variable.name) || names.has(variable.name))) {
        return { error: 'API·입력 세트의 변수 이름을 확인하세요. 같은 범위에 중복 이름을 사용할 수 없습니다.' } as const
      }
      names.add(variable.name)
      if (variable.enabled) { variables.set(variable.name, variable) }
    }
  }
  const unresolved = new Set<string>()
  function substitute(value: string, location: string) {
    return value.replace(/\{\{([^{}]+)\}\}/g, (token, name: string) => {
      const variable = variables.get(name.trim())
      if (!variable || variable.secret) {
        unresolved.add(`${location}: ${name.trim()} ${variable?.secret ? '비밀값 미설정' : '변수 누락'}`)
        return token
      }
      return variable.value
    })
  }
  function rows(fields: RequestField[], location: string, skipFiles = false) {
    return fields.map(field => field.enabled && !(skipFiles && request.schema?.fields[field.id]?.type === 'file')
      ? { ...field, value: substitute(field.value, `${location} ${field.name}`) } : field)
  }
  const bodyFormat = request.method === 'GET' || request.method === 'HEAD' ? 'none' : request.bodyFormat ?? 'json'
  const resolved: SampleRequest = { ...request, bodyFormat, url: substitute(request.url, 'URL'),
    pathParams: rows(request.pathParams, 'Path'), queryParams: rows(request.queryParams, 'Query'), headers: rows(request.headers, 'Header') }
  const path = new Map(resolved.pathParams.filter(field => field.enabled).map(field => [field.name, field.value]))
  resolved.url = resolved.url.replace(/(?<!\{)\{([^{}]+)\}(?!\})/g, (token, key: string) => {
    if (!path.has(key)) { unresolved.add(`URL: Path ${key} 미설정`); return token }
    return encodeURIComponent(path.get(key)!)
  })
  if (bodyFormat === 'text') { resolved.textBody = substitute(request.textBody ?? '', '텍스트 본문') }
  if (bodyFormat === 'urlencoded') { resolved.urlencodedFields = rows(request.urlencodedFields ?? [], '폼 본문') }
  if (bodyFormat === 'multipart') { resolved.multipartFields = rows(request.multipartFields ?? [], 'Multipart 본문', true) }
  try {
    if (bodyFormat === 'json' && request.bodyView === 'fields') {
      const fields = request.schema?.body ?? []
      const byId = new Map(fields.map(field => [field.id, field]))
      resolved.bodyValues = { ...request.bodyValues }
      for (const field of fields) {
        let id: string | null = field.id
        while (id && request.bodyEnabled?.[id] !== false) { id = byId.get(id)?.parentId ?? null }
        if (!id && Object.hasOwn(resolved.bodyValues, field.id)) {
          resolved.bodyValues[field.id] = substitute(resolved.bodyValues[field.id], `JSON 본문 ${field.name}`)
        }
      }
    } else if (bodyFormat === 'json' && request.body.trim()) {
      const body = getRequestBody(request)
      const resolveJson = (value: unknown): unknown => {
        if (typeof value === 'string') { return substitute(value, 'JSON 원문') }
        if (Array.isArray(value)) { return value.map(resolveJson) }
        if (value && typeof value === 'object') { return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolveJson(child)])) }
        return value
      }
      resolved.body = body.trim() ? JSON.stringify(resolveJson(JSON.parse(body)), null, 2) : ''
      resolved.bodyEnabled = {}
    }
    if (unresolved.size) { return { error: [...unresolved].join(' · ') } as const }
    const error = validateRequest(resolved)
    if (error) { return { error } as const }
    let auth: ReturnType<typeof buildRequestAuth>
    try { auth = buildRequestAuth(resolved, variables) }
    catch (error) { return { error: error instanceof Error ? error.message : 'Auth 설정을 확인하세요.' } as const }
    const masked = auth && { ...auth.field, value: '[인증값 숨김]' }
    const previewHeaders = auth?.location === 'header' && masked ? [...resolved.headers, masked] : resolved.headers
    const previewQuery = serializeQuery(auth?.location === 'query' && masked ? [...resolved.queryParams, masked] : resolved.queryParams, resolved.schema?.fields)
    if (auth?.location === 'header') { resolved.headers = [...resolved.headers, auth.field] }
    if (auth?.location === 'query') { resolved.queryParams = [...resolved.queryParams, auth.field] }
    const query = serializeQuery(resolved.queryParams, resolved.schema?.fields)
    return { request: resolved, url: createRequestUrl(resolved.url, query.queryString), query, body: getRequestBody(resolved),
      preview: { url: createRequestUrl(resolved.url, previewQuery.queryString), headers: previewHeaders, query: previewQuery } } as const
  } catch (error) {
    return { error: error instanceof SyntaxError ? 'JSON 본문 형식을 확인하세요.' : '치환한 요청값의 형식을 확인하세요.' } as const
  }
}
