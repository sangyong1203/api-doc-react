import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { GitLocalDiff, GitLocalReview, RemoteWorkspacePreview, WorkspaceCommit, WorkspaceSnapshot } from '../src/types/desktopData.js'
import { validateWorkspaceBundle, WorkspaceError, WORKSPACE_LIMITS } from './workspace-format.cjs'
import { stableJson } from './workspace-write-files.cjs'

const execute = promisify(execFile)
const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const managedPath = /^(?:workspace\.json|(?:apis|environments)\/[0-9a-f-]{36}\.json)$/
const gitDiffLimit = 96 * 1024
type Bundle = Record<string, string>
export type RemoteWorkspaceSource = { base: Bundle; remote: Bundle }
type Manifest = {
  collections: Array<{ id: string; apiIds: string[]; folders: Array<{ id: string; apiIds: string[] }> }>
}
const canonical = (json?: string) => json === undefined ? undefined : stableJson(JSON.parse(json))

export function workspaceBundle(snapshot: WorkspaceSnapshot): Bundle {
  return Object.fromEntries([snapshot.workspace, ...snapshot.apis, ...snapshot.environments].map(document => [
    document.kind === 'workspace' ? 'workspace.json' : `${document.kind === 'api' ? 'apis' : 'environments'}/${document.id}.json`, document.json,
  ]))
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  // 원격 확인에는 사용자의 Git 설정, 인증 도우미 또는 저장소 훅을 사용하지 않습니다.
  const { stdout } = await execute('git', [
    '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always',
    '-c', 'credential.helper=', '-c', 'http.followRedirects=false',
    '-c', `core.hooksPath=${devNull}`, ...args,
  ], {
    cwd, windowsHide: true, encoding: 'utf8', timeout: 25_000,
    maxBuffer: WORKSPACE_LIMITS.fileBytes + 1,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      TMP: process.env.TMP, TEMP: process.env.TEMP, TMPDIR: process.env.TMPDIR,
      GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    },
  })
  return stdout
}

async function listTree(directory: string, commit: string): Promise<Map<string, string>> {
  if (!commitId.test(commit)) { throw new WorkspaceError('INVALID_REQUEST') }
  const entries = (await git(directory, 'ls-tree', '-rz', commit, '--', 'workspace.json', 'apis', 'environments')).split('\0').filter(Boolean)
  if (entries.length > WORKSPACE_LIMITS.files) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
  return new Map(entries.map(entry => {
    const match = /^(100644|100755) blob ([0-9a-f]+)\t(.+)$/.exec(entry)
    if (!match || !commitId.test(match[2]) || !managedPath.test(match[3])) { throw new WorkspaceError('DOCUMENT_INVALID') }
    return [match[3], match[2]]
  }))
}

async function readTree(directory: string, commit: string): Promise<Bundle> {
  const files: Bundle = {}
  let total = 0
  for (const [name, blob] of await listTree(directory, commit)) {
    const json = await git(directory, 'cat-file', 'blob', blob)
    total += Buffer.byteLength(json)
    if (total > WORKSPACE_LIMITS.totalBytes) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
    files[name] = json
  }
  return files
}

async function localGitHead(root: string): Promise<string> {
  try {
    const directory = path.join(root, '.git')
    const stat = await lstat(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink()) { throw new WorkspaceError('PATH_NOT_ALLOWED') }
    const head = (await git(root, 'rev-parse', '--verify', 'HEAD')).trim()
    if (commitId.test(head)) { return head }
  } catch (error) {
    if (error instanceof WorkspaceError) { throw error }
  }
  throw new WorkspaceError('INVALID_REQUEST', '커밋 이력이 있는 Git 작업 폴더를 열어 주세요.')
}

/** Git index 대신 마지막 커밋과 현재 공유 파일을 비교하여 개인 파일과 외부 스테이징을 제외합니다. */
export async function reviewGitChanges(root: string, snapshot: WorkspaceSnapshot): Promise<GitLocalReview> {
  const head = await localGitHead(root)
  const tree = await listTree(root, head)
  const files = workspaceBundle(snapshot)
  const review: GitLocalReview['files'] = []
  for (const name of new Set([...tree.keys(), ...Object.keys(files)])) {
    const blob = tree.get(name)
    const content = files[name]
    if (!blob) { review.push({ path: name, status: 'New' }); continue }
    if (content === undefined) { review.push({ path: name, status: 'Deleted' }); continue }
    const hash = createHash(blob.length === 64 ? 'sha256' : 'sha1')
      .update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest('hex')
    if (hash !== blob) { review.push({ path: name, status: 'Updated' }) }
  }
  return { head, revision: snapshot.revision, files: review }
}

