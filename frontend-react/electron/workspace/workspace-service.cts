import { randomUUID } from 'node:crypto'
import type { CommitStatus, CommittedWorkspace, DesktopDataApi, DesktopResult, EditorPreferences, PutDocument, SharedApi, WorkspaceCommit, WorkspaceConnection, WorkspaceSelection, WorkspaceSnapshot } from '../../src/types/desktopData.js'
import { managedApi } from '../../src/types/desktopData.js'
import type { PersonalDatabase } from '../personal-data/personal-database.cjs'
import { PersonalDatabaseError } from '../personal-data/personal-database-contract.cjs'
import { object, text, uuid, validatePreferences } from '../personal-data/personal-data-validation.cjs'
import { createWorkspaceFiles, readWorkspaceSnapshot, selectWorkspaceRoot } from './workspace-files.cjs'
import type { WorkspaceRoot } from './workspace-files.cjs'
import { validateApiEdit, WorkspaceError } from './workspace-format.cjs'
import { WorkspaceWriter } from './workspace-writer.cjs'
import { isHash } from './workspace-write-journal.cjs'
import { commitGitSelection, compareRemoteWorkspace, fetchRemoteWorkspace, gitRemoteOrigin, planRemoteApply, prepareGitPush, readGitDiff, reviewGitChanges, workspaceBundle, type CheckedGitPush, type RemoteWorkspaceSource } from './workspace-git.cjs'
import type { WorkspaceGitAuth } from './workspace-git-auth.cjs'
import { stableJson } from './workspace-write-files.cjs'
import { executeHttp } from '../request-runner/http-execution.cjs'
import { responseFilename, writeResponseFile } from '../request-runner/http-response-file.cjs'

export type WorkspaceOwner = { windowId: number; frame: object }
type RecoveryChoice = 'complete' | 'rollback' | 'cancel'
type Connection = { owner: WorkspaceOwner; root: WorkspaceRoot; connection: WorkspaceConnection }
type TreeNode = { id: string; apiIds: string[] }
type CollectionTree = Array<TreeNode & { folders: TreeNode[] }>

function treeReferences(collections: CollectionTree) {
  const parents = new Set<string>()
  const apiParents = new Map<string, string>()
  for (const collection of collections) {
    for (const node of [collection, ...collection.folders]) {
      const parent = `${node === collection ? 'collection' : 'folder'}:${node.id}`
      parents.add(parent)
      for (const id of node.apiIds) { apiParents.set(id, parent) }
    }
  }
  return { parents, apiParents }
}

function withoutApi(collections: CollectionTree, apiId: string) {
  return collections.map(collection => ({ ...collection, apiIds: collection.apiIds.filter(id => id !== apiId),
    folders: collection.folders.map(folder => ({ ...folder, apiIds: folder.apiIds.filter(id => id !== apiId) })) }))
}
export type WorkspaceBridge = Pick<DesktopDataApi['workspace'], 'open' | 'create' | 'snapshot' | 'release' | 'commit' | 'commitStatus'>

