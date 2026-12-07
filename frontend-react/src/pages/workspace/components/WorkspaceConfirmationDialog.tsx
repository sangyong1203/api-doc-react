import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import type { WorkspaceConfirmation } from '../hooks/useWorkspaceConfirmation'

type WorkspaceConfirmationDialogProps = {
  confirmation: WorkspaceConfirmation | null
  onDismiss: () => void
  onCloseAutoFocus: (event: Event) => void
}

export function WorkspaceConfirmationDialog({ confirmation, onDismiss, onCloseAutoFocus }: WorkspaceConfirmationDialogProps) {
  return (
    <AlertDialog open={Boolean(confirmation)} onOpenChange={open => { if (!open) { onDismiss() } }}>
      <AlertDialogContent className="workspace-confirmation-dialog" onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogTitle>{confirmation?.title}</AlertDialogTitle>
        <AlertDialogDescription>{confirmation?.description}</AlertDialogDescription>
        <div className="confirmation-actions flex justify-end gap-2">
          <AlertDialogCancel asChild><Button variant="outline">취소</Button></AlertDialogCancel>
          <AlertDialogAction asChild><Button variant="destructive" onClick={() => confirmation?.onConfirm()}>{confirmation?.actionLabel}</Button></AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}
