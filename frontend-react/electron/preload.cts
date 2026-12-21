import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopRequest, DesktopResult, WorkspaceSelection, WorkspaceSnapshot } from '../src/types/desktopData.js'
import type { DesktopBridge } from '../src/types/desktop.js'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const hashPattern = /^sha256:[0-9a-f]{64}$/
function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}
function uuid(value: unknown): value is string { return typeof value === 'string' && uuidPattern.test(value) }
function keys(value: Record<string, unknown>, names: string[]): boolean { return Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name)) }
function snapshot(value: unknown): value is WorkspaceSnapshot {
  if (!plain(value) || !keys(value, ['revision', 'workspace', 'apis', 'environments']) || typeof value.revision !== 'string' || !hashPattern.test(value.revision)
    || !Array.isArray(value.apis) || !Array.isArray(value.environments) || value.apis.length + value.environments.length > 999) { return false }
  let bytes = 0
  const document = (data: unknown, kind: string) => {
    if (!plain(data) || !keys(data, ['kind', 'id', 'json', 'hash']) || data.kind !== kind || !uuid(data.id)
      || typeof data.json !== 'string' || typeof data.hash !== 'string' || !hashPattern.test(data.hash)) { return false }
    const size = new TextEncoder().encode(data.json).byteLength
    bytes += size
    return size <= 8 * 1024 * 1024 && bytes <= 64 * 1024 * 1024
  }
  return document(value.workspace, 'workspace') && value.apis.every(doc => document(doc, 'api')) && value.environments.every(doc => document(doc, 'environment'))
}
function selection(value: unknown): value is WorkspaceSelection {
  if (!plain(value)) { return false }
  if (value.status === 'cancelled') { return keys(value, ['status']) }
  if (value.status !== 'opened' || !keys(value, ['status', 'connection', 'snapshot']) || !plain(value.connection)) { return false }
  const connection = value.connection
  return keys(connection, ['handle', 'localFolderId', 'workspaceId', 'name']) && uuid(connection.handle) && uuid(connection.localFolderId)
    && uuid(connection.workspaceId) && typeof connection.name === 'string' && snapshot(value.snapshot) && value.snapshot.workspace.id === connection.workspaceId
}
const errorCodes = new Set(['INVALID_REQUEST', 'ACCESS_DENIED', 'WORKSPACE_NOT_OPEN', 'WORKSPACE_NOT_FOUND', 'WORKSPACE_ALREADY_EXISTS', 'DOCUMENT_INVALID', 'GIT_MERGE_CONFLICT', 'FORMAT_UNSUPPORTED', 'PATH_NOT_ALLOWED', 'FILE_CONFLICT', 'FILE_READ_FAILED', 'FILE_WRITE_FAILED', 'PAYLOAD_TOO_LARGE', 'BUSY', 'OPERATION_ID_REUSED', 'WORKSPACE_RECOVERY_REQUIRED', 'DATABASE_UNAVAILABLE', 'DATABASE_WORKER_STOPPED', 'DATABASE_VERSION_UNSUPPORTED', 'DATABASE_WRITE_FAILED', 'RECORD_CONFLICT', 'INTERNAL_ERROR', 'NOT_FOUND', 'HTTP_CANCELLED', 'HTTP_TIMEOUT', 'HTTP_NETWORK_FAILED', 'HTTP_RESPONSE_TOO_LARGE'])
function committed(value: unknown): boolean {
  return plain(value) && (keys(value, ['operationId', 'revision', 'documents', 'history'])
    || keys(value, ['operationId', 'revision', 'documents', 'history', 'personalCleanup'])
      && ['removed', 'failed', 'unknown'].includes(String(value.personalCleanup)))
    && uuid(value.operationId) && typeof value.revision === 'string' && hashPattern.test(value.revision)
    && ['recorded', 'not-required', 'failed', 'unknown'].includes(String(value.history)) && Array.isArray(value.documents) && value.documents.length <= 1000
    && value.documents.every(document => plain(document) && keys(document, ['kind', 'id', 'hash']) && ['workspace', 'api', 'environment'].includes(String(document.kind)) && uuid(document.id)
      && (document.hash === null || typeof document.hash === 'string' && hashPattern.test(document.hash)))
}
function commitStatus(value: unknown): boolean {
  if (!plain(value)) { return false }
  if (value.status === 'pending' || value.status === 'unknown') { return keys(value, ['status']) }
  if (value.status === 'committed') { return keys(value, ['status', 'result']) && committed(value.result) }
  return value.status === 'failed' && keys(value, ['status', 'error']) && plain(value.error) && keys(value.error, ['code', 'message'])
    && errorCodes.has(String(value.error.code)) && typeof value.error.message === 'string' && value.error.message.length <= 512
}
function gitAuthStatus(value: unknown): boolean {
  return plain(value) && keys(value, ['origin', 'saved']) && typeof value.saved === 'boolean'
    && typeof value.origin === 'string' && value.origin.startsWith('https://') && value.origin.length <= 4096
}
/** 고정 채널만 호출하고 응답의 추적 ID·형식을 확인합니다. 네이티브 선택 대기에는 timeout을 두지 않습니다. */
async function workspaceCall<T>(channel: 'workspace:mcp-copy-config' | 'workspace:mcp-connection' | 'workspace:mcp-preview' | 'workspace:mcp-import-decision' | 'workspace:mcp-test' | 'workspace:open' | 'workspace:create' | 'workspace:snapshot' | 'workspace:preview-remote' | 'workspace:apply-remote' | 'workspace:review-git-changes' | 'workspace:read-git-diff' | 'workspace:commit-git-changes' | 'workspace:review-git-push' | 'workspace:push-git-changes' | 'workspace:git-auth-status' | 'workspace:update-git-auth' | 'workspace:release' | 'workspace:commit' | 'workspace:commit-status' | 'personal:history' | 'personal:history-entry' | 'personal:environment-selection' | 'personal:editor-preferences' | 'http:execute' | 'http:cancel' | 'http:save-response' | 'document:save-xlsx', request: DesktopRequest<unknown>, validate: (value: unknown) => boolean): Promise<DesktopResult<T>> {
  const requestId = plain(request) && uuid(request.requestId) ? request.requestId : crypto.randomUUID()
  const fail = (code: 'INVALID_REQUEST' | 'IPC_UNAVAILABLE' | 'IPC_TIMEOUT'): DesktopResult<T> => ({ requestId, ok: false, error: { code, message: code === 'INVALID_REQUEST' ? '작업 폴더 요청을 확인해 주세요.' : code === 'IPC_TIMEOUT' ? '작업 폴더 응답을 확인할 수 없습니다. 다시 조회해 주세요.' : '작업 폴더 연결을 확인할 수 없습니다.' } })
  if (!plain(request) || !keys(request, ['requestId', 'payload']) || !uuid(request.requestId)) { return fail('INVALID_REQUEST') }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const response: unknown = await Promise.race([
      ipcRenderer.invoke(channel, request),
      new Promise<DesktopResult<T>>(resolve => { if (channel !== 'workspace:open' && channel !== 'workspace:create' && channel !== 'workspace:update-git-auth' && channel !== 'http:save-response' && channel !== 'document:save-xlsx') { timer = setTimeout(() => resolve(fail('IPC_TIMEOUT')), channel === 'workspace:preview-remote' || channel === 'workspace:review-git-push' || channel === 'workspace:push-git-changes' ? 90000 : channel === 'http:execute' ? 35000 : channel === 'workspace:commit' ? 30000 : 15000) } }),
    ])
    if (!plain(response) || response.requestId !== requestId || typeof response.ok !== 'boolean') { return fail('IPC_UNAVAILABLE') }
    if (response.ok) {
      if (!keys(response, ['requestId', 'ok', 'data']) || !validate(response.data)) { return fail('IPC_UNAVAILABLE') }
    } else if (!keys(response, ['requestId', 'ok', 'error']) || !plain(response.error) || !keys(response.error, ['code', 'message'])
      || typeof response.error.code !== 'string' || (!errorCodes.has(response.error.code) && response.error.code !== 'IPC_TIMEOUT')
      || typeof response.error.message !== 'string' || response.error.message.length > 512) { return fail('IPC_UNAVAILABLE') }
    return response as DesktopResult<T>
  } catch { return fail('IPC_UNAVAILABLE') } finally { clearTimeout(timer) }
}

