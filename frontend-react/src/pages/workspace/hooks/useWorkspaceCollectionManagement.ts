import { useState, type Dispatch, type SetStateAction } from 'react'
import type { CollectionDialogTarget, CollectionFormValues } from '@/features/collections/types'
import type { FolderWorkspace } from '@/features/workspace/storageModel'
import type { SampleRequest, WorkspaceTab } from '@/features/workspace/types'
import type { PayloadPreset } from '@/features/payload-presets/types'
import { managedApi, type SharedApi, type WorkspaceSnapshot } from '@/types/desktopData'
import type { useWorkspaceTreePersistence } from '@/features/workspace/persistence/useWorkspaceTreePersistence'
import { createInitialPreset, createTab } from '@/features/workspace/tabs/workspaceEditorTabs'

type CollectionManagementOptions = Pick<ReturnType<typeof useWorkspaceTreePersistence>, 'persistTree' | 'setTreeError'> & {
  fileWorkspace: boolean
  getSnapshot: () => WorkspaceSnapshot | undefined
  collections: FolderWorkspace['collections']
  folders: FolderWorkspace['folders']
  requests: SampleRequest[]
  tabs: WorkspaceTab[]
  setCollections: Dispatch<SetStateAction<FolderWorkspace['collections']>>
  setFolders: Dispatch<SetStateAction<FolderWorkspace['folders']>>
  setRequests: Dispatch<SetStateAction<SampleRequest[]>>
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>
  setPresetsByApi: Dispatch<SetStateAction<Record<string, PayloadPreset[]>>>
  setActiveId: (id: string) => void
  updateTab: (id: string, update: (tab: WorkspaceTab) => WorkspaceTab) => void
}

function shiftTreeItem<T extends { id: string }>(items: T[], id: string, direction: -1 | 1) {
  const index = items.findIndex(item => item.id === id)
  const next = index + direction
  if (index >= 0 && next >= 0 && next < items.length) {
    const item = items[index]
    items[index] = items[next]
    items[next] = item
  }
}

