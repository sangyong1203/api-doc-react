import { useMemo, useState } from 'react'
import { ArrowDownToLine, CircleAlert, LoaderCircle } from 'lucide-react'
import { HTTP_RESPONSE_LIMIT_MIB } from '@/types/desktopData'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Separator } from '@/components/ui/separator'
import { Table, TableBody, TableCell, TableHead, TableRow } from '@/components/ui/table'
import { TabsContent } from '@/components/ui/tabs'
import { ViewTabs } from '@/components/ViewTabs'
import type { ExecutionState, RequestSnapshot, ResponseData } from '@/features/workspace/types'

type ResponseViewerProps = {
  execution: ExecutionState
  requestSnapshot: RequestSnapshot | null
  live?: boolean
  workspaceHandle?: string
}

function formatFields(fields: RequestSnapshot['headers']): string {
  return fields.map(({ name, value }) => `${name}: ${value}`).join('\n') || '(없음)'
}

function responseHeaderFields(headers: string): RequestSnapshot['headers'] {
  // 각 줄에서 첫 콜론만 구분자로 사용해 중복 헤더와 값 안의 콜론을 보존합니다.
  return headers.split(/\r?\n/).filter(Boolean).map((line) => {
    const separator = line.indexOf(':')
    if (separator === -1) {
      return { name: line, value: '' }
    }
    return { name: line.slice(0, separator), value: line.slice(separator + 1).replace(/^ /, '') }
  })
}

function ExchangeHeadersTable({ response, requestSnapshot, live }: {
  response: ResponseData | null
  requestSnapshot: RequestSnapshot | null
  live?: boolean
}) {
  const groups = [
    {
      label: '응답 요약',
      rows: [
        { name: '상태 코드', value: response ? `${response.status} ${response.statusText}`.trimEnd() : '—' },
        { name: '본문 크기', value: response ? `${response.sizeBytes.toLocaleString('ko-KR')} B` : '—' },
        { name: '경과 시간', value: response ? `${response.durationMs} ms` : '—' },
      ],
    },
    {
      label: 'Request Headers',
      rows: requestSnapshot ? [{ name: 'Request URL', value: requestSnapshot.requestUrl }, ...requestSnapshot.headers] : [],
      empty: '아직 실행한 요청이 없습니다.',
    },
    {
      label: 'Response Headers',
      rows: response ? responseHeaderFields(response.headers) : [],
      empty: '응답 헤더가 없습니다.',
    },
  ]

  return (
    <div className="exchange-headers space-y-2">
      <Table aria-label="요청 및 응답 헤더 상세" className="exchange-headers-table table-fixed border-collapse text-xs [&_td]:border [&_td]:border-border [&_th]:border [&_th]:border-border">
        <colgroup>
          <col className="w-2/5" />
          <col />
        </colgroup>
        {groups.map(({ label, rows, empty }) => (
          <TableBody key={label}>
            <TableRow className="exchange-headers-group bg-muted/30">
              <TableHead scope="rowgroup" colSpan={2} className="h-auto py-2 font-semibold">{label}</TableHead>
            </TableRow>
            {rows.map(({ name, value }, index) => (
              <TableRow key={`${name}-${index}`}>
                <TableHead scope="row" className="h-auto py-2 align-top whitespace-normal wrap-anywhere">{name}</TableHead>
                <TableCell className="exchange-header-value align-top whitespace-pre-wrap wrap-anywhere">{value}</TableCell>
              </TableRow>
            ))}
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={2} className="whitespace-normal text-muted-foreground">{empty}</TableCell>
              </TableRow>
            )}
          </TableBody>
        ))}
      </Table>
      {live && requestSnapshot && (
        <p className="request-snapshot-notice">연결용 요청 헤더는 생략하고 비밀값은 가립니다.</p>
      )}
    </div>
  )
}

function hasBodyPayload(body: string): boolean {
  if (!body.trim()) { return false }
  try {
    const value: unknown = JSON.parse(body)
    if (value !== null && typeof value === 'object') { return Object.keys(value).length > 0 }
  } catch { /* JSON이 아닌 본문도 내용이 있으면 표시합니다. */ }
  return true
}