function remoteCheck(value: unknown): boolean {
  return plain(value)
    && keys(value, ['apis', 'workspaceChanged', 'environmentChanged', 'checkId', 'localRevision'])
    && uuid(value.checkId) && typeof value.localRevision === 'string' && hashPattern.test(value.localRevision)
    && typeof value.workspaceChanged === 'boolean' && typeof value.environmentChanged === 'boolean'
    && Array.isArray(value.apis) && value.apis.length <= 2000
    && value.apis.every(item => plain(item) && keys(item, ['id', 'name', 'status', 'conflict'])
      && uuid(item.id) && typeof item.name === 'string' && item.name.length <= 200
      && ['Updated', 'New', 'Deleted'].includes(String(item.status)) && typeof item.conflict === 'boolean')
}

function mcpChanges(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 200 && value.every(change => plain(change) && typeof change.field === 'string'
    && (change.previous === null || typeof change.previous === 'string') && (change.proposed === null || typeof change.proposed === 'string'))
}

function mcpApproval(value: unknown): boolean {
  return plain(value) && ['pending_approval', 'applying', 'applied', 'rejected', 'failed'].includes(String(value.status))
    && Array.isArray(value.selections) && value.selections.length <= 50 && value.selections.every(item => plain(item)
      && uuid(item.candidateId) && uuid(item.apiId) && ['add', 'update'].includes(String(item.action))
      && (item.previousName === undefined || typeof item.previousName === 'string')
      && (item.previousPath === undefined || typeof item.previousPath === 'string')
      && (item.previousMethod === undefined || typeof item.previousMethod === 'string') && mcpChanges(item.changes))
    && Array.isArray(value.issues) && value.issues.length <= 50 && value.issues.every(issue => plain(issue)
      && uuid(issue.candidateId) && typeof issue.message === 'string')
    && (value.error === undefined || typeof value.error === 'string')
    && (value.apiIds === undefined || (Array.isArray(value.apiIds) && value.apiIds.length <= 50 && value.apiIds.every(uuid)))
}

