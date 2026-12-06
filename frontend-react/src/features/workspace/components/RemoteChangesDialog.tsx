import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { RemoteWorkspacePreview } from '@/types/desktopData'

type RemoteChangesDialogProps = {
  handle: string
  onClose: () => void
}

export function RemoteChangesDialog({ handle, onClose }: RemoteChangesDialogProps) {
  const [result, setResult] = useState<RemoteWorkspacePreview>()
  const [failure, setFailure] = useState<string>()
  const [checking, setChecking] = useState(false)

  async function check() {
    setChecking(true)
    setFailure(undefined)
    setResult(undefined)
    try {
      const response = await window.apidocDesktop?.workspace.previewRemote({ requestId: crypto.randomUUID(), payload: { handle } })
      if (response?.ok) { setResult(response.data) }
      else { setFailure(response?.error.message ?? '원격 Git 확인을 사용할 수 없습니다.') }
    } catch {
      setFailure('원격 변경 확인 결과를 받지 못했습니다.')
    } finally { setChecking(false) }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) { onClose() } }}>
      <DialogContent className="workspace-remote-dialog">
        <DialogTitle>원격 변경 확인</DialogTitle>
        <DialogDescription>현재 브랜치의 HTTPS origin과 공유 파일을 비교합니다.</DialogDescription>
        <Button className="workspace-remote-fetch justify-self-start" type="button" disabled={checking}
          onClick={() => { void check() }}>{checking ? '확인 중…' : '원격에서 가져오기'}</Button>
        {checking && <p className="workspace-remote-status text-sm" role="status">원격 변경을 확인하고 있습니다.</p>}
        {failure && <p className="workspace-remote-error text-sm text-error" role="alert">{failure}</p>}
        {result && (result.apis.length || result.workspaceChanged || result.environmentChanged ? (
          <ul className="workspace-remote-list divide-y" aria-label="원격 변경 목록">
            {result.apis.map(api => (
              <li key={api.id} className="workspace-remote-api flex items-center gap-2 py-2 text-sm">
                <span className="min-w-0 flex-1 break-words">{api.name}</span>
                <Badge variant="secondary">{api.status}</Badge>
                {api.conflict && <Badge variant="warning">로컬 파일과 충돌</Badge>}
              </li>
            ))}
            {result.workspaceChanged && <li className="workspace-remote-structure py-2 text-sm">작업 공간 목록 구조 변경</li>}
            {result.environmentChanged && <li className="workspace-remote-environments py-2 text-sm">공유 환경 변경</li>}
          </ul>
        ) : <p className="workspace-remote-status text-sm" role="status">반영할 원격 변경이 없습니다.</p>)}
      </DialogContent>
    </Dialog>
  )
}
