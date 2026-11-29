import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { Environment } from '@/features/environments/types'
import type { RequestAuth, SampleRequest } from '@/features/workspace/types'
import { prepareRequest, type SecretLookup } from '../requestVariables'

const authOptions = {
  none: { label: '없음', defaults: { kind: 'none' } },
  bearer: { label: 'Bearer Token', defaults: { kind: 'bearer', token: '' } },
  basic: { label: 'Basic Auth', defaults: { kind: 'basic', username: '', password: '' } },
  apiKey: { label: 'API Key', defaults: { kind: 'apiKey', name: '', value: '', location: 'header' } },
} satisfies Record<RequestAuth['kind'], { label: string; defaults: RequestAuth }>

export function RequestAuthEditor({ request, environment, lookupSecret, onChange }: {
  request: SampleRequest
  environment?: Environment
  lookupSecret?: SecretLookup
  onChange: (request: SampleRequest) => void
}) {
  const auth = request.auth ?? authOptions.none.defaults
  const update = (auth: RequestAuth) => onChange({ ...request, auth })
  const prepared = auth.kind === 'none' ? null : prepareRequest(request, environment?.variables, lookupSecret)

  function field(label: string, value: string, placeholder: string, onInput: (value: string) => void) {
    return <label className="request-auth-field grid gap-1.5 text-sm">
      {label}
      <Input aria-label={label} value={value} placeholder={placeholder} onChange={event => onInput(event.target.value)} />
    </label>
  }

  return <div className="request-auth-editor grid max-w-xl gap-4">
    <label className="request-auth-kind grid gap-1.5 text-sm">
      인증 방식
      <Select value={auth.kind} onValueChange={kind => update(authOptions[kind as RequestAuth['kind']].defaults)}>
        <SelectTrigger aria-label="인증 방식"><SelectValue /></SelectTrigger>
        <SelectContent>{Object.entries(authOptions).map(([kind, option]) => <SelectItem key={kind} value={kind}>{option.label}</SelectItem>)}</SelectContent>
      </Select>
    </label>
    {auth.kind !== 'none' && <p className="request-auth-note text-xs text-muted-foreground">인증 값에는 실제 토큰이나 비밀번호 대신 {'{{변수명}}'}을 입력하세요.</p>}
    {auth.kind === 'bearer' && field('토큰 변수', auth.token, '{{accessToken}}', token => update({ ...auth, token }))}
    {auth.kind === 'basic' && <>
      {field('사용자 이름 변수', auth.username, '{{username}}', username => update({ ...auth, username }))}
      {field('비밀번호 변수', auth.password, '{{password}}', password => update({ ...auth, password }))}
    </>}
    {auth.kind === 'apiKey' && <>
      {field('키 이름', auth.name, 'X-API-Key', name => update({ ...auth, name }))}
      {field('키 값 변수', auth.value, '{{apiKey}}', value => update({ ...auth, value }))}
      <label className="request-auth-location grid gap-1.5 text-sm">
        적용 위치
        <Select value={auth.location} onValueChange={location => update({ ...auth, location: location === 'query' ? 'query' : 'header' })}>
          <SelectTrigger aria-label="API Key 적용 위치"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="header">Header</SelectItem><SelectItem value="query">Query</SelectItem></SelectContent>
        </Select>
      </label>
    </>}
    {prepared?.error?.startsWith('Auth:') && <p className="request-auth-error text-sm text-error" role="status">{prepared.error}</p>}
  </div>
}
