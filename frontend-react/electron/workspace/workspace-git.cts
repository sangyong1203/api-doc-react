import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { GitLocalDiff, GitLocalReview, RemoteWorkspacePreview, WorkspaceCommit, WorkspaceSnapshot } from '../../src/types/desktopData.js'
import { validateWorkspaceBundle, WorkspaceError, WORKSPACE_LIMITS } from './workspace-format.cjs'
import { stableJson } from './workspace-write-files.cjs'

const execute = promisify(execFile)
const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const managedPath = /^(?:workspace\.json|(?:apis|environments)\/[0-9a-f-]{36}\.json)$/
const gitDiffLimit = 96 * 1024
// Git의 INFINITE_DEPTH 값입니다. 전체 이력을 받으면서 외부 객체 저장소를 따를 수 있는 dumb HTTP fetch를 거부합니다.
const fullGitHistory = '2147483647'
type Bundle = Record<string, string>
type GitAuthorization = (origin: string) => Promise<string | undefined>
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
  return runGit(cwd, args)
}

async function runGit(cwd: string, args: string[], options: {
  index?: string; stdin?: string; alternateObjects?: string; author?: { name: string; email: string }
  httpsAuth?: { url: string; authorization: string }
} = {}): Promise<string> {
  // 원격 확인에는 사용자의 Git 설정, 인증 도우미 또는 저장소 훅을 사용하지 않습니다.
  const task = execute('git', [
    '--no-replace-objects',
    '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always',
    '-c', 'credential.helper=', '-c', 'http.followRedirects=false',
    '-c', `core.hooksPath=${devNull}`, '-c', 'commit.gpgSign=false',
    '-c', 'core.splitIndex=false', '-c', 'core.sparseCheckout=false', '-c', 'core.fsmonitor=false', ...args,
  ], {
    cwd, windowsHide: true, encoding: 'utf8', timeout: 25_000,
    maxBuffer: WORKSPACE_LIMITS.fileBytes + 1,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      TMP: process.env.TMP, TEMP: process.env.TEMP, TMPDIR: process.env.TMPDIR,
      GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
      ...(options.httpsAuth ? {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: `http.${options.httpsAuth.url}.extraHeader`,
        GIT_CONFIG_VALUE_0: `Authorization: ${options.httpsAuth.authorization}`,
      } : {}),
      ...(options.index ? { GIT_INDEX_FILE: options.index } : {}),
      ...(options.alternateObjects ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(options.alternateObjects) } : {}),
      ...(options.author ? {
        GIT_AUTHOR_NAME: options.author.name, GIT_AUTHOR_EMAIL: options.author.email,
        GIT_COMMITTER_NAME: options.author.name, GIT_COMMITTER_EMAIL: options.author.email,
      } : {}),
    },
  })
  if (options.stdin !== undefined) {
    task.child.stdin?.on('error', () => { /* Git의 종료 결과에서 실패를 확인합니다. */ })
    task.child.stdin?.end(options.stdin)
  }
  const { stdout } = await task
  return stdout
}

async function listTree(directory: string, commit: string, alternateObjects?: string): Promise<Map<string, string>> {
  if (!commitId.test(commit)) { throw new WorkspaceError('INVALID_REQUEST') }
  const entries = (await runGit(directory, ['ls-tree', '-rz', commit, '--', 'workspace.json', 'apis', 'environments'],
    { alternateObjects })).split('\0').filter(Boolean)
  if (entries.length > WORKSPACE_LIMITS.files) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
  return new Map(entries.map(entry => {
    const match = /^(100644|100755) blob ([0-9a-f]+)\t(.+)$/.exec(entry)
    if (!match || !commitId.test(match[2]) || !managedPath.test(match[3])) { throw new WorkspaceError('DOCUMENT_INVALID') }
    return [match[3], match[2]]
  }))
}

