import { useEffect, useState } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { WorkspaceMcpTestPanel, type McpTestPanelProps } from './WorkspaceMcpTestPanel'
import { WorkspaceMcpPreview } from './WorkspaceMcpPreview'
import type { McpConnection, McpConnectionRequest, McpImportApproval, McpPreview } from '@/types/desktopData'

type McpDialogProps = { handle: string; testPanel: McpTestPanelProps; onDecision: (previewId: string, approve: boolean) => Promise<McpImportApproval> }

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
    if (!open || !connection || !workspace) { return }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const result = await workspace?.mcpPreview({ requestId: crypto.randomUUID(), payload: { handle } })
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
        <Button className="workspace-mcp-trigger" variant="outline" size="sm">MCP 연결</Button>
      </DialogPrimitive.Trigger>
      <DialogContent className="workspace-mcp-dialog">
        <DialogTitle>{showPreview && preview ? '등록 미리보기' : 'MCP 연결'}</DialogTitle>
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
          <DialogDescription>같은 PC의 에이전트에서 저장된 API를 조회하거나 등록 미리보기를 보낼 수 있습니다.</DialogDescription>
          {connection && (
            <div className="workspace-mcp-config grid gap-3">
              <code className="workspace-mcp-url break-all rounded-md bg-muted p-2 text-sm">{connection.url}</code>
              <p className="workspace-mcp-instructions text-sm text-muted-foreground">Codex를 실행하는 환경에 APIDOC_MCP_TOKEN을 설정하세요. Antigravity 설정에는 연결 토큰이 포함되므로 개인 설정에 붙여 넣으세요.</p>
              <div className="workspace-mcp-copy-actions flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void copy(
                  `[mcp_servers.apidoc]\nurl = "${connection.url}"\nbearer_token_env_var = "APIDOC_MCP_TOKEN"\n`, 'Codex 설정',
                )}>Codex 설정 복사</Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void copy(JSON.stringify({
                  mcpServers: { apidoc: { serverUrl: connection.url, headers: { Authorization: `Bearer ${connection.token}` } } },
                }, null, 2), 'Antigravity 설정')}>Antigravity 설정 복사</Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void copy(connection.token, '연결 토큰')}>토큰 복사</Button>
              </div>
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
          {connection && <WorkspaceMcpTestPanel {...testPanel} />}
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
