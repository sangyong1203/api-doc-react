import { useState } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { McpConnection, McpConnectionRequest } from '@/types/desktopData'

export function WorkspaceMcpDialog({ handle }: { handle: string }) {
  const [connection, setConnection] = useState<McpConnection | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function update(action: McpConnectionRequest['action']) {
    const workspace = window.apidocDesktop?.workspace
    if (!workspace || busy) { return }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await workspace.mcpConnection({ requestId: crypto.randomUUID(), payload: { handle, action } })
      if (result.ok) { setConnection(result.data) } else { setError(result.error.message) }
    } finally {
      setBusy(false)
    }
  }

  async function copy(value: string, label: string) {
    setError('')
    setMessage('')
    try {
      await navigator.clipboard.writeText(value)
      setMessage(`${label}을(를) 복사했습니다.`)
    } catch {
      setError('클립보드에 복사할 수 없습니다.')
    }
  }

  return (
    <Dialog onOpenChange={open => { if (open) { void update('status') } }}>
      <DialogPrimitive.Trigger asChild>
        <Button className="workspace-mcp-trigger" variant="outline" size="sm">MCP 연결</Button>
      </DialogPrimitive.Trigger>
      <DialogContent className="workspace-mcp-dialog">
        <DialogTitle>MCP 연결</DialogTitle>
        <DialogDescription>이 작업 공간에 저장된 API 목록을 같은 PC의 Codex 또는 Antigravity에서 조회합니다.</DialogDescription>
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
          </div>
        )}
        {!connection && !busy && <p className="workspace-mcp-status text-sm text-muted-foreground">연결이 꺼져 있습니다.</p>}
        <div className="workspace-mcp-actions flex justify-end">
          <Button disabled={busy} onClick={() => void update(connection ? 'stop' : 'start')}>
            {connection ? '연결 끄기' : '연결 켜기'}
          </Button>
        </div>
        {message && <p className="workspace-mcp-message text-sm" role="status">{message}</p>}
        {error && <p className="workspace-mcp-error text-sm text-destructive" role="alert">{error}</p>}
      </DialogContent>
    </Dialog>
  )
}
