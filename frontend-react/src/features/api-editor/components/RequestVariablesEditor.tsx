import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import type { Environment } from '@/features/environments/types'
import type { RequestField, SampleRequest } from '@/features/workspace/types'
import { prepareRequest, type SecretLookup } from '../requestVariables'

export function RequestVariablesEditor({ request, environment, lookupSecret, onChange }: {
  request: SampleRequest
  environment?: Environment
  lookupSecret?: SecretLookup
  onChange: (request: SampleRequest) => void
}) {
  const prepared = prepareRequest(request, environment?.variables, lookupSecret)
  return <div className="request-variables-editor grid gap-4">
    <p className="request-variable-priority text-xs text-muted-foreground">입력 세트 → API → 환경({environment?.name ?? '없음'}). 여기 입력한 값은 공유 파일에 저장되므로 비밀값은 입력하지 마세요.</p>
    {([['apiVariables', 'API'], ['presetVariables', '입력 세트']] as const).map(([key, label]) => {
      const rows = request[key] ?? []
      const update = (id: string, patch: Partial<RequestField>) => onChange({ ...request, [key]: rows.map(row => row.id === id ? { ...row, ...patch } : row) })
      return <section key={key} className={`request-variable-scope ${key} grid gap-2`} aria-label={`${label} 변수`}>
        <div className="request-variable-heading flex items-center justify-between">
          <h3 className="text-sm font-medium">{label} 변수</h3>
          <Button className="request-variable-add" variant="outline" size="sm" onClick={() => onChange({ ...request, [key]: [...rows, { id: crypto.randomUUID(), name: '', enabled: true, value: '' }] })}><Plus />추가</Button>
        </div>
        {rows.map((row, index) => <div className="request-variable-row grid grid-cols-[auto_1fr_1fr_auto] items-center gap-2" key={row.id}>
          <Checkbox aria-label={`${label} 변수 ${index + 1} 사용`} checked={row.enabled} onCheckedChange={enabled => update(row.id, { enabled: enabled === true })} />
          <Input className="request-variable-name" aria-label={`${label} 변수 ${index + 1} 이름`} placeholder="변수명" value={row.name} onChange={event => update(row.id, { name: event.target.value })} />
          <Input className="request-variable-value" aria-label={`${label} 변수 ${index + 1} 값`} placeholder="값" value={row.value} onChange={event => update(row.id, { value: event.target.value })} />
          <Button className="request-variable-delete" variant="ghost" size="icon-sm" aria-label={`${label} 변수 ${index + 1} 삭제`} onClick={() => onChange({ ...request, [key]: rows.filter(item => item.id !== row.id) })}><Trash2 /></Button>
        </div>)}
      </section>
    })}
    {!prepared.request ? <p className="request-variable-error text-sm text-error" role="status">{prepared.error}</p>
      : <details className="request-variable-preview">
        <summary>치환 결과</summary>
        <pre className="request-variable-output whitespace-pre-wrap break-all text-xs">{prepared.preview.url}{prepared.preview.headers.filter(row => row.enabled).map(row => `\n${row.name}: ${row.value}`).join('')}{prepared.preview.body ? `\n\n${prepared.preview.body}` : ''}</pre>
      </details>}
  </div>
}