/** 들여쓰기만 바꿔 큰 정수, 중복 키, 문자열 이스케이프를 서버 원문 그대로 유지합니다. */
function formatJsonBody(body: string): string {
  if (body.length > 256 * 1024) { return body }
  let depth = 0
  let maxDepth = 0
  const formatted = body.replace(/"(?:[^"\\]|\\[\s\S])*"|[[{]\s*[\]}]|[[\]{},:]|\s+/g, token => {
    if (token.startsWith('"')) { return token }
    if (token.length > 1 && token.trim()) { return token[0] + token[token.length - 1] }
    if (token === '{' || token === '[') {
      depth += 1
      maxDepth = Math.max(depth, maxDepth)
      return token + '\n' + '  '.repeat(Math.min(depth, 32))
    }
    if (token === '}' || token === ']') {
      depth -= 1
      return '\n' + '  '.repeat(Math.min(depth, 32)) + token
    }
    if (token === ',') { return ',\n' + '  '.repeat(Math.min(depth, 32)) }
    if (token === ':') { return ': ' }
    return ''
  })
  return maxDepth > 32 ? body : formatted
}

function SaveResponseButton({ handle, downloadId }: { handle: string; downloadId: string }) {
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null)

  async function save() {
    setSaving(true)
    setFeedback(null)
    try {
      const result = await window.apidocDesktop?.http.saveResponse({ requestId: crypto.randomUUID(), payload: { handle, downloadId } })
      if (!result?.ok) {
        setFeedback({ text: result?.error.message ?? '응답 파일 저장 기능에 연결할 수 없습니다.', error: true })
      } else {
        setFeedback({ text: result.data === 'saved' ? '응답 파일을 저장했습니다.' : '저장을 취소했습니다.' })
      }
    } catch {
      setFeedback({ text: '응답 파일 저장 결과를 확인할 수 없습니다.', error: true })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="response-save-actions flex flex-wrap items-center gap-x-2 gap-y-1">
      <Button className="response-save-button" size="sm" variant="outline" disabled={saving} onClick={() => void save()}>
        <ArrowDownToLine aria-hidden="true" />{saving ? '저장 중' : '파일 저장'}
      </Button>
      {feedback && <span className="response-save-feedback basis-full break-words text-xs" role={feedback.error ? 'alert' : 'status'}>{feedback.text}</span>}
    </div>
  )
}

function ResponseBody({ response, workspaceHandle }: { response: ResponseData; workspaceHandle?: string }) {
  const displayedBody = useMemo(() => response.bodyKind === 'json' ? formatJsonBody(response.body) : response.body,
    [response.body, response.bodyKind])
  return (
    <section className="response-body min-w-0" aria-label="응답 본문">
      {response.downloadId && workspaceHandle && (
        <div className="response-body-toolbar flex justify-end">
          <SaveResponseButton key={response.downloadId} handle={workspaceHandle} downloadId={response.downloadId} />
        </div>
      )}
      {response.bodyKind === 'binary'
        ? <p className="response-binary-notice request-snapshot-notice">바이너리, 압축 또는 UTF-8로 읽을 수 없는 본문은 미리보기를 제공하지 않습니다.</p>
        : <pre className="response-code"><code>{displayedBody || '(본문 없음)'}</code></pre>}
    </section>
  )
}