/** 컬렉션·폴더·API 편집과 트리 순서 변경을 처리합니다. */
export function useWorkspaceCollectionManagement({
  fileWorkspace, getSnapshot, collections, folders, requests, tabs, persistTree, setTreeError,
  setCollections, setFolders, setRequests, setTabs, setPresetsByApi, setActiveId, updateTab,
}: CollectionManagementOptions) {
  const [editTarget, setEditTarget] = useState<CollectionDialogTarget | null>(null)

  function beginEdit(target: CollectionDialogTarget) {
    // 샘플 API는 요청 목록보다 열린 탭의 초안에 최신 기본 정보가 있을 수 있습니다.
    if (!fileWorkspace && target.kind === 'api' && target.request) {
      const draft = tabs.find((tab) => tab.request.id === target.request?.id)?.request
      setEditTarget(draft ? { ...target, request: draft, collectionId: draft.collectionId, folderId: draft.folderId } : target)
    } else {
      setEditTarget(target)
    }
  }

  function submitEntity(values: CollectionFormValues): string | null | Promise<string | null> {
    if (!editTarget) { return '편집할 항목을 선택하세요.' }
    const { name, collectionId, folderId, method, url } = values
    if (editTarget.kind === 'collection') {
      const id = editTarget.collection?.id
      if (collections.some((item) => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) {
        return '같은 이름의 컬렉션이 있습니다.'
      }
      if (fileWorkspace) {
        return persistTree(items => {
          const item = items.find(entry => entry.id === id)
          if (item) { item.name = name }
          else { items.push({ id: crypto.randomUUID(), name, apiIds: [], folders: [] }) }
        })
      }
      setCollections((current) => id ? current.map((item) => item.id === id ? { ...item, name } : item) : [...current, { id: crypto.randomUUID(), name }])
    } else if (editTarget.kind === 'folder') {
      const id = editTarget.folder?.id
      if (folders.some((item) => item.id !== id && item.collectionId === collectionId && item.name.toLowerCase() === name.toLowerCase())) {
        return '이 컬렉션에 같은 이름의 폴더가 있습니다.'
      }
      if (fileWorkspace) {
        return persistTree(items => {
          const destination = items.find(item => item.id === collectionId)!
          const origin = items.find(item => item.folders.some(folder => folder.id === id))
          const existing = origin?.folders.find(folder => folder.id === id)
          if (existing && origin === destination) { existing.name = name }
          else {
            if (origin) { origin.folders = origin.folders.filter(folder => folder.id !== id) }
            destination.folders.push({ id: existing?.id ?? crypto.randomUUID(), name, apiIds: existing?.apiIds ?? [] })
          }
        })
      }
      setFolders((current) => id ? current.map((item) => item.id === id ? { ...item, name, collectionId } : item) : [...current, { id: crypto.randomUUID(), collectionId, name }])
      if (id) {
        // 폴더 소속은 탭의 편집본과 저장 기준에 함께 반영해 이동 자체가 미저장 편집으로 잡히지 않게 합니다.
        setRequests(current => current.map(request => request.folderId === id ? { ...request, collectionId } : request))
        setTabs(current => current.map(tab => tab.request.folderId === id ? { ...tab, request: { ...tab.request, collectionId }, saved: { ...tab.saved, collectionId } } : tab))
      }
    } else {
      if (!collections.some((item) => item.id === collectionId)
        || (folderId !== null && !folders.some((item) => item.id === folderId && item.collectionId === collectionId))) {
        return '유효한 컬렉션과 폴더를 선택하세요.'
      }
      const id = editTarget.request?.id
      if (requests.some((item) => item.id !== id && item.collectionId === collectionId && item.folderId === folderId && item.name.toLowerCase() === name.toLowerCase())) {
        return '이 위치에 같은 이름의 API가 있습니다.'
      }
      const patch = { name, collectionId, folderId, method, url }
      if (fileWorkspace) {
        const snapshot = getSnapshot()!
        const apiId = id ?? crypto.randomUUID()
        const sourceId = editTarget.copySource?.id
        // 파일 워크스페이스의 수정·복제는 저장된 정의를 기준으로 요청 본문과 세트를 구성합니다.
        const base = snapshot.apis.find(item => item.id === (id ?? sourceId))
        if ((id || sourceId) && !base) { return '원본 API를 찾을 수 없습니다.' }
        const api = managedApi(apiId, crypto.randomUUID(), { name, method, url }, base ? JSON.parse(base.json) as SharedApi : undefined)
        return persistTree(items => {
          const collection = items.find(item => item.id === collectionId)!
          const destination = folderId === null ? collection : collection.folders.find(item => item.id === folderId)!
          if (destination.apiIds.includes(apiId)) { return }
          for (const item of items) {
            for (const parent of [item, ...item.folders]) { parent.apiIds = parent.apiIds.filter(value => value !== apiId) }
          }
          destination.apiIds.push(apiId)
        }, { apiId, ...(sourceId ? { sourceId } : {}) },
        { action: 'put', kind: 'api', id: apiId, expectedHash: id ? base!.hash : null, json: JSON.stringify(api) })
      }
      if (id) {
        setRequests((current) => current.map((request) => request.id === id ? { ...request, ...patch } : request))
        // 기본 정보만 적용해 params·body·오류 응답의 미저장 편집은 보존합니다.
        updateTab(id, (tab) => ({ ...tab, request: { ...tab.request, ...patch }, saved: { ...tab.saved, ...patch } }))
      } else {
        const request: SampleRequest = { id: crypto.randomUUID(), ...patch, pathParams: [], queryParams: [], headers: [], body: '', errorResponses: [] }
        setRequests((current) => [...current, request])
        setPresetsByApi((current) => ({ ...current, [request.id]: [createInitialPreset(request)] }))
        setTabs((current) => [...current, createTab(request)])
        setActiveId(request.id)
      }
    }
    return null
  }

  function reorderEntity(kind: 'collection' | 'folder', id: string, direction: -1 | 1) {
    setTreeError(null)
    void persistTree(items => {
      if (kind === 'collection') { shiftTreeItem(items, id, direction) }
      else {
        const parent = items.find(item => item.folders.some(folder => folder.id === id))
        if (parent) { shiftTreeItem(parent.folders, id, direction) }
      }
    }).then(setTreeError)
  }

  return { editTarget, beginEdit, closeEdit: () => setEditTarget(null), submitEntity, reorderEntity }
}
