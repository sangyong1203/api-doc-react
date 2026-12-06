import { useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'

type WorkspaceToastsProps = {
  folderError: string | null
  editorPreferencesError: string | null
  fileCheckInfo: { message: string } | null
}

export function WorkspaceToasts({ folderError, editorPreferencesError, fileCheckInfo }: WorkspaceToastsProps) {
  if (!folderError && !editorPreferencesError && !fileCheckInfo) { return null }
  return (
    <div className="workspace-toasts pointer-events-none fixed top-4 left-1/2 z-40 flex w-[min(32rem,calc(100%-2rem))] -translate-x-1/2 flex-col gap-2">
      {folderError && <WorkspaceToast key={`folder:${folderError}`} message={folderError} severity="error" className="workspace-folder-error" />}
      {editorPreferencesError && <WorkspaceToast key={`preferences:${editorPreferencesError}`} message={editorPreferencesError} severity="warning" className="workspace-preferences-error" />}
      {fileCheckInfo && <WorkspaceToast message={fileCheckInfo.message} severity="info" className="workspace-file-check-notice" />}
    </div>
  )
}

function WorkspaceToast({ message, severity, className }: { message: string; severity: 'error' | 'warning' | 'info'; className: string }) {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) { return null }
  const alert = severity === 'error'
  const label = alert ? '오류' : severity === 'warning' ? '경고' : '안내'
  const color = alert ? 'border-error/40 text-error' : severity === 'warning' ? 'border-warning/40 text-warning' : 'text-popover-foreground'
  return (
    <div className={`${className} pointer-events-auto flex items-start gap-3 rounded-md border bg-popover px-4 py-3 text-sm shadow-lg ${color}`}>
      <p className="workspace-toast-message min-w-0 flex-1 break-words pt-1" role={alert ? 'alert' : 'status'}>
        <span className="font-semibold">{label}</span>{' '}{message}
      </p>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={`${label} 알림 닫기`}
        onClick={(event) => {
          const workspace = event.currentTarget.closest('.workspace-page')
          workspace?.querySelector<HTMLElement>('.workspace-name')?.focus()
          setDismissed(true)
        }}><X aria-hidden="true" /></Button>
    </div>
  )
}