async function readTree(directory: string, commit: string, alternateObjects?: string): Promise<Bundle> {
  const files: Bundle = {}
  let total = 0
  for (const [name, blob] of await listTree(directory, commit, alternateObjects)) {
    const json = await runGit(directory, ['cat-file', 'blob', blob], { alternateObjects })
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

/** 확인된 JSON으로 임시 index를 만든 뒤 브랜치가 그대로일 때만 커밋을 연결합니다. */
export async function commitGitSelection(root: string, snapshot: WorkspaceSnapshot, head: string, selected: string[], message: string) {
  if (!commitId.test(head) || !selected.length || selected.length > WORKSPACE_LIMITS.files
    || new Set(selected).size !== selected.length || selected.some(name => !managedPath.test(name))
    || !message.trim() || message.includes('\0') || message.length > 4096) {
    throw new WorkspaceError('INVALID_REQUEST', '공유 파일과 커밋 메시지를 확인해 주세요.')
  }
  const gitDir = path.join(root, '.git')
  const lockPath = path.join(gitDir, 'index.lock')
  let temporary: string | undefined
  let lock: Awaited<ReturnType<typeof open>> | undefined
  let lockOwned = false
  let committed: string | undefined
  try {
    const review = await reviewGitChanges(root, snapshot)
    if (review.head !== head) { throw new WorkspaceError('FILE_CONFLICT') }
    const changed = new Set(review.files.map(file => file.path))
    if (selected.some(name => !changed.has(name))) { throw new WorkspaceError('INVALID_REQUEST') }
    const branch = (await git(root, 'symbolic-ref', 'HEAD')).trim()
    if (!/^refs\/heads\//.test(branch)) { throw new WorkspaceError('INVALID_REQUEST', '이름이 있는 브랜치에서 커밋해 주세요.') }
    const config = path.join(gitDir, 'config')
    const configStat = await lstat(config)
    if (!configStat.isFile() || configStat.isSymbolicLink() || configStat.size > 256 * 1024) { throw new WorkspaceError('PATH_NOT_ALLOWED') }
    const author: { name: string; email: string } = { name: '', email: '' }
    try {
      author.name = (await git(root, 'config', '--file', config, '--no-includes', '--get', 'user.name')).trim()
      author.email = (await git(root, 'config', '--file', config, '--no-includes', '--get', 'user.email')).trim()
    } catch { throw new WorkspaceError('INVALID_REQUEST', '이 Git 저장소에 커밋 작성자 이름과 이메일을 설정해 주세요.') }
    if (!author.name || !author.email || /[\r\n<>]/.test(author.name + author.email)) {
      throw new WorkspaceError('INVALID_REQUEST', 'Git 커밋 작성자 이름과 이메일을 확인해 주세요.')
    }
    try { lock = await open(lockPath, 'wx', 0o600); lockOwned = true }
    catch { throw new WorkspaceError('BUSY', '다른 Git 작업이 진행 중입니다. 끝난 뒤 다시 확인해 주세요.') }
    // 실제 index는 락을 잡은 상태에서 읽기만 합니다. 기존 스테이징은 변경하지 않습니다.
    try { await git(root, 'diff', '--cached', '--quiet', '--no-ext-diff', '--no-textconv', head, '--') }
    catch (error) {
      if ((error as { code?: unknown }).code === 1) {
        throw new WorkspaceError('FILE_CONFLICT', '이미 스테이징된 변경이 있습니다. 기존 스테이징을 먼저 처리해 주세요.')
      }
      throw error
    }
    if (await localGitHead(root) !== head || (await git(root, 'symbolic-ref', 'HEAD')).trim() !== branch) { throw new WorkspaceError('FILE_CONFLICT') }
    for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer']) {
      const exists = await lstat(path.join(gitDir, name)).then(() => true, error => {
        if (error.code === 'ENOENT') { return false }
        throw error
      })
      if (exists) { throw new WorkspaceError('BUSY', '진행 중인 Git 병합 또는 이력 작업을 먼저 마쳐 주세요.') }
    }
    const baseline = await readTree(root, head)
    const local = workspaceBundle(snapshot)
    for (const name of selected) {
      if (local[name] === undefined) { delete baseline[name] } else { baseline[name] = local[name] }
    }
    try {
      if (validateWorkspaceBundle(baseline).id !== snapshot.workspace.id) { throw new Error('workspace id mismatch') }
    } catch {
      throw new WorkspaceError('DOCUMENT_INVALID', '선택한 파일만으로 공유 파일 구성이 완성되지 않습니다. 관련 workspace.json·API·환경 파일을 함께 선택해 주세요.')
    }
    temporary = await mkdtemp(path.join(tmpdir(), 'apidoc-git-commit-'))
    const index = path.join(temporary, 'index')
    await runGit(root, ['read-tree', head], { index })
    for (const name of selected) {
      if (local[name] === undefined) {
        await runGit(root, ['update-index', '--force-remove', '--', name], { index })
      } else {
        const blob = (await runGit(root, ['hash-object', '-w', '--stdin'], { stdin: local[name] })).trim()
        await runGit(root, ['update-index', '--add', '--cacheinfo', '100644', blob, name], { index })
      }
    }
    const tree = (await runGit(root, ['write-tree'], { index })).trim()
    const next = (await runGit(root, ['commit-tree', tree, '-p', head, '-F', '-'], { author, stdin: message.trim() })).trim()
    if (!commitId.test(next)) { throw new WorkspaceError('INTERNAL_ERROR') }
    await lock.writeFile(await readFile(index))
    await lock.sync()
    await lock.close()
    lock = undefined
    await git(root, 'update-ref', '-m', 'API Doc: local commit', branch, next, head)
    committed = next
    await rename(lockPath, path.join(gitDir, 'index'))
    lockOwned = false
    return { commitId: next, indexUpdated: true }
  } catch (error) {
    if (committed) { return { commitId: committed, indexUpdated: false } }
    if (error instanceof WorkspaceError) { throw error }
    throw new WorkspaceError('FILE_WRITE_FAILED', '로컬 Git 커밋을 완료하지 못했습니다. 저장소 상태를 확인해 주세요.')
  } finally {
    await lock?.close().catch(() => {})
    if (lockOwned) { await rm(lockPath, { force: true }).catch(() => {}) }
    if (temporary) { await rm(temporary, { recursive: true, force: true }).catch(() => {}) }
  }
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

export async function gitRemoteOrigin(root: string): Promise<string> {
  const directory = path.join(root, '.git')
  const gitDir = await lstat(directory).catch(error => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') { return undefined }
    throw error
  })
  if (!gitDir?.isDirectory()) { throw new WorkspaceError('INVALID_REQUEST', 'Git 작업 폴더를 열어 주세요.') }
  const config = path.join(directory, 'config')
  const stat = await lstat(config)
  if (!stat.isFile() || stat.size > 256 * 1024) { throw new WorkspaceError('PATH_NOT_ALLOWED') }
  const configured = await git(root, 'config', '--file', config, '--no-includes', '--get', 'remote.origin.url').catch(() => '')
  const url = URL.parse(configured.trim())
  if (!url || url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(url.href) || url.href.length > 4096) {
    throw new WorkspaceError('INVALID_REQUEST', '인증 정보가 포함되지 않은 HTTPS origin을 설정해 주세요.')
  }
  return url.href
}

async function gitRemoteTarget(root: string) {
  const url = await gitRemoteOrigin(root)
  const directory = path.join(root, '.git')
  const stat = await lstat(path.join(directory, 'HEAD'))
  if (!stat.isFile() || stat.size > 256 * 1024) { throw new WorkspaceError('PATH_NOT_ALLOWED') }
  const head = (await readFile(path.join(directory, 'HEAD'), 'utf8')).trim()
  const branch = /^ref: (refs\/heads\/[a-zA-Z0-9][a-zA-Z0-9._/-]*)$/.exec(head)?.[1]
  if (!branch) { throw new WorkspaceError('INVALID_REQUEST', '이름이 있는 Git 브랜치에서 원격 변경을 확인해 주세요.') }
  await git(root, 'check-ref-format', branch)
  const headId = (await git(root, '--git-dir', directory, 'rev-parse', '--verify', branch)).trim()
  if (!commitId.test(headId)) { throw new WorkspaceError('INVALID_REQUEST') }
  return { branch, url, headId }
}

async function httpsAuthorization(url: string, authorize?: GitAuthorization) {
  const authorization = await authorize?.(url)
  return authorization ? { url, authorization } : undefined
}

/** 설정된 origin의 같은 브랜치를 임시 bare 저장소로 가져옵니다. 작업 폴더에는 쓰지 않습니다. */
export async function fetchRemoteWorkspace(root: string, authorize?: GitAuthorization): Promise<RemoteWorkspaceSource> {
  let temporary: string | undefined
  try {
    const { branch, url, headId } = await gitRemoteTarget(root)
    temporary = await mkdtemp(path.join(tmpdir(), 'apidoc-git-preview-'))
    await git(temporary, 'init', '--bare', '--template=')
    const httpsAuth = await httpsAuthorization(url, authorize)
    const depth = httpsAuth ? [`--depth=${fullGitHistory}`] : []
    await runGit(temporary, ['fetch', '--no-tags', '--no-recurse-submodules', ...depth, '--', url, `${branch}:refs/heads/incoming`], { httpsAuth })
    const remoteId = (await git(temporary, 'rev-parse', '--verify', 'refs/heads/incoming')).trim()
    try { await git(temporary, 'merge-base', '--is-ancestor', headId, remoteId) }
    catch { throw new WorkspaceError('FILE_CONFLICT', '로컬과 원격 브랜치 이력이 일치하지 않습니다. 현재 브랜치의 동기화 상태를 확인해 주세요.') }
    return { base: await readTree(temporary, headId), remote: await readTree(temporary, remoteId) }
  } catch (error) {
    if (error instanceof WorkspaceError) { throw error }
    throw new WorkspaceError('FILE_READ_FAILED', '원격 Git 변경을 확인할 수 없습니다. Git 설치, HTTPS origin, 브랜치와 Git 인증 설정을 확인해 주세요.')
  } finally {
    if (temporary) { await rm(temporary, { recursive: true, force: true }).catch(() => {}) }
  }
}

export type CheckedGitPush = Awaited<ReturnType<typeof gitRemoteTarget>> & { remoteHead: string; commits: number }

/** 대상 브랜치의 원격 ID를 읽고, 임시 저장소에서 확인한 커밋만 일반 push합니다. */
export async function prepareGitPush(root: string, workspaceId: string, expected?: CheckedGitPush,
  beforePush?: () => void, authorize?: GitAuthorization): Promise<CheckedGitPush> {
  let temporary: string | undefined
  try {
    const target = await gitRemoteTarget(root)
    if (expected && (expected.branch !== target.branch || expected.headId !== target.headId || expected.url !== target.url)) {
      throw new WorkspaceError('FILE_CONFLICT', '브랜치나 원격 설정이 변경됐습니다. push 대상을 다시 확인해 주세요.')
    }
    const alternateObjects = path.join(root, '.git', 'objects')
    const objects = await lstat(alternateObjects)
    if (!objects.isDirectory() || objects.isSymbolicLink()) { throw new WorkspaceError('PATH_NOT_ALLOWED') }
    temporary = await mkdtemp(path.join(tmpdir(), 'apidoc-git-push-'))
    const scratch = temporary
    await git(scratch, 'init', '--bare', '--template=', `--object-format=${target.headId.length === 64 ? 'sha256' : 'sha1'}`)
    const isolated = (...args: string[]) => runGit(scratch, args, { alternateObjects })
    const httpsAuth = await httpsAuthorization(target.url, authorize)
    const output = await runGit(scratch, ['ls-remote', '--heads', '--', target.url, target.branch], { httpsAuth })
    const [remoteHead, remoteBranch] = output.trim().split('\t')
    if (!commitId.test(remoteHead) || remoteBranch !== target.branch) {
      throw new WorkspaceError('INVALID_REQUEST', 'origin에 같은 이름의 브랜치가 있어야 올릴 수 있습니다.')
    }
    if (expected && expected.remoteHead !== remoteHead) {
      throw new WorkspaceError('FILE_CONFLICT', '확인 이후 원격 브랜치가 바뀌었습니다. push 대상을 다시 확인해 주세요.')
    }
    if (expected) {
      if (expected.commits) {
        beforePush?.()
        await runGit(scratch, ['push', '--no-follow-tags', '--', target.url, `${target.headId}:${target.branch}`], { alternateObjects, httpsAuth })
      }
      return expected
    }
    try { await isolated('merge-base', '--is-ancestor', remoteHead, target.headId) }
    catch { throw new WorkspaceError('FILE_CONFLICT', '원격 브랜치가 앞서 있거나 이력이 갈라졌습니다. 원격 변경을 먼저 확인해 주세요.') }
    const history = (await isolated('rev-list', '--parents', '--max-count=101', `${remoteHead}..${target.headId}`)).trim().split('\n').filter(Boolean)
    if (history.length > 100) { throw new WorkspaceError('PAYLOAD_TOO_LARGE', '한 번에 확인할 수 있는 커밋 수를 초과했습니다.') }
    for (const line of history) {
      const [commit, parent, ...extra] = line.split(' ')
      if (!commitId.test(commit) || !commitId.test(parent) || extra.length) {
        throw new WorkspaceError('INVALID_REQUEST', '병합 커밋이 포함된 이력은 앱에서 올릴 수 없습니다.')
      }
      const paths = (await isolated('diff-tree', '-r', '--no-commit-id', '--name-only', '--no-renames', '-z', parent, commit))
        .split('\0').filter(Boolean)
      if (paths.some(name => !managedPath.test(name))) {
        throw new WorkspaceError('INVALID_REQUEST', '올릴 커밋에 공유 JSON 이외의 파일이 포함되어 있습니다.')
      }
      if (validateWorkspaceBundle(await readTree(scratch, commit, alternateObjects)).id !== workspaceId) {
        throw new WorkspaceError('DOCUMENT_INVALID', '올릴 커밋의 공유 작업 공간을 확인해 주세요.')
      }
    }
    return { ...target, remoteHead, commits: history.length }
  } catch (error) {
    if (error instanceof WorkspaceError) { throw error }
    throw new WorkspaceError('FILE_WRITE_FAILED', expected
      ? 'push 결과를 확인하지 못했습니다. 원격 브랜치와 접근 권한을 다시 확인해 주세요.'
      : '원격 브랜치를 확인하지 못했습니다. HTTPS origin과 Git 인증 설정을 확인해 주세요.')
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
