import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { decodeFolderWorkspace, type FolderWorkspace } from '@/features/workspace/storageModel'
import type { WorkspaceTab } from '@/features/workspace/types'
import type { CommittedWorkspace, PutDocument, WorkspaceCommit, WorkspaceConnection, WorkspaceSnapshot } from '@/types/desktopData'
import type { TreeCollection } from './types'
import { createTab } from '@/features/workspace/tabs/workspaceEditorTabs'

type WorkspaceTreePersistenceOptions = {
  connection: WorkspaceConnection | undefined
  getSnapshot: () => WorkspaceSnapshot | undefined
  canSave: () => boolean
  setSaveInProgress: (inProgress: boolean) => void
  onSavedSnapshot: (snapshot: WorkspaceSnapshot, refreshed?: FolderWorkspace) => void
  tabs: WorkspaceTab[]
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>
  setActiveId: Dispatch<SetStateAction<string | null>>
  setCollections: (collections: FolderWorkspace['collections']) => void
  setFolders: (folders: FolderWorkspace['folders']) => void
  setRequests: (requests: FolderWorkspace['requests']) => void
  mergePresetRefresh: (next: FolderWorkspace, base: WorkspaceSnapshot) => void
}

/** 컬렉션·폴더·API 관리와 환경 변경을 저장하고 확인된 결과를 세션에 반영합니다. */
export function useWorkspaceTreePersistence({
  connection, getSnapshot, canSave, setSaveInProgress, onSavedSnapshot,
  tabs, setTabs, setActiveId, setCollections, setFolders, setRequests, mergePresetRefresh,
}: WorkspaceTreePersistenceOptions) {
  // 다른 파일 작업은 렌더링을 기다리지 않고 미확정 저장이 있는지 확인합니다.
  const treeSave = useRef<WorkspaceCommit | null>(null)
  const [treePending, setTreePending] = useState(false)
  const [treeError, setTreeError] = useState<string | null>(null)
  const hasTreeSave = useCallback(() => treeSave.current !== null, [])
  const hasEnvironmentSave = () => Boolean(treeSave.current?.environmentManagement)

  /**
   * edit는 저장할 컬렉션 트리를 수정하고, apiPut은 함께 저장할 API 파일을 지정합니다.
   * environmentEdit.ids는 저장 후 남을 전체 환경 ID이며, changes는 환경 파일 변경분입니다.
   * 인자 없이 호출하면 보관한 작업의 결과를 확인합니다. 반환값은 오류 메시지 또는 null입니다.
   */
  async function persistTree(edit?: (items: TreeCollection[]) => void, apiManagement?: WorkspaceCommit['apiManagement'], apiPut?: PutDocument,
    environmentEdit?: { ids: string[]; changes: WorkspaceCommit['changes'] }): Promise<string | null> {
    const desktop = window.apidocDesktop?.workspace, snapshot = getSnapshot()
    if (!connection || !desktop || !snapshot || !canSave()) { return '먼저 진행 중인 저장 작업을 확인해 주세요.' }
    const submitting = Boolean(edit || environmentEdit)
    if (submitting && treeSave.current) { return '먼저 관리 변경의 저장 결과를 확인해 주세요.' }
    if (submitting) {
      // 응답이 유실되면 최초 작업 ID로 결과만 조회할 수 있도록 요청을 보관합니다.
      const manifest = JSON.parse(snapshot.workspace.json) as { collections: TreeCollection[]; environmentIds: string[] }
      edit?.(manifest.collections)
      if (environmentEdit) { manifest.environmentIds = environmentEdit.ids }
      // 이동한 API는 트리에 남으므로 파일도 유지하고, 트리에서 빠진 API만 함께 삭제합니다.
      const apiIds = new Set(manifest.collections.flatMap(item => [...item.apiIds, ...item.folders.flatMap(folder => folder.apiIds)]))
      treeSave.current = { handle: connection.handle, operationId: crypto.randomUUID(), expectedRevision: snapshot.revision,
        ...(apiManagement ? { apiManagement } : {}),
        ...(environmentEdit ? { environmentManagement: true as const } : {}),
        changes: [{ action: 'put', kind: 'workspace', id: snapshot.workspace.id, expectedHash: snapshot.workspace.hash, json: JSON.stringify(manifest) },
          ...(apiPut ? [apiPut] : []),
          ...(environmentEdit?.changes ?? []),
          ...snapshot.apis.filter(item => !apiIds.has(item.id)).map(item => ({ action: 'delete' as const, kind: 'api' as const, id: item.id, expectedHash: item.hash }))] }
    }
    const payload = treeSave.current
    if (!payload) { return null }
    setSaveInProgress(true)
    function clearPending() {
      treeSave.current = null
      setTreePending(false)
    }
    try {
      let result: CommittedWorkspace
      if (submitting) {
        const response = await desktop.commit({ requestId: crypto.randomUUID(), payload })
        if (!response.ok) {
          if (['IPC_TIMEOUT', 'IPC_UNAVAILABLE', 'WORKSPACE_RECOVERY_REQUIRED'].includes(response.error.code)) { setTreePending(true) }
          else { clearPending() }
          return response.error.message
        }
        result = response.data
      } else {
        const response = await desktop.commitStatus({ requestId: crypto.randomUUID(), payload: { handle: payload.handle, operationId: payload.operationId } })
        if (!response.ok) { return response.error.message }
        if (response.data.status === 'failed') { clearPending(); return response.data.error.message }
        if (response.data.status !== 'committed') { return '아직 저장 결과를 확인할 수 없습니다.' }
        result = response.data.result
      }
      const response = await desktop.snapshot({ requestId: crypto.randomUUID(), payload: { handle: payload.handle } })
      // 디스크에서 다시 읽은 리비전이 저장 결과와 일치할 때만 화면에 반영합니다.
      if (!response.ok || response.data.revision !== result.revision) {
        setTreePending(true)
        return '저장은 완료됐지만 화면에 적용할 파일 상태를 확인하지 못했습니다.'
      }
      const next = decodeFolderWorkspace(connection, response.data)
      const locations = new Map(next.requests.map(request => [request.id, request]))
      const remaining = tabs.find(tab => locations.has(tab.request.id))
      const created = payload.changes.find(change => change.kind === 'api' && change.action === 'put' && change.expectedHash === null)
      const newRequest = created && locations.get(created.id)
      onSavedSnapshot(response.data, payload.environmentManagement ? next : undefined)
      setCollections(next.collections)
      setFolders(next.folders)
      setRequests(next.requests)
      // 기존 리비전과 비교해 미저장 입력 세트 편집을 가려낸 뒤 새 파일 목록과 병합합니다.
      mergePresetRefresh(next, snapshot)
      // 최신 탭에서 저장된 위치와 기본 정보만 병합해 나머지 미저장 편집을 보존합니다.
      setTabs(current => {
        const updated = current.flatMap(tab => {
          const request = locations.get(tab.request.id)
          if (!request) { return [] }
          // 파일 값이 저장 기준과 같은 필드는 탭의 미저장 값을 그대로 둡니다.
          const patch = { collectionId: request.collectionId, folderId: request.folderId,
            ...(request.name !== tab.saved.name ? { name: request.name } : {}),
            ...(request.method !== tab.saved.method ? { method: request.method } : {}),
            ...(request.url !== tab.saved.url ? { url: request.url } : {}) }
          return [{ ...tab, request: { ...tab.request, ...patch }, saved: { ...tab.saved, ...patch } }]
        })
        if (newRequest && !updated.some(tab => tab.request.id === newRequest.id)) {
          updated.push(createTab(newRequest, next.presetsByApi[newRequest.id]?.find(item => item.id === next.defaultPresets[newRequest.id])))
        }
        return updated
      })
      setActiveId(current => newRequest?.id ?? (current && !locations.has(current) ? remaining?.request.id ?? null : current))
      clearPending()
      setTreeError(result.personalCleanup === 'failed' || result.personalCleanup === 'unknown'
        ? 'API 파일을 삭제했습니다. 개인 저장 이력과 탭 설정의 정리 결과를 확인하지 못했습니다.'
        : null)
      return null
    } catch {
      setTreePending(true)
      return '저장 결과를 확인하지 못했습니다. 저장 상태를 다시 확인해 주세요.'
    } finally {
      setSaveInProgress(false)
    }
  }

  return { persistTree, treePending, treeError, setTreeError, hasTreeSave, hasEnvironmentSave }
}
