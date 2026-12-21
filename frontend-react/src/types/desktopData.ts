/** 소문자 UUID. 실제 형식·소유권은 Main에서 검증하며 문자열 타입 자체가 권한을 의미하지 않습니다. */
export type EntityId = string
/** Main이 발급한 창·문서 수명 범위의 난수 핸들. 재실행·화면 재로드 후 재사용하지 않습니다. */
export type WorkspaceHandle = string
export type McpConnection = { url: string; token: string }
export type McpClient = 'codex' | 'antigravity'
export type McpCopyConfigRequest = { handle: WorkspaceHandle | null; client: McpClient }

export function formatMcpConfig(client: McpClient, connection: McpConnection): string {
  const authorization = `Bearer ${connection.token}`
  if (client === 'codex') {
    return `[mcp_servers.apidoc]\nurl = "${connection.url}"\nhttp_headers = { Authorization = "${authorization}" }\n`
  }
  return JSON.stringify({
    mcpServers: { apidoc: { serverUrl: connection.url, headers: { Authorization: authorization } } },
  }, null, 2)
}

export type McpPreviewChange = { field: string; previous: string | null; proposed: string | null }
export type McpImportChoice = { candidateId: EntityId; action: 'add' } | { candidateId: EntityId; action: 'update'; apiId: EntityId }
export type McpImportApproval = {
  status: 'pending_approval' | 'applying' | 'applied' | 'rejected' | 'failed'
  selections: { candidateId: EntityId; action: McpImportChoice['action']; apiId: EntityId; previousPath?: string; previousName?: string; previousMethod?: string; changes: McpPreviewChange[] }[]
  issues: { candidateId: EntityId; message: string }[]
  apiIds?: EntityId[]
  error?: string
}
export type McpImportDecision = { handle: WorkspaceHandle; previewId: EntityId; approve: boolean; dirtyApiIds: EntityId[] }
export type McpPreview = {
  previewId: EntityId
  collectionId: EntityId
  collectionName: string
  approval?: McpImportApproval
  revision: ContentHash
  items: {
    candidateId: EntityId
    name: string
    method: string
    path: string
    source: { file: string; line: number }
    status: 'new' | 'changed' | 'unchanged' | 'conflict'
    changes: McpPreviewChange[]
    reviewNotes: string[]
    matches: { apiId: EntityId; name: string; method: string; path: string | null }[]
  }[]
}
export type McpTestPolicy = { environmentId: EntityId; origin: string }
export type McpTestJob = {
  approvalId: EntityId
  apiId: EntityId
  apiName: string
  path: string | null
  method: string
  environmentId: EntityId
  environmentName: string
  origin: string
  presetId: EntityId
  presetName: string
  revision: ContentHash
  status: 'preparing' | 'pending_approval' | 'running' | 'completed' | 'rejected' | 'failed'
  failureCode?: string
}
export type McpTestState = { policy: McpTestPolicy | null; job: McpTestJob | null }
export type McpPreparedRequest = Pick<ExecuteHttp, 'url' | 'headers' | 'body'>
export type McpTestAction =
  | { action: 'configure'; policy: McpTestPolicy | null }
  | { action: 'decide'; approvalId: EntityId; approve: boolean }
export type McpTestCommand = { handle: WorkspaceHandle } & (
  | { action: 'status' }
  | { action: 'prepared'; approvalId: EntityId; request: McpPreparedRequest | null; revisionChanged?: true }
  | McpTestAction
)
export type McpConnectionRequest = { handle: WorkspaceHandle | null; action: 'status' | 'start' | 'stop' | 'select' }

/** 공유 파일의 실제 UTF-8 바이트 또는 정렬된 파일 목록의 SHA-256: sha256:<64자리 소문자 hex>. */
export type ContentHash = `sha256:${string}`

