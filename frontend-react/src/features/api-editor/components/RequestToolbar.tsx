import { CircleHelp, FileText, History, Play, Save, Square } from 'lucide-react'
import { Popover } from 'radix-ui'
import { Badge } from '@/components/ui/badge'
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { HttpMethodBadge } from '@/components/HttpMethodBadge'
import type { HttpMethod, SampleRequest } from '@/features/workspace/types'

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']

function RequestActionHelp({ label, text }: { label: string; text: string }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button className="request-action-help" type="button" variant="ghost" size="icon-xs" aria-label={label}>
          <CircleHelp aria-hidden="true" />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="request-action-help-content z-50 w-64 max-w-[calc(100vw-2rem)] rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md"
          aria-label={label} align="end" sideOffset={6}>{text}</Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

type RequestToolbarProps = {
  fileWorkspace?: boolean
  saving?: boolean
  savePending?: boolean
  saveBlocked?: boolean
  request: SampleRequest
  collectionName: string
  folderName?: string
  dirty: boolean
  running: boolean
  runBlocked?: boolean
  onChange: (request: SampleRequest) => void
  onSave: () => void
  onDocument: () => void
  onHistory: () => void
  onRun: () => void
  onCancel: () => void
}

export function RequestToolbar({ request, collectionName, folderName, dirty, running, runBlocked, onChange, onSave, onDocument, onHistory, onRun, onCancel, fileWorkspace = false, saving = false, savePending = false, saveBlocked = false }: RequestToolbarProps) {
  return (
    <section className="request-toolbar" aria-label="요청 정보 및 실행">
      <div className="request-heading">
        <div className="request-identity">
          <Breadcrumb className="request-breadcrumb" aria-label="API 위치">
            <BreadcrumbList>
              <BreadcrumbItem>{collectionName}</BreadcrumbItem>
              {folderName && <><BreadcrumbSeparator /><BreadcrumbItem>{folderName}</BreadcrumbItem></>}
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <h1 className="request-title">
                  <BreadcrumbPage className="text-base font-semibold">{request.name}</BreadcrumbPage>
                </h1>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        </div>
        <div className="request-save-controls">
          {dirty && <Badge variant="warning">미저장</Badge>}
          <Button className="request-save text-xs" variant="outline" size="sm" disabled={saving || saveBlocked || (!dirty && !savePending)} onClick={onSave}>
            <Save aria-hidden="true" />{saving ? '저장 중…' : savePending ? '저장 상태 확인' : '저장'}
          </Button>
          {fileWorkspace && <RequestActionHelp label="저장 도움말" text="API 명세, 입력 세트 관리 변경, 선택한 세트의 공유 값을 작업 폴더의 파일에 저장합니다." />}
          <Button className="request-document text-xs" variant="outline" size="sm" onClick={onDocument}>
            <FileText aria-hidden="true" />문서
          </Button>
          <Button className="request-history text-xs" variant="outline" size="sm" disabled={saving || savePending || saveBlocked} onClick={onHistory}>
            <History aria-hidden="true" />이력
          </Button>
        </div>
      </div>
      <div className="request-url-bar">
        <div className="request-url-input-group flex h-8 min-w-0 flex-1 items-center overflow-hidden rounded-lg border border-input transition-colors focus-within:border-ring/60 focus-within:ring-2 focus-within:ring-ring/20 dark:bg-input/30">
          <Select value={request.method} onValueChange={(method) => onChange({ ...request, method: method as HttpMethod })}>
            <SelectTrigger className="method-select h-full rounded-none border-0 border-r focus-visible:ring-0 dark:bg-transparent" aria-label="HTTP 메서드">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {METHODS.map((method) => (
                <SelectItem key={method} value={method}><HttpMethodBadge method={method} /></SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            className="url-input h-full rounded-none border-0 focus-visible:ring-0 dark:bg-transparent"
            aria-label="요청 URL"
            placeholder="{{baseUrl}}/robots"
            value={request.url}
            onChange={(event) => onChange({ ...request, url: event.target.value })}
          />
        </div>
        <div className="request-run-controls">
          {running ? (
            <Button className="request-send text-xs" variant="outline" onClick={onCancel}>
              <Square aria-hidden="true" />취소
            </Button>
          ) : (
            <Button className="request-send text-xs" onClick={onRun} disabled={!request.url.trim() || runBlocked}>
              <Play aria-hidden="true" />{fileWorkspace ? '실행' : '샘플 실행'}
            </Button>
          )}
          {fileWorkspace && <RequestActionHelp label="실행 도움말" text="저장 여부와 관계없이 현재 편집값으로 실제 HTTP 요청을 보냅니다." />}
        </div>
      </div>
    </section>
  )
}
