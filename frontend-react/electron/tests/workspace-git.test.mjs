import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const require = createRequire(import.meta.url)
const { commitGitSelection, compareRemoteWorkspace, readGitDiff, reviewGitChanges } = require('../../dist-electron/electron/workspace/workspace-git.cjs')
const { selectWorkspaceRoot, readWorkspaceSnapshot } = require('../../dist-electron/electron/workspace/workspace-files.cjs')
const { WorkspaceService } = require('../../dist-electron/electron/workspace/workspace-service.cjs')
const { WorkspaceWriter } = require('../../dist-electron/electron/workspace/workspace-writer.cjs')
const { openPersonalDatabase } = require('../../dist-electron/electron/personal-data/personal-database.cjs')
const { managedApi } = require('../../dist-electron/src/types/desktopData.js')
const samples = JSON.parse(await readFile(new URL('../../../doc/storage-v1.samples.json', import.meta.url), 'utf8'))
const encode = files => Object.fromEntries(Object.entries(files).map(([key, value]) => [key, JSON.stringify(value)]))

test('로컬 변경 검토는 공유 파일만 반환하고 기존 스테이징과 작업 폴더를 유지한다', async () => {
  const { original, updatedPath } = remoteFixture()
  const root = await mkdtemp(path.join(tmpdir(), 'apidoc-local-review-'))
  const git = (...args) => promisify(execFile)('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.autocrlf=false', ...args])
  try {
    for (const [name, file] of Object.entries(original)) {
      const target = path.join(root, name)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, JSON.stringify(file, null, 2) + '\n')
    }
    await git('init', '-b', 'main')
    await git('config', '--local', 'user.name', 'API Doc Test')
    await git('config', '--local', 'user.email', 'apidoc@example.invalid')
    await git('add', '.')
    await git('commit', '-m', 'baseline')
    await writeFile(path.join(root, 'notes.txt'), 'unrelated')
    await git('add', '--', 'notes.txt')
    const changed = JSON.stringify({ ...original[updatedPath], url: '/review-change' }, null, 2) + '\n'
    await writeFile(path.join(root, updatedPath), changed)
    const source = await selectWorkspaceRoot(root)
    const snapshot = await readWorkspaceSnapshot(source)
    const beforeStatus = (await git('status', '--porcelain')).stdout
    const review = await reviewGitChanges(root, snapshot)
    assert.deepEqual(review.files, [{ path: updatedPath, status: 'Updated' }])
    const diff = await readGitDiff(root, snapshot, updatedPath, review.head)
    assert.ok(diff.patch.includes('+  "url": "/review-change"'))
    assert.equal(diff.truncated, false)
    await assert.rejects(readGitDiff(root, snapshot, 'notes.txt', review.head), { code: 'INVALID_REQUEST' })
    await assert.rejects(readGitDiff(root, snapshot, updatedPath, 'a'.repeat(40)), { code: 'FILE_CONFLICT' })
    assert.equal((await git('status', '--porcelain')).stdout, beforeStatus)
    assert.equal(await readFile(path.join(root, updatedPath), 'utf8'), changed)
    await assert.rejects(commitGitSelection(root, snapshot, review.head, [updatedPath], 'Only the selected API'),
      error => error.code === 'FILE_CONFLICT' && error.message.includes('스테이징'))
    assert.equal((await git('status', '--porcelain')).stdout, beforeStatus)
    await git('restore', '--staged', '--', 'notes.txt')

    const { removedPath: otherPath, added } = remoteFixture()
    const newPath = `apis/${added.id}.json`
    await writeFile(path.join(root, newPath), JSON.stringify(added))
    const manifestPath = path.join(root, 'workspace.json')
    const manifest = structuredClone(original['workspace.json'])
    manifest.collections[0].apiIds.push(added.id)
    await writeFile(manifestPath, JSON.stringify(manifest))
    await writeFile(path.join(root, otherPath), JSON.stringify({ ...original[otherPath], url: '/other-edit' }))
    const updatedSnapshot = await readWorkspaceSnapshot(source)
    await assert.rejects(commitGitSelection(root, updatedSnapshot, review.head, [newPath], 'Missing workspace manifest'), { code: 'DOCUMENT_INVALID' })
    const committed = await commitGitSelection(root, updatedSnapshot, review.head, [updatedPath], 'Only the selected API')
    assert.equal(committed.indexUpdated, true)
    assert.equal((await git('rev-parse', 'HEAD')).stdout.trim(), committed.commitId)
    assert.equal((await git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).stdout.trim(), updatedPath)
    assert.equal((await git('diff', '--cached', '--name-only')).stdout, '')
    assert.ok((await git('diff', '--name-only')).stdout.includes(otherPath))
    assert.ok((await git('status', '--porcelain')).stdout.includes('?? notes.txt'))
    assert.equal(await readFile(path.join(root, updatedPath), 'utf8'), changed)
    await assert.rejects(commitGitSelection(root, updatedSnapshot, review.head, [otherPath], 'Stale review'), { code: 'FILE_CONFLICT' })
  } finally { await rm(root, { recursive: true, force: true }) }
})

