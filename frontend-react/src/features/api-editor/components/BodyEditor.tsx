import { lazy, Suspense, useId, useState } from 'react'
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react'
import { MultipartEditor } from './MultipartEditor'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { TabsContent } from '@/components/ui/tabs'
import { ViewTabs } from '@/components/ViewTabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'
import type { BodyField, FieldType, RequestBodyFormat, SampleRequest } from '@/features/workspace/types'
import { FIELD_TYPES, addBodyField, fieldPlaceholder, changeBodyFieldType, hasChildFields, getRequestBody, importBody, serializeBody, validateStructure } from '../requestSchema'

const JsonEditor = lazy(() => import('./JsonEditor').then((module) => ({ default: module.JsonEditor })))
const BODY_FORMAT_OPTIONS = {
  none: { label: '없음', description: '본문을 보내지 않음' },
  json: { label: 'JSON', description: 'application/json' },
  text: { label: '텍스트', description: '기본 text/plain · XML 등 원문 입력 가능' },
  urlencoded: { label: 'URL 인코딩 폼', description: 'application/x-www-form-urlencoded' },
  multipart: { label: 'Multipart 폼', description: 'multipart/form-data' },
} satisfies Record<RequestBodyFormat, { label: string; description: string }>
type Props = { request: SampleRequest; onChange: (request: SampleRequest) => void; schemaOnly?: boolean; hideToolbar?: boolean }

