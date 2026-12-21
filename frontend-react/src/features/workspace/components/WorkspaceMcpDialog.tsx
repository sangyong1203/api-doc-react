import { useEffect, useState } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { WorkspaceMcpTestPanel, type McpTestPanelProps } from './WorkspaceMcpTestPanel'
import { WorkspaceMcpPreview } from './WorkspaceMcpPreview'
import type { McpConnection, McpConnectionRequest, McpImportApproval, McpPreview } from '@/types/desktopData'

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

  async function copy(value: string, label: string) {
    setError('')
    setMessage('')
    setManualCopy(null)
    try {
      await navigator.clipboard.writeText(value)
      setMessage(`${label}을(를) 복사했습니다.`)
    } catch {
      setManualCopy({ value, label })
    }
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
      <DialogContent className="workspace-mcp-dialog">
        <DialogTitle>{showPreview && preview ? '등록 미리보기' : 'MCP 설정'}</DialogTitle>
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
          <DialogDescription>같은 PC의 AI에서 작업 공간과 컬렉션을 만들거나 저장된 API를 조회할 수 있습니다.</DialogDescription>
          {connection && (
            <div className="workspace-mcp-config grid gap-3">
              <code className="workspace-mcp-url break-all rounded-md bg-muted p-2 text-sm">{connection.url}</code>
              <Tabs defaultValue="codex" onValueChange={() => { setManualCopy(null); setMessage(''); setError('') }}>
                <TabsList aria-label="MCP 클라이언트">
                  <TabsTrigger value="codex">Codex 설정</TabsTrigger>
                  <TabsTrigger value="antigravity">Antigravity 설정</TabsTrigger>
                </TabsList>
                <TabsContent value="codex" className="workspace-mcp-client-guide space-y-3">
                  <p><strong>STEP 1.</strong> 설정을 복사해 개인 <code>~/.codex/config.toml</code>에 붙여넣으세요. 기존 <code>apidoc</code> 설정이 있으면 해당 블록을 교체하세요.</p>
                  <Button className="workspace-mcp-copy" variant="outline" size="sm" disabled={busy} onClick={() => void copy(
                    `[mcp_servers.apidoc]\nurl = "${connection.url}"\nhttp_headers = { Authorization = "Bearer ${connection.token}" }\n`, 'Codex 설정',
                  )}>Codex 설정 복사</Button>
                  <p><strong>STEP 2.</strong> VS Code에서 macOS는 <kbd>⌘⇧P</kbd>, Windows는 <kbd>Ctrl+Shift+P</kbd>를 누르고 <code>Developer: Reload Window</code>를 실행하세요.</p>
                </TabsContent>
                <TabsContent value="antigravity" className="workspace-mcp-client-guide space-y-3">
                  <p><strong>STEP 1.</strong> 설정을 복사하고 <strong>MCP Servers → Manage MCP Servers → View raw config</strong>를 여세요.</p>
                  <Button className="workspace-mcp-copy" variant="outline" size="sm" disabled={busy} onClick={() => void copy(JSON.stringify({
                    mcpServers: { apidoc: { serverUrl: connection.url, headers: { Authorization: `Bearer ${connection.token}` } } },
                  }, null, 2), 'Antigravity 설정')}>Antigravity 설정 복사</Button>
                  <p><strong>STEP 2.</strong> 개인 <code>mcp_config.json</code>을 편집하세요. 이미 <code>mcpServers</code>가 있으면 그 안의 <code>apidoc</code> 항목을 추가하거나 교체하세요.</p>
                </TabsContent>
              </Tabs>
              {manualCopy && (
                <div className="workspace-mcp-manual-copy grid gap-1">
                  <label htmlFor="mcp-manual-copy" className="text-sm">
                    {manualCopy.label} · 아래 칸을 클릭하고 ⌘C 또는 Ctrl+C로 복사하세요.
                  </label>
                  <textarea id="mcp-manual-copy" className="workspace-mcp-manual-copy-text w-full rounded-md border bg-muted p-2 font-mono text-sm"
                    readOnly rows={manualCopy.value.includes('\n') ? 4 : 2} value={manualCopy.value}
                    onFocus={event => event.currentTarget.select()} onClick={event => event.currentTarget.select()} />
                </div>
              )}
            </div>
          )}
          {connection && handle && <WorkspaceMcpTestPanel {...testPanel} />}
          {!connection && !busy && <p className="workspace-mcp-status text-sm text-muted-foreground">연결이 꺼져 있습니다.</p>}
          <div className="workspace-mcp-actions flex justify-end gap-2">
            {connection && preview && <Button className="workspace-mcp-preview-open" variant="outline" onClick={() => setShowPreview(true)}>미리보기 열기</Button>}
            <Button disabled={busy} onClick={() => void update(connection ? 'stop' : 'start')}>
              {connection ? '연결 끄기' : '연결 켜기'}
            </Button>
          </div>
          {message && <p className="workspace-mcp-message text-sm" role="status">{message}</p>}
          {error && <p className="workspace-mcp-error text-sm text-destructive" role="alert">{error}</p>}
        </>}
      </DialogContent>
    </Dialog>
  )
}
