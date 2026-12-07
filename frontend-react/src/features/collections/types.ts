import type { HttpMethod, SampleRequest, WorkspaceCollection, WorkspaceFolder } from '@/features/workspace/types'

export type CollectionDialogTarget =
  | { kind: 'collection'; collection?: WorkspaceCollection }
  | { kind: 'folder'; collectionId: string; folder?: WorkspaceFolder }
  | { kind: 'api'; collectionId: string; folderId: string | null; request?: SampleRequest; copySource?: SampleRequest }

export type CollectionFormValues = {
  name: string
  collectionId: string
  folderId: string | null
  method: HttpMethod
  url: string
}

export type CollectionDeleteTarget = { kind: 'collection' | 'folder' | 'api'; id: string; name: string }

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
