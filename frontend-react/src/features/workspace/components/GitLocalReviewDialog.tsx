import { useState, type RefObject } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { GitLocalDiff, GitLocalReview, GitPushReview } from '@/types/desktopData'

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
  const [selected, setSelected] = useState<string[]>([])
  const [message, setMessage] = useState('')
  const [notice, setNotice] = useState<string>()
  const [committing, setCommitting] = useState(false)
  const [pushReview, setPushReview] = useState<GitPushReview>()
  const [pushBusy, setPushBusy] = useState(false)

  async function check() {
    const workspace = window.apidocDesktop?.workspace
    if (!workspace || busy) { return }
    setBusy(true)
    setError(undefined)
    setReview(undefined)
    setDetail(undefined)
    setSelected([])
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

  async function commitSelection() {
    const workspace = window.apidocDesktop?.workspace
    if (!workspace || !review || busy || committing || pushBusy || !selected.length || !message.trim()) { return }
    setCommitting(true)
    setPushReview(undefined)
    setError(undefined)
    setNotice(undefined)
    try {
      const result = await workspace.commitGitChanges({ requestId: crypto.randomUUID(), payload: {
        handle, head: review.head, revision: review.revision, paths: selected, message: message.trim(),
      } })
      if (result.ok) {
        setNotice(result.data.indexUpdated
          ? `로컬 커밋을 만들었습니다. (${result.data.commitId.slice(0, 8)})`
          : `로컬 커밋을 만들었지만 Git index를 갱신하지 못했습니다. (${result.data.commitId.slice(0, 8)})`)
        setMessage('')
        setReview(undefined)
        setDetail(undefined)
        setSelected([])
      } else if (result.error.code === 'IPC_TIMEOUT' || result.error.code === 'IPC_UNAVAILABLE') {
        setError('커밋 결과를 확인하지 못했습니다. 변경 목록을 다시 확인해 주세요.')
        setReview(undefined)
        setDetail(undefined)
        setSelected([])
      } else { setError(result.error.message) }
    } catch { setError('커밋 결과를 확인하지 못했습니다. 변경 목록을 다시 확인해 주세요.'); setReview(undefined) }
    finally { setCommitting(false) }
  }

  async function checkPush() {
    const workspace = window.apidocDesktop?.workspace
    if (!workspace || busy || committing || pushBusy) { return }
    setPushBusy(true)
    setPushReview(undefined)
    setNotice(undefined)
    setError(undefined)
    try {
      const result = await workspace.reviewGitPush({ requestId: crypto.randomUUID(), payload: { handle } })
      if (result.ok) { setPushReview(result.data) }
      else { setError(result.error.message) }
    } catch { setError('올릴 커밋을 확인하지 못했습니다.') }
    finally { setPushBusy(false) }
  }

  async function publish() {
    const workspace = window.apidocDesktop?.workspace
    if (!workspace || !pushReview?.commits || pushBusy) { return }
    setPushBusy(true)
    setError(undefined)
    setNotice(undefined)
    setPushReview(undefined)
    try {
      const result = await workspace.pushGitChanges({ requestId: crypto.randomUUID(), payload: { handle, checkId: pushReview.checkId } })
      if (result.ok) { setNotice(`원격에 올렸습니다. (origin/${pushReview.branch})`) }
      else { setError(result.error.message) }
    } catch { setError('push 응답을 확인하지 못했습니다. 올릴 커밋을 다시 확인해 주세요.') }
    finally { setPushBusy(false) }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !committing && !pushBusy) { onClose() } }}>
      <DialogContent className="workspace-git-local-dialog"
        onCloseAutoFocus={(event) => {
          if (trigger.current) {
            event.preventDefault()
            trigger.current.focus()
          }
        }}>
        <DialogTitle>로컬 변경 검토</DialogTitle>
        <DialogDescription>마지막 커밋과 현재 디스크에 저장된 공유 파일을 비교합니다.</DialogDescription>
        <div className="workspace-git-review-actions flex flex-wrap gap-2">
          <Button className="workspace-git-local-review" disabled={busy || committing || pushBusy} onClick={() => { void check() }}>변경 목록 확인</Button>
          <Button className="workspace-git-push-review" variant="outline" disabled={busy || committing || pushBusy} onClick={() => { void checkPush() }}>올릴 커밋 확인</Button>
        </div>
        {busy && <p className="workspace-git-local-status text-sm" role="status">확인 중…</p>}
        {pushBusy && <p className="workspace-git-push-status text-sm" role="status">원격 브랜치를 확인하고 있습니다.</p>}
        {notice && <p className="workspace-git-local-notice text-sm" role="status">{notice}</p>}
        {error && <p className="workspace-git-local-error text-sm text-error" role="alert">{error}</p>}
        {review && (review.files.length > 0 ? (
          <ul className="workspace-git-local-list max-h-48 divide-y overflow-auto" aria-label="로컬 파일 변경 목록">
            {review.files.map(file => (
              <li key={file.path} className="workspace-git-local-file flex items-center gap-2 py-2 text-sm">
                <Checkbox className="workspace-git-local-select" aria-label={`${file.path} 커밋 선택`}
                  checked={selected.includes(file.path)} disabled={committing}
                  onCheckedChange={(checked) => {
                    setSelected(current => checked === true ? [...current, file.path] : current.filter(path => path !== file.path))
                  }} />
                <span className="min-w-0 flex-1 break-all">{file.path}</span>
                <Badge variant="secondary">{file.status}</Badge>
                <Button className="workspace-git-local-diff" disabled={busy || committing || pushBusy} variant="outline" size="sm" aria-label={`${file.path} 차이 보기`}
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
        {review && review.files.length > 0 && (
          <form className="workspace-git-local-commit flex flex-wrap items-center gap-2" onSubmit={(event) => {
            event.preventDefault()
            void commitSelection()
          }}>
            <Input className="workspace-git-local-message min-w-0 flex-1" aria-label="커밋 메시지" placeholder="커밋 메시지"
              value={message} maxLength={4096} disabled={committing} onChange={event => { setMessage(event.target.value) }} />
            <Button className="workspace-git-local-submit" type="submit" disabled={busy || committing || pushBusy || !selected.length || !message.trim()}>
              {committing ? '커밋 중…' : `선택한 ${selected.length}개 파일 커밋`}
            </Button>
          </form>
        )}
        {pushReview && (
          <section className="workspace-git-push-confirm flex flex-wrap items-center justify-between gap-2 border-t pt-3" aria-label="원격으로 올릴 커밋">
            <p className="workspace-git-push-summary break-all text-sm" role="status">{pushReview.commits
              ? `origin/${pushReview.branch}에 커밋 ${pushReview.commits}개를 올립니다. (${pushReview.head.slice(0, 8)})`
              : `origin/${pushReview.branch}에 올릴 새 커밋이 없습니다.`}</p>
            {pushReview.commits > 0 && <Button className="workspace-git-push-submit" type="button" onClick={() => { void publish() }}>원격에 올리기</Button>}
          </section>
        )}
      </DialogContent>
    </Dialog>
  )
}
