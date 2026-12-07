import type { WorkspaceCollection } from '../types'

type TreeFolder = WorkspaceCollection & { apiIds: string[] }

/** 작업 폴더의 manifest에 저장되는 컬렉션과 하위 폴더 구조입니다. */
export type TreeCollection = TreeFolder & { folders: TreeFolder[] }
