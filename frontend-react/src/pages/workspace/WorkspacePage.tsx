import { useEffect, useRef, useState } from 'react'
import { decodeFolderWorkspace } from '@/features/workspace/storageModel'
import type { CreateWorkspaceResult, Workspace } from '@/features/workspace/types'
import { useAppCloseLifecycle, useAppCloseProtection } from '@/hooks/useAppCloseProtection'
import '@/styles/workspace.css'
import { WorkspaceSession, type SessionWorkspace } from './WorkspaceSession'

const INITIAL_WORKSPACE: Workspace = { id: 'robot-workspace', name: 'Robot workspace' }

export function WorkspacePage() {
  useAppCloseLifecycle()
  const [workspaces, setWorkspaces] = useState<SessionWorkspace[]>([INITIAL_WORKSPACE])
  const [selectedId, setSelectedId] = useState(INITIAL_WORKSPACE.id)

  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [folderError, setFolderError] = useState<string | null>(null)
  const native = Boolean(window.apidocDesktop?.workspace)
  useAppCloseProtection(false, busy)

  useEffect(() => window.apidocDesktop?.workspace.onMcpWorkspaceCreated(({ connection, snapshot }) => {
    try {
      const loaded = decodeFolderWorkspace(connection, snapshot)
      setWorkspaces(current => [...current.filter(item => item.id !== loaded.workspace.id), { ...loaded.workspace, loaded }])
      setSelectedId(loaded.workspace.id)
    } catch {
      void window.apidocDesktop?.workspace.release({ requestId: crypto.randomUUID(), payload: { handle: connection.handle } })
      setFolderError('MCP로 만든 작업 공간의 화면 데이터를 구성할 수 없습니다.')
    }
  }), [])

  const selectedHandle = workspaces.find(item => item.id === selectedId)?.loaded?.connection.handle ?? null
  useEffect(() => {
    void window.apidocDesktop?.workspace.mcpConnection({
      requestId: crypto.randomUUID(), payload: { handle: selectedHandle, action: 'select' },
    })
  }, [selectedHandle])

  function selectWorkspace(id: string) {
    if (id === selectedId) { return }
    setSelectedId(id)
  }

  async function folderAction(action: 'open' | 'create', name = ''): Promise<CreateWorkspaceResult> {
    const desktop = window.apidocDesktop?.workspace
    if (!desktop || pending.current) { return { status: 'failed', message: '폴더 연결을 진행할 수 없습니다. 잠시 후 다시 시도해 주세요.' } }
    pending.current = true; setBusy(true); setFolderError(null)
    try {
      const requestId = crypto.randomUUID()
      const result = action === 'open' ? await desktop.open({ requestId, payload: { source: 'dialog' } }) : await desktop.create({ requestId, payload: { name } })
      if (!result.ok) { return { status: 'failed', message: result.error.message } }
      if (result.data.status === 'cancelled') { return { status: 'cancelled' } }
      const { connection, snapshot } = result.data
      const id = `${connection.localFolderId}:${connection.workspaceId}`
      const existing = workspaces.find(item => item.id === id)
      if (existing) {
        if (existing.loaded?.connection.handle !== connection.handle) { await desktop.release({ requestId: crypto.randomUUID(), payload: { handle: connection.handle } }) }
        selectWorkspace(id)
      } else {
        try {
          const loaded = decodeFolderWorkspace(connection, snapshot)
          const editor = await window.apidocDesktop?.personal.editorPreferences({
            requestId: crypto.randomUUID(), payload: { handle: connection.handle },
          })
          setWorkspaces(current => [...current, { ...loaded.workspace, loaded,
            editorPreferences: editor?.ok ? editor.data ?? undefined : undefined,
            editorPreferencesWarning: editor && !editor.ok ? `탭 설정을 불러오지 못했습니다. ${editor.error.message}` : undefined }])
          selectWorkspace(loaded.workspace.id)
        } catch {
          await desktop.release({ requestId: crypto.randomUUID(), payload: { handle: connection.handle } })
          return { status: 'failed', message: '작업 공간의 화면 데이터를 구성할 수 없습니다.' }
        }
      }
      return { status: 'created' }
    } catch { return { status: 'failed', message: '작업 폴더 연결을 확인할 수 없습니다. 기존 화면은 유지했습니다.' } }
    finally { pending.current = false; setBusy(false) }
  }

  async function openWorkspace() {
    const result = await folderAction('open')
    if (result.status === 'failed') { setFolderError(result.message) }
  }

  async function createWorkspace(name: string): Promise<CreateWorkspaceResult> {
    const trimmedName = name.trim()
    if (!trimmedName) { return { status: 'failed', message: '작업 공간 이름을 입력하세요.' } }
    if (native) { return folderAction('create', trimmedName) }
    if (workspaces.some((workspace) => workspace.name.toLowerCase() === trimmedName.toLowerCase())) {
      return { status: 'failed', message: '같은 이름의 작업 공간이 있습니다.' }
    }
    const workspace = { id: crypto.randomUUID(), name: trimmedName }
    setWorkspaces((current) => [...current, workspace])
    setSelectedId(workspace.id)
    return { status: 'created' }
  }

  return (
    <div className="workspace-sessions">
      {workspaces.map((workspace) => (
        // 편집 화면을 유지해 미저장 초안·파일 선택·열린 탭과 기능별 로컬 상태를 보존합니다.
        <div className="workspace-session" key={workspace.id} hidden={workspace.id !== selectedId}>
          <WorkspaceSession
            workspace={workspace}
            workspaces={workspaces}
            visible={workspace.id === selectedId}
            showSampleData={workspace.id === INITIAL_WORKSPACE.id}
            onSelect={selectWorkspace}
            onCreate={createWorkspace}
            onOpen={() => { void openWorkspace() }}
            native={native}
            busy={busy}
            folderError={folderError}
            onSnapshot={(snapshot, refreshed) => setWorkspaces(current => current.map(item => {
              if (item.id !== workspace.id || !item.loaded) { return item }
              return refreshed ? { ...item, ...refreshed.workspace, loaded: refreshed } : { ...item, loaded: { ...item.loaded, snapshot } }
            }))}
          />
        </div>
      ))}
    </div>
  )
}