export type DesktopErrorCode =
  | 'INVALID_REQUEST' | 'IPC_UNAVAILABLE' | 'IPC_TIMEOUT' | 'ACCESS_DENIED' | 'BUSY'
  | 'WORKSPACE_NOT_OPEN' | 'WORKSPACE_NOT_FOUND' | 'WORKSPACE_ALREADY_EXISTS'
  | 'DOCUMENT_INVALID' | 'GIT_MERGE_CONFLICT' | 'FORMAT_UNSUPPORTED' | 'FILE_CONFLICT' | 'PATH_NOT_ALLOWED'
  | 'FILE_READ_FAILED' | 'FILE_WRITE_FAILED' | 'PAYLOAD_TOO_LARGE'
  | 'OPERATION_ID_REUSED' | 'WORKSPACE_RECOVERY_REQUIRED'
  | 'DATABASE_WORKER_STOPPED' | 'DATABASE_UNAVAILABLE' | 'DATABASE_VERSION_UNSUPPORTED' | 'DATABASE_WRITE_FAILED' | 'RECORD_CONFLICT'
  | 'NOT_FOUND' | 'INTERNAL_ERROR'
  | 'HTTP_CANCELLED' | 'HTTP_TIMEOUT' | 'HTTP_NETWORK_FAILED' | 'HTTP_RESPONSE_TOO_LARGE'

export type DesktopError = {
  code: DesktopErrorCode
  message: string
  // 원본 값·SQL·절대 경로·stack 대신 사용자가 수정할 항목의 식별 정보만 전달합니다.
  details?: Array<{ kind?: 'workspace' | 'api' | 'environment' | 'preset'; id?: EntityId; fieldId?: EntityId; reason: string }>
}

export type DesktopRequest<T> = { requestId: EntityId; payload: T }
export type HttpMultipartPart =
  | { kind: 'text'; name: string; value: string }
  | { kind: 'file'; name: string; filename: string; contentType: string; bytes: Uint8Array }
export type HttpRequestBody =
  | { format: 'none' | 'json' | 'text' | 'urlencoded'; text: string }
  | { format: 'multipart'; parts: HttpMultipartPart[] }
export type ExecuteHttp = {
  executionId: EntityId;
  handle: WorkspaceHandle
  apiId: EntityId
  method: import('../features/workspace/types.js').HttpMethod
  url: string
  headers: Array<{ name: string; value: string }>
  body: HttpRequestBody
}
export const HTTP_RESPONSE_LIMIT_MIB = 8
export type HttpResponse = { status: number; statusText: string; headers: string; body: string;
  bodyKind: 'json' | 'text' | 'binary'; contentType: string | null; durationMs: number; sizeBytes: number;
  downloadId?: EntityId;
  sent: { bodyBytes: number; generatedContentType: string | null } }
export type SaveHttpResponse = { handle: WorkspaceHandle; downloadId: EntityId }
export type HttpSaveStatus = 'saved' | 'cancelled'
export type DesktopResult<T> =
  | { requestId: EntityId; ok: true; data: T }
  | { requestId: EntityId; ok: false; error: DesktopError }

export type DocumentKind = 'workspace' | 'api' | 'environment'
export type StoredDocument<K extends DocumentKind = DocumentKind> = {
  kind: K
  id: EntityId
  /** 저장 포맷 v1의 JSON 원문. Main에서 스키마·파일명/ID·문서 간 관계를 검증합니다. */
  json: string
  hash: ContentHash
}

export type WorkspaceSnapshot = {
  revision: ContentHash
  workspace: StoredDocument<'workspace'>
  apis: StoredDocument<'api'>[]
  environments: StoredDocument<'environment'>[]
}

export type WorkspaceConnection = {
  handle: WorkspaceHandle
  /** 앱 사용자 데이터에 보관하는 로컬 폴더 식별자. Git 복제본별로 다르며 접근 권한으로 사용하지 않습니다. */
  localFolderId: EntityId
  workspaceId: EntityId
  name: string
}

export type WorkspaceSelection =
  | { status: 'cancelled' }
  | { status: 'opened'; connection: WorkspaceConnection; snapshot: WorkspaceSnapshot }