export function ResponseViewer({ execution, requestSnapshot, live, workspaceHandle }: ResponseViewerProps) {
  return (
    <section className="response-viewer" aria-label="요청 및 응답 결과">
      <Card className="response-board" size="sm">
        <CardContent className="response-board-content">
          <ViewTabs className="response-view-tabs" defaultValue="response" label="요청 및 응답 데이터" items={[
            { value: 'headers', label: 'Headers' }, { value: 'payload', label: 'Payload' }, { value: 'response', label: 'Response' },
          ]}>
            <Separator className="response-section-divider" />
            <TabsContent className="response-view-content" value="headers">
              <ExchangeHeadersTable response={execution.status === 'complete' ? execution.response : null}
                requestSnapshot={requestSnapshot} live={live} />
            </TabsContent>
            <TabsContent className="response-view-content" value="payload">
              {requestSnapshot ? (
                <div className="exchange-data-sections">
                  {requestSnapshot.pathParams.length > 0 && <section className="exchange-data-section rounded-none border border-border p-3" aria-label="실행 당시 Path params">
                    <h3 className="exchange-data-title border-b border-border pb-2 text-xs font-medium text-muted-foreground">Path params</h3>
                    <pre className="response-code"><code>{formatFields(requestSnapshot.pathParams)}</code></pre>
                  </section>}
                  {requestSnapshot.queryParams.length > 0 && <section className="exchange-data-section rounded-none border border-border p-3" aria-label="실행 당시 Query">
                    <h3 className="exchange-data-title border-b border-border pb-2 text-xs font-medium text-muted-foreground">Query</h3>
                    <div className="query-params-section pt-2">
                      <h4 className="query-params-title text-xs font-medium text-muted-foreground">Query Params</h4>
                      <pre className="response-code whitespace-pre-wrap break-words"><code>{formatFields(requestSnapshot.queryParams)}</code></pre>
                    </div>
                    {requestSnapshot.queryString && (
                      <div className="query-string-section border-t border-border pt-2">
                        <h4 className="query-string-title text-xs font-medium text-muted-foreground">Query String</h4>
                        <pre className="response-code whitespace-pre-wrap break-all"><code>{`?${requestSnapshot.queryString}`}</code></pre>
                      </div>
                    )}
                  </section>}
                  {hasBodyPayload(requestSnapshot.body) && <section className="exchange-data-section rounded-none border border-border p-3" aria-label="실행 당시 Request Body">
                    <h3 className="exchange-data-title border-b border-border pb-2 text-xs font-medium text-muted-foreground">Request Body{requestSnapshot.bodyFormat === 'multipart' ? ' · Multipart Form' : ''}</h3>
                    <pre className="response-code"><code>{requestSnapshot.body}</code></pre>
                  </section>}
                  <p className="request-snapshot-notice">{live
                    ? `${requestSnapshot.sentBodyBytes === undefined ? '' : `전송한 본문 ${requestSnapshot.sentBodyBytes} B. `}비밀값은 가리고 첨부 파일은 메타데이터만 표시합니다.`
                    : '샘플 실행을 준비한 값입니다.'}</p>
                </div>
              ) : (
                <Empty className="request-snapshot-empty p-3">
                  <EmptyHeader>
                    <EmptyTitle>아직 실행한 요청이 없습니다</EmptyTitle>
                    <EmptyDescription>실행 후 당시의 Path·Query·Body를 확인할 수 있습니다.</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
            </TabsContent>
            <TabsContent className="response-view-content" value="response" aria-busy={execution.status === 'running'}>
              {execution.status === 'complete' ? (
                <ResponseBody response={execution.response} workspaceHandle={workspaceHandle} />
              ) : execution.status === 'error' ? (
                <Alert className="response-error" variant="error">
                  <CircleAlert aria-hidden="true" />
                  <AlertTitle>통신 오류</AlertTitle>
                  <AlertDescription>{execution.message}</AlertDescription>
                </Alert>
              ) : (
                <Empty className="response-placeholder p-3">
                  <EmptyHeader>
                    {execution.status === 'running' && (
                      <EmptyMedia variant="icon">
                        <LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" />
                      </EmptyMedia>
                    )}
                    <EmptyTitle>
                      {execution.status === 'running' ? '응답 준비 중'
                        : execution.status === 'cancelled' ? '실행이 취소되었습니다'
                        : '응답 데이터가 없습니다'}
                    </EmptyTitle>
                    <EmptyDescription>
                      {execution.status === 'running' ? (live ? '서버 응답을 기다리고 있습니다.' : '취소 버튼으로 샘플 실행을 중단할 수 있습니다.')
                        : live ? '실행을 눌러 서버의 응답을 확인하세요.' : '샘플 실행을 누르면 예시 응답을 표시합니다.'}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
              {live && execution.status === 'complete' && <p className="response-measurement-notice mt-3 border-t pt-2 text-xs text-muted-foreground">
                경과 시간은 요청 시작부터 본문 수신 완료까지입니다. 크기는 헤더를 제외한 수신 본문 바이트입니다. 본문 수신 한도는 {HTTP_RESPONSE_LIMIT_MIB} MiB입니다.
              </p>}
            </TabsContent>
          </ViewTabs>
          <div className="sr-only" role="status">
            {execution.status === 'complete' ? `실행 완료: ${execution.response.status}`
              : execution.status === 'running' ? '실행 중'
              : execution.status === 'cancelled' ? '실행 취소됨'
              : execution.status === 'error' ? execution.message : ''}
          </div>
        </CardContent>
      </Card>
    </section>
  )
}
