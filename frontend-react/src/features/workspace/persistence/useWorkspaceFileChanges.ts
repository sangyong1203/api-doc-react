import { useEffect, useRef, useState } from 'react'
import { decodeFolderWorkspace, type FolderWorkspace } from '@/features/workspace/storageModel'
import type { WorkspaceTab } from '@/features/workspace/types'
import type { RemoteWorkspaceCheck, WorkspaceConnection, WorkspaceSnapshot } from '@/types/desktopData'
import { createTab } from '../tabs/workspaceEditorTabs'

type WorkspaceFileChangesOptions = {
  connection: WorkspaceConnection | undefined
  visible: boolean
  getSnapshot: () => WorkspaceSnapshot | undefined
  /** 감지 결과를 표시해도 되는지 현재 저장 상태를 확인합니다. */
  canCheckFiles: () => boolean
  /** 반영은 저장 상태와 실제 HTTP 실행 여부를 모두 확인합니다. */
  canApplyFiles: () => boolean
  setApplyLock: (locked: boolean) => void
  getTabs: () => WorkspaceTab[]
  isDirty: (tab: WorkspaceTab, base: WorkspaceSnapshot) => boolean
  onSnapshotApplied: (snapshot: WorkspaceSnapshot, workspace: FolderWorkspace, base: WorkspaceSnapshot, tabs: WorkspaceTab[]) => void
}