export type OpenWorkspace = { source: 'dialog' } | { source: 'recent'; localFolderId: EntityId }
export type PutDocument = {
  action: 'put'
  kind: DocumentKind
  id: EntityId
  /** 생성은 null로 파일 부재를 요구하며, 수정은 마지막으로 읽은 파일 해시를 요구합니다. */
  expectedHash: ContentHash | null
  json: string
}
export type DeleteDocument = {
  action: 'delete'
  kind: Exclude<DocumentKind, 'workspace'>
  id: EntityId
  expectedHash: ContentHash
}
export type SharedCell = { enabled: boolean; value?: string; secretRef?: string }
export type SharedVariable = { id: string; name: string; enabled: boolean; value: string }
export type SharedValues = {
  path: Record<string, SharedCell>; query: Record<string, SharedCell>; headers: Record<string, SharedCell>
  body: { fields: Record<string, string | { secretRef: string }>; enabled: Record<string, boolean> }
  multipart: Record<string, SharedCell>
  text?: string
  urlencoded?: Record<string, SharedCell>
  variables?: SharedVariable[]
}
export type SharedField = { id: string; name: string; type: import('../features/workspace/types.js').FieldType; required: boolean; description: string; arrayFormat?: 'repeat' | 'comma' }
export type SharedApi = {
  formatVersion: 1; id: string; name: string; method: import('../features/workspace/types.js').HttpMethod; url: string
  request: { path: SharedField[]; query: SharedField[]; headers: Pick<SharedField, 'id' | 'name'>[]; variables?: SharedVariable[]; auth?: import('../features/workspace/types.js').RequestAuth; body: { format: import('../features/workspace/types.js').RequestBodyFormat; json: import('../features/workspace/types.js').BodyField[]; multipart: SharedField[]; urlencoded?: SharedField[] } }
  response: { success: import('../features/workspace/types.js').BodyField[]; errors: import('../features/workspace/types.js').ErrorResponseExample[] }
  documentation: { description: string; requestExample: string; responseExample: string }
  defaultPresetId: string
  presets: Array<{ id: string; name: string; description: string; values: SharedValues }>
}
export type WorkspaceCommit = {
  handle: WorkspaceHandle
  /** 응답 유실 후에도 유지하는 저장 작업 UUID. requestId와 별개입니다. */
  operationId: EntityId
  expectedRevision: ContentHash
  /** 기존 API 저장에는 필수이며 컬렉션·폴더 트리 저장에서는 생략합니다. */
  selectedPresetId?: EntityId
  presetManagement?: true
  apiManagement?: { apiId: EntityId; sourceId?: EntityId }
  environmentManagement?: true
  changes: Array<PutDocument | DeleteDocument>
}

/** 새 API와 복제본은 저장된 공유 데이터만 사용합니다. */
export function managedApi(id: EntityId, presetId: EntityId, info: Pick<SharedApi, 'name' | 'method' | 'url'>, source?: SharedApi): SharedApi {
  if (source) {
    return { ...source, ...info, id, request: { ...source.request, headers: source.request.headers.map(({ id, name }) => ({ id, name })) } }
  }
  return { formatVersion: 1, id, ...info,
    request: { path: [], query: [], headers: [], body: { format: 'json', json: [], multipart: [] } },
    response: { success: [], errors: [] }, documentation: { description: '', requestExample: '', responseExample: '' },
    defaultPresetId: presetId, presets: [{ id: presetId, name: '입력 세트 1', description: '',
      values: { path: {}, query: {}, headers: {}, body: { fields: {}, enabled: {} }, multipart: {} } }] }
}
export type CommittedWorkspace = {
  operationId: EntityId
  revision: ContentHash
  documents: Array<{ kind: DocumentKind; id: EntityId; hash: ContentHash | null }>
  /** 파일 저장과 개인 DB는 별도 결과입니다. 이력 실패를 파일 저장 실패로 바꾸지 않습니다. */
  history: 'recorded' | 'not-required' | 'failed' | 'unknown'
  personalCleanup?: 'removed' | 'failed' | 'unknown'
}
export type CommitStatus =
  | { status: 'pending' }
  | { status: 'committed'; result: CommittedWorkspace }
  | { status: 'failed'; error: DesktopError }
  | { status: 'unknown' }