/** Diff의 입력은 마지막 커밋의 blob과 이미 검증한 공유 JSON입니다. */
export async function readGitDiff(root: string, snapshot: WorkspaceSnapshot, name: string, head: string): Promise<GitLocalDiff> {
  if (!managedPath.test(name)) { throw new WorkspaceError('INVALID_REQUEST') }
  if (head !== await localGitHead(root)) { throw new WorkspaceError('FILE_CONFLICT') }
  const blob = (await listTree(root, head)).get(name)
  const before = blob ? await git(root, 'cat-file', 'blob', blob) : ''
  const after = workspaceBundle(snapshot)[name] ?? ''
  if (before === after) { return { patch: '', truncated: false } }
  const directory = await mkdtemp(path.join(tmpdir(), 'apidoc-git-diff-'))
  try {
    await Promise.all([writeFile(path.join(directory, 'before'), before), writeFile(path.join(directory, 'after'), after)])
    let patch = ''
    try {
      patch = await git(directory, 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--', 'before', 'after')
    } catch (error) {
      const result = error as { code?: unknown; stdout?: unknown }
      if (result.code !== 1 || typeof result.stdout !== 'string') { throw new WorkspaceError('FILE_READ_FAILED', '파일 차이를 표시할 수 없습니다.') }
      patch = result.stdout
    }
    return { patch: patch.slice(0, gitDiffLimit), truncated: patch.length > gitDiffLimit }
  } finally { await rm(directory, { recursive: true, force: true }).catch(() => {}) }
}

/** 공통 기준에 비해 원격에서 바뀌었으며 로컬 파일에 아직 없는 변경을 추출합니다. */
export function compareRemoteWorkspace(base: Bundle, remote: Bundle, local: Bundle, workspaceId: string): RemoteWorkspacePreview {
  if (validateWorkspaceBundle(base).id !== workspaceId || validateWorkspaceBundle(remote).id !== workspaceId) {
    throw new WorkspaceError('DOCUMENT_INVALID', '원격 파일이 현재 작업 공간과 일치하지 않습니다.')
  }
  const compare = (name: string) => {
    const before = canonical(base[name]), incoming = canonical(remote[name]), current = canonical(local[name])
    return { pending: incoming !== before && incoming !== current, conflict: before !== current }
  }
  const paths = [...new Set([...Object.keys(base), ...Object.keys(remote)])]
  const apis: RemoteWorkspacePreview['apis'] = []
  const pendingEnvironment = paths.some(name => name.startsWith('environments/') && compare(name).pending)
  for (const name of paths) {
    if (!name.startsWith('apis/')) { continue }
    const change = compare(name)
    if (!change.pending) { continue }
    const api = JSON.parse(remote[name] ?? base[name])
    apis.push({ id: api.id, name: api.name, status: !base[name] ? 'New' : !remote[name] ? 'Deleted' : 'Updated', conflict: change.conflict })
  }
  return { apis, workspaceChanged: compare('workspace.json').pending, environmentChanged: pendingEnvironment }
}

/** 설정된 origin의 같은 브랜치를 임시 bare 저장소로 가져옵니다. 작업 폴더에는 쓰지 않습니다. */
export async function fetchRemoteWorkspace(root: string): Promise<RemoteWorkspaceSource> {
  const directory = path.join(root, '.git')
  let temporary: string | undefined
  try {
    const gitDir = await lstat(directory)
    if (!gitDir.isDirectory() || gitDir.isSymbolicLink()) { throw new WorkspaceError('INVALID_REQUEST', 'Git 작업 폴더를 열어 주세요.') }
    for (const name of ['config', 'HEAD']) {
      const stat = await lstat(path.join(directory, name))
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) { throw new WorkspaceError('PATH_NOT_ALLOWED') }
    }
    const head = (await readFile(path.join(directory, 'HEAD'), 'utf8')).trim()
    const branch = /^ref: (refs\/heads\/[a-zA-Z0-9][a-zA-Z0-9._/-]*)$/.exec(head)?.[1]
    if (!branch) { throw new WorkspaceError('INVALID_REQUEST', '이름이 있는 Git 브랜치에서 원격 변경을 확인해 주세요.') }
    await git(root, 'check-ref-format', branch)
    const url = new URL((await git(root, 'config', '--file', path.join(directory, 'config'), '--no-includes', '--get', 'remote.origin.url')).trim())
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new WorkspaceError('INVALID_REQUEST', '인증 정보가 포함되지 않은 HTTPS origin만 지원합니다.')
    }
    const headId = (await git(root, '--git-dir', directory, 'rev-parse', '--verify', branch)).trim()
    if (!commitId.test(headId)) { throw new WorkspaceError('INVALID_REQUEST') }
    temporary = await mkdtemp(path.join(tmpdir(), 'apidoc-git-preview-'))
    await git(temporary, 'init', '--bare', '--template=')
    await git(temporary, 'fetch', '--no-tags', '--no-recurse-submodules', '--', url.href, `${branch}:refs/heads/incoming`)
    const remoteId = (await git(temporary, 'rev-parse', '--verify', 'refs/heads/incoming')).trim()
    try { await git(temporary, 'merge-base', '--is-ancestor', headId, remoteId) }
    catch { throw new WorkspaceError('FILE_CONFLICT', '로컬과 원격 브랜치 이력이 일치하지 않습니다. 현재 브랜치의 동기화 상태를 확인해 주세요.') }
    return { base: await readTree(temporary, headId), remote: await readTree(temporary, remoteId) }
  } catch (error) {
    if (error instanceof WorkspaceError) { throw error }
    throw new WorkspaceError('FILE_READ_FAILED', '원격 Git 변경을 확인할 수 없습니다. Git 설치, HTTPS origin, 브랜치와 원격 접근 권한을 확인해 주세요.')
  } finally {
    if (temporary) { await rm(temporary, { recursive: true, force: true }).catch(() => {}) }
  }
}