/** 외부 파일 확인과 Git 변경 반영이 사용하는 확인 상태와 파일 검증을 관리합니다. */
export function useWorkspaceFileChanges({
  connection, visible, getSnapshot, canCheckFiles, canApplyFiles, setApplyLock, getTabs, isDirty, onSnapshotApplied,
}: WorkspaceFileChangesOptions) {
  const handle = connection?.handle
  const [externalChange, setExternalChange] = useState<{ kind: 'changed' | 'unreadable'; key: string } | null>(null)
  const [dismissedExternalKey, setDismissedExternalKey] = useState<string | null>(null)
  const [fileCheckInfo, setFileCheckInfo] = useState<{ message: string } | null>(null)
  const checkFilesRef = useRef<(() => Promise<void>) | null>(null)
  const [externalError, setExternalError] = useState<string | null>(null)
  const [applyingFiles, setApplyingFiles] = useState(false)

  useEffect(() => {
    const desktop = window.apidocDesktop?.workspace
    if (!visible || !handle || !desktop) { return }
    const { snapshot } = desktop
    const workspaceHandle = handle
    let stopped = false, checking = false
    let manualRequested = false
    // 포커스 확인과 버튼 확인이 겹치면 한 번 읽고 버튼의 결과 안내도 함께 처리합니다.
    async function checkFiles(manual = false) {
      const base = getSnapshot()
      if (!base || !canCheckFiles()) { return }
      if (manual) {
        manualRequested = true
        setFileCheckInfo(null)
      }
      if (checking) { return }
      checking = true
      try {
        const result = await snapshot({ requestId: crypto.randomUUID(), payload: { handle: workspaceHandle } })
        // 결과가 도착했을 때 저장 중이거나 확인을 시작한 리비전과 다르면 결과를 버립니다.
        if (!stopped && canCheckFiles() && getSnapshot() === base) {
          if (result.ok && result.data.revision === base.revision) {
            setExternalChange(null)
            setExternalError(null)
            setDismissedExternalKey(null)
            if (manualRequested) { setFileCheckInfo({ message: '외부 파일 변경이 없습니다.' }) }
          } else {
            const change = result.ok
              ? { kind: 'changed' as const, key: result.data.revision }
              : { kind: 'unreadable' as const, key: 'unreadable' }
            setExternalChange(current => current?.key === change.key ? current : change)
            setFileCheckInfo(null)
            if (manualRequested) { setDismissedExternalKey(null) }
          }
        }
      } catch {
        if (!stopped && canCheckFiles() && getSnapshot() === base) {
          setExternalChange(current => current?.kind === 'unreadable' ? current : { kind: 'unreadable', key: 'unreadable' })
          setFileCheckInfo(null)
          if (manualRequested) { setDismissedExternalKey(null) }
        }
      } finally { checking = false; manualRequested = false }
    }
    const onWindowFocus = () => { void checkFiles() }
    checkFilesRef.current = () => checkFiles(true)
    window.addEventListener('focus', onWindowFocus)
    return () => {
      stopped = true
      checkFilesRef.current = null
      window.removeEventListener('focus', onWindowFocus)
    }
  }, [canCheckFiles, getSnapshot, handle, visible])

  function showWorkspaceSnapshot(snapshot: WorkspaceSnapshot, base: WorkspaceSnapshot): string | null {
    if (!connection) { return '작업 폴더를 열어 주세요.' }
    const { name } = JSON.parse(snapshot.workspace.json) as { name: string }
    const next = decodeFolderWorkspace({ ...connection, name }, snapshot)
    const nextRequests = new Map(next.requests.map(request => [request.id, request]))
    const previousHashes = new Map(base.apis.map(document => [document.id, document.hash]))
    const nextHashes = new Map(snapshot.apis.map(document => [document.id, document.hash]))
    const changed = (tab: WorkspaceTab) => {
      const request = nextRequests.get(tab.request.id)
      return !request || previousHashes.get(request.id) !== nextHashes.get(request.id)
        || request.collectionId !== tab.saved.collectionId || request.folderId !== tab.saved.folderId
    }
    // 파일 해시나 목록 내 위치가 바뀐 탭만 검사해 관련 없는 편집과 실행 결과를 보존합니다.
    const current = getTabs()
    const conflicts = current.filter(tab => changed(tab) && isDirty(tab, base))
    if (conflicts.length) {
      return `미저장 편집과 겹치는 API가 있습니다. 변경을 보관하거나 해당 탭에서 편집을 버린 뒤 다시 반영해 주세요. (${conflicts.map(tab => tab.saved.name).join(', ')})`
    }
    const updated = current.flatMap(tab => {
      if (!changed(tab)) { return [tab] }
      const request = nextRequests.get(tab.request.id)
      if (!request) { return [] }
      const presets = next.presetsByApi[request.id]
      return [createTab(request, presets.find(preset => preset.id === tab.selectedPresetId)
        ?? presets.find(preset => preset.id === next.defaultPresets[request.id]))]
    })
    onSnapshotApplied(snapshot, next, base, updated)
    return null
  }

  async function applyExternalFiles() {
    const desktop = window.apidocDesktop?.workspace, base = getSnapshot()
    if (!desktop || !handle || !base || !canApplyFiles()) { return }
    setApplyLock(true)
    setApplyingFiles(true)
    setExternalError(null)
    try {
      const result = await desktop.snapshot({ requestId: crypto.randomUUID(), payload: { handle } })
      if (!result.ok) { setExternalChange({ kind: 'unreadable', key: 'unreadable' }); setExternalError(result.error.message); return }
      if (result.data.revision === base.revision) { setExternalChange(null); return }
      const error = showWorkspaceSnapshot(result.data, base)
      if (error) { setExternalError(error); return }
      setExternalChange(null)
    } catch { setExternalError('작업 폴더를 읽지 못했습니다. 현재 편집을 유지한 채 다시 시도해 주세요.') }
    finally { setApplyLock(false); setApplyingFiles(false) }
  }

  async function applyRemoteChanges(preview: RemoteWorkspaceCheck, apiId: string | null): Promise<RemoteWorkspaceCheck> {
    const desktop = window.apidocDesktop?.workspace
    const base = getSnapshot()
    if (!desktop || !handle || !base || !canApplyFiles()) {
      throw new Error('현재 작업이 끝난 뒤 변경을 반영해 주세요.')
    }
    if (base.revision !== preview.localRevision) {
      throw new Error('화면과 디스크의 파일 상태가 다릅니다. 파일 상태를 먼저 확인해 주세요.')
    }
    const selected = new Set(apiId === null ? preview.apis.map(api => api.id) : [apiId])
    // 목록 구조 전체를 반영하면 원격 API 목록에 없는 탭의 위치도 바뀔 수 있습니다.
    const wholeTree = apiId === null && preview.workspaceChanged
    const dirty = getTabs().filter(tab => (wholeTree || selected.has(tab.request.id)) && isDirty(tab, base))
    if (dirty.length) {
      throw new Error(`미저장 편집을 먼저 처리해 주세요. (${dirty.map(tab => tab.request.name).join(', ')})`)
    }
    setApplyLock(true)
    setApplyingFiles(true)
    try {
      // 확인한 원격 사본을 선택 범위에 맞춰 적용하고, 남은 변경은 Main의 응답에서 가져옵니다.
      const response = await desktop.applyRemote({ requestId: crypto.randomUUID(), payload: {
        handle, checkId: preview.checkId, operationId: crypto.randomUUID(), apiId,
      } })
      if (!response.ok) {
        if (response.error.code === 'IPC_TIMEOUT' || response.error.code === 'IPC_UNAVAILABLE') {
          throw new Error('반영 응답을 확인하지 못했습니다. 파일 상태를 먼저 확인해 주세요.')
        }
        throw new Error(response.error.message)
      }
      const error = showWorkspaceSnapshot(response.data.snapshot, base)
      if (error) { throw new Error(error) }
      setExternalChange(null)
      setExternalError(null)
      return response.data.preview
    } finally { setApplyLock(false); setApplyingFiles(false) }
  }

  function dismissExternalChange() {
    if (externalChange) { setDismissedExternalKey(externalChange.key) }
  }

  function checkFileStatus() {
    void checkFilesRef.current?.()
  }

  return {
    externalChangeKind: externalChange?.kind,
    hasUndismissedChange: Boolean(externalChange && externalChange.key !== dismissedExternalKey),
    fileCheckInfo, externalError, applyingFiles, checkFileStatus, dismissExternalChange, applyExternalFiles, applyRemoteChanges,
  }
}