/** Main만 네이티브 선택 경로를 공급합니다. Renderer 요청에는 경로를 받지 않습니다. */
export class WorkspaceService {
  private readonly connections = new Map<string, Connection>()
  private readonly selecting = new Set<number>()
  private readonly writes = new Set<Promise<unknown>>()
  private preferencesQueue: Promise<unknown> = Promise.resolve()
  private readonly runningHttp = new Map<number, { handle: unknown; executionId: unknown; controller: AbortController }>()
  private readonly savingResponses = new Set<number>()
  private readonly binaryResponses = new Map<string, { handle: string; bytes: Buffer; filename: string }>()
  private readonly results = new Map<string, CommittedWorkspace>()
  constructor(private readonly database: PersonalDatabase, private readonly selectFolder: (owner: WorkspaceOwner, title?: string) => Promise<string | null>, private readonly isCurrent: (owner: WorkspaceOwner) => boolean,
    private readonly writer?: WorkspaceWriter, private readonly chooseRecovery?: (owner: WorkspaceOwner, name: string) => Promise<RecoveryChoice>,
    private readonly gitAuth?: WorkspaceGitAuth) {}
  releaseOwner(windowId: number): void {
    for (const [handle, item] of this.connections) {
      if (item.owner.windowId === windowId) { this.releaseConnection(handle) }
    }
  }
  private releaseConnection(handle: string): void {
    if (this.remotePreview?.handle === handle) { this.remotePreview = undefined }
    if (this.checkedPush?.handle === handle) { this.checkedPush = undefined }
    const owner = this.connections.get(handle)?.owner
    const running = owner && this.runningHttp.get(owner.windowId)
    if (running?.handle === handle) { running.controller.abort() }
    this.connections.delete(handle)
    for (const [id, response] of this.binaryResponses) {
      if (response.handle === handle) { this.binaryResponses.delete(id) }
    }
  }
  private assertOwner(owner: WorkspaceOwner): void { if (!this.isCurrent(owner)) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') } }
  private connection(owner: WorkspaceOwner, handle: unknown): Connection {
    uuid(handle); this.assertOwner(owner)
    const item = this.connections.get(handle)
    if (!item || item.owner.windowId !== owner.windowId || item.owner.frame !== owner.frame) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
    return item
  }
  private async selectingFolder<T>(owner: WorkspaceOwner, action: () => Promise<T>): Promise<T> {
    this.assertOwner(owner)
    if (this.selecting.has(owner.windowId)) { throw new WorkspaceError('BUSY') }
    this.selecting.add(owner.windowId)
    try { return await action() } finally { this.selecting.delete(owner.windowId) }
  }
  private async connect(owner: WorkspaceOwner, root: WorkspaceRoot, snapshot: Awaited<ReturnType<typeof readWorkspaceSnapshot>>, expectedWorkspaceId?: string): Promise<WorkspaceSelection> {
    this.assertOwner(owner)
    const workspace = JSON.parse(snapshot.workspace.json) as { id: string; name: string }
    if (expectedWorkspaceId && workspace.id !== expectedWorkspaceId) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
    const local = await this.database.personal.rememberWorkspace({ canonicalPath: root.canonicalPath, pathKey: root.canonicalPath, workspaceId: workspace.id, displayName: workspace.name })
    this.assertOwner(owner)
    const existing = [...this.connections.values()].find(item => item.owner.windowId === owner.windowId && item.owner.frame === owner.frame && item.connection.localFolderId === local.localFolderId && item.connection.workspaceId === local.workspaceId)
    const connection = existing?.connection ?? { handle: randomUUID(), ...local, name: workspace.name }
    if (!existing) { this.connections.set(connection.handle, { owner, root, connection }) }
    return { status: 'opened', connection: { ...connection, name: workspace.name }, snapshot }
  }
  open(owner: WorkspaceOwner, input: unknown): Promise<WorkspaceSelection> {
    return this.selectingFolder(owner, () => this.openSelected(owner, input))
  }
  private async openSelected(owner: WorkspaceOwner, input: unknown): Promise<WorkspaceSelection> {
    const data = object(input, ['source', 'localFolderId'], ['source'])
    let selected: string | null
    let expectedWorkspaceId: string | undefined
    if (data.source === 'dialog') { object(data, ['source']); selected = await this.selectFolder(owner) }
    else {
      if (data.source !== 'recent') { throw new WorkspaceError('INVALID_REQUEST') }
      uuid(data.localFolderId); this.assertOwner(owner)
      const recent = await this.database.personal.workspacePath({ localFolderId: data.localFolderId })
      selected = recent.canonicalPath; expectedWorkspaceId = recent.workspaceId
    }
    this.assertOwner(owner)
    if (selected === null) { return { status: 'cancelled' } }
    const root = await selectWorkspaceRoot(selected)
    if (!await this.recoverBeforeOpen(owner, root, expectedWorkspaceId)) { return { status: 'cancelled' } }
    return this.connect(owner, root, await readWorkspaceSnapshot(root), expectedWorkspaceId)
  }
  /** 공유 파일이 부분 변경된 상태에서도 개인 DB의 경로 연결로 저널을 찾습니다. */
  private async recoverBeforeOpen(owner: WorkspaceOwner, root: WorkspaceRoot, expectedWorkspaceId?: string): Promise<boolean> {
    if (!this.writer) { return true }
    const known = await this.database.personal.workspaceByPath({ canonicalPath: root.canonicalPath })
    if (!known) { return true }
    if (expectedWorkspaceId && expectedWorkspaceId !== known.workspaceId) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
    const scope = { root, ...known }
    const operations = await this.writer.pending(scope)
    this.assertOwner(owner)
    if (operations.length === 0) { return true }
    if (operations.length !== 1 || !this.chooseRecovery) { throw new WorkspaceError('WORKSPACE_RECOVERY_REQUIRED') }
    const choice = await this.chooseRecovery(owner, known.displayName)
    this.assertOwner(owner)
    if (choice === 'cancel') { return false }
    const task = this.writer.recover(scope, operations[0], choice)
    this.writes.add(task)
    try {
      const result = await task
      if (result.status !== (choice === 'complete' ? 'committed' : 'failed')) { throw new WorkspaceError('WORKSPACE_RECOVERY_REQUIRED') }
      this.assertOwner(owner)
      return true
    } finally { this.writes.delete(task) }
  }
  create(owner: WorkspaceOwner, input: unknown, assertCurrent?: () => void): Promise<WorkspaceSelection> {
    return this.selectingFolder(owner, () => this.createSelected(owner, input, assertCurrent))
  }
  private async createSelected(owner: WorkspaceOwner, input: unknown, assertCurrent?: () => void): Promise<WorkspaceSelection> {
    const data = object(input, ['name']); text(data.name)
    const name = data.name.trim()
    if (!name || name.length > 200) { throw new WorkspaceError('INVALID_REQUEST') }
    const selected = await this.selectFolder(owner, assertCurrent ? `MCP 작업 공간 ‘${name}’ 저장 폴더 선택` : undefined)
    this.assertOwner(owner)
    if (selected === null) { return { status: 'cancelled' } }
    const root = await selectWorkspaceRoot(selected)
    this.assertOwner(owner)
    assertCurrent?.()
    return this.connect(owner, root, await createWorkspaceFiles(root, name))
  }
  assertWorkspaceHandle(owner: WorkspaceOwner, handle: unknown): asserts handle is string {
    this.connection(owner, handle)
  }
  async snapshot(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle'])
    const item = this.connection(owner, data.handle)
    const snapshot = await readWorkspaceSnapshot(item.root)
    this.assertOwner(owner)
    if (snapshot.workspace.id !== item.connection.workspaceId) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
    return snapshot
  }
  private readonly remoteChecks = new Set<string>()
  private readonly authorizeGit = async (origin: string) => this.gitAuth?.authorization(origin)
  private checkedPush?: { handle: string; checkId: string; target: CheckedGitPush }
  private remotePreview?: { checkId: string; handle: string; revision: WorkspaceSnapshot['revision']; source: RemoteWorkspaceSource; appliedManifest?: string }

  async gitAuthStatus(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle'])
    const item = this.connection(owner, data.handle)
    const origin = await gitRemoteOrigin(item.root.canonicalPath)
    const saved = await this.gitAuth?.isSaved(origin) ?? false
    this.connection(owner, data.handle)
    return { origin, saved }
  }

  updateGitAuth(owner: WorkspaceOwner, input: unknown) {
    const task = this.changeGitAuth(owner, input)
    this.writes.add(task)
    void task.finally(() => this.writes.delete(task)).catch(() => {})
    return task
  }

  private async changeGitAuth(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle', 'origin', 'credentials'])
    const item = this.connection(owner, data.handle)
    const key = item.connection.localFolderId
    const auth = this.gitAuth
    if (!auth) { throw new WorkspaceError('FILE_WRITE_FAILED', 'OS 암호화 저장소를 사용할 수 없습니다.') }
    if (this.remoteChecks.has(key)) { throw new WorkspaceError('BUSY', 'Git 작업이 진행 중입니다.') }
    this.remoteChecks.add(key)
    try {
      const origin = await gitRemoteOrigin(item.root.canonicalPath)
      this.connection(owner, data.handle)
      if (origin !== data.origin) { throw new WorkspaceError('FILE_CONFLICT', 'HTTPS origin이 변경됐습니다. Git 인증 설정을 다시 열어 주세요.') }
      if (data.credentials === null) {
        await auth.remove(origin)
      } else {
        const { username, token } = object(data.credentials, ['username', 'token'])
        await auth.save(origin, username, token)
      }
      if (this.checkedPush?.target.url === origin) { this.checkedPush = undefined }
      return { origin, saved: data.credentials !== null }
    } finally { this.remoteChecks.delete(key) }
  }

  async reviewGitChanges(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle'])
    const item = this.connection(owner, data.handle)
    const snapshot = await this.snapshot(owner, input)
    const result = await reviewGitChanges(item.root.canonicalPath, snapshot)
    this.connection(owner, data.handle)
    return result
  }

  async readGitDiff(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle', 'path', 'head', 'revision'])
    text(data.path); text(data.head)
    if (!isHash(data.revision)) { throw new WorkspaceError('INVALID_REQUEST') }
    const item = this.connection(owner, data.handle)
    const snapshot = await this.snapshot(owner, { handle: data.handle })
    if (snapshot.revision !== data.revision) { throw new WorkspaceError('FILE_CONFLICT') }
    const result = await readGitDiff(item.root.canonicalPath, snapshot, data.path, data.head)
    this.connection(owner, data.handle)
    return result
  }

  async reviewGitPush(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle'])
    const item = this.connection(owner, data.handle)
    const key = item.connection.localFolderId
    if (this.remoteChecks.has(key)) { throw new WorkspaceError('BUSY', 'Git 작업이 진행 중입니다.') }
    this.remoteChecks.add(key)
    try {
      this.checkedPush = undefined
      const target = await prepareGitPush(item.root.canonicalPath, item.connection.workspaceId, undefined, undefined, this.authorizeGit)
      this.connection(owner, data.handle)
      const checkId = randomUUID()
      this.checkedPush = { handle: item.connection.handle, checkId, target }
      return { checkId, branch: target.branch.slice('refs/heads/'.length), head: target.headId, commits: target.commits }
    } finally { this.remoteChecks.delete(key) }
  }

  pushGitChanges(owner: WorkspaceOwner, input: unknown) {
    const task = this.pushCheckedGitBranch(owner, input)
    this.writes.add(task)
    void task.finally(() => this.writes.delete(task)).catch(() => {})
    return task
  }

  private async pushCheckedGitBranch(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle', 'checkId'])
    uuid(data.checkId)
    const item = this.connection(owner, data.handle)
    const checked = this.checkedPush
    if (!checked || checked.handle !== data.handle || checked.checkId !== data.checkId || !checked.target.commits) {
      throw new WorkspaceError('INVALID_REQUEST', '올릴 커밋을 다시 확인해 주세요.')
    }
    const key = item.connection.localFolderId
    if (this.remoteChecks.has(key)) { throw new WorkspaceError('BUSY', 'Git 작업이 진행 중입니다.') }
    this.remoteChecks.add(key)
    this.checkedPush = undefined
    try {
      const result = await prepareGitPush(item.root.canonicalPath, item.connection.workspaceId, checked.target, () => {
        this.connection(owner, data.handle)
      }, this.authorizeGit)
      return { head: result.headId }
    } finally { this.remoteChecks.delete(key) }
  }

  commitGitChanges(owner: WorkspaceOwner, input: unknown) {
    const task = this.commitSelectedGitFiles(owner, input)
    this.writes.add(task)
    void task.finally(() => this.writes.delete(task)).catch(() => {})
    return task
  }

  private async commitSelectedGitFiles(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle', 'head', 'revision', 'paths', 'message'])
    text(data.head); text(data.message)
    if (!isHash(data.revision) || !Array.isArray(data.paths) || data.paths.some(name => typeof name !== 'string')) {
      throw new WorkspaceError('INVALID_REQUEST')
    }
    const item = this.connection(owner, data.handle)
    const key = item.connection.localFolderId
    if (this.remoteChecks.has(key)) { throw new WorkspaceError('BUSY', 'Git 작업이 진행 중입니다.') }
    this.remoteChecks.add(key)
    try {
      const snapshot = await this.snapshot(owner, { handle: data.handle })
      if (snapshot.revision !== data.revision) { throw new WorkspaceError('FILE_CONFLICT') }
      this.connection(owner, data.handle)
      return await commitGitSelection(item.root.canonicalPath, snapshot, data.head, data.paths, data.message)
    } finally { this.remoteChecks.delete(key) }
  }

  async previewRemote(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle'])
    const item = this.connection(owner, data.handle)
    const key = item.connection.localFolderId
    if (this.remoteChecks.has(key)) { throw new WorkspaceError('BUSY', '원격 변경을 확인하고 있습니다.') }
    this.remoteChecks.add(key)
    try {
      const local = await this.snapshot(owner, input)
      const source = await fetchRemoteWorkspace(item.root.canonicalPath, this.authorizeGit)
      this.connection(owner, data.handle)
      if ((await this.snapshot(owner, input)).revision !== local.revision) { throw new WorkspaceError('FILE_CONFLICT') }
      this.connection(owner, data.handle)
      const result = compareRemoteWorkspace(source.base, source.remote, workspaceBundle(local), local.workspace.id)
      const checkId = randomUUID()
      this.remotePreview = { checkId, handle: item.connection.handle, revision: local.revision, source }
      return { ...result, checkId, localRevision: local.revision }
    } finally { this.remoteChecks.delete(key) }
  }

  applyRemote(owner: WorkspaceOwner, input: unknown) {
    const task = this.commitRemote(owner, input)
    this.writes.add(task)
    void task.finally(() => this.writes.delete(task)).catch(() => {})
    return task
  }

  private async commitRemote(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle', 'checkId', 'operationId', 'apiId'])
    const item = this.connection(owner, data.handle)
    uuid(data.checkId); uuid(data.operationId)
    if (data.apiId !== null) { uuid(data.apiId) }
    const pending = this.remotePreview
    if (!this.writer || !pending || pending.checkId !== data.checkId || pending.handle !== data.handle) {
      throw new WorkspaceError('INVALID_REQUEST', '원격 변경을 다시 확인해 주세요.')
    }
    const key = item.connection.localFolderId
    if (this.remoteChecks.has(key)) { throw new WorkspaceError('BUSY', '원격 변경을 처리하고 있습니다.') }
    this.remoteChecks.add(key)
    try {
      let local = await this.snapshot(owner, { handle: data.handle })
      if (local.revision !== pending.revision) { throw new WorkspaceError('FILE_CONFLICT') }
      const plan = planRemoteApply(pending.source, local, data.apiId, pending.appliedManifest)
      this.connection(owner, data.handle)
      if (this.remotePreview !== pending) { throw new WorkspaceError('INVALID_REQUEST', '원격 변경을 다시 확인해 주세요.') }
      if (plan.changes.length) {
        const result = await this.writer.commit({ root: item.root, ...item.connection }, {
          operationId: data.operationId, expectedRevision: local.revision, changes: plan.changes,
        })
        const updated = await this.snapshot(owner, { handle: data.handle })
        if (updated.revision !== result.revision) { throw new WorkspaceError('FILE_CONFLICT') }
        local = updated
      }
      this.connection(owner, data.handle)
      const preview = compareRemoteWorkspace(pending.source.base, pending.source.remote, workspaceBundle(local), local.workspace.id)
      const checkId = randomUUID()
      if (this.remotePreview === pending) {
        this.remotePreview = { ...pending, checkId, revision: local.revision, appliedManifest: plan.manifest }
      }
      return { preview: { ...preview, checkId, localRevision: local.revision }, snapshot: local }
    } finally { this.remoteChecks.delete(key) }
  }

  private async historyScope(owner: WorkspaceOwner, handle: unknown, apiId: unknown) {
    uuid(apiId)
    const connection = this.connection(owner, handle).connection
    const snapshot = await this.snapshot(owner, { handle })
    if (!snapshot.apis.some(api => api.id === apiId)) { throw new WorkspaceError('WORKSPACE_NOT_FOUND', '현재 작업 폴더에서 API를 찾을 수 없습니다.') }
    return { localFolderId: connection.localFolderId, workspaceId: connection.workspaceId }
  }
  async executeHttp(owner: WorkspaceOwner, input: unknown, test?: { revision: WorkspaceSnapshot['revision']; signal: AbortSignal }) {
    const data = object(input, ['handle', 'apiId', 'method', 'url', 'headers', 'body', 'executionId'])
    uuid(data.apiId)
    uuid(data.executionId)
    this.connection(owner, data.handle)
    if (this.runningHttp.has(owner.windowId)) { throw new WorkspaceError('BUSY', '이미 실행 중인 HTTP 요청이 있습니다.') }
    const controller = new AbortController()
    this.runningHttp.set(owner.windowId, { handle: data.handle, executionId: data.executionId, controller })
    try {
      const snapshot = await this.snapshot(owner, { handle: data.handle })
      this.connection(owner, data.handle)
      const api = snapshot.apis.find(api => api.id === data.apiId)
      if (!api) { throw new WorkspaceError('WORKSPACE_NOT_FOUND', '현재 작업 폴더에서 실행할 API를 찾을 수 없습니다.') }
      if (test && (test.revision !== snapshot.revision || JSON.parse(api.json).method !== data.method)) { throw new WorkspaceError('FILE_CONFLICT') }
      let binary: { bytes: Buffer; filename: string } | undefined
      const result = await executeHttp({ method: data.method, url: data.url, headers: data.headers, body: data.body }, test ? undefined : (bytes, disposition) => {
        binary = { bytes, filename: responseFilename(disposition) }
      }, test ? AbortSignal.any([controller.signal, test.signal]) : controller.signal)
      const { connection } = this.connection(owner, data.handle)
      if (binary) {
        const downloadId = randomUUID()
        this.binaryResponses.set(downloadId, { ...binary, handle: connection.handle })
        // 여러 탭의 바이너리 응답을 지원하되 원본 바이트는 최대 64 MiB까지 유지합니다.
        if (this.binaryResponses.size > 8) { this.binaryResponses.delete(this.binaryResponses.keys().next().value!) }
        return { ...result, downloadId }
      }
      return result
    } finally { this.runningHttp.delete(owner.windowId) }
  }
  cancelHttp(owner: WorkspaceOwner, input: unknown) {
    const { handle, executionId } = object(input, ['handle', 'executionId'])
    uuid(executionId)
    this.connection(owner, handle)
    const running = this.runningHttp.get(owner.windowId)
    if (!running || running.handle !== handle || running.executionId !== executionId) { return false }
    running.controller.abort()
    return true
  }
  async saveHttpResponse(owner: WorkspaceOwner, input: unknown, selectPath: (filename: string) => Promise<string | null>, confirmOverwrite: () => Promise<boolean>) {
    const { handle, downloadId } = object(input, ['handle', 'downloadId'])
    uuid(downloadId)
    const { connection } = this.connection(owner, handle)
    const response = this.binaryResponses.get(downloadId)
    if (!response || response.handle !== connection.handle) {
      throw new WorkspaceError('NOT_FOUND', '저장할 응답이 만료됐습니다. API를 다시 실행해 주세요.')
    }
    if (this.savingResponses.has(owner.windowId)) { throw new WorkspaceError('BUSY', '이미 응답 파일 저장이 진행 중입니다.') }
    this.savingResponses.add(owner.windowId)
    try {
      const target = await selectPath(response.filename)
      if (!target) { return 'cancelled' as const }
      return await writeResponseFile(target, response.bytes, confirmOverwrite, () => { this.connection(owner, handle) })
    } finally { this.savingResponses.delete(owner.windowId) }
  }
  async history(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle', 'apiId', 'beforeId', 'limit'])
    uuid(data.apiId)
    if (data.beforeId !== null) { uuid(data.beforeId) }
    if (typeof data.limit !== 'number' || !Number.isInteger(data.limit) || data.limit < 1 || data.limit > 100) { throw new WorkspaceError('INVALID_REQUEST') }
    const scope = await this.historyScope(owner, data.handle, data.apiId)
    const result = await this.database.personal.history({ scope, apiId: data.apiId, beforeId: data.beforeId, limit: data.limit })
    this.connection(owner, data.handle)
    return result
  }
  async historyEntry(owner: WorkspaceOwner, input: unknown) {
    const data = object(input, ['handle', 'apiId', 'historyId'])
    uuid(data.apiId); uuid(data.historyId)
    const scope = await this.historyScope(owner, data.handle, data.apiId)
    const result = await this.database.personal.historyEntry({ scope, apiId: data.apiId, historyId: data.historyId })
    this.connection(owner, data.handle)
    return result
  }
  async environmentSelection(owner: WorkspaceOwner, input: unknown): Promise<{ selectedId?: string | null }> {
    const data = object(input, ['handle', 'selectedId'], ['handle'])
    const connection = this.connection(owner, data.handle).connection
    const scope = { kind: 'workspace' as const, localFolderId: connection.localFolderId, workspaceId: connection.workspaceId }
    if (Object.hasOwn(data, 'selectedId')) {
      const selectedId = data.selectedId
      if (selectedId !== null) {
        uuid(selectedId)
        const snapshot = await this.snapshot(owner, { handle: data.handle })
        if (!snapshot.environments.some(item => item.id === selectedId)) { throw new WorkspaceError('INVALID_REQUEST') }
      }
      return this.queuePreferences(async () => {
        const previous = await this.database.personal.preferences({ scope })
        this.connection(owner, data.handle)
        const settings = previous ? JSON.parse(previous.json) : { payloadVersion: 1 }
        await this.database.personal.savePreferences({ scope, expectedRevision: previous?.revision ?? null,
          json: JSON.stringify({ ...settings, selectedEnvironmentId: selectedId }) })
        return { selectedId }
      })
    }
    const previous = await this.database.personal.preferences({ scope })
    this.connection(owner, data.handle)
    const selectedId = previous ? JSON.parse(previous.json).selectedEnvironmentId : undefined
    return selectedId === undefined ? {} : { selectedId }
  }
  private queuePreferences<T>(write: () => Promise<T>): Promise<T> {
    // 환경 선택과 탭 설정의 읽기·쓰기를 직렬화해 같은 레코드에서 한쪽 변경이 유실되지 않게 합니다.
    const task = this.preferencesQueue.then(write)
    this.preferencesQueue = task.catch(() => {})
    this.writes.add(task)
    void task.finally(() => this.writes.delete(task)).catch(() => {})
    return task
  }

  async editorPreferences(owner: WorkspaceOwner, input: unknown): Promise<EditorPreferences | null> {
    const data = object(input, ['handle', 'settings'], ['handle'])
    const { localFolderId, workspaceId } = this.connection(owner, data.handle).connection
    const scope = { kind: 'workspace' as const, localFolderId, workspaceId }
    if (!Object.hasOwn(data, 'settings')) {
      const previous = await this.database.personal.preferences({ scope })
      this.connection(owner, data.handle)
      const settings = previous ? JSON.parse(previous.json) : null
      if (!settings?.openTabs) { return null }
      return { openTabs: settings.openTabs, activeApiId: settings.activeApiId ?? null, editorViews: settings.editorViews ?? [] }
    }

    const settings = object(data.settings, ['openTabs', 'activeApiId', 'editorViews'])
    const editor = JSON.parse(validatePreferences(JSON.stringify({ payloadVersion: 1, ...settings }), 'workspace')) as EditorPreferences
    return this.queuePreferences(async () => {
      const snapshot = await this.snapshot(owner, { handle: data.handle })
      const apis = new Map(snapshot.apis.map(document => {
        const api = JSON.parse(document.json) as SharedApi
        return [api.id, api.presets]
      }))
      const openTabs = editor.openTabs.filter(tab => apis.has(tab.apiId)).map(tab => ({
        apiId: tab.apiId,
        selectedPresetId: apis.get(tab.apiId)?.some(preset => preset.id === tab.selectedPresetId) ? tab.selectedPresetId : null,
      }))
      const openIds = new Set(openTabs.map(tab => tab.apiId))
      const saved = {
        openTabs,
        activeApiId: editor.activeApiId && openIds.has(editor.activeApiId) ? editor.activeApiId : null,
        editorViews: editor.editorViews.filter(view => openIds.has(view.apiId)),
      }
      const previous = await this.database.personal.preferences({ scope })
      this.connection(owner, data.handle)
      await this.database.personal.savePreferences({ scope, expectedRevision: previous?.revision ?? null,
        json: JSON.stringify({ ...(previous ? JSON.parse(previous.json) : { payloadVersion: 1 }), ...saved }) })
      return saved
    })
  }

  /** 종료 승인이 난 뒤 새 IPC를 막고, 파일 쓰기와 뒤따르는 개인 이력 처리가 끝날 때까지 기다립니다. */
  async drain(): Promise<void> { await Promise.allSettled([...this.writes]) }
  commit(owner: WorkspaceOwner, input: unknown): Promise<CommittedWorkspace> {
    const task = this.save(owner, input)
    this.writes.add(task)
    void task.finally(() => this.writes.delete(task)).catch(() => {})
    return task
  }
  /** MCP에서 구성한 미리보기 변경에만 사용합니다. 고정 IPC로 원문 파일 쓰기를 노출하지 않습니다. */
  async commitMcpImport(owner: WorkspaceOwner, handle: string, operationId: string, expectedRevision: WorkspaceSnapshot['revision'], changes: PutDocument[]): Promise<void> {
    const item = this.connection(owner, handle)
    if (!this.writer) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
    const task = changes.length ? this.writer.commit({ root: item.root, ...item.connection }, { operationId, expectedRevision, changes })
      : this.snapshot(owner, { handle }).then(snapshot => {
        if (snapshot.revision !== expectedRevision) { throw new WorkspaceError('FILE_CONFLICT') }
      })
    this.writes.add(task)
    try { await task } finally { this.writes.delete(task) }
  }

  private async save(owner: WorkspaceOwner, input: unknown): Promise<CommittedWorkspace> {
    const data = object(input, ['handle', 'operationId', 'expectedRevision', 'selectedPresetId', 'presetManagement', 'apiManagement', 'environmentManagement', 'changes'], ['handle', 'operationId', 'expectedRevision', 'changes'])
    if (data.selectedPresetId !== undefined) { return this.saveApi(owner, input) }
    if (data.presetManagement !== undefined) { throw new WorkspaceError('INVALID_REQUEST') }
    const item = this.connection(owner, data.handle)
    uuid(data.operationId)
    if (!this.writer || !isHash(data.expectedRevision) || !Array.isArray(data.changes)
      || !data.changes.length || data.changes.length > 1000) { throw new WorkspaceError('INVALID_REQUEST') }
    const manifest = object(data.changes[0], ['action', 'kind', 'id', 'expectedHash', 'json'])
    if (manifest.action !== 'put' || manifest.kind !== 'workspace' || manifest.id !== item.connection.workspaceId
      || !isHash(manifest.expectedHash)) { throw new WorkspaceError('INVALID_REQUEST') }
    text(manifest.json)
    if (Buffer.byteLength(manifest.json) > 8 * 1024 * 1024) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
    const changes: WorkspaceCommit['changes'] = [{ action: 'put', kind: 'workspace', id: item.connection.workspaceId, expectedHash: manifest.expectedHash, json: manifest.json }]
    const management = data.apiManagement === undefined ? null : object(data.apiManagement, ['apiId', 'sourceId'], ['apiId'])
    const environmentManagement = data.environmentManagement === true
    if (data.environmentManagement !== undefined && (!environmentManagement || management)) { throw new WorkspaceError('INVALID_REQUEST') }
    if (management) {
      uuid(management.apiId)
      if (management.sourceId !== undefined) { uuid(management.sourceId) }
      if (data.changes.length !== 2) { throw new WorkspaceError('INVALID_REQUEST') }
    }
    for (const raw of data.changes.slice(1)) {
      const kind = environmentManagement ? 'environment' : 'api'
      if (management || environmentManagement) {
        const change = object(raw, ['action', 'kind', 'id', 'expectedHash', 'json'], ['action', 'kind', 'id', 'expectedHash'])
        if (change.kind !== kind || (management && change.id !== management.apiId)) { throw new WorkspaceError('INVALID_REQUEST') }
        uuid(change.id)
        if (change.action === 'put') {
          text(change.json)
          if (change.expectedHash !== null && !isHash(change.expectedHash)) { throw new WorkspaceError('INVALID_REQUEST') }
          if (Buffer.byteLength(change.json) > 8 * 1024 * 1024) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
          changes.push({ action: 'put', kind, id: change.id, expectedHash: change.expectedHash, json: change.json })
          continue
        }
      }
      const change = object(raw, ['action', 'kind', 'id', 'expectedHash'])
      uuid(change.id)
      if (change.action !== 'delete' || change.kind !== kind || !isHash(change.expectedHash)) { throw new WorkspaceError('INVALID_REQUEST') }
      changes.push({ action: 'delete', kind, id: change.id, expectedHash: change.expectedHash })
    }
    const scope = { root: item.root, ...item.connection }
    const request = { operationId: data.operationId, expectedRevision: data.expectedRevision, changes }
    const prior = await this.writer.status(scope, data.operationId)
    this.assertOwner(owner)
    if (prior.status === 'committed') {
      const result = await this.writer.commit(scope, request)
      return this.managementResult(scope.localFolderId, result)
    }
    if (prior.status === 'pending') { throw new WorkspaceError('WORKSPACE_RECOVERY_REQUIRED') }
    const snapshot = await readWorkspaceSnapshot(item.root)
    this.assertOwner(owner)
    if (snapshot.workspace.id !== scope.workspaceId || snapshot.revision !== data.expectedRevision) { throw new WorkspaceError('FILE_CONFLICT') }
    const original = JSON.parse(snapshot.workspace.json)
    let candidate: Record<string, unknown>
    try {
      candidate = object(JSON.parse(manifest.json), ['formatVersion', 'id', 'name', 'environmentIds', 'collections'])
    } catch { throw new WorkspaceError('DOCUMENT_INVALID') }
    if (candidate.name !== original.name || (!environmentManagement && stableJson(candidate.environmentIds) !== stableJson(original.environmentIds))) {
      throw new WorkspaceError('INVALID_REQUEST')
    }
    if (environmentManagement) {
      if (stableJson(candidate.collections) !== stableJson(original.collections)) { throw new WorkspaceError('INVALID_REQUEST') }
      for (const change of changes.slice(1)) {
        if (change.action !== 'put') { continue }
        try {
          const existing = snapshot.environments.find(item => item.id === change.id)
          const refs = new Map<string, string>((existing ? JSON.parse(existing.json).variables : []).map((item: { id: string; secretRef?: string }) => [item.id, item.secretRef]))
          for (const variable of JSON.parse(change.json).variables) {
            const previous = refs.get(variable.id)
            if (previous !== undefined && variable.secretRef !== previous) { throw new WorkspaceError('INVALID_REQUEST') }
          }
        } catch { throw new WorkspaceError('INVALID_REQUEST', '비밀 참조 또는 환경 변수 형식을 확인해 주세요.') }
      }
      return { ...await this.writer.commit(scope, request), history: 'not-required' }
    }
    let next: ReturnType<typeof treeReferences>
    try { next = treeReferences(candidate.collections as CollectionTree) }
    catch { throw new WorkspaceError('DOCUMENT_INVALID') }
    const previous = treeReferences(original.collections)
    const removed = new Set(changes.slice(1).map(change => change.id))
    if (management) {
      const change = changes[1]
      try {
        if (stableJson(withoutApi(original.collections, change.id)) !== stableJson(withoutApi(candidate.collections as CollectionTree, change.id))) {
          throw new WorkspaceError('INVALID_REQUEST')
        }
        const stored = snapshot.apis.find(api => api.id === change.id)
        const source = snapshot.apis.find(api => api.id === management.sourceId)
        if (management.sourceId !== undefined && (!source || stored || change.action !== 'put')) { throw new WorkspaceError('INVALID_REQUEST') }
        if (change.action === 'put') {
          const api = JSON.parse(change.json)
          const base = stored ?? source
          const expected = managedApi(change.id, api.defaultPresetId, { name: api.name, method: api.method, url: api.url }, base ? JSON.parse(base.json) : undefined)
          if (stableJson(expected) !== stableJson(api)) { throw new WorkspaceError('INVALID_REQUEST') }
        }
      } catch { throw new WorkspaceError('INVALID_REQUEST') }
      return this.finishManagementCommit(scope, await this.writer.commit(scope, request))
    }
    for (const [id, parent] of previous.apiParents) {
      // 폴더 이동은 허용하지만 API만 다른 부모로 옮기거나 개별 삭제하는 것은 제한합니다.
      if (removed.has(id) ? next.parents.has(parent) : next.apiParents.get(id) !== parent) {
        throw new WorkspaceError('INVALID_REQUEST')
      }
    }
    // 파일 계층에서 변경 후 트리, API 참조 및 대상 파일 해시를 함께 검증합니다.
    return this.finishManagementCommit(scope, await this.writer.commit(scope, request))
  }

  private managementResult(localFolderId: string, result: Omit<CommittedWorkspace, 'history'>): CommittedWorkspace {
    return this.results.get(`${localFolderId}:${result.operationId}`) ?? {
      ...result, history: 'not-required',
      ...(result.documents.some(document => document.kind === 'api' && document.hash === null) ? { personalCleanup: 'unknown' } : {}),
    }
  }

  private async finishManagementCommit(
    scope: { localFolderId: string; workspaceId: string }, result: Omit<CommittedWorkspace, 'history'>,
  ): Promise<CommittedWorkspace> {
    const apiIds = result.documents.filter(document => document.kind === 'api' && document.hash === null).map(document => document.id)
    const committed: CommittedWorkspace = { ...result, history: 'not-required' }
    if (!apiIds.length) { return committed }
    try {
      await this.queuePreferences(() => this.database.personal.removeApiPersonalData({
        scope: { localFolderId: scope.localFolderId, workspaceId: scope.workspaceId }, apiIds,
      }))
      committed.personalCleanup = 'removed'
    } catch { committed.personalCleanup = 'failed' }
    this.rememberResult(scope.localFolderId, committed)
    return committed
  }

  async commitStatus(owner: WorkspaceOwner, input: unknown): Promise<CommitStatus> {
    const data = object(input, ['handle', 'operationId']); uuid(data.operationId)
    const item = this.connection(owner, data.handle)
    if (!this.writer) { throw new WorkspaceError('INTERNAL_ERROR') }
    const status = await this.writer.status({ root: item.root, ...item.connection }, data.operationId)
    if (status.status !== 'committed') { return status }
    const localFolderId = item.connection.localFolderId
    const result = status.result.documents.some(document => document.kind === 'workspace')
      ? this.managementResult(localFolderId, status.result)
      : this.results.get(`${localFolderId}:${data.operationId}`) ?? { ...status.result, history: 'unknown' as const }
    return { status: 'committed', result }
  }
  private async saveApi(owner: WorkspaceOwner, input: unknown): Promise<CommittedWorkspace> {
    const data = object(input, ['handle', 'operationId', 'expectedRevision', 'selectedPresetId', 'presetManagement', 'changes'], ['handle', 'operationId', 'expectedRevision', 'selectedPresetId', 'changes'])
    if (data.presetManagement !== undefined && data.presetManagement !== true) { throw new WorkspaceError('INVALID_REQUEST') }
    uuid(data.operationId); uuid(data.selectedPresetId)
    const item = this.connection(owner, data.handle)
    if (!this.writer || !isHash(data.expectedRevision) || !Array.isArray(data.changes) || data.changes.length !== 1) { throw new WorkspaceError('INVALID_REQUEST') }
    const change = object(data.changes[0], ['action', 'kind', 'id', 'expectedHash', 'json'])
    uuid(change.id); text(change.json)
    if (change.action !== 'put' || change.kind !== 'api' || !isHash(change.expectedHash) || Buffer.byteLength(change.json) > 8 * 1024 * 1024) { throw new WorkspaceError('INVALID_REQUEST') }
    const request = { operationId: data.operationId, expectedRevision: data.expectedRevision, selectedPresetId: data.selectedPresetId,
      ...(data.presetManagement === true ? { presetManagement: true as const } : {}),
      changes: [{ action: 'put', kind: 'api', id: change.id, expectedHash: change.expectedHash, json: change.json }] } satisfies Omit<WorkspaceCommit, 'handle'>
    const scope = { root: item.root, localFolderId: item.connection.localFolderId, workspaceId: item.connection.workspaceId }
    const key = `${scope.localFolderId}:${data.operationId}`
    const prior = await this.writer.status(scope, data.operationId)
    if (prior.status === 'committed') {
      // 상태를 먼저 조회해도 같은 작업 ID의 다른 내용은 파일 계층에서 거부합니다.
      const result = await this.writer.commit(scope, request)
      return this.results.get(key) ?? { ...result, history: 'unknown' }
    }
    if (prior.status === 'pending') { throw new WorkspaceError('WORKSPACE_RECOVERY_REQUIRED') }
    const snapshot = await readWorkspaceSnapshot(item.root)
    this.assertOwner(owner)
    if (snapshot.workspace.id !== scope.workspaceId) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
    if (snapshot.revision !== data.expectedRevision || snapshot.apis.find(document => document.id === change.id)?.hash !== change.expectedHash) { throw new WorkspaceError('FILE_CONFLICT') }
    const api = validateApiEdit(snapshot, change.json, change.id, data.selectedPresetId, data.presetManagement === true)
    const result = await this.writer.commit(scope, request)
    let history: CommittedWorkspace['history'] = 'recorded'
    try {
      const selected = api.presets.find(preset => preset.id === data.selectedPresetId)!
      await this.database.personal.recordHistory({ scope: { localFolderId: scope.localFolderId, workspaceId: scope.workspaceId }, apiId: api.id, operationId: data.operationId,
        json: JSON.stringify({ payloadVersion: 1, common: { method: api.method, url: api.url, request: api.request, response: api.response, documentation: api.documentation }, selectedPreset: { id: selected.id, name: selected.name, values: selected.values } }) })
    } catch { history = 'failed' }
    const committed = { ...result, history }
    this.rememberResult(scope.localFolderId, committed)
    return committed
  }
  private rememberResult(localFolderId: string, committed: CommittedWorkspace): void {
    this.results.set(`${localFolderId}:${committed.operationId}`, committed)
    if (this.results.size > 1000) { this.results.delete(this.results.keys().next().value!) }
  }
  release(owner: WorkspaceOwner, input: unknown): null {
    const data = object(input, ['handle'])
    const item = this.connection(owner, data.handle)
    this.releaseConnection(item.connection.handle)
    return null
  }
}

/** 잘못된 requestId·예외·경로를 반사하지 않고 Main IPC의 고정 결과로 변환합니다. */
export async function workspaceResult<T>(request: unknown, trusted: boolean, action: (payload: unknown) => Promise<T> | T): Promise<DesktopResult<T>> {
  let requestId: string = randomUUID()
  try {
    if (!trusted) { throw new WorkspaceError('ACCESS_DENIED') }
    const envelope = object(request, ['requestId', 'payload']); uuid(envelope.requestId); requestId = envelope.requestId
    return { requestId, ok: true, data: await action(envelope.payload) }
  } catch (error) {
    const known = error instanceof WorkspaceError || error instanceof PersonalDatabaseError ? error : error !== null && typeof error === 'object' && 'code' in error
      && (error.code === 'INVALID_REQUEST' || error.code === 'NOT_FOUND')
      ? new WorkspaceError(error.code === 'INVALID_REQUEST' ? 'INVALID_REQUEST' : 'WORKSPACE_NOT_FOUND') : new WorkspaceError('INTERNAL_ERROR')
    return { requestId, ok: false, error: { code: known.code, message: known.message } }
  }
}