/** 선택 반영 후에도 다른 API와 공유 환경의 로컬 변경은 유지합니다. */
export function planRemoteApply(source: RemoteWorkspaceSource, snapshot: WorkspaceSnapshot, apiId: string | null,
  appliedManifest?: string): { changes: WorkspaceCommit['changes']; manifest?: string } {
  const { base, remote } = source
  const local = workspaceBundle(snapshot)
  const preview = compareRemoteWorkspace(base, remote, local, snapshot.workspace.id)
  const after = { ...local }
  const manifestPath = 'workspace.json'
  if (apiId !== null) {
    const item = preview.apis.find(api => api.id === apiId)
    if (!item) { throw new WorkspaceError('INVALID_REQUEST', '반영할 원격 API를 다시 확인해 주세요.') }
    if (item.conflict) { throw new WorkspaceError('FILE_CONFLICT') }
    const key = `apis/${apiId}.json`
    if (item.status === 'Updated') {
      after[key] = remote[key]
    } else {
      const manifest = JSON.parse(local[manifestPath]) as Manifest
      const parents = manifest.collections.flatMap(collection => [collection, ...collection.folders])
      if (item.status === 'Deleted') {
        const original = JSON.parse(base[manifestPath]) as Manifest
        const originalParent = original.collections.flatMap(collection => [collection, ...collection.folders])
          .find(parent => parent.apiIds.includes(apiId))
        const localParent = parents.find(parent => parent.apiIds.includes(apiId))
        if (originalParent?.id !== localParent?.id) { throw new WorkspaceError('FILE_CONFLICT') }
        for (const parent of parents) { parent.apiIds = parent.apiIds.filter(id => id !== apiId) }
        delete after[key]
      } else {
        const remoteManifest = JSON.parse(remote[manifestPath]) as Manifest
        const remoteParent = remoteManifest.collections.flatMap(collection => [collection, ...collection.folders])
          .find(parent => parent.apiIds.includes(apiId))
        const parent = remoteParent && parents.find(entry => entry.id === remoteParent.id)
        if (!remoteParent || !parent) {
          throw new WorkspaceError('FILE_CONFLICT', '이 API는 새 폴더 또는 컬렉션에 속합니다. 전체 반영을 사용해 주세요.')
        }
        const following = remoteParent.apiIds.slice(remoteParent.apiIds.indexOf(apiId) + 1).find(id => parent.apiIds.includes(id))
        parent.apiIds.splice(following ? parent.apiIds.indexOf(following) : parent.apiIds.length, 0, apiId)
        after[key] = remote[key]
      }
      after[manifestPath] = JSON.stringify(manifest)
    }
  } else {
    for (const name of new Set([...Object.keys(base), ...Object.keys(remote)])) {
      const before = canonical(base[name]), incoming = canonical(remote[name]), current = canonical(local[name])
      if (before === incoming || current === incoming) { continue }
      if (current !== before && !(name === manifestPath && current === canonical(appliedManifest))) {
        throw new WorkspaceError('FILE_CONFLICT')
      }
      if (remote[name] === undefined) { delete after[name] } else { after[name] = remote[name] }
    }
  }
  validateWorkspaceBundle(after)
  const originals = new Map([snapshot.workspace, ...snapshot.apis, ...snapshot.environments].map(item => [item.id, item.hash]))
  const changes: WorkspaceCommit['changes'] = []
  for (const name of new Set([...Object.keys(local), ...Object.keys(after)])) {
    if (canonical(local[name]) === canonical(after[name])) { continue }
    const kind = name === manifestPath ? 'workspace' : name.startsWith('apis/') ? 'api' : 'environment'
    const id = JSON.parse(after[name] ?? local[name]).id as string
    const expectedHash = originals.get(id) ?? null
    if (after[name] === undefined) {
      if (kind === 'workspace' || !expectedHash) { throw new WorkspaceError('INVALID_REQUEST') }
      changes.push({ action: 'delete', kind, id, expectedHash })
    } else { changes.push({ action: 'put', kind, id, expectedHash, json: after[name] }) }
  }
  const manifest = apiId !== null && changes.some(change => change.kind === 'workspace')
    && (canonical(local[manifestPath]) === canonical(base[manifestPath]) || canonical(local[manifestPath]) === canonical(appliedManifest))
    ? after[manifestPath] : appliedManifest
  return { changes, manifest }
}
