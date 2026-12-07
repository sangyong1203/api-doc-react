import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { CollectionDeleteTarget } from '@/features/collections/types'
import type { CollectionDeleteImpact } from './useWorkspaceDelete'

type CollectionDeleteDialogProps = {
  /** null이면 창을 닫습니다. */
  target: CollectionDeleteTarget | null
  impact: CollectionDeleteImpact
  fileWorkspace: boolean
  saving: boolean
  deleteDisabled: boolean
  error: string | null
  /** 취소 버튼, 닫기 버튼, Esc를 모두 호출 측에 전달합니다. */
  onDismiss: () => void
  onDelete: () => void
}

/** 이미 계산된 삭제 영향과 안내를 보여주고 사용자 선택을 전달합니다. */
export function CollectionDeleteDialog({
  target, impact, fileWorkspace, saving, deleteDisabled, error, onDismiss, onDelete,
}: CollectionDeleteDialogProps) {
  return (
    <Dialog open={Boolean(target)} onOpenChange={open => { if (!open) { onDismiss() } }}>
      <DialogContent className="collection-delete-dialog">
        <DialogTitle>{target?.name} 삭제</DialogTitle>
        <DialogDescription>
          {target?.kind === 'api' ? '이 API를 삭제하시겠습니까?' : '이 항목과 포함된 폴더·API를 함께 삭제하시겠습니까?'} {fileWorkspace ? '삭제하면 작업 폴더에 바로 반영됩니다.' : '현재 메모리의 변경은 되돌릴 수 없습니다.'}
        </DialogDescription>
        <div className="delete-impact grid gap-2 text-sm">
          {target?.kind === 'collection' && <p>포함된 폴더 {impact.folderCount}개</p>}
          <p>삭제할 API {impact.apiCount}개 · 닫힐 작업 탭 {impact.tabCount}개</p>
          {impact.dirtyCount > 0 && <p className="delete-unsaved-warning text-warning">미저장 작업 {impact.dirtyCount}개의 변경 사항이 사라집니다.</p>}
          {impact.runningCount > 0 && <p className="delete-running-warning text-warning">{fileWorkspace ? 'HTTP 실행이 끝난 뒤 삭제할 수 있습니다.' : `실행 중인 요청 ${impact.runningCount}개를 중단합니다.`}</p>}
          {error && <p className="collection-delete-error text-error" role="alert">{error}</p>}
        </div>
        <div className="collection-dialog-actions flex justify-end gap-2">
          <Button variant="outline" autoFocus disabled={saving} onClick={onDismiss}>취소</Button>
          <Button variant="destructive" disabled={deleteDisabled} onClick={onDelete}>삭제</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