export function BodyEditor({ request, onChange, schemaOnly = false, hideToolbar = false }: Props) {
  const formatId = useId()
  const format = schemaOnly ? 'json' : request.bodyFormat ?? 'json'
  const formFieldKey = format === 'urlencoded' ? 'urlencodedFields' : 'multipartFields'
  const [error, setError] = useState('')
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [deleting, setDeleting] = useState<string[] | null>(null)
  const fields = request.schema?.body ?? []
  const values = request.bodyValues ?? {}
  const view = schemaOnly ? 'fields' : request.bodyView ?? 'json'
  const root = fields.find((field) => field.parentId === null)
  const rootContainer = root && hasChildFields(root.type)
  function parentDisabled(field: BodyField): boolean {
    const visited = new Set<string>()
    let parentId = field.parentId
    while (parentId && !visited.has(parentId)) {
      if (request.bodyEnabled?.[parentId] === false) { return true }
      visited.add(parentId)
      parentId = fields.find((item) => item.id === parentId)?.parentId ?? null
    }
    return false
  }
  let bodyError = schemaOnly ? validateStructure(fields) ?? '' : ''
  if (!schemaOnly && format === 'json') {
    try { const body = getRequestBody(request); if (body.trim()) { JSON.parse(body) } } catch (cause) { bodyError = cause instanceof Error ? cause.message : '본문을 확인하세요.' }
  }

  function changeView(next: 'json' | 'fields') {
    if (view === next) { return }
    try {
      if (next === 'fields') {
        const imported = importBody(request.body, fields)
        onChange({ ...request, bodyView: next, bodyValues: imported.values, schema: { fields: request.schema?.fields ?? {}, body: imported.fields } })
      } else { onChange({ ...request, bodyView: next, body: serializeBody(fields, values) }) }
      setError('')
    } catch { setError(next === 'fields' ? '올바른 JSON만 필드 편집으로 전환할 수 있습니다. 원문은 유지됩니다.' : '필드의 키와 값 오류를 수정한 후 JSON으로 전환하세요.') }
  }

  function update(field: BodyField, patch: Partial<BodyField>) {
    if (patch.type && patch.type !== field.type) {
      try {
        const changed = changeBodyFieldType(fields, values, field, patch.type)
        onChange({ ...request, schema: { fields: request.schema?.fields ?? {}, body: changed.fields }, bodyValues: changed.values })
        setError('')
      } catch (cause) { setError(cause instanceof Error ? cause.message : '타입을 변경할 수 없습니다.') }
      return
    }
    onChange({ ...request, schema: { fields: request.schema?.fields ?? {}, body: fields.map((item) => item.id === field.id ? { ...item, ...patch } : item) } })
  }

  function add(parent: BodyField) {
    if (!hasChildFields(parent.type)) { return }
    const changed = addBodyField(fields, values, parent)
    setCollapsed(collapsed.filter((item) => item !== parent.id))
    onChange({ ...request, schema: { fields: request.schema?.fields ?? {}, body: changed.fields }, bodyValues: changed.values })
  }

  function requestDelete(field: BodyField) {
    const ids = [field.id]
    for (let index = 0; index < ids.length; index += 1) { ids.push(...fields.filter((item) => item.parentId === ids[index]).map((item) => item.id)) }
    if (ids.length > 1) { setDeleting(ids) } else { remove(ids) }
  }

  function remove(ids: string[]) {
    onChange({ ...request, schema: { fields: request.schema?.fields ?? {}, body: fields.filter((item) => !ids.includes(item.id)) }, bodyValues: Object.fromEntries(Object.entries(values).filter(([id]) => !ids.includes(id))), bodyEnabled: Object.fromEntries(Object.entries(request.bodyEnabled ?? {}).filter(([id]) => !ids.includes(id))) })
    setDeleting(null)
  }

  const rows: { field: BodyField; depth: number; arrayIndex: number | null; group?: string }[] = []
  function visit(parentId: string | null, depth: number, group?: string) {
    const parent = fields.find((item) => item.id === parentId)
    const children = fields.filter((item) => item.parentId === parentId)
    if (parent?.type === 'object array') {
      children.forEach((item, index) => visit(item.id, depth, children.length > 1 ? `항목 ${index + 1}` : undefined))
      return
    }
    children.forEach((field, index) => {
      rows.push({ field, depth, arrayIndex: parent?.type === 'array' ? index : null, group: index === 0 ? group : undefined })
      if (!collapsed.includes(field.id) && (hasChildFields(field.type))) { visit(field.id, depth + 1) }
    })
  }
  if (root && rootContainer) { visit(root.id, 0) } else { visit(null, 0) }

  return <ViewTabs variant="button" className={`body-editor flex min-h-0 flex-1 flex-col gap-2 ${hideToolbar ? '[&>.view-tabs-heading]:hidden' : ''}`} value={view} onValueChange={(next) => changeView(next as 'fields' | 'json')}
    label="본문 편집 방식" items={!schemaOnly && format === 'json' ? [{ value: 'fields', label: '필드 편집' }, { value: 'json', label: 'JSON 편집' }] : []}
    toolbar={hideToolbar ? undefined : <>
        {!schemaOnly && (
          <div className="body-format-control flex items-center gap-2">
            <label className="body-format-label shrink-0 text-sm font-medium text-muted-foreground" htmlFor={formatId}>본문 형식</label>
            <Select value={format} onValueChange={(value) => { setError(''); onChange({ ...request, bodyFormat: value as RequestBodyFormat }) }}>
              <SelectTrigger id={formatId} className="body-format-select w-40"><SelectValue>{BODY_FORMAT_OPTIONS[format].label}</SelectValue></SelectTrigger>
              <SelectContent>
                {Object.entries(BODY_FORMAT_OPTIONS).map(([value, { label, description }]) => (
                  <SelectItem key={value} value={value} textValue={label}>
                    <span className="body-format-option grid gap-0.5">
                      <span className="body-format-option-label">{label}</span>
                      <span className="body-format-option-description break-all text-xs text-muted-foreground">{description}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {format === 'multipart' || format === 'urlencoded'
          ? <Button className="body-add-field" variant="ghost" size="sm" onClick={() => onChange({ ...request, [formFieldKey]: [...request[formFieldKey] ?? [], { id: crypto.randomUUID(), name: '', enabled: true, value: '' }] })}><Plus />필드 추가</Button>
          : format === 'json' && view === 'fields' && root && rootContainer && <Button className="body-add-field" variant="ghost" size="sm" onClick={() => add(root)}><Plus />{root.type === 'array' ? '항목 추가' : '필드 추가'}</Button>}
    </>}>

    {format === 'multipart' || format === 'urlencoded' ? <MultipartEditor request={request} onChange={onChange} urlencoded={format === 'urlencoded'} />
      : format === 'none' ? <p className="body-empty text-sm text-muted-foreground">본문을 사용하지 않습니다.</p>
      : format === 'text' ? <textarea className="body-text-input min-h-32 flex-1 resize-none rounded-md border bg-transparent p-3 font-mono text-sm" aria-label="요청 텍스트 본문"
        value={request.textBody ?? ''} onChange={event => onChange({ ...request, textBody: event.target.value })} /> : <>
    {(error || (bodyError && !bodyError.endsWith(': 필수값을 입력하세요.'))) && <p className="body-editor-error text-sm text-error" role="alert">{error || bodyError}</p>}
    <TabsContent className={`body-editor-content min-h-0 flex-1 overflow-auto ${view === 'fields' && rows.length === 0 ? 'data-[state=active]:flex data-[state=active]:flex-col [&>[data-slot=table-container]]:overflow-x-hidden' : ''}`} value={view} aria-label={schemaOnly ? '응답 필드 명세' : undefined}>
      {view === 'json' ? <Suspense fallback={<p>편집기 준비 중…</p>}><JsonEditor initialValue={request.body} label="요청 JSON 본문" onChange={(body) => { setError(''); onChange({ ...request, body }) }} /></Suspense> :
        <><Table className={`body-fields-table table-fixed [&_input]:bg-transparent! ${rows.length === 0 ? '' : schemaOnly ? 'min-w-[820px]' : 'min-w-[1000px]'}`} aria-label={schemaOnly ? "응답 필드 명세" : "JSON 본문 필드 명세"}>
          <colgroup>
            {!schemaOnly && <col className="w-12" />}
            <col className={schemaOnly ? 'w-[40%]' : 'w-[30%]'} />
            <col className="w-12" />
            <col className="w-44" />
            {!schemaOnly && <col className="w-[24%]" />}
            <col />
            <col className="w-[72px]" />
          </colgroup>
          <TableHeader className="bg-muted/50"><TableRow>{!schemaOnly && <TableHead><span className="sr-only">사용</span></TableHead>}<TableHead><span className="body-key-heading block pl-7">키</span></TableHead><TableHead className="text-center">필수</TableHead><TableHead>타입</TableHead>{!schemaOnly && <TableHead>값</TableHead>}<TableHead>설명</TableHead><TableHead className={schemaOnly ? undefined : 'body-action-column sticky right-0 z-10 bg-muted'}><span className="sr-only">작업</span></TableHead></TableRow></TableHeader>
          <TableBody>{rows.map(({ field, depth, arrayIndex, group }) => {
            const container = hasChildFields(field.type)
            const label = `${schemaOnly ? '응답' : '본문'} ${field.parentId === null ? '값' : field.name}`
            const inheritedDisabled = !schemaOnly && parentDisabled(field)
            const enabled = !inheritedDisabled && request.bodyEnabled?.[field.id] !== false
            const value = field.type === 'null' ? 'null' : values[field.id] ?? ''
            const missingValue = enabled && field.required && !value.trim()
            return <TableRow key={field.id}>
              {!schemaOnly && <TableCell><Checkbox aria-label={`${label} 사용`} checked={enabled} disabled={inheritedDisabled}
                onCheckedChange={(checked) => onChange({ ...request, bodyEnabled: { ...request.bodyEnabled, [field.id]: checked === true } })} /></TableCell>}
              <TableCell>{group && <span className="body-array-item-label mb-1 block text-xs text-muted-foreground">{group}</span>}<div className="body-field-key flex min-w-0 items-center gap-1" style={{ paddingLeft: depth * 16 }}>
                <span className="body-field-toggle-slot flex size-6 shrink-0 items-center justify-center">{container && <Button size="icon-xs" variant="ghost" aria-label={`${label} ${collapsed.includes(field.id) ? '펼치기' : '접기'}`} onClick={() => setCollapsed(collapsed.includes(field.id) ? collapsed.filter((id) => id !== field.id) : [...collapsed, field.id])}>{collapsed.includes(field.id) ? <ChevronRight /> : <ChevronDown />}</Button>}</span>
                {field.parentId === null ? <span className="body-scalar-label text-muted-foreground">값</span> : <Input className="body-field-name min-w-16 flex-1" aria-label={`${label} 키`} value={arrayIndex === null ? field.name : `항목 ${arrayIndex + 1}`} readOnly={arrayIndex !== null} onChange={(event) => update(field, { name: event.target.value })} />}
              </div></TableCell>
              <TableCell className="required-cell px-0! text-center"><div className="required-checkbox flex w-full items-center justify-center"><Checkbox aria-label={`${label} 필수`} checked={field.required} onCheckedChange={(checked) => update(field, { required: checked === true })} /></div></TableCell>
              <TableCell><Select value={field.type} onValueChange={(type) => update(field, { type: type as FieldType })}><SelectTrigger className="field-type-select w-40 min-w-40 max-w-40 bg-transparent! hover:bg-transparent!" aria-label={`${label} 타입`}><SelectValue>{field.type === 'array' ? '타입 선택' : undefined}</SelectValue></SelectTrigger><SelectContent>{FIELD_TYPES.map((type) => <SelectItem key={type} value={type}>{type.endsWith(' array') ? `array (${type.split(' ')[0]})` : type}</SelectItem>)}</SelectContent></Select></TableCell>
              {!schemaOnly && <TableCell>{container ? <span className="body-child-hint block whitespace-normal text-xs leading-relaxed text-muted-foreground">오른쪽 &quot;+&quot; 버튼을 클릭해 하위 필드를 추가하세요.</span> : <Input className="body-field-value" placeholder={fieldPlaceholder(field)} aria-required={field.required} aria-invalid={missingValue} aria-label={`${label} 값`} disabled={!enabled || field.type === 'null'} value={value} onChange={(event) => onChange({ ...request, bodyValues: { ...values, [field.id]: event.target.value } })} />}</TableCell>}
              <TableCell><Input aria-label={`${label} 설명`} value={field.description} onChange={(event) => update(field, { description: event.target.value })} /></TableCell>
              <TableCell className={schemaOnly ? undefined : 'body-action-column sticky right-0 z-10 bg-muted'}><div className="body-field-actions flex">{container && <Button className="body-add-child [&_svg]:size-4" variant="ghost" size="icon-sm" aria-label={`${label} 하위 필드 추가`} onClick={() => add(field)}><Plus /></Button>}{field.parentId !== null && <Button variant="ghost" size="icon-xs" aria-label={`${label} 삭제`} onClick={() => requestDelete(field)}><Trash2 /></Button>}</div></TableCell>
            </TableRow>
          })}</TableBody>
        </Table>
        {rows.length === 0 && <p className="body-fields-empty grid flex-1 place-items-center p-4 text-center text-muted-foreground">등록된 필드가 없습니다. 필드를 추가하세요.</p>}</>}
    </TabsContent>
    <AlertDialog open={Boolean(deleting)} onOpenChange={(open) => { if (!open) { setDeleting(null) } }}><AlertDialogContent><AlertDialogTitle>{schemaOnly ? '응답' : '본문'} 필드 삭제</AlertDialogTitle><AlertDialogDescription>하위 필드를 포함한 {deleting?.length}개 필드를 삭제하시겠습니까? API 공통 명세에서 제거됩니다.</AlertDialogDescription><div className="body-delete-actions flex justify-end gap-2"><AlertDialogCancel asChild><Button variant="outline">취소</Button></AlertDialogCancel><AlertDialogAction asChild><Button variant="destructive" onClick={() => { if (deleting) { remove(deleting) } }}>삭제</Button></AlertDialogAction></div></AlertDialogContent></AlertDialog>
    </>}
  </ViewTabs>
}
