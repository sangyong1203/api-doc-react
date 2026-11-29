import type { RequestField, SampleRequest } from '../workspace/types'

type AuthVariable = Pick<RequestField, 'value'> & { secret?: true }
const headerName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const referenceName = /^\{\{([^{}\r\n]+)\}\}$/
const hasControl = (value: string) => [...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)

/** 저장된 참조에서 요청에 추가할 인증 필드를 구성합니다. 오류에는 실제 값을 포함하지 않습니다. */
export function buildRequestAuth(request: SampleRequest, variables: ReadonlyMap<string, AuthVariable>) {
  const auth = request.auth
  if (!auth || auth.kind === 'none') { return null }
  const location = auth.kind === 'apiKey' ? auth.location : 'header'
  const name = auth.kind === 'apiKey' ? auth.name : 'Authorization'
  if (location === 'header' ? !headerName.test(name) : !name || name.trim() !== name || hasControl(name)) {
    throw new Error('Auth: API Key 이름을 확인하세요.')
  }
  const conflicting = location === 'header'
    ? request.headers.some(row => row.enabled && row.name.trim().toLowerCase() === name.toLowerCase())
    : request.queryParams.some(row => row.enabled && row.name === name)
      || new URLSearchParams(request.url.split('#', 1)[0].split('?').slice(1).join('?')).has(name)
  if (conflicting) { throw new Error(`Auth: ${location === 'header' ? 'Header' : 'Query'}에 ${name} 항목이 이미 있습니다.`) }
  function resolve(reference: string, label: string) {
    const key = referenceName.exec(reference)?.[1].trim()
    if (!key) { throw new Error(`Auth: ${label}에 {{변수명}}을 지정하세요.`) }
    const variable = variables.get(key)
    if (!variable || variable.secret || !variable.value.trim()) { throw new Error(`Auth: ${label}에 지정한 변수의 값이 설정되지 않았습니다.`) }
    return variable.value
  }
  let value: string
  if (auth.kind === 'bearer') {
    const token = resolve(auth.token, '토큰')
    if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) { throw new Error('Auth: Bearer 토큰 형식을 확인하세요.') }
    value = `Bearer ${token}`
  } else if (auth.kind === 'basic') {
    const username = resolve(auth.username, '사용자 이름')
    const password = resolve(auth.password, '비밀번호')
    if (username.includes(':') || hasControl(username + password)) { throw new Error('Auth: Basic 사용자 이름 또는 비밀번호 형식을 확인하세요.') }
    const bytes = new TextEncoder().encode(`${username}:${password}`)
    value = `Basic ${btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))}`
  } else {
    value = resolve(auth.value, 'API Key 값')
    if (location === 'header' && /[^\x20-\x7e]/.test(value)) { throw new Error('Auth: API Key 헤더 값 형식을 확인하세요.') }
  }
  return { location, field: { id: 'generated-auth', name, value, enabled: true } satisfies RequestField }
}
