import { useEffect, useState } from 'react'
import { Copy } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { WorkspaceMcpTestPanel, type McpTestPanelProps } from './WorkspaceMcpTestPanel'
import { WorkspaceMcpPreview } from './WorkspaceMcpPreview'
import { formatMcpConfig } from '@/types/desktopData'
import type { McpClient, McpConnection, McpConnectionRequest, McpImportApproval, McpPreview } from '@/types/desktopData'

const clientTabClassName = 'workspace-mcp-client-tab h-10! flex-none rounded-none px-3 text-muted-foreground hover:text-foreground data-active:font-semibold data-active:text-foreground! after:h-0.5! after:bottom-0! after:bg-foreground'

type McpDialogProps = { handle: string | null; testPanel: McpTestPanelProps; onDecision: (previewId: string, approve: boolean) => Promise<McpImportApproval> }

export function WorkspaceMcpDialog({ handle, onDecision, testPanel }: McpDialogProps) {
  const [open, setOpen] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  const [preview, setPreview] = useState<McpPreview | null>(null)
  const [connection, setConnection] = useState<McpConnection | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [manualCopy, setManualCopy] = useState<{ value: string; label: string } | null>(null)

  useEffect(() => {
    const workspace = window.apidocDesktop?.workspace
    if (!open || !connection || !workspace || !handle) { return }
    const workspaceHandle = handle
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const result = await workspace?.mcpPreview({ requestId: crypto.randomUUID(), payload: { handle: workspaceHandle } })
      if (cancelled) { return }
      if (result?.ok) { setPreview(result.data) }
      timer = setTimeout(() => void refresh(), 1000)
    }
    void refresh()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, connection, handle])

  async function update(action: McpConnectionRequest['action']) {
    const workspace = window.apidocDesktop?.workspace
    if (!workspace || busy) { return }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await workspace.mcpConnection({ requestId: crypto.randomUUID(), payload: { handle, action } })
      if (result.ok) {
        setConnection(result.data)
        if (!result.data || action === 'start') {
          setPreview(null)
          setManualCopy(null)
        }
      } else { setError(result.error.message) }
    } finally {
      setBusy(false)
    }
  }

  async function decide(approve: boolean) {
    if (!preview || busy) { return }
    setBusy(true)
    setError('')
    try {
      const approval = await onDecision(preview.previewId, approve)
      setPreview(current => current?.previewId === preview.previewId ? { ...current, approval } : current)
    } catch (error) {
      setError(error instanceof Error ? error.message : '등록 요청을 처리할 수 없습니다.')
    } finally {
      setBusy(false)
    }
  }

  async function copy(client: McpClient, value: string, label: string) {
    setError('')
    setMessage('')
    setManualCopy(null)
    try {
      const desktop = window.apidocDesktop?.workspace
      const result = await desktop?.mcpCopyConfig({ requestId: crypto.randomUUID(), payload: { handle, client } })
      if (!result?.ok) { throw new Error('클립보드에 복사할 수 없습니다.') }
      setMessage(`${label}을(를) 복사했습니다.`)
    } catch {
      setManualCopy({ value, label })
    }
  }

  function renderConfig(client: McpClient, label: string, activeConnection: McpConnection) {
    const value = formatMcpConfig(client, activeConnection)
    const example = value.replace(activeConnection.token, '<인증 토큰>')
    return (
      <div className="workspace-mcp-copy-block min-w-0 overflow-hidden rounded-lg border bg-muted/40">
        <div className="workspace-mcp-copy-toolbar flex items-center justify-end gap-2 border-b px-3 py-2">
          {manualCopy?.label === label && (
            <p className="workspace-mcp-copy-error mr-auto text-sm text-destructive" role="alert">
              자동 복사에 실패했습니다. 표시된 코드를 선택해 복사하세요.
            </p>
          )}
          {message && <p className="workspace-mcp-message mr-auto text-sm text-muted-foreground" role="status">{message}</p>}
          <Button className="workspace-mcp-copy" variant="ghost" size="sm" disabled={busy}
            aria-label={`${label} 복사`} onClick={() => void copy(client, value, label)}>
            <Copy aria-hidden="true" />
            복사
          </Button>
        </div>
        {manualCopy?.label === label ? (
          <textarea className="workspace-mcp-manual-copy-text block w-full resize-none overflow-auto bg-transparent px-4 py-3 font-mono text-xs leading-6"
            aria-label={`${label} 수동 복사`} readOnly wrap="off" rows={Math.min(9, value.trimEnd().split('\n').length)} value={manualCopy.value}
            onFocus={event => event.currentTarget.select()} onClick={event => event.currentTarget.select()} />
        ) : (
          <pre className="workspace-mcp-config-code max-h-56 overflow-auto px-4 py-3 text-xs leading-6"><code>{example.trimEnd()}</code></pre>
        )}
      </div>
    )
  }

  return (
    <Dialog open={open} onOpenChange={next => {
      if (busy) { return }
      setOpen(next)
      setShowPreview(false)
      setManualCopy(null)
      if (next) { void update('status') }
    }}>
      <DialogPrimitive.Trigger asChild>
        <Button className="workspace-mcp-trigger" variant="outline" size="sm">MCP</Button>
      </DialogPrimitive.Trigger>
      <DialogContent className={showPreview ? "workspace-mcp-dialog" : "workspace-mcp-dialog flex h-[min(46rem,90dvh)] max-w-2xl flex-col gap-5 overflow-hidden"}>
        <DialogTitle className="shrink-0">{showPreview && preview ? '등록 미리보기' : 'MCP 설정'}</DialogTitle>
        {showPreview && preview ? (
          <>
            <DialogDescription>소스에서 추출한 명세를 현재 작업 공간에 저장된 API와 비교합니다.</DialogDescription>
            <WorkspaceMcpPreview key={preview.previewId} preview={preview} busy={busy} onDecision={decide} onBack={() => {
              setError('')
              setShowPreview(false)
            }} />
            {error && <p className="workspace-mcp-error text-sm text-destructive" role="alert">{error}</p>}
          </>
        ) : <>
          <div className="workspace-mcp-dialog-body min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain pr-2">
            <DialogDescription>MCP를 연결하면 AI가 프로젝트 소스 코드를 분석해 API 명세를 작성하고, 검토 후 APIDoc에 등록할 수 있습니다.</DialogDescription>
            {connection && (
              <div className="workspace-mcp-config grid min-w-0 gap-4">
                <p className="workspace-mcp-port text-sm text-muted-foreground">사용 중인 포트: <code className='text-foreground'>{new URL(connection.url).port}</code></p>
                <Tabs className="min-w-0 gap-4" defaultValue="codex" onValueChange={() => { setManualCopy(null); setMessage(''); setError('') }}>
                  <TabsList variant="line" className="workspace-mcp-client-tabs h-auto! w-fit max-w-full flex-wrap justify-start gap-2 border-b p-0" aria-label="MCP 클라이언트">
                    <TabsTrigger className={clientTabClassName} value="codex">Codex(VS Code) 설정</TabsTrigger>
                    <TabsTrigger className={clientTabClassName} value="antigravity">Antigravity IDE 설정</TabsTrigger>
                  </TabsList>
                  <TabsContent value="codex" className="workspace-mcp-client-guide min-w-0 space-y-5">
                    <div className="workspace-mcp-step space-y-1">
                      <h3 className="text-sm font-semibold">STEP 1.</h3>
                      <p className="text-sm leading-relaxed text-muted-foreground">VS Code의 Codex에 연결하려면 아래 설정 코드를 복사해 <code className="whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-foreground">~/.codex/config.toml</code> 파일에 붙여넣으세요. 기존 <code>apidoc</code> 설정이 있으면 해당 블록을 교체하세요.</p>
                    </div>
                    {renderConfig('codex', 'Codex 설정', connection)}
                    <div className="workspace-mcp-step space-y-1">
                      <h3 className="text-sm font-semibold">STEP 2.</h3>
                      <p className="text-sm leading-relaxed text-muted-foreground">
                        <span className="whitespace-nowrap">macOS는 <kbd className="text-foreground">⌘⇧P</kbd></span>,
                        {' '}<span className="whitespace-nowrap">Windows는 <kbd className="text-foreground">Ctrl+Shift+P</kbd></span>를 눌러 VS Code 명령 팔레트를 여세요.
                      </p>
                      <p className="text-sm leading-relaxed text-muted-foreground">
                        <code className="whitespace-nowrap text-foreground">Developer: Reload Window</code>를 입력해 실행하세요.
                      </p>
                    </div>
                  </TabsContent>
                  <TabsContent value="antigravity" className="workspace-mcp-client-guide min-w-0 space-y-5">
                    <div className="workspace-mcp-step space-y-1">
                      <h3 className="text-sm font-semibold">STEP 1.</h3>
                      <p className="text-sm leading-relaxed text-muted-foreground">아래 코드 블록에 <strong className="whitespace-nowrap text-foreground">복사</strong> 버튼을 눌러 설정 코드를 복사하세요.</p>
                    </div>
                    {renderConfig('antigravity', 'Antigravity 설정', connection)}
                    <div className="workspace-mcp-step space-y-1">
                      <h3 className="text-sm font-semibold">STEP 2.</h3>
                      <p className="text-sm leading-relaxed text-muted-foreground">Antigravity IDE에서 <strong className="whitespace-nowrap text-foreground">MCP Servers → Manage MCP Servers → View raw config</strong>를 여세요.</p>
                    </div>
                    <div className="workspace-mcp-step space-y-1">
                      <h3 className="text-sm font-semibold">STEP 3.</h3>
                      <p className="text-sm leading-relaxed text-muted-foreground"><code className="whitespace-nowrap text-foreground">mcp_config.json</code>에 설정 코드를 붙여넣으세요. 기존 <code>apidoc</code> 설정이 있으면 해당 항목만 교체하세요.</p>
                    </div>
                  </TabsContent>
                </Tabs>
              </div>
            )}
            {connection && handle && <WorkspaceMcpTestPanel {...testPanel} />}
            {!connection && !busy && <p className="workspace-mcp-status text-sm text-muted-foreground">연결이 꺼져 있습니다.</p>}
            {error && <p className="workspace-mcp-error text-sm text-destructive" role="alert">{error}</p>}
          </div>
          <div className="workspace-mcp-actions flex shrink-0 justify-end gap-2">
            {connection && preview && <Button className="workspace-mcp-preview-open" variant="outline" onClick={() => setShowPreview(true)}>미리보기 열기</Button>}
            <Button disabled={busy} onClick={() => void update(connection ? 'stop' : 'start')}>
              {connection ? '연결 끄기' : '연결 켜기'}
            </Button>
          </div>

        </>}
      </DialogContent>
    </Dialog>
  )
}
