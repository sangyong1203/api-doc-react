import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const require = createRequire(import.meta.url)
const { compareRemoteWorkspace } = require('../dist-electron/electron/workspace-git.cjs')
const { managedApi } = require('../dist-electron/src/types/desktopData.js')
const samples = JSON.parse(await readFile(new URL('../../doc/storage-v1.samples.json', import.meta.url), 'utf8'))
const encode = files => Object.fromEntries(Object.entries(files).map(([key, value]) => [key, JSON.stringify(value)]))

test('원격 API 변경·추가·삭제와 로컬 충돌을 구분하며 비교 대상에 쓰지 않는다', () => {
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
