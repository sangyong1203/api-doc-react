import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { openPersonalDatabase } = require('../../dist-electron/electron/personal-data/personal-database.cjs')
const { WorkspaceService } = require('../../dist-electron/electron/workspace/workspace-service.cjs')
const baseline = JSON.parse(await readFile(new URL('personal-storage-v1.fixture.json', import.meta.url), 'utf8'))
const samples = JSON.parse(await readFile(new URL('../../../doc/storage-v1.samples.json', import.meta.url), 'utf8'))
const files = samples.valid.find(sample => sample.name === 'main').files

test(`이전 저장 데이터 호환성 — ${baseline.source}`, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'apidoc-storage-compat-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const folder = path.join(directory, 'workspace')
  await mkdir(folder)
  assert.equal(createHash('sha256').update(JSON.stringify(files)).digest('hex'), '929d43487b170cd7640ab30d7cf73575637d8336c42a84333342622ddf936795',
    'v1 기준 공유 파일은 고정합니다. 새 예시는 별도 샘플로 추가하세요.')
  for (const [name, data] of Object.entries(files)) {
    const destination = path.join(folder, name)
    await mkdir(path.dirname(destination), { recursive: true })
    await writeFile(destination, JSON.stringify(data))
  }

  const dbPath = path.join(directory, 'personal.sqlite')
  const oldDatabase = new DatabaseSync(dbPath)
  try {
    oldDatabase.exec(baseline.statements.join(';\n'))
    // 임시 경로는 실행 OS에 맞추고, 이력 보관 기간이 지나도 호환성 검사는 같은 레코드를 사용합니다.
    const canonicalPath = await realpath(folder)
    oldDatabase.prepare('UPDATE local_folders SET canonical_path = ?, path_key = ?').run(canonicalPath, canonicalPath)
    oldDatabase.prepare('UPDATE api_save_history SET saved_at = ?').run(new Date().toISOString())
  } finally {
    oldDatabase.close()
  }

  const owner = { windowId: 1, frame: {} }
  const { payloadVersion: _version, selectedEnvironmentId, ...originalEditor } = baseline.preferences
  assert.equal(_version, 1)
  const nextEditor = { ...originalEditor, activeApiId: originalEditor.openTabs[0].apiId }
  const apiId = baseline.preferences.activeApiId
  const appSettings = { payloadVersion: 1, theme: 'dark', lastWorkspace: baseline.local }
  const compactHistory = structuredClone(baseline.history)
  compactHistory.common.request.headers = compactHistory.common.request.headers.map(({ id, name }) => ({ id, name }))

  async function checkAndOpen(expectedEditor, expectedTheme) {
    const database = await openPersonalDatabase({ userData: directory, appVersion: 'compatibility-check' })
    try {
      const service = new WorkspaceService(database, async () => folder, () => true)
      const { connection, snapshot } = await service.open(owner, { source: 'dialog' })
      const { handle, localFolderId, workspaceId } = connection
      assert.deepEqual({ localFolderId, workspaceId }, baseline.local)
      assert.deepEqual(await service.editorPreferences(owner, { handle }), expectedEditor)
      assert.deepEqual(await service.environmentSelection(owner, { handle }), { selectedId: selectedEnvironmentId })
      const api = JSON.parse(snapshot.apis.find(document => document.id === apiId).json)
      assert.ok(api.presets.some(preset => preset.id === baseline.history.selectedPreset.id))
      const list = await service.history(owner, { handle, apiId, beforeId: null, limit: 20 })
      assert.deepEqual(list.items.map(item => item.id), [baseline.historyId])
      const entry = await service.historyEntry(owner, { handle, apiId, historyId: baseline.historyId })
      assert.deepEqual(JSON.parse(entry.json), compactHistory)
      const app = await database.personal.preferences({ scope: { kind: 'app' } })
      assert.deepEqual(JSON.parse(app.json), { ...appSettings, theme: expectedTheme })
      if (expectedTheme === 'dark') {
        await service.editorPreferences(owner, { handle, settings: nextEditor })
        await database.personal.savePreferences({ scope: { kind: 'app' }, expectedRevision: app.revision,
          json: JSON.stringify({ ...appSettings, theme: 'light' }) })
      }
    } finally {
      await database.close()
    }
  }

  await checkAndOpen(originalEditor, 'dark')
  await checkAndOpen(nextEditor, 'light')
  const reopened = new DatabaseSync(dbPath, { readOnly: true })
  try {
    assert.equal(reopened.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.deepEqual(reopened.prepare('PRAGMA foreign_key_check').all(), [])
    assert.deepEqual(JSON.parse(reopened.prepare('SELECT json FROM api_save_history WHERE id = ?').get(baseline.historyId).json), compactHistory)
  } finally {
    reopened.close()
  }
  for (const [name, data] of Object.entries(files)) {
    assert.equal(await readFile(path.join(folder, name), 'utf8'), JSON.stringify(data))
  }
})
