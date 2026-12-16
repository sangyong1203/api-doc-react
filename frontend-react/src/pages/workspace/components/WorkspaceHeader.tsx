import type { ComponentProps, RefObject } from 'react'
import { Braces } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { EnvironmentPicker } from '@/features/environments/components/EnvironmentPicker'
import { GitAuthDialog } from '@/features/workspace/components/GitAuthDialog'
import { WorkspaceMcpDialog } from '@/features/workspace/components/WorkspaceMcpDialog'
import { WorkspacePicker } from '@/features/workspace/components/WorkspacePicker'

type WorkspaceHeaderProps = {
  workspacePicker: ComponentProps<typeof WorkspacePicker>
  environmentPicker: ComponentProps<typeof EnvironmentPicker>
  localReviewTriggerRef: RefObject<HTMLButtonElement | null>
  fileActions?: {
    checkDisabled: boolean
    onCheck: () => void
    onReviewRemote: () => void
    onReviewLocal: () => void
  }
  mcp?: ComponentProps<typeof WorkspaceMcpDialog>
  gitAuth?: ComponentProps<typeof GitAuthDialog>
}

export function WorkspaceHeader({ workspacePicker, environmentPicker, localReviewTriggerRef, fileActions, gitAuth, mcp }: WorkspaceHeaderProps) {
  return (
    <>
      <header className="workspace-header">
        <div className="workspace-brand"><Braces aria-hidden="true" />API Doc</div>
        <Separator orientation="vertical" className="header-divider" />
        <WorkspacePicker {...workspacePicker} />
        <Badge className="workspace-storage-badge" variant="secondary">{fileActions ? '폴더 연결' : '샘플 · 메모리'}</Badge>
        {fileActions && (
          <>
            <Button className="workspace-external-review" variant="outline" size="sm" disabled={fileActions.checkDisabled} onClick={fileActions.onCheck}>
              파일 상태 확인
            </Button>
            <Button className="workspace-remote-check" variant="outline" size="sm" onClick={fileActions.onReviewRemote}>
              원격 변경 확인
            </Button>
            <Button ref={localReviewTriggerRef} className="workspace-git-local-trigger" variant="outline" size="sm" onClick={fileActions.onReviewLocal}>
              로컬 변경 검토
            </Button>
          </>
        )}
        {gitAuth && <GitAuthDialog key={gitAuth.handle} {...gitAuth} />}
        {mcp && <WorkspaceMcpDialog key={mcp.handle} {...mcp} />}
        <EnvironmentPicker {...environmentPicker} />
      </header>
      <Separator />
    </>
  )
}
