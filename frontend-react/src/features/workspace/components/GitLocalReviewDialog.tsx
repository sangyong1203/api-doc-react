import { useState, type RefObject } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { GitLocalDiff, GitLocalReview } from '@/types/desktopData'

type GitLocalReviewDialogProps = {
  handle: string
  trigger: RefObject<HTMLButtonElement | null>
  onClose: () => void
}

export function GitLocalReviewDialog({ handle, trigger, onClose }: GitLocalReviewDialogProps) {
  const [review, setReview] = useState<GitLocalReview>()
  const [detail, setDetail] = useState<{ path: string; diff: GitLocalDiff }>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  async function check() {
    const workspace = window.apidocDesktop?.workspace
    if (!workspace || busy) { return }
    setBusy(true)
    setError(undefined)
    setReview(undefined)
    setDetail(undefined)
    try {
      const result = await workspace.reviewGitChanges({ requestId: crypto.randomUUID(), payload: { handle } })
      if (result.ok) { setReview(result.data) } else { setError(result.error.message) }
    } catch { setError('로컬 변경을 확인하지 못했습니다.') }
    finally { setBusy(false) }
  }

  async function openDiff(path: string) {
    const workspace = window.apidocDesktop?.workspace
    if (!workspace || !review || busy) { return }
    setBusy(true)
    setError(undefined)
    setDetail(undefined)
    try {
      const result = await workspace.readGitDiff({
        requestId: crypto.randomUUID(), payload: { handle, path, head: review.head, revision: review.revision },
      })
      if (result.ok) { setDetail({ path, diff: result.data }) }
      else { setError(result.error.code === 'FILE_CONFLICT' ? '파일이나 커밋 기준이 바뀌었습니다. 변경 목록을 다시 확인해 주세요.' : result.error.message) }
    } catch { setError('파일의 차이를 확인하지 못했습니다.') }
    finally { setBusy(false) }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) { onClose() } }}>
      <DialogContent className="workspace-git-local-dialog"
        onCloseAutoFocus={(event) => {
          if (trigger.current) {
            event.preventDefault()
            trigger.current.focus()
          }
        }}>
        <DialogTitle>로컬 변경 검토</DialogTitle>
        <DialogDescription>마지막 커밋과 현재 디스크에 저장된 공유 파일을 비교합니다.</DialogDescription>
        <Button className="workspace-git-local-review justify-self-start" disabled={busy} onClick={() => { void check() }}>변경 목록 확인</Button>
        {busy && <p className="workspace-git-local-status text-sm" role="status">확인 중…</p>}
        {error && <p className="workspace-git-local-error text-sm text-error" role="alert">{error}</p>}
        {review && (review.files.length > 0 ? (
          <ul className="workspace-git-local-list max-h-48 divide-y overflow-auto" aria-label="로컬 파일 변경 목록">
            {review.files.map(file => (
              <li key={file.path} className="workspace-git-local-file flex items-center gap-2 py-2 text-sm">
                <span className="min-w-0 flex-1 break-all">{file.path}</span>
                <Badge variant="secondary">{file.status}</Badge>
                <Button className="workspace-git-local-diff" disabled={busy} variant="outline" size="sm" aria-label={`${file.path} 차이 보기`}
                  onClick={() => { void openDiff(file.path) }}>차이 보기</Button>
              </li>
            ))}
          </ul>
        ) : <p className="workspace-git-local-status text-sm" role="status">저장된 공유 파일 변경이 없습니다.</p>)}
        {detail && (
          <section className="workspace-git-local-detail min-w-0" aria-label="선택 파일 변경 내용">
            <h3 className="workspace-git-local-path break-all text-sm font-medium">{detail.path}</h3>
            {detail.diff.truncated && <p className="workspace-git-local-truncated text-sm text-warning">파일 차이의 일부만 표시합니다.</p>}
            <pre tabIndex={0} className="workspace-git-local-patch max-h-64 overflow-auto rounded border p-2 text-xs" aria-label="Git 파일 차이"><code>{detail.diff.patch}</code></pre>
          </section>
        )}
      </DialogContent>
    </Dialog>
  )
}