/** 개인 설정·초안은 열린 폴더/공간에 연결합니다. UI가 DB 경로나 저장 키를 조립하지 않습니다. */
export type PersonalScope = { kind: 'app' } | { kind: 'workspace'; handle: WorkspaceHandle }
export type DraftTarget = { kind: 'api'; apiId: EntityId } | { kind: 'preset'; apiId: EntityId; presetId: EntityId }
export type DraftKey = { handle: WorkspaceHandle; target: DraftTarget; editSessionId: EntityId }
export type DraftSummary = { target: DraftTarget; editSessionId: EntityId; revision: number; baseRevision: ContentHash; updatedAt: string }
export type PersonalRecord = {
  revision: number
  /** 실제 설정·초안 스키마와 비밀값 제거 규칙은 02.07에서 정의하고 저장 전에 검증합니다. */
  json: string
  updatedAt: string
}
export type SaveHistorySummary = { id: EntityId; apiId: EntityId; savedAt: string; presetName: string; method: string; url: string }

/** 후속 기능의 명세용 타입입니다. 구현·검증된 메서드만 DesktopBridge에 연결합니다. */
export type EditorPreferences = {
  openTabs: { apiId: EntityId; selectedPresetId: EntityId | null }[]
  activeApiId: EntityId | null
  editorViews: { apiId: EntityId; bodyView: 'fields' | 'json' }[]
}

export type RemoteWorkspacePreview = {
  apis: { id: EntityId; name: string; status: 'Updated' | 'New' | 'Deleted'; conflict: boolean }[]
  workspaceChanged: boolean
  environmentChanged: boolean
}
export type RemoteWorkspaceCheck = RemoteWorkspacePreview & { checkId: EntityId; localRevision: ContentHash }
export type ApplyRemoteWorkspace = { handle: WorkspaceHandle; checkId: EntityId; operationId: EntityId; apiId: EntityId | null }
export type GitLocalReview = {
  head: string
  revision: ContentHash
  files: { path: string; status: 'Updated' | 'New' | 'Deleted' }[]
}
export type GitLocalDiff = { patch: string; truncated: boolean }
export type GitLocalCommit = { handle: WorkspaceHandle; head: string; revision: ContentHash; paths: string[]; message: string }
export type GitPushReview = { checkId: EntityId; branch: string; head: string; commits: number }
export type GitAuthStatus = { origin: string; saved: boolean }