function remoteFixture() {
  const original = samples.valid.find(item => item.name === 'main').files
  const [updatedPath, removedPath] = Object.keys(original).filter(key => key.startsWith('apis/'))
  const added = managedApi(randomUUID(), randomUUID(), { name: '원격 신규 API', method: 'GET', url: '/new' })
  const remote = structuredClone(original)
  remote[updatedPath].url = '/remote'
  for (const collection of remote['workspace.json'].collections) {
    for (const parent of [collection, ...collection.folders]) {
      parent.apiIds = parent.apiIds.map(id => id === original[removedPath].id ? added.id : id)
    }
  }
  delete remote[removedPath]
  remote[`apis/${added.id}.json`] = added
  return { original, remote, updatedPath, removedPath, added }
}

test('원격 API 변경·추가·삭제와 로컬 충돌을 구분하며 비교 대상에 쓰지 않는다', () => {
  const { original, remote, updatedPath } = remoteFixture()
  const local = structuredClone(original)
  local[updatedPath].url = '/local'
  const localFiles = encode(local)
  const preview = compareRemoteWorkspace(encode(original), encode(remote), localFiles, original['workspace.json'].id)
  assert.deepEqual(preview.apis.map(({ status, conflict }) => [status, conflict]), [['Updated', true], ['Deleted', false], ['New', false]])
  assert.equal(preview.workspaceChanged, true)
  assert.equal(preview.environmentChanged, false)
  assert.deepEqual(localFiles, encode(local))

  localFiles[updatedPath] = JSON.stringify(remote[updatedPath], null, 2)
  assert.deepEqual(compareRemoteWorkspace(encode(original), encode(remote), localFiles, original['workspace.json'].id).apis.map(item => item.status),
    ['Deleted', 'New'])
})

test('개별·전체 반영은 실제 파일을 저장하고 확인 이후의 외부 파일 변경을 거부한다', async () => {
  const { original, remote, updatedPath, removedPath, added } = remoteFixture()
  const directory = await mkdtemp(path.join(tmpdir(), 'apidoc-remote-apply-'))
  const workspace = path.join(directory, 'workspace'), profile = path.join(directory, 'profile')
  let database
  try {
    for (const [relative, content] of Object.entries(encode(original))) {
      const file = path.join(workspace, relative)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, content)
    }
    database = await openPersonalDatabase({ userData: profile, appVersion: 'test' })
    const service = new WorkspaceService(database, async () => workspace, () => true, await WorkspaceWriter.open(profile))
    const owner = { windowId: 1, frame: {} }
    const opened = await service.open(owner, { source: 'dialog' })
    const { handle } = opened.connection
    const checkId = randomUUID()
    // HTTPS fetch는 별도 검증하며 실제 반영 경로에는 확인한 원격 파일의 고정 사본을 공급합니다.
    service.remotePreview = { handle, checkId, revision: opened.snapshot.revision, source: { base: encode(original), remote: encode(remote) } }
    const apply = (id, apiId) => service.applyRemote(owner, { handle, checkId: id, apiId, operationId: randomUUID() })
    const updated = await apply(checkId, original[updatedPath].id)
    assert.equal(JSON.parse(await readFile(path.join(workspace, updatedPath), 'utf8')).url, '/remote')
    assert.deepEqual(updated.preview.apis.map(api => api.status), ['Deleted', 'New'])
    assert.equal(await readFile(path.join(workspace, removedPath), 'utf8'), encode(original)[removedPath])
    assert.equal(await readFile(path.join(workspace, 'workspace.json'), 'utf8'), encode(original)['workspace.json'])
    const created = await apply(updated.preview.checkId, added.id)
    assert.deepEqual(created.preview.apis.map(api => api.status), ['Deleted'])
    assert.ok(created.snapshot.apis.some(api => api.id === added.id))

    const retainedPath = path.join(workspace, removedPath)
    await writeFile(retainedPath, JSON.stringify({ ...original[removedPath], url: '/locally-edited' }))
    await assert.rejects(apply(created.preview.checkId, null), { code: 'FILE_CONFLICT' })
    assert.equal(JSON.parse(await readFile(retainedPath, 'utf8')).url, '/locally-edited')
    await writeFile(retainedPath, encode(original)[removedPath])
    const final = await apply(created.preview.checkId, null)
    assert.deepEqual(final.preview.apis, [])
    assert.equal(final.preview.workspaceChanged, false)
    assert.deepEqual(JSON.parse(await readFile(path.join(workspace, 'workspace.json'), 'utf8')), remote['workspace.json'])
    await assert.rejects(readFile(retainedPath), { code: 'ENOENT' })
  } finally {
    await database?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
