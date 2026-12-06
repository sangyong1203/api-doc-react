import { execFile } from 'node:child_process'
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { RemoteWorkspacePreview, WorkspaceSnapshot } from '../src/types/desktopData.js'
import { validateWorkspaceBundle, WorkspaceError, WORKSPACE_LIMITS } from './workspace-format.cjs'
import { stableJson } from './workspace-write-files.cjs'

const execute = promisify(execFile)
const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const managedPath = /^(?:workspace\.json|(?:apis|environments)\/[0-9a-f-]{36}\.json)$/
type Bundle = Record<string, string>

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

async function readTree(directory: string, commit: string): Promise<Bundle> {
  if (!commitId.test(commit)) { throw new WorkspaceError('INVALID_REQUEST') }
  const entries = (await git(directory, 'ls-tree', '-rz', commit, '--', 'workspace.json', 'apis', 'environments')).split('\0').filter(Boolean)
  if (entries.length > WORKSPACE_LIMITS.files) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
  const files: Bundle = {}
  let total = 0
  for (const entry of entries) {
    const match = /^(100644|100755) blob ([0-9a-f]+)\t(.+)$/.exec(entry)
    if (!match || !commitId.test(match[2]) || !managedPath.test(match[3])) { throw new WorkspaceError('DOCUMENT_INVALID') }
    const json = await git(directory, 'cat-file', 'blob', match[2])
    total += Buffer.byteLength(json)
    if (total > WORKSPACE_LIMITS.totalBytes) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
    files[match[3]] = json
  }
  return files
}

/** 공통 기준에 비해 원격에서 바뀌었으며 로컬 파일에 아직 없는 변경을 추출합니다. */
export function compareRemoteWorkspace(base: Bundle, remote: Bundle, local: Bundle, workspaceId: string): RemoteWorkspacePreview {
  if (validateWorkspaceBundle(base).id !== workspaceId || validateWorkspaceBundle(remote).id !== workspaceId) {
    throw new WorkspaceError('DOCUMENT_INVALID', '원격 파일이 현재 작업 공간과 일치하지 않습니다.')
  }
  const canonical = (json?: string) => json === undefined ? undefined : stableJson(JSON.parse(json))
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
export async function previewRemoteWorkspace(root: string, local: WorkspaceSnapshot): Promise<RemoteWorkspacePreview> {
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
    const files = Object.fromEntries([local.workspace, ...local.apis, ...local.environments].map(document => [
      document.kind === 'workspace' ? 'workspace.json' : `${document.kind === 'api' ? 'apis' : 'environments'}/${document.id}.json`, document.json,
    ]))
    return compareRemoteWorkspace(await readTree(temporary, headId), await readTree(temporary, remoteId), files, local.workspace.id)
  } catch (error) {
    if (error instanceof WorkspaceError) { throw error }
    throw new WorkspaceError('FILE_READ_FAILED', '원격 Git 변경을 확인할 수 없습니다. Git 설치, HTTPS origin, 브랜치와 원격 접근 권한을 확인해 주세요.')
  } finally {
    if (temporary) { await rm(temporary, { recursive: true, force: true }).catch(() => {}) }
  }
}