export type DesktopDataApi = {
  workspace: {
    mcpImportDecision: (request: DesktopRequest<McpImportDecision>) => Promise<DesktopResult<McpImportApproval>>
    mcpPreview: (request: DesktopRequest<{ handle: WorkspaceHandle }>) => Promise<DesktopResult<McpPreview | null>>
    mcpTest: (request: DesktopRequest<McpTestCommand>) => Promise<DesktopResult<McpTestState>>
    onMcpWorkspaceCreated: (listener: (selection: Extract<WorkspaceSelection, { status: 'opened' }>) => void) => () => void
    onMcpCollectionCreated: (listener: (handle: WorkspaceHandle) => void) => () => void
    mcpCopyConfig: (request: DesktopRequest<McpCopyConfigRequest>) => Promise<DesktopResult<null>>
    mcpConnection: (request: DesktopRequest<McpConnectionRequest>) => Promise<DesktopResult<McpConnection | null>>
    open: (request: DesktopRequest<OpenWorkspace>) => Promise<DesktopResult<WorkspaceSelection>>
    create: (request: DesktopRequest<{ name: string }>) => Promise<DesktopResult<WorkspaceSelection>>
    previewRemote: (request: DesktopRequest<{ handle: WorkspaceHandle }>) => Promise<DesktopResult<RemoteWorkspaceCheck>>
    applyRemote: (request: DesktopRequest<ApplyRemoteWorkspace>) => Promise<DesktopResult<{ preview: RemoteWorkspaceCheck; snapshot: WorkspaceSnapshot }>>
    reviewGitChanges: (request: DesktopRequest<{ handle: WorkspaceHandle }>) => Promise<DesktopResult<GitLocalReview>>
    readGitDiff: (request: DesktopRequest<{ handle: WorkspaceHandle; path: string; head: string; revision: ContentHash }>) => Promise<DesktopResult<GitLocalDiff>>
    commitGitChanges: (request: DesktopRequest<GitLocalCommit>) => Promise<DesktopResult<{ commitId: string; indexUpdated: boolean }>>
    reviewGitPush: (request: DesktopRequest<{ handle: WorkspaceHandle }>) => Promise<DesktopResult<GitPushReview>>
    pushGitChanges: (request: DesktopRequest<{ handle: WorkspaceHandle; checkId: EntityId }>) => Promise<DesktopResult<{ head: string }>>
    gitAuthStatus: (request: DesktopRequest<{ handle: WorkspaceHandle }>) => Promise<DesktopResult<GitAuthStatus>>
    updateGitAuth: (request: DesktopRequest<{ handle: WorkspaceHandle; origin: string; credentials: { username: string; token: string } | null }>) => Promise<DesktopResult<GitAuthStatus>>
    snapshot: (request: DesktopRequest<{ handle: WorkspaceHandle }>) => Promise<DesktopResult<WorkspaceSnapshot>>
    commit: (request: DesktopRequest<WorkspaceCommit>) => Promise<DesktopResult<CommittedWorkspace>>
    commitStatus: (request: DesktopRequest<{ handle: WorkspaceHandle; operationId: EntityId }>) => Promise<DesktopResult<CommitStatus>>
    changes: (request: DesktopRequest<{ handle: WorkspaceHandle; afterRevision: ContentHash }>) => Promise<DesktopResult<{ changed: boolean; revision: ContentHash }>>
    release: (request: DesktopRequest<{ handle: WorkspaceHandle }>) => Promise<DesktopResult<null>>
  }
  personal: {
    editorPreferences: (request: DesktopRequest<{ handle: WorkspaceHandle; settings?: EditorPreferences }>) => Promise<DesktopResult<EditorPreferences | null>>
    environmentSelection: (request: DesktopRequest<{ handle: WorkspaceHandle; selectedId?: EntityId | null }>) => Promise<DesktopResult<{ selectedId?: EntityId | null }>>
    preferences: (request: DesktopRequest<{ scope: PersonalScope }>) => Promise<DesktopResult<PersonalRecord | null>>
    savePreferences: (request: DesktopRequest<{ scope: PersonalScope; expectedRevision: number | null; json: string }>) => Promise<DesktopResult<PersonalRecord>>
    drafts: (request: DesktopRequest<{ handle: WorkspaceHandle; apiId: EntityId }>) => Promise<DesktopResult<DraftSummary[]>>
    draft: (request: DesktopRequest<DraftKey>) => Promise<DesktopResult<(PersonalRecord & { baseRevision: ContentHash }) | null>>
    saveDraft: (request: DesktopRequest<DraftKey & { expectedRevision: number | null; baseRevision: ContentHash; json: string }>) => Promise<DesktopResult<PersonalRecord>>
    removeDraft: (request: DesktopRequest<DraftKey & { expectedRevision: number }>) => Promise<DesktopResult<null>>
    history: (request: DesktopRequest<{ handle: WorkspaceHandle; apiId: EntityId; beforeId: EntityId | null; limit: number }>) => Promise<DesktopResult<{ items: SaveHistorySummary[]; nextBeforeId: EntityId | null }>>
    historyEntry: (request: DesktopRequest<{ handle: WorkspaceHandle; apiId: EntityId; historyId: EntityId }>) => Promise<DesktopResult<{ summary: SaveHistorySummary; json: string }>>
  }
}