const workspaceBridge: DesktopBridge['workspace'] = {
  onMcpWorkspaceCreated(listener) {
    const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
      if (selection(value) && value.status === 'opened') { listener(value) }
    }
    ipcRenderer.on('workspace:mcp-created', receive)
    return () => { ipcRenderer.removeListener('workspace:mcp-created', receive) }
  },
  onMcpCollectionCreated(listener) {
    const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
      if (uuid(value)) { listener(value as string) }
    }
    ipcRenderer.on('workspace:mcp-collection-created', receive)
    return () => { ipcRenderer.removeListener('workspace:mcp-collection-created', receive) }
  },
  mcpTest: request => workspaceCall('workspace:mcp-test', request, value => plain(value)
    && (value.policy === null || (plain(value.policy) && uuid(value.policy.environmentId) && typeof value.policy.origin === 'string'))
    && (value.job === null || (plain(value.job) && uuid(value.job.approvalId) && uuid(value.job.apiId) && uuid(value.job.environmentId)
      && uuid(value.job.presetId) && typeof value.job.revision === 'string' && hashPattern.test(value.job.revision)
      && ['apiName', 'method', 'environmentName', 'presetName', 'origin'].every(key => typeof (value.job as Record<string, unknown>)[key] === 'string')
      && (value.job.path === null || typeof value.job.path === 'string')
      && (value.job.failureCode === undefined || typeof value.job.failureCode === 'string')
      && ['preparing', 'pending_approval', 'running', 'completed', 'rejected', 'failed'].includes(String(value.job.status))))),
  mcpImportDecision: request => workspaceCall('workspace:mcp-import-decision', request, mcpApproval),
  mcpPreview: request => workspaceCall('workspace:mcp-preview', request, value => value === null || (plain(value)
    && uuid(value.previewId) && uuid(value.collectionId) && typeof value.collectionName === 'string'
    && typeof value.revision === 'string' && hashPattern.test(value.revision)
    && (value.approval === undefined || mcpApproval(value.approval))
    && Array.isArray(value.items) && value.items.length <= 50 && value.items.every(item => plain(item)
      && uuid(item.candidateId) && typeof item.name === 'string' && typeof item.method === 'string' && typeof item.path === 'string'
      && ['new', 'changed', 'unchanged', 'conflict'].includes(String(item.status))
      && plain(item.source) && typeof item.source.file === 'string' && typeof item.source.line === 'number'
      && mcpChanges(item.changes)
      && Array.isArray(item.reviewNotes) && item.reviewNotes.every(note => typeof note === 'string')
      && Array.isArray(item.matches) && item.matches.every(match => plain(match) && uuid(match.apiId) && typeof match.name === 'string'
        && typeof match.method === 'string' && (match.path === null || typeof match.path === 'string'))))),
  mcpCopyConfig: request => workspaceCall('workspace:mcp-copy-config', request, value => value === null),
  mcpConnection: request => workspaceCall('workspace:mcp-connection', request, value => value === null || (plain(value)
    && keys(value, ['url', 'token']) && typeof value.url === 'string' && /^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/.test(value.url)
    && typeof value.token === 'string' && /^[0-9a-f]{64}$/.test(value.token))),
  open: request => workspaceCall('workspace:open', request, selection),
  create: request => workspaceCall('workspace:create', request, selection),
  previewRemote: request => workspaceCall('workspace:preview-remote', request, remoteCheck),
  applyRemote: request => workspaceCall('workspace:apply-remote', request, value => plain(value)
    && keys(value, ['preview', 'snapshot']) && remoteCheck(value.preview) && snapshot(value.snapshot)
    && plain(value.preview) && value.preview.localRevision === value.snapshot.revision),
  snapshot: request => workspaceCall('workspace:snapshot', request, snapshot),
  reviewGitChanges: request => workspaceCall('workspace:review-git-changes', request, value => plain(value)
    && keys(value, ['head', 'revision', 'files']) && typeof value.head === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value.head)
    && typeof value.revision === 'string' && hashPattern.test(value.revision) && Array.isArray(value.files) && value.files.length <= 2000
    && value.files.every(file => plain(file) && keys(file, ['path', 'status'])
      && typeof file.path === 'string' && /^(?:workspace\.json|(?:apis|environments)\/[0-9a-f-]{36}\.json)$/.test(file.path)
      && ['Updated', 'New', 'Deleted'].includes(String(file.status)))),
  readGitDiff: request => workspaceCall('workspace:read-git-diff', request, value => plain(value)
    && keys(value, ['patch', 'truncated']) && typeof value.patch === 'string' && value.patch.length <= 96 * 1024
    && typeof value.truncated === 'boolean'),
  commitGitChanges: request => workspaceCall('workspace:commit-git-changes', request, value => plain(value)
    && keys(value, ['commitId', 'indexUpdated']) && typeof value.commitId === 'string'
    && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value.commitId) && typeof value.indexUpdated === 'boolean'),
  reviewGitPush: request => workspaceCall('workspace:review-git-push', request, value => plain(value)
    && keys(value, ['checkId', 'branch', 'head', 'commits']) && uuid(value.checkId)
    && typeof value.branch === 'string' && value.branch.length <= 1024 && typeof value.head === 'string'
    && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value.head) && Number.isInteger(value.commits)
    && Number(value.commits) >= 0 && Number(value.commits) <= 100),
  pushGitChanges: request => workspaceCall('workspace:push-git-changes', request, value => plain(value)
    && keys(value, ['head']) && typeof value.head === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value.head)),
  gitAuthStatus: request => workspaceCall('workspace:git-auth-status', request, gitAuthStatus),
  updateGitAuth: request => workspaceCall('workspace:update-git-auth', request, gitAuthStatus),
  commit: request => workspaceCall('workspace:commit', request, committed),
  commitStatus: request => workspaceCall('workspace:commit-status', request, commitStatus),
  release: request => workspaceCall('workspace:release', request, value => value === null),
}
function historySummary(value: unknown, apiId: string) {
  return plain(value) && keys(value, ['id', 'apiId', 'savedAt', 'presetName', 'method', 'url']) && uuid(value.id)
    && uuid(value.apiId) && value.apiId === apiId && typeof value.savedAt === 'string' && Number.isFinite(Date.parse(value.savedAt))
    && typeof value.presetName === 'string' && typeof value.url === 'string' && typeof value.method === 'string'
    && ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(value.method)
}
const personalBridge: DesktopBridge['personal'] = {
  editorPreferences: request => workspaceCall('personal:editor-preferences', request, value => value === null || (
    plain(value) && keys(value, ['openTabs', 'activeApiId', 'editorViews'])
    && (value.activeApiId === null || uuid(value.activeApiId))
    && Array.isArray(value.openTabs) && value.openTabs.length <= 200
    && value.openTabs.every(item => plain(item) && keys(item, ['apiId', 'selectedPresetId'])
      && uuid(item.apiId) && (item.selectedPresetId === null || uuid(item.selectedPresetId)))
    && Array.isArray(value.editorViews) && value.editorViews.length <= 200
    && value.editorViews.every(item => plain(item) && keys(item, ['apiId', 'bodyView'])
      && uuid(item.apiId) && (item.bodyView === 'fields' || item.bodyView === 'json'))
  )),
  environmentSelection: request => workspaceCall('personal:environment-selection', request, value => plain(value)
    && (keys(value, []) || keys(value, ['selectedId']) && (value.selectedId === null || uuid(value.selectedId)))),
  history: request => workspaceCall('personal:history', request, value => plain(value) && keys(value, ['items', 'nextBeforeId'])
    && Array.isArray(value.items) && value.items.length <= 100 && value.items.every(item => historySummary(item, request.payload.apiId))
    && (value.nextBeforeId === null || uuid(value.nextBeforeId))),
  historyEntry: request => workspaceCall('personal:history-entry', request, value => plain(value) && keys(value, ['summary', 'json'])
    && historySummary(value.summary, request.payload.apiId) && plain(value.summary) && value.summary.id === request.payload.historyId
    && typeof value.json === 'string' && new TextEncoder().encode(value.json).byteLength <= 8 * 1024 * 1024),
}
// 샌드박스 Preload는 로컬 모듈을 런타임에서 불러올 수 없으므로 Main의 상한에 맞춰 검사합니다.
const maxResponseBytes = 8 * 1024 * 1024
const httpBridge: DesktopBridge['http'] = {
  execute: request => workspaceCall('http:execute', request, value => plain(value)
    && keys(value, ['status', 'statusText', 'headers', 'body', 'bodyKind', 'contentType', 'durationMs', 'sizeBytes', 'sent',
      ...(value.bodyKind === 'binary' ? ['downloadId'] : [])])
    && (value.bodyKind !== 'binary' || uuid(value.downloadId))
    && typeof value.status === 'number' && Number.isInteger(value.status) && value.status >= 100 && value.status <= 999
    && typeof value.statusText === 'string' && value.statusText.length <= 16384
    && typeof value.headers === 'string' && value.headers.length <= 32768
    && (value.bodyKind === 'json' || value.bodyKind === 'text' || value.bodyKind === 'binary')
    && (value.contentType === null || typeof value.contentType === 'string' && value.contentType.length <= 16384)
    && typeof value.body === 'string' && value.body.length <= maxResponseBytes
    && (value.bodyKind !== 'binary' || value.body === '')
    && typeof value.sizeBytes === 'number' && Number.isInteger(value.sizeBytes) && value.sizeBytes >= 0 && value.sizeBytes <= maxResponseBytes
    && typeof value.durationMs === 'number' && Number.isInteger(value.durationMs) && value.durationMs >= 0
    && plain(value.sent) && keys(value.sent, ['bodyBytes', 'generatedContentType'])
    && typeof value.sent.bodyBytes === 'number' && Number.isInteger(value.sent.bodyBytes) && value.sent.bodyBytes >= 0 && value.sent.bodyBytes <= 8 * 1024 * 1024
    && (value.sent.generatedContentType === null || typeof value.sent.generatedContentType === 'string' && value.sent.generatedContentType.length <= 256)),
  cancel: request => workspaceCall('http:cancel', request, value => typeof value === 'boolean'),
  saveResponse: request => workspaceCall('http:save-response', request, value => value === 'saved' || value === 'cancelled'),
}
const bridge: DesktopBridge = {
  saveApiDocument: request => workspaceCall('document:save-xlsx', request, value => value === 'saved' || value === 'cancelled'),
  workspace: Object.freeze(workspaceBridge),
  personal: Object.freeze(personalBridge),
  http: Object.freeze(httpBridge),
  versions: Object.freeze({ electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome }),
  onCloseRequested(listener) {
    const receive = (_event: Electron.IpcRendererEvent, requestId: unknown) => {
      if (typeof requestId === 'string') { listener(requestId) }
    }
    ipcRenderer.on('app:close-request', receive)
    return () => { ipcRenderer.removeListener('app:close-request', receive) }
  },
  respondToClose(requestId, state) {
    ipcRenderer.send('app:close-state', requestId, { dirty: state.dirty, running: state.running })
  },
}

contextBridge.exposeInMainWorld('apidocDesktop', bridge)
