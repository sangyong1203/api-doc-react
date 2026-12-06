import { useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { GitAuthStatus } from '@/types/desktopData'

type GitAuthDialogProps = {
  handle: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function GitAuthDialog({ handle, open, onOpenChange }: GitAuthDialogProps) {
  const [status, setStatus] = useState<GitAuthStatus>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const trigger = useRef<HTMLButtonElement>(null)

  async function changeOpen(next: boolean) {
    if (busy) { return }
    onOpenChange(next)
    if (!next) { return }
    setStatus(undefined)
    setError(undefined)
    const workspace = window.apidocDesktop?.workspace
    if (!workspace) { return }
    setBusy(true)
    try {
      const result = await workspace.gitAuthStatus({ requestId: crypto.randomUUID(), payload: { handle } })
      if (result.ok) { setStatus(result.data) } else { setError(result.error.message) }
    } finally { setBusy(false) }
  }

  async function update(credentials: { username: string; token: string } | null) {
    const workspace = window.apidocDesktop?.workspace
    if (!status || !workspace || busy) { return }
    setBusy(true)
    setError(undefined)
    try {
      const result = await workspace.updateGitAuth({ requestId: crypto.randomUUID(), payload: { handle, origin: status.origin, credentials } })
      if (result.ok) { setStatus(result.data) } else { setError(result.error.message) }
    } finally { setBusy(false) }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    event.currentTarget.reset()
    void update({ username: String(form.get('username')).trim(), token: String(form.get('token')) })
  }

  return (
    <Dialog open={open} onOpenChange={next => { void changeOpen(next) }}>
      <Button ref={trigger} className="workspace-git-auth-trigger" variant="outline" size="sm"
        onClick={() => { void changeOpen(true) }}>Git 인증 설정</Button>
      <DialogContent className="workspace-git-auth-dialog" onCloseAutoFocus={event => {
        event.preventDefault()
        trigger.current?.focus()
      }}>
        <DialogTitle>Git 인증 설정</DialogTitle>
        <DialogDescription>HTTPS 원격 저장소의 사용자 이름과 액세스 토큰을 이 기기에 암호화해 저장합니다.</DialogDescription>
        {status && (
          <form className="workspace-git-auth-form space-y-4" onSubmit={save}>
            <div className="workspace-git-auth-origin space-y-1 text-sm">
              <p className="break-all">{status.origin}</p>
              <p className="text-muted-foreground" role="status">{status.saved ? '인증 정보 저장됨' : '저장된 인증 정보 없음'}</p>
            </div>
            <div className="workspace-git-auth-username space-y-2">
              <label className="text-sm font-medium" htmlFor="git-auth-username">Git 사용자 이름</label>
              <Input id="git-auth-username" name="username" required maxLength={256} autoComplete="off" disabled={busy} />
            </div>
            <div className="workspace-git-auth-token space-y-2">
              <label className="text-sm font-medium" htmlFor="git-auth-token">액세스 토큰</label>
              <Input id="git-auth-token" name="token" type="password" required maxLength={4096} autoComplete="off" disabled={busy} />
            </div>
            <div className="workspace-git-auth-actions flex flex-wrap justify-end gap-2">
              {status.saved && <Button type="button" variant="outline" disabled={busy} onClick={() => { void update(null) }}>저장된 인증 정보 삭제</Button>}
              <Button type="submit" disabled={busy}>{status.saved ? '인증 정보 교체' : '인증 정보 저장'}</Button>
            </div>
          </form>
        )}
        {busy && <p className="workspace-git-auth-pending text-sm" role="status">Git 인증 정보를 처리하고 있습니다.</p>}
        {error && <p className="workspace-git-auth-error text-sm text-error" role="alert">{error}</p>}
      </DialogContent>
    </Dialog>
  )
}
