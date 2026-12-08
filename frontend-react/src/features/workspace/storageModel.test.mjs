import test from 'node:test'
import { URL } from 'node:url'
import { Buffer } from 'node:buffer'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'
import { createRequire } from 'node:module'
const { validateApiEdit } = createRequire(import.meta.url)('../../../dist-electron/electron/workspace/workspace-format.cjs')

const source = readFileSync(new URL('./storageModel.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
const { decodeFolderWorkspace, encodeApiEdit } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
const sample = JSON.parse(readFileSync(new URL('../../../../doc/storage-v1.samples.json', import.meta.url), 'utf8')).valid.find(value => value.name === 'main').files
function fixture() {
  const docs = Object.entries(sample).map(([file, value]) => ({ kind: file === 'workspace.json' ? 'workspace' : file.startsWith('apis/') ? 'api' : 'environment', id: value.id, json: JSON.stringify(value), hash: `sha256:${'a'.repeat(64)}` }))
  const snapshot = { revision: `sha256:${'b'.repeat(64)}`, workspace: docs.find(doc => doc.kind === 'workspace'), apis: docs.filter(doc => doc.kind === 'api'), environments: docs.filter(doc => doc.kind === 'environment') }
  const connection = { handle: randomUUID(), localFolderId: randomUUID(), workspaceId: snapshot.workspace.id, name: sample['workspace.json'].name }
  return { snapshot, connection }
}

test('파일 화면 변환은 컬렉션·API 순서·기본 세트·환경을 보존하고 원본 snapshot을 변경하지 않는다', () => {
  const { snapshot, connection } = fixture()
  const before = JSON.stringify(snapshot)
  const loaded = decodeFolderWorkspace(connection, snapshot)
  assert.equal(loaded.requests.length, snapshot.apis.length)
  assert.deepEqual(loaded.collections.map(value => value.id), sample['workspace.json'].collections.map(value => value.id))
  for (const request of loaded.requests) {
    const original = JSON.parse(snapshot.apis.find(doc => doc.id === request.id).json)
    assert.equal(loaded.defaultPresets[request.id], original.defaultPresetId)
    assert.deepEqual(loaded.presetsByApi[request.id].map(value => value.id), original.presets.map(value => value.id))
  }
  assert.equal(loaded.environments.length, sample['workspace.json'].environmentIds.length)
  assert.equal(JSON.stringify(snapshot), before)
})

test('복제 폴더는 같은 workspace ID라도 화면 세션 키가 다르고 비밀 참조는 미입력으로 알린다', () => {
  const { snapshot, connection } = fixture()
  const first = decodeFolderWorkspace(connection, snapshot)
  const clone = decodeFolderWorkspace({ ...connection, localFolderId: randomUUID() }, snapshot)
  assert.notEqual(first.workspace.id, clone.workspace.id)
  assert.equal(first.hasSecretRefs, true)
  assert.equal(JSON.stringify(first.requests).includes('***'), false)
})


test('화면 저장 DTO는 선택 세트·공통 명세만 수정하고 비밀 참조·다른 세트·파일 실체를 보존/제외', () => {
  const { snapshot, connection } = fixture()
  const loaded = decodeFolderWorkspace(connection, snapshot)
  for (const request of loaded.requests) {
    const old = JSON.parse(snapshot.apis.find(document => document.id === request.id).json)
    const selected = loaded.defaultPresets[request.id]
    const edited = { ...request, url: '{{baseUrl}}/edited', queryParams: request.queryParams.map(row => request.schema.fields[row.id]?.type === 'boolean' ? { ...row, value: 'true' } : row), multipartFiles: { test: { selectionId: '/private/selection', file: { contents: 'private-file-content' } } } }
    const encoded = encodeApiEdit(snapshot, edited, selected)
    assert.equal(encoded.url, edited.url)
    assert.ok(validateApiEdit(snapshot, JSON.stringify(encoded), encoded.id, selected))
    assert.deepEqual(encoded.request.headers, old.request.headers.map(({ id, name }) => ({ id, name })))
    assert.deepEqual(encoded.presets.find(preset => preset.id === selected).values.headers,
      old.presets.find(preset => preset.id === selected).values.headers)
    for (const row of edited.queryParams) { assert.equal(encoded.presets.find(preset => preset.id === selected).values.query[row.id].value, row.value) }
    assert.deepEqual(encoded.presets.filter(preset => preset.id !== selected), old.presets.filter(preset => preset.id !== selected))
    assert.deepEqual(encoded.request.body, old.request.body)
    assert.equal(JSON.stringify(encoded).includes('private-file-content'), false)
    assert.equal(JSON.stringify(encoded).includes('/private/selection'), false)
    for (const channel of ['path', 'query', 'headers', 'multipart']) {
      const original = old.presets.find(preset => preset.id === selected).values[channel]
      for (const [id, cell] of Object.entries(original)) {
        if (cell.secretRef) { assert.equal(encoded.presets.find(preset => preset.id === selected).values[channel][id].secretRef, cell.secretRef) }
      }
    }
  }
})

test('두 세트를 각각 저장하고 다시 읽어도 필드 ID별 값과 사용 여부가 섞이지 않는다', () => {
  const { snapshot, connection } = fixture()
  const loaded = decodeFolderWorkspace(connection, snapshot)
  for (const request of loaded.requests) {
    const document = snapshot.apis.find(item => item.id === request.id)
    const original = JSON.parse(document.json)
    const source = original.presets.find(item => item.id === original.defaultPresetId)
    const copy = { ...structuredClone(source), id: randomUUID(), name: '격리 검증용 세트' }
    const updateRow = (rows, value, enabled) => rows.map((row, index) => index === 0 ? { ...row, value, enabled } : row)
    const bodyId = Object.keys(source.values.body.enabled)[0] ?? Object.keys(source.values.body.fields)[0]
    const edited = { ...request,
      pathParams: updateRow(request.pathParams, 'robot-isolated', true),
      queryParams: updateRow(request.queryParams, '[9, 10]', false),
      headers: updateRow(request.headers, 'isolated-header', false),
      multipartFields: updateRow(request.multipartFields ?? [], 'isolated-part', false),
      bodyEnabled: { ...request.bodyEnabled, [bodyId]: false },
    }
    if (Object.hasOwn(source.values.body.enabled, bodyId)) {
      edited.bodyValues = { ...request.bodyValues, [bodyId]: '42' }
    }
    const first = encodeApiEdit(snapshot, request, source.id)
    document.json = JSON.stringify(validateApiEdit(snapshot, JSON.stringify(first), request.id, source.id))
    const second = encodeApiEdit(snapshot, edited, copy.id, { defaultPresetId: source.id, presets: [...first.presets, copy] })
    document.json = JSON.stringify(validateApiEdit(snapshot, JSON.stringify(second), request.id, copy.id, true))
    const reopened = decodeFolderWorkspace(connection, snapshot)
    const [savedSource, savedCopy] = [source.id, copy.id].map(id => reopened.presetsByApi[request.id].find(item => item.id === id))
    assert.deepEqual(savedSource.values, loaded.presetsByApi[request.id].find(item => item.id === source.id).values)
    for (const key of ['pathParams', 'queryParams', 'headers', 'multipartFields']) {
      const field = edited[key][0]
      if (field) {
        const restored = savedCopy.values[key].find(row => row.id === field.id)
        assert.equal(restored.enabled, field.enabled)
        assert.equal(restored.value, field.value)
      }
    }
    assert.equal(savedCopy.values.bodyEnabled[bodyId], false)
    assert.equal(savedCopy.values.bodyValues[bodyId], edited.bodyValues[bodyId])
  }
})

test('비밀 참조 입력에 실제값을 넣으면 공유 DTO를 만들지 않고 원본을 유지', () => {
  const { snapshot, connection } = fixture(), loaded = decodeFolderWorkspace(connection, snapshot)
  let checked = false
  for (const request of loaded.requests) {
    const original = JSON.parse(snapshot.apis.find(document => document.id === request.id).json)
    const selected = loaded.defaultPresets[request.id]
    const preset = original.presets.find(preset => preset.id === selected)
    for (const [channel, key] of [['path', 'pathParams'], ['query', 'queryParams'], ['headers', 'headers'], ['multipart', 'multipartFields']]) {
      const entry = Object.entries(preset.values[channel]).find(([, cell]) => cell.secretRef)
      if (!entry) { continue }
      const edited = { ...request, [key]: request[key].map(row => row.id === entry[0] ? { ...row, value: 'private-token' } : row) }
      assert.throws(() => encodeApiEdit(snapshot, edited, selected), error => {
        assert.match(error.message, /번째 필드에 비밀 참조/)
        assert.ok(error.message.includes(preset.name))
        assert.ok(!error.message.includes('private-token'))
        return true
      })
      checked = true
    }
  }
  assert.equal(checked, true)
})
