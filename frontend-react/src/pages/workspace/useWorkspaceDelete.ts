import { useState } from 'react'
import type { CollectionDeleteTarget } from '@/features/collections/types'
import type { SampleRequest, WorkspaceCollection, WorkspaceFolder, WorkspaceTab } from '@/features/workspace/types'
import type { WorkspaceCommit } from '@/types/desktopData'

type TreeFolder = WorkspaceCollection & { apiIds: string[] }
export type TreeCollection = TreeFolder & { folders: TreeFolder[] }

export type CollectionDeleteImpact = {
  /** 컬렉션 삭제 시 함께 없어지는 폴더 수입니다. */
  folderCount: number
  apiCount: number
  tabCount: number
  /** 삭제 대상 API의 열린 탭 중 미저장 편집이 있는 수입니다. */
  dirtyCount: number
  /** 삭제 대상 API의 열린 탭 중 실행 중인 요청이 있는 수입니다. */
  runningCount: number
}

type WorkspaceDeleteOptions = {
  fileWorkspace: boolean
  saving: boolean
  /** 이전 컬렉션·환경 관리 작업의 저장 결과를 아직 확인하지 못한 상태입니다. */
  treePending: boolean
  requests: SampleRequest[]
  folders: WorkspaceFolder[]
  tabs: WorkspaceTab[]
  isDirty: (tab: WorkspaceTab) => boolean
  /** 목록 변경을 기존 파일 저장 절차에 전달합니다. 완료되면 null, 확인이 필요하면 안내 문구를 받습니다. */
  persistTree: (edit: (items: TreeCollection[]) => void, apiManagement?: WorkspaceCommit['apiManagement']) => Promise<string | null>
  /** 샘플에서 대상과 열린 탭을 정리하고 대기 중인 샘플 응답을 취소합니다. */
  removeSampleEntries: (target: CollectionDeleteTarget, apiIds: ReadonlySet<string>) => void
  setTreeError: (message: string | null) => void
}

/** 삭제 창의 대상과 영향 범위를 관리하고, 확인하면 현재 작업 공간에 맞는 삭제를 실행합니다. */
export function useWorkspaceDelete({
  fileWorkspace, saving, treePending, requests, folders, tabs, isDirty, persistTree, removeSampleEntries, setTreeError,
}: WorkspaceDeleteOptions) {
  const [deleteTarget, setDeleteTarget] = useState<CollectionDeleteTarget | null>(null)
  const deleteRequests = deleteTarget ? requests.filter(request => {
    if (deleteTarget.kind === 'collection') { return request.collectionId === deleteTarget.id }
    if (deleteTarget.kind === 'folder') { return request.folderId === deleteTarget.id }
    return request.id === deleteTarget.id
  }) : []
  const deleteRequestIds = new Set(deleteRequests.map(request => request.id))
  // 경고와 실행 차단은 삭제 대상에 포함된 탭만 대상으로 합니다.
  const affectedTabs = tabs.filter(tab => deleteRequestIds.has(tab.request.id))
  const impact: CollectionDeleteImpact = {
    folderCount: deleteTarget?.kind === 'collection' ? folders.filter(folder => folder.collectionId === deleteTarget.id).length : 0,
    apiCount: deleteRequests.length,
    tabCount: affectedTabs.length,
    dirtyCount: affectedTabs.filter(isDirty).length,
    runningCount: affectedTabs.filter(tab => tab.execution.status === 'running').length,
  }
  // 실제 HTTP 응답을 받을 탭은 실행이 끝날 때까지 보존합니다. 샘플 실행은 삭제할 때 함께 정리합니다.
  const deleteDisabled = saving || treePending || (fileWorkspace && impact.runningCount > 0)

  function requestDelete(target: CollectionDeleteTarget) {
    setTreeError(null)
    setDeleteTarget(target)
  }

  function dismissDelete() {
    if (!saving) { setDeleteTarget(null) }
  }

  async function deleteEntity() {
    if (!deleteTarget || deleteDisabled) { return }
    if (fileWorkspace) {
      // 목록에서 참조를 제거하면 기존 저장 흐름이 해당 API 파일 삭제까지 같은 작업으로 처리합니다.
      const message = await persistTree(items => {
        if (deleteTarget.kind === 'collection') {
          const index = items.findIndex(item => item.id === deleteTarget.id)
          if (index >= 0) { items.splice(index, 1) }
        } else if (deleteTarget.kind === 'folder') {
          for (const item of items) { item.folders = item.folders.filter(folder => folder.id !== deleteTarget.id) }
        } else {
          for (const item of items) {
            for (const parent of [item, ...item.folders]) { parent.apiIds = parent.apiIds.filter(id => id !== deleteTarget.id) }
          }
        }
      }, deleteTarget.kind === 'api' ? { apiId: deleteTarget.id } : undefined)
      // 저장 오류나 응답 유실 시 기존 안내를 표시하고 삭제 대상을 유지합니다.
      if (message) { setTreeError(message); return }
    } else {
      removeSampleEntries(deleteTarget, deleteRequestIds)
    }
    setDeleteTarget(null)
  }

  return { deleteTarget, impact, deleteDisabled, requestDelete, dismissDelete, deleteEntity }
}
