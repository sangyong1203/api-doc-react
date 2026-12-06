import { useRef } from 'react'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'

type ExternalFileChangeDialogProps = {
  open: boolean
  kind?: 'changed' | 'unreadable'
  error: string | null
  applying: boolean
  applyDisabled: boolean
  onApply: () => void
  onDismiss: () => void
}

export function ExternalFileChangeDialog({ open, kind, error, applying, applyDisabled, onApply, onDismiss }: ExternalFileChangeDialogProps) {
  const returnFocus = useRef<HTMLElement | null>(null)
  const unreadable = kind === 'unreadable'
  return (
    <AlertDialog open={open} onOpenChange={next => { if (!next) { onDismiss() } }}>
      <AlertDialogContent className="workspace-external-change"
        onOpenAutoFocus={() => { returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null }}
        onCloseAutoFocus={(event) => {
          const previous = returnFocus.current
          returnFocus.current = null
          if (previous?.isConnected) {
            event.preventDefault()
            previous.focus()
          }
        }}>
        <AlertDialogTitle>{unreadable ? '작업 파일 확인 실패' : '외부 파일 변경 확인'}</AlertDialogTitle>
        <AlertDialogDescription>
          {error ?? (unreadable
            ? '작업 폴더의 파일을 확인할 수 없습니다. 파일 변경이 끝난 후 다시 시도해 주세요.'
            : '작업 폴더의 파일이 외부에서 변경됐습니다. 변경 내용을 반영할까요?')}
        </AlertDialogDescription>
        <div className="workspace-external-actions flex justify-end gap-2">
          <AlertDialogCancel asChild><Button className="workspace-external-later" variant="outline">나중에</Button></AlertDialogCancel>
          <Button className="workspace-external-apply" disabled={applyDisabled} onClick={onApply}>
            {applying ? '확인 중…' : '파일 변경 반영'}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}
