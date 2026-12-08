// 전용 프로필의 Electron에서 선택 응답 외의 UI·IPC·파일 처리를 실제 검증합니다.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { Buffer } from 'node:buffer'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { connect } from './debug-client.mjs'

const renderer = await connect(Number(process.env.APIDOC_RENDERER_PORT ?? 19433))
const main = await connect(Number(process.env.APIDOC_MAIN_PORT ?? 19434))
assert.ok(process.env.APIDOC_TEST_USER_DATA_DIR, '검증용 임시 프로필을 APIDOC_TEST_USER_DATA_DIR로 지정해야 합니다.')
assert.equal(await main.evaluate("process.mainModule.require('node:path').resolve(process.mainModule.require('electron').app.getPath('userData'))"), path.resolve(process.env.APIDOC_TEST_USER_DATA_DIR), '검증용 프로필이 아닌 앱에는 테스트를 실행하지 않습니다.')
const root = await mkdtemp(path.join(tmpdir(), 'apidoc-workspace-ui-'))
const folder = path.join(root, 'sample'), empty = path.join(root, 'new'), invalid = path.join(root, 'invalid')
await Promise.all([mkdir(folder), mkdir(empty), mkdir(invalid)])
const sample = JSON.parse(await readFile('../doc/storage-v1.samples.json', 'utf8')).valid.find(value => value.name === 'main').files
for (const [relative, data] of Object.entries(sample)) { const file = path.join(folder, relative); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, JSON.stringify(data)) }
const apiId = sample['workspace.json'].collections.flatMap(collection => [...collection.apiIds, ...collection.folders.flatMap(folder => folder.apiIds)])[0]
const apiFile = path.join(folder, 'apis', `${apiId}.json`)
const manifestBefore = await readFile(path.join(folder, 'workspace.json'), 'utf8')
await writeFile(path.join(invalid, 'workspace.json'), '{invalid json')
let patched = false
const visible = '.workspace-session:not([hidden])'
const git = (directory, ...args) => promisify(execFile)('git', ['-C', directory, '-c', 'user.name=APIDOC Test', '-c', 'user.email=apidoc@example.invalid', '-c', 'commit.gpgSign=false', ...args])
async function wait(expression) {
  for (let attempt = 0; attempt < 150; attempt++) { if (await renderer.evaluate(expression)) { return }
    await delay(100) }
  const message = await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .workspace-request-toast .workspace-toast-text, ${visible} .response-error`)})?.textContent ?? ''`)
  throw new Error(`UI condition timeout: ${expression}; message: ${message}`)
}
async function click(selector) {
  const point = await renderer.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  assert.ok(point, selector)
  await renderer.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
  await renderer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
  await delay(100)
}
async function input(selector, value) {
  assert.equal(await renderer.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return false;const prototype=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`), true)
  await delay(100)
}
async function pressKey(key, code, windowsVirtualKeyCode, modifiers = 0) {
  const event = { key, code, windowsVirtualKeyCode, modifiers }
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...(key === 'Enter' ? { text: '\r' } : {}) })
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
}
async function assertStatusAnnouncement(message) {
  const { nodes } = await renderer.send('Accessibility.getFullAXTree')
  const byId = new Map(nodes.map(node => [node.nodeId, node]))
  function containsMessage(node) {
    if (!node) { return false }
    return node.name?.value === message || node.childIds?.some(id => containsMessage(byId.get(id)))
  }
  assert.ok(nodes.some(node => !node.ignored && node.role?.value === 'status'
    && node.properties?.some(property => property.name === 'live' && property.value.value === 'polite')
    && containsMessage(node)), `접근성 상태 알림: ${message}`)
}
async function openFolder(choice) {
  await main.evaluate(`workspaceSmoke.choices.push(${JSON.stringify(choice)});true`)
  await click(`${visible} .workspace-name`)
  await click('.workspace-open-action')
  await wait(`!document.querySelector(${JSON.stringify(`${visible} .workspace-name`)})?.disabled`)
}
try {
  await wait(`Boolean(window.apidocDesktop?.workspace && document.querySelector(${JSON.stringify(`${visible} .url-input`)}))`)
  await main.evaluate(`globalThis.workspaceSmoke={choices:[],original:process.mainModule.require('electron').dialog.showOpenDialog};process.mainModule.require('electron').dialog.showOpenDialog=async()=>{if(!workspaceSmoke.choices.length)throw Error('Missing test selection');const selected=workspaceSmoke.choices.shift();return {canceled:selected===null,filePaths:selected===null?[]:[selected]}};true`)
  patched = true
  await input(`${visible} .url-input`, '{{baseUrl}}/unsaved-demo')
  await main.evaluate(`workspaceSmoke.choices.push(${JSON.stringify(folder)});true`)
  await renderer.evaluate(`document.querySelector('${visible} .workspace-name').focus();true`)
  await pressKey('Enter', 'Enter', 13)
  await wait("document.activeElement.matches('.workspace-option')")
  await pressKey('Escape', 'Escape', 27)
  await wait("document.activeElement.matches('.workspace-name') && !document.querySelector('.workspace-menu')")
  await pressKey('Enter', 'Enter', 13)
  await wait("document.activeElement.matches('.workspace-option')")
  await pressKey('ArrowDown', 'ArrowDown', 40)
  await wait("document.activeElement.matches('.workspace-open-action')")
  await pressKey('Enter', 'Enter', 13)
  await wait(`document.querySelector(${JSON.stringify(`${visible} .workspace-storage-badge`)})?.textContent==='폴더 연결'`)
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .request-save`)})?.disabled`), true)
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .request-send`)})?.disabled`), false)
  assert.equal(await renderer.evaluate(`document.querySelectorAll(${JSON.stringify(`${visible} .collection-request`)}).length`), 2)
  const beforeRemoteCheck = await readFile(apiFile)
  await click(`${visible} .workspace-remote-check`)
  await click('.workspace-remote-fetch')
  await wait("document.querySelector('.workspace-remote-error[role=alert]')?.textContent.includes('Git 작업 폴더를 열어 주세요')")
  // 정상 응답은 고정된 fixture로 대체하고 실제 Main·Preload를 거쳐 목록 렌더링을 확인합니다.
  const remotePreview = {
    apis: [{ id: apiId, name: '기존 API', status: 'Updated', conflict: true },
      { id: randomUUID(), name: '새 API', status: 'New', conflict: false },
      { id: randomUUID(), name: '삭제 API', status: 'Deleted', conflict: false }],
    workspaceChanged: true, environmentChanged: true,
  }
  await main.evaluate(`(()=>{
    const {app}=process.mainModule.require('electron')
    const path=process.mainModule.require('node:path')
    const Service=process.mainModule.require(path.join(app.getAppPath(),'dist-electron','electron','workspace','workspace-service.cjs')).WorkspaceService
    workspaceSmoke.remotePreviewService=Service.prototype
    workspaceSmoke.originalPreview=Service.prototype.previewRemote
    workspaceSmoke.originalApply=Service.prototype.applyRemote
    workspaceSmoke.remoteSelection=[]
    const initial=${JSON.stringify(remotePreview)}
    const checkId=${JSON.stringify(randomUUID())}
    Service.prototype.previewRemote=async function(owner,input) {
      const snapshot=await this.snapshot(owner,input)
      return {...initial,checkId,localRevision:snapshot.revision}
    }
    Service.prototype.applyRemote=async function(owner,input) {
      const snapshot=await this.snapshot(owner,{handle:input.handle})
      workspaceSmoke.remoteSelection.push(input.apiId)
      return {snapshot,preview:{...initial,checkId,localRevision:snapshot.revision,
        apis:initial.apis.filter(api=>!workspaceSmoke.remoteSelection.includes(api.id))}}
    }
    return true
  })()`)
  try {
    await click('.workspace-remote-fetch')
    await wait("document.querySelectorAll('.workspace-remote-api').length === 3")
    const labels = await renderer.evaluate("[...document.querySelectorAll('.workspace-remote-api')].map(row=>row.textContent)")
    for (const [index, change] of remotePreview.apis.entries()) {
      assert.ok(labels[index].includes(change.name) && labels[index].includes(change.status))
    }
    assert.ok(labels[0].includes('로컬 파일과 충돌'))
    assert.equal(await renderer.evaluate("document.querySelector('.workspace-remote-apply-all').disabled"), true)
    assert.equal(await renderer.evaluate("Boolean(document.querySelector('.workspace-remote-structure') && document.querySelector('.workspace-remote-environments'))"), true)
    await click('.workspace-remote-apply-api[aria-label="새 API 반영"]')
    await wait("document.querySelectorAll('.workspace-remote-api').length === 2")
    assert.deepEqual(await main.evaluate('workspaceSmoke.remoteSelection'), [remotePreview.apis[1].id])
    await pressKey('Escape', 'Escape', 27)
    await wait("!document.querySelector('.workspace-remote-dialog')")
  } finally {
    await main.evaluate('workspaceSmoke.remotePreviewService.previewRemote=workspaceSmoke.originalPreview;workspaceSmoke.remotePreviewService.applyRemote=workspaceSmoke.originalApply;true')
  }
  assert.deepEqual(await readFile(apiFile), beforeRemoteCheck)
  assert.equal(await readFile(path.join(folder, 'workspace.json'), 'utf8'), manifestBefore)
  assert.equal(await renderer.evaluate(`document.querySelectorAll('${visible} .collection-request').length`), 2)
  console.log('Remote preview UI passed: failed check, status list and conflict labels, unchanged files and API sidebar.')
  for (const [label, text] of [['저장 도움말', '작업 폴더의 파일에 저장'], ['실행 도움말', '현재 편집값으로 실제 HTTP 요청']]) {
    const trigger = `${visible} .request-action-help[aria-label="${label}"]`
    await renderer.evaluate(`document.querySelector(${JSON.stringify(trigger)}).focus();true`)
    await pressKey('Enter', 'Enter', 13)
    await wait(`document.querySelector('.request-action-help-content')?.textContent.includes(${JSON.stringify(text)})`)
    await pressKey('Escape', 'Escape', 27)
    await wait(`!document.querySelector('.request-action-help-content') && document.activeElement.matches(${JSON.stringify(trigger)})`)
  }
  await mkdir('out', { recursive: true })
  const loadedCapture = await renderer.send('Page.captureScreenshot', { format: 'png' })
  await writeFile('out/workspace-loaded-smoke.png', Buffer.from(loadedCapture.data, 'base64'))
  await input(`${visible} .url-input`, '/unsaved-folder-edit')
  const { nodes: accessibilityNodes } = await renderer.send('Accessibility.getFullAXTree')
  const accessible = (role, name) => accessibilityNodes.find(node => !node.ignored
    && node.role?.value === role && (typeof name === 'string' ? node.name?.value === name : name.test(node.name?.value ?? '')))
  for (const name of ['작업 공간 선택', '저장', '실행']) {
    assert.ok(accessible('button', name), `접근성 버튼 이름: ${name}`)
  }
  assert.ok(accessible('button', /탭 닫기$/))
  assert.ok(accessible('textbox', '요청 URL'))
  assert.ok(accessible('region', '요청 및 응답 결과'))
  const selectedApi = accessible('tab', /미저장/)
  assert.ok(selectedApi?.properties.some(property => property.name === 'selected' && property.value.value === true))

  await renderer.evaluate(`document.querySelector('${visible} .workspace-name').focus();true`)
  const focusTargets = ['.collection-request', '.workspace-tab-select', '.tab-close', '.request-save', '.url-input', '.request-send']
  const reached = new Set()
  for (let step = 0; step < 120 && reached.size < focusTargets.length; step++) {
    await pressKey('Tab', 'Tab', 9)
    const target = await renderer.evaluate(`document.activeElement.closest(${JSON.stringify(focusTargets.join(','))})?.classList.value`)
    if (target) {
      for (const selector of focusTargets) {
        if (target.split(' ').includes(selector.slice(1))) { reached.add(selector) }
      }
    }
  }
  assert.deepEqual([...reached].sort(), [...focusTargets].sort())
  await pressKey('Tab', 'Tab', 9, 8)
  assert.equal(await renderer.evaluate("document.activeElement.matches('.url-input')"), true)
  console.log('Accessibility tree and Tab navigation passed for the primary editing flow.')
  await openFolder(null)
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .url-input`)}).value`), '/unsaved-folder-edit')
  await openFolder(invalid)
  await wait(`Boolean(document.querySelector(${JSON.stringify(`${visible} .workspace-folder-error`)}))`)
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .url-input`)}).value`), '/unsaved-folder-edit')
  const futureFile = path.join(invalid, 'workspace.json')
  const futureManifest = JSON.stringify({ ...sample['workspace.json'], formatVersion: 2 })
  await writeFile(futureFile, futureManifest)
  await openFolder(invalid)
  await wait(`document.querySelector('${visible} .workspace-folder-error')?.textContent.includes('지원하지 않는 작업 공간 포맷')`)
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .url-input').value`), '/unsaved-folder-edit')
  assert.equal(await readFile(futureFile, 'utf8'), futureManifest)
  const conflictManifest = '<<<<<<< HEAD\n{}\n=======\n{"formatVersion":1}\n>>>>>>> peer\n'
  await writeFile(futureFile, conflictManifest)
  await openFolder(invalid)
  await wait(`document.querySelector('${visible} .workspace-folder-error')?.textContent.includes('workspace.json에 Git 병합 충돌 표시')`)
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .url-input').value`), '/unsaved-folder-edit')
  assert.equal(await readFile(futureFile, 'utf8'), conflictManifest)
  await click(`${visible} .workspace-name`)
  await click('.workspace-option:first-child')
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .url-input`)}).value`), '{{baseUrl}}/unsaved-demo')
  await click(`${visible} .workspace-name`)
  await click('.workspace-option:last-child')
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .url-input`)}).value`), '/unsaved-folder-edit')
  await input(`${visible} input[aria-label="Query params 1행 값"]`, '[7, 8]')
  // 기존 저장 버튼으로 실제 파일에 쓰고 선택하지 않은 세트·환경·manifest는 보존합니다.
  await click(`${visible} .request-save`)
  await wait(`document.querySelector(${JSON.stringify(`${visible} .workspace-request-toast .workspace-toast-text`)})?.textContent==='저장했습니다.'`)
  await assertStatusAnnouncement('저장했습니다.')
  assert.equal(await renderer.evaluate(`Boolean(document.querySelector('${visible} .workspace-toasts .workspace-request-toast'))`), true)
  await click(`${visible} .workspace-request-toast button[aria-label="안내 알림 닫기"]`)
  await wait(`!document.querySelector('${visible} .workspace-request-toast')`)
  const saved = JSON.parse(await readFile(apiFile, 'utf8'))
  assert.equal(saved.url, '/unsaved-folder-edit')
  assert.equal(saved.presets.find(preset => preset.id === saved.defaultPresetId).values.query[saved.request.query[0].id].value, '[7, 8]')
  const originalApi = sample[`apis/${apiId}.json`]
  assert.deepEqual(saved.presets.filter(preset => preset.id !== saved.defaultPresetId), originalApi.presets.filter(preset => preset.id !== originalApi.defaultPresetId))
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .request-save`)})?.disabled`), true)
  // 쓰기 중 추가 편집은 완료 후에도 미저장으로 남아야 합니다.
  await input(`${visible} .url-input`, '/saved-copy')
  await main.evaluate(`workspaceSmoke.rename=process.mainModule.require('node:fs/promises').rename;workspaceSmoke.paused=false;workspaceSmoke.resume=null;process.mainModule.require('node:fs/promises').rename=async(from,to)=>{if(to.endsWith(${JSON.stringify(`${apiId}.json`)})){workspaceSmoke.paused=true;await new Promise(resolve=>workspaceSmoke.resume=resolve)}return workspaceSmoke.rename(from,to)};true`)
  await click(`${visible} .request-save`)
  for (let attempt = 0; attempt < 100; attempt++) { if (await main.evaluate('workspaceSmoke.paused')) { break }; await delay(50) }
  assert.equal(await main.evaluate('workspaceSmoke.paused'), true)
  await input(`${visible} .url-input`, '/edited-during-save')
  await main.evaluate('workspaceSmoke.resume();true')
  await wait(`document.querySelector(${JSON.stringify(`${visible} .request-save`)})?.textContent==='저장'`)
  await main.evaluate("process.mainModule.require('node:fs/promises').rename=workspaceSmoke.rename;delete workspaceSmoke.rename;true")
  assert.equal(JSON.parse(await readFile(apiFile, 'utf8')).url, '/saved-copy')
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .url-input`)}).value`), '/edited-during-save')
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .request-save`)})?.disabled`), false)
  await click(`${visible} .request-save`)
  await wait(`document.querySelector(${JSON.stringify(`${visible} .request-save`)})?.disabled===true`)
  const beforeConflict = await readFile(apiFile, 'utf8')
  await writeFile(apiFile, JSON.stringify({ ...JSON.parse(beforeConflict), url: '/external-editor' }))
  await input(`${visible} .url-input`, '/keep-unsaved-after-conflict')
  await click(`${visible} .request-save`)
  await wait(`document.querySelector(${JSON.stringify(`${visible} .workspace-request-toast .workspace-toast-text`)})?.textContent.includes('기준 내용')`)
  assert.equal(JSON.parse(await readFile(apiFile, 'utf8')).url, '/external-editor')
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .url-input`)}).value`), '/keep-unsaved-after-conflict')
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .request-save`)})?.disabled`), false)
  // 외부 편집기가 원래 내용으로 복귀한 상황을 만들고, 재열기 시 마지막 저장값을 확인합니다.
  await writeFile(apiFile, beforeConflict)
  for (const [relative, data] of Object.entries(sample)) {
    if (relative === `apis/${apiId}.json`) { continue }
    assert.equal(await readFile(path.join(folder, relative), 'utf8'), JSON.stringify(data))
  }
  const saveCapture = await renderer.send('Page.captureScreenshot', { format: 'png' })
  await writeFile('out/workspace-save-smoke.png', Buffer.from(saveCapture.data, 'base64'))
  await main.evaluate(`workspaceSmoke.choices.push(${JSON.stringify(empty)});true`)
  await click(`${visible} .workspace-name`)
  await click('.workspace-create-action')
  await input('.workspace-name-input', '폴더 생성 테스트')
  await click('.workspace-create-submit')
  await wait(`document.querySelector(${JSON.stringify(`${visible} .workspace-selected-name`)})?.textContent==='폴더 생성 테스트'`)
  const created = JSON.parse(await readFile(path.join(empty, 'workspace.json'), 'utf8'))
  assert.equal(created.name, '폴더 생성 테스트'); assert.deepEqual(created.collections, [])
  assert.equal(await readFile(path.join(folder, 'workspace.json'), 'utf8'), manifestBefore)
  // 신뢰 경로는 Main 선택 응답으로만 공급하며 Renderer에는 공개하지 않습니다.
  await main.evaluate(`workspaceSmoke.choices.push(${JSON.stringify(folder)});true`)
  const opened = await renderer.evaluate(`window.apidocDesktop.workspace.open({requestId:${JSON.stringify(randomUUID())},payload:{source:'dialog'}})`)
  assert.equal(opened.ok, true)
  const oldHandle = opened.data.connection.handle
  const snapshot = await renderer.evaluate(`window.apidocDesktop.workspace.snapshot({requestId:${JSON.stringify(randomUUID())},payload:{handle:${JSON.stringify(oldHandle)}}})`)
  assert.equal(snapshot.ok, true)
  await mkdir('out', { recursive: true })
  const screenshot = await renderer.send('Page.captureScreenshot', { format: 'png' })
  await writeFile('out/workspace-smoke.png', Buffer.from(screenshot.data, 'base64'))
  const secondApi = snapshot.data.apis.find(api => api.id !== apiId)
  const secondApiFile = path.join(folder, 'apis', `${secondApi.id}.json`)
  const secondApiText = await readFile(secondApiFile, 'utf8')
  const secondApiDocument = JSON.parse(secondApiText)
  const removedPreset = { ...secondApiDocument.presets[0], id: randomUUID(), name: '삭제될 입력 세트' }
  const removedApiId = randomUUID()
  const removedApiFile = path.join(folder, 'apis', `${removedApiId}.json`)
  const preferencesManifestFile = path.join(folder, 'workspace.json')
  const preferencesManifest = await readFile(preferencesManifestFile, 'utf8')
  const expandedManifest = JSON.parse(preferencesManifest)
  expandedManifest.collections[0].apiIds.push(removedApiId)
  await writeFile(removedApiFile, JSON.stringify({ ...secondApiDocument, id: removedApiId, name: '삭제될 API' }))
  await writeFile(preferencesManifestFile, JSON.stringify(expandedManifest))
  await writeFile(secondApiFile, JSON.stringify({ ...secondApiDocument, presets: [...secondApiDocument.presets, removedPreset] }))
  const preferences = { openTabs: [{ apiId: secondApi.id, selectedPresetId: removedPreset.id }, { apiId: removedApiId, selectedPresetId: null }, { apiId, selectedPresetId: null }],
    activeApiId: apiId, editorViews: [{ apiId, bodyView: 'json' }] }
  const savedPreferences = await renderer.evaluate(`window.apidocDesktop.personal.editorPreferences({requestId:${JSON.stringify(randomUUID())},payload:{handle:${JSON.stringify(oldHandle)},settings:${JSON.stringify(preferences)}}})`)
  assert.equal(savedPreferences.ok, true)
  assert.equal(savedPreferences.data.openTabs[0].selectedPresetId, removedPreset.id)
  assert.equal(savedPreferences.data.openTabs[1].apiId, removedApiId)
  await writeFile(preferencesManifestFile, preferencesManifest)
  await unlink(removedApiFile)
  await writeFile(secondApiFile, secondApiText)
  await renderer.send('Page.reload')
  await wait(`Boolean(window.apidocDesktop?.workspace && document.querySelector(${JSON.stringify(`${visible} .url-input`)}))`)
  const stale = await renderer.evaluate(`window.apidocDesktop.workspace.snapshot({requestId:${JSON.stringify(randomUUID())},payload:{handle:${JSON.stringify(oldHandle)}}})`)
  assert.equal(stale.ok, false); assert.equal(stale.error.code, 'WORKSPACE_NOT_OPEN')
  await openFolder(folder)
  const tabOrder = await renderer.evaluate(`[...document.querySelectorAll(${JSON.stringify(`${visible} .workspace-tab-select`)})].map(tab=>tab.textContent.trim())`)
  assert.deepEqual(tabOrder, [secondApi, snapshot.data.apis.find(api => api.id === apiId)].map(api => JSON.parse(api.json).name))
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .workspace-tab-select[data-state=active]`)})?.textContent.trim()`), tabOrder[1])
  await click(`${visible} .request-section-trigger[id$="-trigger-body"]`)
  // 이 샘플의 비활성 필드에는 숫자로 변환할 수 없는 값이 있어 필드 보기로 복원합니다.
  await wait(`document.querySelector('${visible} .body-editor .view-tabs-trigger[id$="-trigger-fields"]')?.getAttribute('data-state') === 'active'`)
  await renderer.evaluate(`document.querySelector('${visible} .workspace-tab-select[data-state="active"]').focus();true`)
  await pressKey('ArrowLeft', 'ArrowLeft', 37)
  await wait(`document.activeElement.matches('.workspace-tab-select') && document.activeElement.textContent.trim()===${JSON.stringify(tabOrder[0])}`)
  const secondApiPreset = secondApiDocument.presets.find(preset => preset.id === secondApiDocument.defaultPresetId)
  await wait(`document.querySelector('${visible} .payload-picker')?.textContent.trim() === ${JSON.stringify(secondApiPreset.name)}`)
  await main.evaluate(`workspaceSmoke.choices.push(${JSON.stringify(folder)});true`)
  // 같은 프레임에서 다시 열면 화면이 사용 중인 핸들이 반환됩니다.
  const inspection = await renderer.evaluate(`window.apidocDesktop.workspace.open({requestId:crypto.randomUUID(),payload:{source:'dialog'}})`)
  assert.equal(inspection.data.status, 'opened')
  const inspectionHandle = JSON.stringify(inspection.data.connection.handle)
  await wait(`window.apidocDesktop.personal.editorPreferences({requestId:crypto.randomUUID(),payload:{handle:${inspectionHandle}}})
    .then(result => result.ok && result.data?.activeApiId === ${JSON.stringify(secondApi.id)} && result.data.openTabs[0]?.selectedPresetId === ${JSON.stringify(secondApiPreset.id)})`)
  await pressKey('ArrowRight', 'ArrowRight', 39)
  await wait(`document.querySelector(${JSON.stringify(`${visible} .url-input`)})?.value==='/edited-during-save'`)
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} .request-save`)})?.disabled`), true)
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${visible} input[aria-label="Query params 1행 값"]`)}).value`), '[7, 8]')
  const externalMessage = '.workspace-external-change'
  const beforeExternal = await readFile(apiFile, 'utf8')
  await writeFile(apiFile, '{partial')
  await delay(3300)
  assert.equal(await renderer.evaluate(`Boolean(document.querySelector('${externalMessage}'))`), false)
  await click(`${visible} .workspace-git-local-trigger`)
  await wait("Boolean(document.querySelector('.workspace-git-local-dialog'))")
  await renderer.evaluate("window.dispatchEvent(new Event('focus'));true")
  await delay(200)
  assert.equal(await renderer.evaluate(`Boolean(document.querySelector('${externalMessage}'))`), false)
  await pressKey('Escape', 'Escape', 27)
  await wait(`!document.querySelector('.workspace-git-local-dialog') && document.querySelector('${externalMessage}')?.textContent.includes('확인할 수 없습니다')`)
  await click(`${externalMessage} .workspace-external-later`)
  await wait(`!document.querySelector('${externalMessage}')`)
  await renderer.evaluate(`document.querySelector('${visible} .workspace-external-review').focus();true`)
  await pressKey('Enter', 'Enter', 13)
  await wait(`Boolean(document.querySelector('${externalMessage}'))`)
  await pressKey('Escape', 'Escape', 27)
  await wait(`!document.querySelector('${externalMessage}') && document.activeElement.matches('${visible} .workspace-external-review')`)
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .url-input').value`), '/edited-during-save')
  await input(`${visible} .url-input`, '/unsaved-external-conflict')
  const changedApi = { ...JSON.parse(beforeExternal), url: '/external-conflict' }
  await writeFile(apiFile, JSON.stringify(changedApi))
  await click(`${visible} .workspace-external-review`)
  await wait(`document.querySelector('${externalMessage}')?.textContent.includes('외부에서 변경')`)
  await click(`${externalMessage} .workspace-external-apply`)
  await wait(`document.querySelector('${externalMessage}')?.textContent.includes('미저장 편집과 겹치는 API')`)
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .url-input').value`), '/unsaved-external-conflict')
  await writeFile(apiFile, beforeExternal)
  await click(`${externalMessage} .workspace-external-apply`)
  await wait(`!document.querySelector('${externalMessage}')`)
  await click(`${visible} .workspace-external-review`)
  await wait(`document.querySelector('.workspace-file-check-notice')?.textContent.includes('외부 파일 변경이 없습니다.')`)
  await input(`${visible} .url-input`, '/edited-during-save')
  const peer = path.join(root, 'git-peer')
  const remote = path.join(root, 'git-remote.git')
  await git(root, 'init', '--bare', '-b', 'main', remote)
  await git(folder, 'init', '-b', 'main')
  await git(folder, 'add', 'workspace.json', 'apis', 'environments')
  await git(folder, 'commit', '-m', 'Initial fixture')
  await git(folder, 'push', remote, 'main')
  await git(root, 'clone', '--local', remote, peer)
  await openFolder(peer)
  await wait(`document.querySelector('${visible} .url-input')?.value === '/edited-during-save'`)
  if (process.env.APIDOC_TEST_GIT_AUTH === '1') {
    const trigger = `${visible} .workspace-git-auth-trigger`
    const personal = path.join(process.env.APIDOC_TEST_USER_DATA_DIR, 'git-auth')
    const token = 'smoke-test-token'
    const origin = 'https://example.invalid/shared.git'
    const alternateOrigin = 'https://example.invalid/other.git'
    await git(peer, 'remote', 'set-url', 'origin', alternateOrigin)
    await click(trigger)
    await wait(`document.querySelector('.workspace-git-auth-origin')?.textContent.includes('${alternateOrigin}')`)
    await git(peer, 'remote', 'set-url', 'origin', origin)
    assert.equal(await renderer.evaluate("document.querySelector('#git-auth-token').type"), 'password')
    await input('#git-auth-username', 'smoke-test-user')
    await input('#git-auth-token', token)
    await click('.workspace-git-auth-form button[type="submit"]')
    await wait("document.querySelector('.workspace-git-auth-error')?.textContent.includes('origin이 변경됐습니다')")
    await pressKey('Escape', 'Escape', 27)
    await wait("!document.querySelector('.workspace-git-auth-dialog') && document.activeElement.matches('.workspace-git-auth-trigger')")
    await click(trigger)
    await wait(`document.querySelector('.workspace-git-auth-origin')?.textContent.includes('${origin}')`)
    await input('#git-auth-username', 'smoke-test-user')
    await input('#git-auth-token', token)
    await click('.workspace-git-auth-form button[type="submit"]')
    await wait("document.querySelector('.workspace-git-auth-origin [role=status]')?.textContent === '인증 정보 저장됨'")
    const [encrypted] = await readdir(personal)
    assert.equal((await readFile(path.join(personal, encrypted))).includes(token), false)
    assert.equal(await renderer.evaluate("document.querySelector('#git-auth-token').value"), '')
    await pressKey('Escape', 'Escape', 27)
    await wait("!document.querySelector('.workspace-git-auth-dialog')")
    await click(trigger)
    await wait("document.querySelector('.workspace-git-auth-origin [role=status]')?.textContent === '인증 정보 저장됨'")
    await click('.workspace-git-auth-actions button[type="button"]')
    await wait("document.querySelector('.workspace-git-auth-origin [role=status]')?.textContent === '저장된 인증 정보 없음'")
    assert.deepEqual(await readdir(personal), [])
    await pressKey('Escape', 'Escape', 27)
    await git(peer, 'remote', 'set-url', 'origin', remote)
  }
  await input(`${visible} .url-input`, '/git-pulled-api')
  await click(`${visible} .request-save`)
  await wait(`document.querySelector('${visible} .workspace-request-toast .workspace-toast-text')?.textContent === '저장했습니다.'`)
  const gitApiPath = `apis/${apiId}.json`
  assert.equal((await git(peer, 'diff', '--name-only')).stdout.trim(), gitApiPath)
  await click(`${visible} .workspace-git-local-trigger`)
  await click('.workspace-git-local-review')
  await wait("document.querySelectorAll('.workspace-git-local-file').length === 1")
  assert.ok((await renderer.evaluate("document.querySelector('.workspace-git-local-file').textContent")).includes(gitApiPath))
  await click('.workspace-git-local-diff')
  await wait("document.querySelector('.workspace-git-local-patch')?.textContent.includes('/git-pulled-api')")
  await pressKey('Escape', 'Escape', 27)
  await wait("!document.querySelector('.workspace-git-local-dialog') && document.activeElement.matches('.workspace-git-local-trigger')")
  assert.equal((await git(peer, 'diff', '--cached', '--name-only')).stdout.trim(), '')
  assert.equal((await git(peer, 'diff', '--name-only')).stdout.trim(), gitApiPath)
  await git(peer, 'config', '--local', 'user.name', 'APIDOC Test')
  await git(peer, 'config', '--local', 'user.email', 'apidoc@example.invalid')
  await click(`${visible} .workspace-git-local-trigger`)
  await click('.workspace-git-local-review')
  await wait("document.querySelectorAll('.workspace-git-local-file').length === 1")
  await click('.workspace-git-local-select')
  await input('.workspace-git-local-message', 'Edit API in second workspace')
  await click('.workspace-git-local-submit')
  await wait("document.querySelector('.workspace-git-local-notice')?.textContent.includes('로컬 커밋을 만들었습니다')")
  assert.equal((await git(peer, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).stdout.trim(), gitApiPath)
  const pushReview = { checkId: randomUUID(), branch: 'main', head: (await git(peer, 'rev-parse', 'HEAD')).stdout.trim(), commits: 1 }
  await main.evaluate(`(()=>{
    const path=process.mainModule.require('node:path')
    const {app}=process.mainModule.require('electron')
    const proto=process.mainModule.require(path.join(app.getAppPath(),'dist-electron','electron','workspace','workspace-service.cjs')).WorkspaceService.prototype
    workspaceSmoke.pushTest={proto,review:proto.reviewGitPush,push:proto.pushGitChanges,requests:[]}
    const reviewed=${JSON.stringify(pushReview)}
    proto.reviewGitPush=async function(owner,input){await this.snapshot(owner,input);return reviewed}
    proto.pushGitChanges=async function(owner,input){
      await this.snapshot(owner,{handle:input.handle})
      workspaceSmoke.pushTest.requests.push(input.checkId)
      return {head:reviewed.head}
    }
    return true
  })()`)
  try {
    await click('.workspace-git-push-review')
    await wait("document.querySelector('.workspace-git-push-summary')?.textContent.includes('origin/main에 커밋 1개')")
    assert.deepEqual(await main.evaluate('workspaceSmoke.pushTest.requests'), [])
    await click('.workspace-git-push-submit')
    await wait("document.querySelector('.workspace-git-local-notice')?.textContent.includes('원격에 올렸습니다')")
    assert.deepEqual(await main.evaluate('workspaceSmoke.pushTest.requests'), [pushReview.checkId])
  } finally {
    await main.evaluate('(()=>{const p=workspaceSmoke.pushTest;p.proto.reviewGitPush=p.review;p.proto.pushGitChanges=p.push;return true})()')
  }
  await pressKey('Escape', 'Escape', 27)
  await wait("!document.querySelector('.workspace-git-local-dialog')")
  await git(peer, 'push', 'origin', 'main')
  await openFolder(folder)
  await git(folder, 'pull', '--ff-only', remote, 'main')
  await renderer.evaluate("window.dispatchEvent(new Event('focus'));true")
  await wait(`document.querySelector('${externalMessage}')?.textContent.includes('외부에서 변경')`)
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .url-input').value`), '/edited-during-save')
  await click(`${externalMessage} .workspace-external-apply`)
  await wait(`document.querySelector('${visible} .url-input')?.value === '/git-pulled-api'`)
  await renderer.send('Page.reload')
  await wait(`document.querySelector('${visible} .workspace-storage-badge')?.textContent === '샘플 · 메모리'`)
  await openFolder(folder)
  await wait(`document.querySelector('${visible} .url-input')?.value === '/git-pulled-api'`)
  assert.equal(await readFile(apiFile, 'utf8'), await readFile(path.join(peer, gitApiPath), 'utf8'))
  console.log('Git sharing UI passed: clone, edit and save in peer, push/pull, explicit apply and reopen.')
  const beforeHistory = await readFile(apiFile, 'utf8')
  const historyApi = JSON.parse(beforeHistory)
  const otherPreset = historyApi.presets.find(preset => preset.id !== historyApi.defaultPresetId)
  await click(`${visible} .payload-picker`)
  await click('.payload-option:nth-child(2) .payload-select')
  await wait(`document.querySelector('${visible} .payload-picker')?.textContent.includes(${JSON.stringify(otherPreset.name)})`)
  await input(`${visible} .url-input`, '/dirty-before-restore')
  async function chooseHistory() {
    await click(`${visible} .request-history`)
    await wait("document.querySelectorAll('.save-history-entry').length >= 3")
    const index = await renderer.evaluate("Array.from(document.querySelectorAll('.save-history-entry')).findIndex(entry => entry.querySelector('.save-history-url').textContent === '/unsaved-folder-edit')")
    assert.ok(index >= 0)
    await click(`.save-history-entry:nth-child(${index + 1})`)
    await click('.save-history-restore')
    await wait("document.querySelector('[role=alertdialog]')?.textContent.includes('저장 이력 되돌리기')")
  }
  await chooseHistory()
  await click('.confirmation-actions button:first-child')
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .url-input').value`), '/dirty-before-restore')
  await chooseHistory()
  await click('.confirmation-actions button:last-child')
  await wait(`document.querySelector('${visible} .url-input')?.value === '/unsaved-folder-edit'`)
  assert.equal(await readFile(apiFile, 'utf8'), beforeHistory)
  assert.ok((await renderer.evaluate(`document.querySelector('${visible} .payload-picker').textContent`)).includes(otherPreset.name))
  await click(`${visible} .request-save`)
  await wait(`document.querySelector('${visible} .workspace-request-toast .workspace-toast-text')?.textContent === '저장했습니다.'`)
  await main.evaluate(`workspaceSmoke.choices.push(${JSON.stringify(folder)});true`)
  const historyReopened = await renderer.evaluate(`window.apidocDesktop.workspace.open({requestId:${JSON.stringify(randomUUID())},payload:{source:'dialog'}})`)
  assert.equal(historyReopened.ok, true)
  const restoredApi = JSON.parse(historyReopened.data.snapshot.apis.find(item => item.id === apiId).json)
  assert.equal(restoredApi.url, '/unsaved-folder-edit')
  assert.deepEqual(restoredApi.presets.find(preset => preset.id === historyApi.defaultPresetId), historyApi.presets.find(preset => preset.id === historyApi.defaultPresetId))
  assert.deepEqual(restoredApi.presets.find(preset => preset.id === otherPreset.id).values, historyApi.presets.find(preset => preset.id === historyApi.defaultPresetId).values)
  console.log('Stored history UI passed: list after reload, confirmation, restore to current preset, separate save and reopen.')
  async function menu(name, action) {
    await click(`${visible} button[aria-label="${name} 메뉴"]`)
    const index = await renderer.evaluate(`Array.from(document.querySelectorAll('.collection-menu > *')).findIndex(item => item.textContent === ${JSON.stringify(action)})`)
    assert.ok(index >= 0, action)
    await click(`.collection-menu > .collection-menu-item:nth-child(${index + 1})`)
  }
  async function submitTree(name) {
    await input('.entity-name-input', name)
    await click('.collection-edit-form button[type="submit"]')
    await wait("!document.querySelector('.collection-edit-dialog')")
  }
  async function selectOption(trigger, label) {
    await click(trigger)
    await wait("Boolean(document.querySelector('[role=\"listbox\"] [role=\"option\"]'))")
    const index = await renderer.evaluate(`(() => {
      const option = Array.from(document.querySelectorAll('[role="option"]')).find(item => (item.querySelector('.body-format-option-label') ?? item).textContent.trim() === ${JSON.stringify(label)})
      return option ? Array.from(option.parentElement.children).indexOf(option) + 1 : 0
    })()`)
    assert.ok(index, `${label}: ${await renderer.evaluate("Array.from(document.querySelectorAll('[role=option]')).map(item => item.textContent).join(', ')")}`)
    // Radix Select의 키보드 선택은 메뉴 배치나 포인터 이동에 의존하지 않습니다.
    for (const key of ['Home', ...Array(index - 1).fill('ArrowDown'), 'Enter']) {
      const code = { Home: 36, ArrowDown: 40, Enter: 13 }[key]
      await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code })
      await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code })
      await delay(75)
    }
    await wait("!document.querySelector('[role=\"listbox\"]')")
  }
  const originalName = sample['workspace.json'].collections[0].name
  await click(`${visible} .collection-add`)
  await submitTree('화면 검증 컬렉션')
  await menu('화면 검증 컬렉션', '위로 이동')
  await wait(`document.querySelector('${visible} .collection-group')?.ariaLabel==='화면 검증 컬렉션'`)
  await menu('화면 검증 컬렉션', '폴더 추가')
  await submitTree('화면 검증 폴더')
  await menu('화면 검증 폴더', '수정')
  await selectOption('.folder-collection-field button', originalName)
  await submitTree('이동한 폴더')
  const moved = JSON.parse(await readFile(path.join(folder, 'workspace.json'), 'utf8'))
  assert.equal(moved.collections[0].name, '화면 검증 컬렉션')
  assert.ok(moved.collections.find(item => item.name === originalName).folders.some(item => item.name === '이동한 폴더'))
  const apiName = sample[`apis/${apiId}.json`].name
  await menu('화면 검증 컬렉션', 'API 추가')
  await input('.api-url-input', '/file-api-search')
  await submitTree('새 파일 API')
  const apiManifest = JSON.parse(await readFile(path.join(folder, 'workspace.json'), 'utf8'))
  const newId = apiManifest.collections.find(item => item.name === '화면 검증 컬렉션').apiIds[0]
  const newFile = path.join(folder, 'apis', `${newId}.json`)
  assert.equal(JSON.parse(await readFile(newFile, 'utf8')).url, '/file-api-search')
  await menu('새 파일 API', '수정')
  await selectOption('.api-collection-field button', originalName)
  await selectOption('.api-folder-field button', '이동한 폴더')
  await submitTree('이름 바꾼 파일 API')
  assert.equal(JSON.parse(await readFile(newFile, 'utf8')).name, '이름 바꾼 파일 API')
  const movedApiTree = JSON.parse(await readFile(path.join(folder, 'workspace.json'), 'utf8')).collections
  assert.deepEqual(movedApiTree.find(item => item.name === originalName).folders.find(item => item.name === '이동한 폴더').apiIds, [newId])
  for (const query of ['이름 바꾼 파일 API', 'GET', '/file-api-search']) {
    await input(`${visible} .collection-search`, query)
    await wait(`Array.from(document.querySelectorAll('${visible} .collection-request-name')).some(item => item.textContent === '이름 바꾼 파일 API')`)
  }
  await input(`${visible} .collection-search`, 'no-matching-api')
  await wait(`document.querySelectorAll('${visible} .collection-request').length === 0`)
  await input(`${visible} .collection-search`, '')
  // 요청 편집기에서 작성한 순서와 값이 공유 파일과 새 화면에서 같은지 확인합니다.
  const editorUrl = '/file-api-search/{robotId}'
  await selectOption(`${visible} .method-select`, 'PUT')
  await input(`${visible} .url-input`, editorUrl)
  function sectionButton(section) {
    return `${visible} .request-section-trigger[id$="-trigger-${section}"]`
  }
  function requestField(label, index, property) {
    return `${visible} .request-section-content[data-state="active"] [aria-label="${label} ${index + 1}행 ${property}"]`
  }
  const fieldCases = [
    { section: 'path', label: 'Path params', fields: [['robotId', '42', true]] },
    { section: 'query', label: 'Query params', fields: [['tag', 'first', true], ['tag', 'second', false], ['tag', 'third', true]] },
    { section: 'headers', label: 'Request headers', fields: [['X-Tag', 'one', true], ['X-Tag', 'two', false], ['X-Tag', 'three', true]] },
  ]
  for (const { section, label, fields } of fieldCases) {
    await click(sectionButton(section))
    for (const [index, [key, value, enabled]] of fields.entries()) {
      await click(`${visible} .request-section-content[data-state="active"] .response-add-field`)
      await input(requestField(label, index, '키'), key)
      await input(requestField(label, index, '값'), value)
      if (!enabled) { await click(requestField(label, index, '사용')) }
    }
  }
  await click(`${visible} .request-save`)
  await wait(`document.querySelector('${visible} .workspace-request-toast .workspace-toast-text')?.textContent === '저장했습니다.'`)
  const editedApi = JSON.parse(await readFile(newFile, 'utf8'))
  assert.equal(editedApi.method, 'PUT')
  assert.equal(editedApi.url, editorUrl)
  const editedValues = editedApi.presets.find(preset => preset.id === editedApi.defaultPresetId).values
  for (const { section, fields } of fieldCases) {
    assert.deepEqual(editedApi.request[section].map(field => {
      const { value, enabled } = editedValues[section][field.id]
      return [field.name, value, enabled]
    }), fields)
  }
  await renderer.send('Page.reload')
  await wait(`document.querySelector('${visible} .workspace-storage-badge')?.textContent === '샘플 · 메모리'`)
  await openFolder(folder)
  await click(`${visible} .collection-api-row:has(button[aria-label="이름 바꾼 파일 API 메뉴"]) .collection-request`)
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .method-select').textContent.trim()`), 'PUT')
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .url-input').value`), editorUrl)
  for (const { section, label, fields } of fieldCases) {
    await click(sectionButton(section))
    for (const [index, [key, value, enabled]] of fields.entries()) {
      const readField = (property, expression) => renderer.evaluate(`document.querySelector(${JSON.stringify(requestField(label, index, property))})${expression}`)
      assert.equal(await readField('키', '.value'), key)
      assert.equal(await readField('값', '.value'), value)
      assert.equal(await readField('사용', ".getAttribute('aria-checked')"), String(enabled))
    }
  }
  console.log('Request editor UI passed: method, URL, path, duplicate query/headers, order and enabled values after reopen.')
  await click(sectionButton('body'))
  const formatTrigger = `${visible} .body-format-select`
  async function saveBody(expectedFormat) {
    await click(`${visible} .request-save`)
    await wait(`document.querySelector('${visible} .workspace-request-toast .workspace-toast-text')?.textContent === '저장했습니다.'`)
    const saved = JSON.parse(await readFile(newFile, 'utf8'))
    assert.equal(saved.request.body.format, expectedFormat)
    return { saved, values: saved.presets.find(preset => preset.id === saved.defaultPresetId).values }
  }
  await click(`${visible} .body-editor .view-tabs-trigger[id$="-trigger-json"]`)
  const jsonBody = `${visible} [aria-label="요청 JSON 본문"]`
  await wait(`Boolean(document.querySelector(${JSON.stringify(jsonBody)}))`)
  await click(jsonBody)
  await renderer.send('Input.insertText', { text: '{"code":42}' })
  const savedJson = await saveBody('json')
  const jsonField = savedJson.saved.request.body.json.find(field => field.name === 'code')
  assert.equal(savedJson.values.body.fields[jsonField.id], '42')
  await renderer.send('Page.reload')
  await wait(`document.querySelector('${visible} .workspace-storage-badge')?.textContent === '샘플 · 메모리'`)
  await openFolder(folder)
  await wait(`document.querySelector('${visible} .url-input')?.value === ${JSON.stringify(editorUrl)}`)
  await click(sectionButton('body'))
  await wait(`document.querySelector(${JSON.stringify(jsonBody)})?.textContent.includes('"code": 42')`)
  await selectOption(formatTrigger, '텍스트')
  const plainText = '  첫 줄\n두 번째 줄 + &  '
  await input(`${visible} .body-text-input`, plainText)
  for (const method of ['GET', 'HEAD']) {
    await selectOption(`${visible} .method-select`, method)
    const stored = await saveBody('text')
    assert.equal(await renderer.evaluate(`Boolean(document.querySelector('${visible} .body-method-notice'))`), false)
    assert.equal(stored.saved.method, method)
    assert.equal(stored.values.text, plainText)
  }
  await selectOption(`${visible} .method-select`, 'PUT')
  await selectOption(formatTrigger, 'URL 인코딩 폼')
  for (const [index, value] of ['한 글 &+', 'second'].entries()) {
    await click(`${visible} .body-add-field`)
    await input(`${visible} [aria-label="URL 인코딩 폼 ${index + 1}행 키"]`, 'tag')
    await input(`${visible} [aria-label="URL 인코딩 폼 ${index + 1}행 값"]`, value)
  }
  await click(`${visible} [aria-label="URL 인코딩 폼 2행 사용"]`)
  const savedForm = await saveBody('urlencoded')
  assert.deepEqual(savedForm.saved.request.body.urlencoded.map(field => [field.name, savedForm.values.urlencoded[field.id]]),
    [['tag', { enabled: true, value: '한 글 &+' }], ['tag', { enabled: false, value: 'second' }]])
  await selectOption(formatTrigger, 'Multipart 폼')
  await click(`${visible} .body-add-field`)
  await input(`${visible} [aria-label="Multipart 1행 키"]`, 'attachment')
  await selectOption(`${visible} [aria-label="Multipart 1행 타입"]`, 'file')
  const { root: domRoot } = await renderer.send('DOM.getDocument', {})
  const { nodeId: fileInput } = await renderer.send('DOM.querySelector', { nodeId: domRoot.nodeId, selector: `${visible} .multipart-file-input` })
  assert.ok(fileInput)
  await renderer.send('DOM.setFileInputFiles', { nodeId: fileInput, files: [apiFile] })
  await wait(`document.querySelector('${visible} .multipart-file-name')?.textContent === ${JSON.stringify(path.basename(apiFile))}`)
  const storedMultipart = await saveBody('multipart')
  assert.deepEqual(Object.values(storedMultipart.values.multipart), [{ enabled: true }])
  assert.ok(!(await readFile(newFile, 'utf8')).includes(path.basename(apiFile)))
  let sentMultipart
  const uploadServer = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) { chunks.push(chunk) }
    sentMultipart = { contentType: request.headers['content-type'], body: Buffer.concat(chunks) }
    response.writeHead(204).end()
  })
  uploadServer.listen(0, '127.0.0.1')
  await once(uploadServer, 'listening')
  try {
    await input(`${visible} .url-input`, `http://127.0.0.1:${uploadServer.address().port}/upload`)
    // 첨부 파일 읽기를 멈춰 전송 전 취소를 검증합니다.
    await renderer.evaluate(`(() => {
      const original = File.prototype.arrayBuffer
      window.releaseUploadRead = null
      File.prototype.arrayBuffer = function () {
        return new Promise(resolve => { window.releaseUploadRead = () => resolve(original.call(this)) })
      }
      window.restoreUploadRead = () => {
        File.prototype.arrayBuffer = original
        window.releaseUploadRead?.()
        delete window.releaseUploadRead
        delete window.restoreUploadRead
      }
      return true
    })()`)
    try {
      await click(`${visible} .request-send`)
      await wait('typeof window.releaseUploadRead === "function"')
      await click(`${visible} .request-send`)
    } finally { await renderer.evaluate('window.restoreUploadRead();true') }
    await wait(`document.querySelector('${visible}')?.textContent.includes('실행이 취소되었습니다')`)
    assert.equal(sentMultipart, undefined)
    await click(`${visible} .request-send`)
    await wait(`document.querySelector('${visible} .response-viewer [role="status"]')?.textContent === '실행 완료: 204'`)
    assert.match(sentMultipart.contentType, /^multipart\/form-data; boundary=/)
    const form = await new Response(sentMultipart.body, { headers: { 'content-type': sentMultipart.contentType } }).formData()
    const attachment = form.get('attachment')
    assert.equal(attachment.name, path.basename(apiFile))
    assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), await readFile(apiFile))
    await click(`${visible} .response-view-tabs [role="tab"][id$="-trigger-headers"]`)
    assert.ok((await renderer.evaluate(`Array.from(document.querySelectorAll('${visible} .exchange-headers-table .exchange-header-value'), cell => cell.textContent)`)).includes(sentMultipart.contentType))
    await click(`${visible} .response-view-tabs [role="tab"][id$="-trigger-payload"]`)
    const sentPreview = await renderer.evaluate(`document.querySelector('${visible} [aria-label="실행 당시 Request Body"] code').textContent`)
    assert.deepEqual(JSON.parse(sentPreview)[0].file, { name: path.basename(apiFile), size: attachment.size })
    assert.ok((await renderer.evaluate(`document.querySelector('${visible} .response-view-content[data-state="active"] .request-snapshot-notice').textContent`)).includes(`전송한 본문 ${sentMultipart.body.length} B`))
    assert.equal(JSON.parse(await readFile(newFile, 'utf8')).url, editorUrl)
    await input(`${visible} .url-input`, editorUrl)
    console.log('Multipart UI passed: selected file byte-for-byte, generated boundary, metadata-only preview.')
  } finally { await new Promise(resolve => uploadServer.close(resolve)) }
  await selectOption(formatTrigger, '없음')
  await saveBody('none')
  await renderer.send('Page.reload')
  await wait(`document.querySelector('${visible} .workspace-storage-badge')?.textContent === '샘플 · 메모리'`)
  await openFolder(folder)
  await click(`${visible} .collection-api-row:has(button[aria-label="이름 바꾼 파일 API 메뉴"]) .collection-request`)
  await click(sectionButton('body'))
  await wait(`document.querySelector('${formatTrigger}')?.textContent === '없음'`)
  await selectOption(formatTrigger, '텍스트')
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .body-text-input').value`), plainText)
  await selectOption(formatTrigger, 'URL 인코딩 폼')
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} [aria-label="URL 인코딩 폼 1행 값"]').value`), '한 글 &+')
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} [aria-label="URL 인코딩 폼 2행 사용"]').getAttribute('aria-checked')`), 'false')
  await selectOption(formatTrigger, 'Multipart 폼')
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .multipart-file-name').textContent`), '선택한 파일 없음')
  await selectOption(formatTrigger, 'JSON')
  await click(`${visible} .body-editor .view-tabs-trigger[id$="-trigger-json"]`)
  await wait(`document.querySelector(${JSON.stringify(jsonBody)})?.textContent.includes('"code": 42')`)
  console.log('Body editor UI passed: five formats, GET/HEAD persistence, values after reopen, attachment excluded.')
  const editorTabClose = `${visible} .tab-close[aria-label="이름 바꾼 파일 API 탭 닫기"]`
  const apiOnDisk = await readFile(newFile, 'utf8')
  await input(`${visible} .url-input`, '/unsaved-tab-close')
  const readEditorUrl = () => renderer.evaluate(`document.querySelector('${visible} .url-input')?.value`)
  await renderer.evaluate(`document.querySelector(${JSON.stringify(editorTabClose)}).focus();true`)
  await pressKey('Enter', 'Enter', 13)
  await wait("Boolean(document.querySelector('.tab-close-unsaved-warning'))")
  await wait("document.activeElement.matches('.confirmation-actions button:first-child')")
  await pressKey('Escape', 'Escape', 27)
  await wait("!document.querySelector('.workspace-confirmation-dialog')")
  assert.equal(await readEditorUrl(), '/unsaved-tab-close')
  await wait(`document.activeElement.matches(${JSON.stringify(editorTabClose)})`)
  await pressKey('Enter', 'Enter', 13)
  await wait("Boolean(document.querySelector('.workspace-confirmation-dialog'))")
  try {
    await writeFile(newFile, JSON.stringify({ ...JSON.parse(apiOnDisk), url: '/external-during-confirmation' }))
    await renderer.evaluate("window.dispatchEvent(new Event('focus'));true")
    await delay(200)
    assert.equal(await renderer.evaluate(`Boolean(document.querySelector('${externalMessage}'))`), false)
    await pressKey('Escape', 'Escape', 27)
    await wait(`!document.querySelector('.workspace-confirmation-dialog') && Boolean(document.querySelector('${externalMessage}'))`)
  } finally { await writeFile(newFile, apiOnDisk) }
  await pressKey('Escape', 'Escape', 27)
  await wait(`!document.querySelector('${externalMessage}')`)
  assert.equal(await readEditorUrl(), '/unsaved-tab-close')
  console.log('Keyboard UI passed: workspace menu and picker, API tab arrows, alert cancel focus, Escape preserves edit and restores focus.')
  await click(`${visible} .workspace-name`)
  await click('.workspace-option:first-child')
  await click(`${visible} .workspace-name`)
  await click('.workspace-option:last-child')
  assert.equal(await readEditorUrl(), '/unsaved-tab-close')
  await main.evaluate(`(()=>{const dialog=process.mainModule.require('electron').dialog;workspaceSmoke.closeDialog=dialog.showMessageBox;
    workspaceSmoke.closeOptions=null;dialog.showMessageBox=async(_window,options)=>{workspaceSmoke.closeOptions=options;return {response:0}};
    setImmediate(()=>process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].close());return true})()`)
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await main.evaluate('Boolean(workspaceSmoke.closeOptions)')) { break }
      await delay(100)
    }
    assert.match(await main.evaluate('workspaceSmoke.closeOptions?.detail ?? ""'), /미저장/)
    assert.equal(await readEditorUrl(), '/unsaved-tab-close')
    assert.equal(await readFile(newFile, 'utf8'), apiOnDisk)
  } finally { await main.evaluate("process.mainModule.require('electron').dialog.showMessageBox=workspaceSmoke.closeDialog;true") }
  await click(editorTabClose)
  await wait("Boolean(document.querySelector('.tab-close-unsaved-warning'))")
  await click('.confirmation-actions button:last-child')
  await wait(`!document.querySelector(${JSON.stringify(editorTabClose)})`)
  assert.equal(await readFile(newFile, 'utf8'), apiOnDisk)
  await click(`${visible} .collection-api-row:has(button[aria-label="이름 바꾼 파일 API 메뉴"]) .collection-request`)
  assert.equal(await readEditorUrl(), editorUrl)
  await input(`${visible} .url-input`, '/unsaved-api-delete')
  await menu('이름 바꾼 파일 API', '삭제')
  await wait("Boolean(document.querySelector('.delete-unsaved-warning'))")
  await click('.collection-delete-dialog .collection-dialog-actions button:first-child')
  assert.equal(await readEditorUrl(), '/unsaved-api-delete')
  assert.equal(await readFile(newFile, 'utf8'), apiOnDisk)
  await menu('이름 바꾼 파일 API', '삭제')
  await click('.collection-delete-dialog .collection-dialog-actions button:last-child')
  await wait("!document.querySelector('.collection-delete-dialog')")
  await assert.rejects(readFile(newFile), { code: 'ENOENT' })
  assert.equal(await renderer.evaluate(`Boolean(document.querySelector(${JSON.stringify(editorTabClose)}))`), false)
  await menu('이동한 폴더', 'API 추가')
  await input('.api-url-input', '/folder-delete-target')
  await submitTree('폴더 삭제 검증 API')
  const folderManifestPath = path.join(folder, 'workspace.json')
  const beforeFolderDelete = await readFile(folderManifestPath, 'utf8')
  const folderApiId = JSON.parse(beforeFolderDelete).collections.flatMap(collection => collection.folders).find(item => item.name === '이동한 폴더').apiIds[0]
  const folderApiFile = path.join(folder, 'apis', `${folderApiId}.json`)
  const folderApiOnDisk = await readFile(folderApiFile, 'utf8')
  const preservedApi = await readFile(apiFile, 'utf8')
  await input(`${visible} .url-input`, '/unsaved-folder-delete')
  await menu('이동한 폴더', '삭제')
  await wait("document.querySelector('.delete-impact')?.textContent.includes('삭제할 API 1개 · 닫힐 작업 탭 1개')")
  await wait("Boolean(document.querySelector('.delete-unsaved-warning'))")
  await click('.collection-delete-dialog .collection-dialog-actions button:first-child')
  assert.equal(await readEditorUrl(), '/unsaved-folder-delete')
  assert.equal(await readFile(folderManifestPath, 'utf8'), beforeFolderDelete)
  assert.equal(await readFile(folderApiFile, 'utf8'), folderApiOnDisk)
  await menu('이동한 폴더', '삭제')
  await click('.collection-delete-dialog .collection-dialog-actions button:last-child')
  await wait("!document.querySelector('.collection-delete-dialog')")
  await assert.rejects(readFile(folderApiFile), { code: 'ENOENT' })
  assert.equal(await readFile(apiFile, 'utf8'), preservedApi)
  assert.equal(await renderer.evaluate(`Boolean(document.querySelector('${visible} .tab-close[aria-label="폴더 삭제 검증 API 탭 닫기"]'))`), false)
  console.log('Unsaved UI passed: tab close, workspace switch, exit cancel, API/folder deletion confirmation and file preservation.')
  const sourceApi = JSON.parse(await readFile(apiFile, 'utf8'))
  await menu(apiName, '복제')
  await selectOption('.api-method-field button', 'POST')
  await submitTree('복제한 파일 API')
  const copiedTree = JSON.parse(await readFile(path.join(folder, 'workspace.json'), 'utf8')).collections
  const copiedParent = copiedTree.flatMap(item => [item, ...item.folders]).find(item => item.apiIds.includes(apiId))
  const copyId = copiedParent.apiIds.at(-1)
  assert.notEqual(copyId, apiId)
  const copy = JSON.parse(await readFile(path.join(folder, 'apis', `${copyId}.json`), 'utf8'))
  assert.equal(copy.name, '복제한 파일 API')
  assert.equal(copy.url, sourceApi.url)
  assert.equal(copy.method, 'POST')
  assert.notEqual(copy.method, sourceApi.method)
  assert.deepEqual(copy.presets, sourceApi.presets)
  assert.deepEqual(copy.documentation, sourceApi.documentation)
  await main.evaluate(`workspaceSmoke.choices.push(${JSON.stringify(folder)});true`)
  const apiReopened = await renderer.evaluate(`window.apidocDesktop.workspace.open({requestId:${JSON.stringify(randomUUID())},payload:{source:'dialog'}})`)
  assert.equal(apiReopened.ok, true)
  assert.deepEqual(JSON.parse(apiReopened.data.snapshot.apis.find(item => item.id === copyId).json), copy)
  console.log('API management UI passed: create, update, move, search, duplicate, reopen, delete.')
  await input(`${visible} .url-input`, '/unsaved-before-tree-delete')
  await menu(originalName, '삭제')
  await wait("Boolean(document.querySelector('.delete-unsaved-warning'))")
  await click('.collection-delete-dialog .collection-dialog-actions button:first-child')
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .url-input').value`), '/unsaved-before-tree-delete')
  assert.equal(await readFile(path.join(folder, 'workspace.json'), 'utf8').then(JSON.parse).then(value => value.collections.length), moved.collections.length)
  await menu(originalName, '삭제')
  await click('.collection-delete-dialog .collection-dialog-actions button:last-child')
  await wait("!document.querySelector('.collection-delete-dialog')")
  await assert.rejects(readFile(apiFile), { code: 'ENOENT' })
  assert.equal(await renderer.evaluate(`Boolean(document.querySelector('${visible} .url-input'))`), false)
  console.log('Collection tree UI passed: create, reorder, move, rename, delete warning, cancel, cascade.')
  const envTrigger = `${visible} .environment-trigger`
  async function openEnvironmentSettings() {
    await wait(`document.querySelector('${envTrigger}')?.disabled === false`)
    await click(envTrigger)
    await click('.environment-settings-action')
  }
  async function saveEnvironmentSettings() {
    await click('.environment-settings-footer button:last-child')
    await wait("!document.querySelector('.environment-settings-dialog')")
  }
  const localId = sample['workspace.json'].environmentIds[0]
  const localFile = path.join(folder, 'environments', `${localId}.json`)
  const beforeEnvironment = await readFile(localFile, 'utf8')
  await openEnvironmentSettings()
  assert.equal(await renderer.evaluate("document.querySelector('.environment-secret-value')?.placeholder"), '미설정')
  await click('.environment-add')
  await input('.environment-name-input', '검증 Dev')
  await click('.environment-variable-add')
  await input('.environment-variable-key', 'baseUrl')
  await input('.environment-variable-value', 'https://dev.example.invalid')
  await saveEnvironmentSettings()
  const manifestFile = path.join(folder, 'workspace.json')
  const environmentIds = JSON.parse(await readFile(manifestFile, 'utf8')).environmentIds
  const devFile = path.join(folder, 'environments', `${environmentIds.at(-1)}.json`)
  assert.equal(JSON.parse(await readFile(devFile, 'utf8')).variables[0].value, 'https://dev.example.invalid')
  const sharedManifest = await readFile(manifestFile, 'utf8')
  await click(envTrigger)
  await click('.environment-option:last-child')
  await wait(`document.querySelector('${visible} .environment-selected-name')?.textContent === '검증 Dev'`)
  assert.equal(await readFile(manifestFile, 'utf8'), sharedManifest)
  await menu('화면 검증 컬렉션', 'API 추가')
  await input('.api-url-input', '{{baseUrl}}/{{route}}')
  await submitTree('변수 치환 검증 API')
  await click(sectionButton('variables'))
  const variableError = `${visible} .request-variable-error`
  await wait(`document.querySelector('${variableError}')?.textContent.includes('URL: route 변수 누락')`)
  async function addApiVariable(scope, name, value) {
    await click(`${visible} .${scope} .request-variable-add`)
    await input(`${visible} .${scope} .request-variable-name`, name)
    await input(`${visible} .${scope} .request-variable-value`, value)
  }
  await addApiVariable('apiVariables', 'route', 'api')
  const variablePreview = `${visible} .request-variable-output`
  await wait(`document.querySelector('${variablePreview}')?.textContent.includes('https://dev.example.invalid/api')`)
  await addApiVariable('presetVariables', 'route', 'preset')
  await wait(`document.querySelector('${variablePreview}')?.textContent.includes('https://dev.example.invalid/preset')`)
  await click(`${visible} .request-save`)
  await wait(`document.querySelector('${visible} .workspace-request-toast .workspace-toast-text')?.textContent === '저장했습니다.'`)
  const varApiId = JSON.parse(await readFile(manifestFile, 'utf8')).collections.find(item => item.name === '화면 검증 컬렉션').apiIds[0]
  const variableFile = path.join(folder, 'apis', `${varApiId}.json`)
  const variableApi = JSON.parse(await readFile(variableFile, 'utf8'))
  assert.equal(variableApi.url, '{{baseUrl}}/{{route}}')
  assert.equal(variableApi.request.variables[0].value, 'api')
  assert.equal(variableApi.presets[0].values.variables[0].value, 'preset')
  await renderer.send('Page.reload')
  await wait(`document.querySelector('${visible} .workspace-storage-badge')?.textContent === '샘플 · 메모리'`)
  await openFolder(folder)
  await wait(`document.querySelector('${visible} .environment-selected-name')?.textContent === '검증 Dev'`)
  await click(sectionButton('variables'))
  await wait(`document.querySelector('${variablePreview}')?.textContent.includes('https://dev.example.invalid/preset')`)
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} .url-input').value`), '{{baseUrl}}/{{route}}')
  console.log('Request variables UI passed: missing values, environment/API/preset precedence, template saved and reopened.')
  await click(sectionButton('auth'))
  const authTrigger = `${visible} [aria-label="인증 방식"]`
  await selectOption(authTrigger, 'Bearer Token')
  await input(`${visible} [aria-label="토큰 변수"]`, '{{route}}')
  await click(sectionButton('variables'))
  await wait(`document.querySelector('${variablePreview}')?.textContent.includes('Authorization: [인증값 숨김]')`)
  assert.ok(!(await renderer.evaluate(`document.querySelector('${variablePreview}').textContent`)).includes('Bearer preset'))
  await click(`${visible} .request-save`)
  await wait(`document.querySelector('${visible} .workspace-request-toast .workspace-toast-text')?.textContent === '저장했습니다.'`)
  const persistedAuth = JSON.parse(await readFile(variableFile, 'utf8'))
  assert.deepEqual(persistedAuth.request.auth, { kind: 'bearer', token: '{{route}}' })
  assert.ok(!persistedAuth.request.headers.some(row => row.name.toLowerCase() === 'authorization'))
  await renderer.send('Page.reload')
  await wait(`document.querySelector('${visible} .workspace-storage-badge')?.textContent === '샘플 · 메모리'`)
  await openFolder(folder)
  await click(sectionButton('auth'))
  await wait(`document.querySelector('${authTrigger}')?.textContent === 'Bearer Token'`)
  assert.equal(await renderer.evaluate(`document.querySelector('${visible} [aria-label="토큰 변수"]').value`), '{{route}}')
  console.log('Request Auth UI passed: configuration saved and reopened, generated credential masked.')
  const secretFixture = `fixture-secret-${randomUUID()}`
  await openEnvironmentSettings()
  await click('.environment-variable-add')
  await input('[aria-label="환경 변수 2행 키"]', 'privateToken')
  await click('[aria-label="환경 변수 2행 비밀"]')
  const secretInput = '[aria-label="환경 변수 2행 비밀값"]'
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(secretInput)}).type`), 'password')
  await input(secretInput, secretFixture)
  await saveEnvironmentSettings()
  const secretTemplate = JSON.parse(await readFile(devFile, 'utf8')).variables.find(row => row.name === 'privateToken')
  assert.ok(secretTemplate.secretRef)
  assert.equal(Object.hasOwn(secretTemplate, 'value'), false)
  await input(`${visible} [aria-label="토큰 변수"]`, '{{privateToken}}')
  await click(sectionButton('variables'))
  await wait(`document.querySelector('${variablePreview}')?.textContent.includes('Authorization: [인증값 숨김]')`)
  assert.ok(!(await renderer.evaluate(`document.querySelector('${variablePreview}').textContent`)).includes(secretFixture))
  await click(`${visible} .request-save`)
  await wait(`document.querySelector('${visible} .workspace-request-toast .workspace-toast-text')?.textContent === '저장했습니다.'`)
  for (const file of [devFile, variableFile, path.join(process.env.APIDOC_TEST_USER_DATA_DIR, 'personal.sqlite')]) {
    assert.ok(!(await readFile(file)).includes(secretFixture))
  }
  const logDirectory = path.join(process.env.APIDOC_TEST_USER_DATA_DIR, 'workspace-writes')
  for (const file of await readdir(logDirectory)) {
    assert.ok(!(await readFile(path.join(logDirectory, file))).includes(secretFixture))
  }
  const wal = await readFile(path.join(process.env.APIDOC_TEST_USER_DATA_DIR, 'personal.sqlite-wal')).catch(error => {
    if (error.code !== 'ENOENT') { throw error }
    return null
  })
  assert.ok(!wal?.includes(secretFixture))
  // 테스트 저장소에서 전체 스테이징을 해도 공유 문서만 들어가는지 확인합니다.
  await git(folder, 'add', '-A')
  const stagedPaths = (await git(folder, 'ls-files', '-z')).stdout.split('\0').filter(Boolean)
  assert.ok(stagedPaths.includes('workspace.json'))
  assert.ok(stagedPaths.includes(path.relative(folder, devFile).split(path.sep).join('/')))
  for (const relative of stagedPaths) {
    assert.match(relative, /^(workspace\.json|(?:apis|environments)\/[0-9a-f-]+\.json)$/)
    assert.ok(!(await git(folder, 'show', `:${relative}`)).stdout.includes(secretFixture))
  }
  const personalCounts = await main.evaluate(`(()=>{
    const {DatabaseSync}=process.mainModule.require('node:sqlite')
    const db=new DatabaseSync(${JSON.stringify(path.join(process.env.APIDOC_TEST_USER_DATA_DIR, 'personal.sqlite'))},{readOnly:true})
    try {
      return { preferences:db.prepare('SELECT count(*) AS n FROM workspace_preferences').get().n,
        history:db.prepare('SELECT count(*) AS n FROM api_save_history').get().n }
    } finally { db.close() }
  })()`)
  assert.ok(personalCounts.preferences > 0)
  assert.ok(personalCounts.history > 0)
  let receivedRequest
  let slowConnectionClosed = false
  let lostResponses = 0
  let tabResponse
  const httpServer = createServer((request, response) => {
    receivedRequest = { url: request.url, method: request.method, authorized: request.headers.authorization === `Bearer ${secretFixture}` }
    if (request.url === '/tab-response') {
      tabResponse = response
      return
    }
    if (request.url === '/cancel-test') {
      response.once('close', () => { slowConnectionClosed = true })
      response.writeHead(200, { 'content-type': 'text/plain' }).write('partial')
      return
    }
    if (request.url === '/lost-response') {
      lostResponses++
      response.writeHead(200, { 'content-type': 'text/plain' }).write('partial', () => response.destroy())
      return
    }
    if (request.url === '/response-json') {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"id":9007199254740993,"items":[]}')
      return
    }
    if (request.url === '/response-binary') {
      response.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': "attachment; filename*=UTF-8''%ED%95%9C%EA%B8%80.bin",
      }).end(Buffer.of(0, 255))
      return
    }
    response.writeHead(422, { 'content-type': 'text/plain; charset=utf-8', 'x-test-response': 'local' }).end('로컬 서버 원본 응답\n')
  })
  httpServer.listen(0, '127.0.0.1')
  await once(httpServer, 'listening')
  try {
    const activeTabId = () => renderer.evaluate(`document.querySelector('${visible} .workspace-tab-select[data-state="active"]')?.id`)
    const requestTabId = await activeTabId()
    assert.ok(requestTabId)
    const requestTab = `[id=${JSON.stringify(requestTabId)}]`
    await menu('화면 검증 컬렉션', 'API 추가')
    await input('.api-url-input', '/response-tab-fixture')
    await submitTree('응답 분리 검증 API')
    const otherTabId = await activeTabId()
    assert.ok(otherTabId && otherTabId !== requestTabId)
    const otherTab = `[id=${JSON.stringify(otherTabId)}]`
    await click(requestTab)
    await input(`${visible} .url-input`, `http://127.0.0.1:${httpServer.address().port}/tab-response`)
    await click(`${visible} .request-send`)
    for (let attempt = 0; attempt < 100 && !tabResponse; attempt++) { await delay(50) }
    assert.ok(tabResponse)
    try {
      await click(otherTab)
      await wait(`document.querySelector(${JSON.stringify(otherTab)})?.getAttribute('data-state') === 'active'`)
    } finally { tabResponse.writeHead(200, { 'content-type': 'text/plain' }).end('실행한 탭의 응답') }
    await wait(`!document.querySelector(${JSON.stringify(requestTab + ' [aria-label="실행 중"]')})`)
    assert.ok(!(await renderer.evaluate(`document.querySelector('${visible} .response-code')?.textContent ?? ''`)).includes('실행한 탭의 응답'))
    await click(requestTab)
    await wait(`document.querySelector('${visible} .response-code')?.textContent === '실행한 탭의 응답'`)

    await input(`${visible} .url-input`, `http://127.0.0.1:${httpServer.address().port}/cancel-test`)
    await click(`${visible} .request-send`)
    for (let attempt = 0; attempt < 100 && receivedRequest?.url !== '/cancel-test'; attempt++) { await delay(50) }
    assert.equal(receivedRequest?.url, '/cancel-test')
    await assertStatusAnnouncement('실행 중')
    const apiBeforeRunningDelete = await readFile(variableFile, 'utf8')
    await menu(persistedAuth.name, '삭제')
    await wait("document.querySelector('.delete-running-warning')?.textContent === 'HTTP 실행이 끝난 뒤 삭제할 수 있습니다.'")
    assert.equal(await renderer.evaluate("document.querySelector('.collection-dialog-actions button:last-child')?.disabled"), true)
    await click('.collection-delete-dialog .collection-dialog-actions button:first-child')
    await wait("!document.querySelector('.collection-delete-dialog')")
    assert.equal(await readFile(variableFile, 'utf8'), apiBeforeRunningDelete)
    await click(`${visible} .request-send`)
    await wait(`document.querySelector('${visible}')?.textContent.includes('실행이 취소되었습니다')`)
    await assertStatusAnnouncement('실행 취소됨')
    for (let attempt = 0; attempt < 100 && !slowConnectionClosed; attempt++) { await delay(50) }
    assert.equal(slowConnectionClosed, true)
    const lostUrl = `http://127.0.0.1:${httpServer.address().port}/lost-response`
    await input(`${visible} .url-input`, lostUrl)
    await click(`${visible} .request-send`)
    await wait(`document.querySelector('${visible} .response-error')?.textContent.includes('서버에서 처리 성공 여부를 확인해 주세요.')`)
    await assertStatusAnnouncement('응답을 받지 못했습니다. 요청을 다시 보내기 전에 서버에서 처리 성공 여부를 확인해 주세요.')
    assert.equal(lostResponses, 1)
    assert.equal(await renderer.evaluate(`document.querySelector('${visible} .url-input').value`), lostUrl)
    await input(`${visible} .url-input`, `http://127.0.0.1:${httpServer.address().port}/{{route}}`)
    await click(`${visible} .request-send`)
    await wait(`document.querySelector('${visible} .response-viewer [role="status"]')?.textContent === '실행 완료: 422'`)
    assert.deepEqual(receivedRequest, { url: '/preset', method: 'GET', authorized: true })
    assert.equal(await renderer.evaluate(`document.querySelector('${visible} .response-view-content[data-state="active"] .response-code').textContent`), '로컬 서버 원본 응답\n')
    assert.match(await renderer.evaluate(`document.querySelector('${visible} .response-body-format').textContent`), /텍스트.*text\/plain/)
    assert.match(await renderer.evaluate(`document.querySelector('${visible} .response-measurement-notice').textContent`), /8 MiB/)
    await input(`${visible} .url-input`, `http://127.0.0.1:${httpServer.address().port}/response-json`)
    await click(`${visible} .request-send`)
    await wait(`document.querySelector('${visible} .response-body-format')?.textContent.includes('JSON')`)
    assert.equal(await renderer.evaluate(`document.querySelector('${visible} .response-body code').textContent`), '{\n  "id": 9007199254740993,\n  "items": []\n}')
    await input(`${visible} .url-input`, `http://127.0.0.1:${httpServer.address().port}/response-binary`)
    await click(`${visible} .request-send`)
    await wait(`Boolean(document.querySelector('${visible} .response-binary-notice'))`)
    await assertStatusAnnouncement('실행 완료: 200')
    const responseTabs = `${visible} .response-view-tabs [role="tab"]`
    await renderer.evaluate(`document.querySelector(${JSON.stringify(`${responseTabs}[aria-selected="true"]`)}).focus();true`)
    for (const [key, keyCode, expected] of [['ArrowLeft', 37, 'Payload'], ['ArrowLeft', 37, 'Headers'],
      ['ArrowRight', 39, 'Payload'], ['ArrowRight', 39, 'Response']]) {
      await pressKey(key, key, keyCode)
      await wait(`document.activeElement.matches(${JSON.stringify(`${responseTabs}[aria-selected="true"]`)})
        && document.activeElement.textContent.trim()===${JSON.stringify(expected)}`)
      if (expected === 'Headers') {
        assert.equal(await renderer.evaluate(`Array.from(document.querySelectorAll('${visible} .exchange-headers-table tbody tr'))
          .find(row => row.cells[0].textContent === '본문 크기')?.cells[1].textContent`), '2 B')
      }
    }
    const responseFile = path.join(root, 'download.bin')
    await main.evaluate(`(()=>{
      const {dialog}=process.mainModule.require('electron')
      workspaceSmoke.responseSave={originalSave:dialog.showSaveDialog,originalConfirm:dialog.showMessageBox,selections:[null,${JSON.stringify(responseFile)},${JSON.stringify(responseFile)},${JSON.stringify(responseFile)}],confirmations:[1,0]}
      const save=workspaceSmoke.responseSave
      dialog.showSaveDialog=async(_window,options)=>{save.defaultPath=options.defaultPath;const filePath=save.selections.shift();return {canceled:!filePath,filePath}}
      dialog.showMessageBox=async()=>({response:save.confirmations.shift()})
      return true
    })()`)
    try {
      async function saveResponseAndWait(message) {
        await renderer.evaluate(`document.querySelector(${JSON.stringify(`${responseTabs}[aria-selected="true"]`)}).focus();true`)
        let focused = false
        for (let step = 0; step < 4 && !focused; step++) {
          await pressKey('Tab', 'Tab', 9)
          focused = await renderer.evaluate("document.activeElement.matches('.response-save-button')")
        }
        assert.ok(focused, '응답 파일 저장 버튼은 키보드로 접근할 수 있어야 합니다.')
        await pressKey('Enter', 'Enter', 13)
        await wait(`document.querySelector('${visible} .response-save-feedback')?.textContent === ${JSON.stringify(message)}`)
        await assertStatusAnnouncement(message)
      }
      await saveResponseAndWait('저장을 취소했습니다.')
      await assert.rejects(readFile(responseFile), { code: 'ENOENT' })
      assert.equal(path.basename(await main.evaluate('workspaceSmoke.responseSave.defaultPath')), '한글.bin')
      await saveResponseAndWait('응답 파일을 저장했습니다.')
      assert.deepEqual(await readFile(responseFile), Buffer.of(0, 255))
      await writeFile(responseFile, '기존 파일')
      await saveResponseAndWait('저장을 취소했습니다.')
      assert.equal(await readFile(responseFile, 'utf8'), '기존 파일')
      await saveResponseAndWait('응답 파일을 저장했습니다.')
      assert.deepEqual(await readFile(responseFile), Buffer.of(0, 255))
    } finally {
      await main.evaluate(`(()=>{const {dialog}=process.mainModule.require('electron');dialog.showSaveDialog=workspaceSmoke.responseSave.originalSave;dialog.showMessageBox=workspaceSmoke.responseSave.originalConfirm;return true})()`)
    }
    console.log('Response file UI passed: suggested filename, cancelled save, original bytes, cancelled and approved overwrite.')
    assert.equal(JSON.parse(await readFile(variableFile, 'utf8')).url, '{{baseUrl}}/{{route}}')
    await input(`${visible} .url-input`, '{{baseUrl}}/{{route}}')
    await click(sectionButton('variables'))
    console.log('HTTP UI passed: unsaved URL, selected preset, live authentication and original 422 response.')
  } finally {
    httpServer.closeAllConnections()
    await new Promise(resolve => httpServer.close(resolve))
  }
  await openEnvironmentSettings()
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(secretInput)}).value`), '')
  assert.match(await renderer.evaluate(`document.querySelector(${JSON.stringify(secretInput)}).placeholder`), /설정됨/)
  const bytesBeforeClear = await readFile(devFile, 'utf8')
  await click('.environment-secret-clear')
  await saveEnvironmentSettings()
  assert.equal(await readFile(devFile, 'utf8'), bytesBeforeClear)
  await wait(`document.querySelector('${variableError}')?.textContent.includes('값이 설정되지 않았습니다')`)
  await openEnvironmentSettings()
  await input(secretInput, secretFixture)
  await saveEnvironmentSettings()
  await wait(`document.querySelector('${variablePreview}')?.textContent.includes('인증값 숨김')`)
  await renderer.send('Page.reload')
  await wait(`document.querySelector('${visible} .workspace-storage-badge')?.textContent === '샘플 · 메모리'`)
  await openFolder(folder)
  await wait(`document.querySelector('${visible} .environment-selected-name')?.textContent === '검증 Dev'`)
  await click(sectionButton('auth'))
  await wait(`document.querySelector('${visible} .request-auth-error')?.textContent.includes('값이 설정되지 않았습니다')`)
  console.log('Secret UI passed: session injection, masking, clearing, reload reset, no persisted literal.')
  await openEnvironmentSettings()
  await input('.environment-name-input', '검증 Dev 변경')
  await writeFile(localFile, `${beforeEnvironment}\n`)
  await click('.environment-settings-footer button:last-child')
  await wait("document.querySelector('.environment-settings-error')?.textContent.includes('기준 내용')")
  assert.equal(await renderer.evaluate("document.querySelector('.environment-name-input').value"), '검증 Dev 변경')
  assert.equal(JSON.parse(await readFile(devFile, 'utf8')).name, '검증 Dev')
  await writeFile(localFile, beforeEnvironment)
  await saveEnvironmentSettings()
  assert.equal(JSON.parse(await readFile(devFile, 'utf8')).name, '검증 Dev 변경')
  assert.deepEqual(JSON.parse(await readFile(localFile, 'utf8')).variables, JSON.parse(beforeEnvironment).variables)
  await openEnvironmentSettings()
  await click('.environment-delete[aria-label="검증 Dev 변경 환경 삭제"]')
  await click('.environment-confirm-actions button:last-child')
  assert.equal(JSON.parse(await readFile(devFile, 'utf8')).name, '검증 Dev 변경')
  await saveEnvironmentSettings()
  await assert.rejects(readFile(devFile), { code: 'ENOENT' })
  await wait(`document.querySelector('${visible} .environment-selected-name')?.textContent === 'Local'`)
  console.log('Environment UI passed: shared CRUD, secret reference, personal selection restore, conflict preserves draft, deletion fallback.')
  const recoveryManifest = path.join(empty, 'workspace.json')
  const recoveryBefore = await readFile(recoveryManifest, 'utf8')
  for (const [index, response] of [0, 1].entries()) {
    await main.evaluate(`workspaceSmoke.choices.push(${JSON.stringify(empty)});true`)
    const recoveryOpen = await renderer.evaluate(`window.apidocDesktop.workspace.open({requestId:${JSON.stringify(randomUUID())},payload:{source:'dialog'}})`)
    assert.equal(recoveryOpen.ok, true)
    const { connection, snapshot } = recoveryOpen.data
    const manifest = JSON.parse(snapshot.workspace.json)
    manifest.collections.push({ id: randomUUID(), name: `복구 후보 ${index}`, apiIds: [], folders: [] })
    const operationId = randomUUID()
    const payload = { handle: connection.handle, operationId, expectedRevision: snapshot.revision,
      changes: [{ action: 'put', kind: 'workspace', id: snapshot.workspace.id, expectedHash: snapshot.workspace.hash, json: JSON.stringify(manifest) }] }
    const before = await readFile(recoveryManifest, 'utf8')
    await main.evaluate(`(()=>{const fs=process.mainModule.require('node:fs/promises');workspaceSmoke.rename=fs.rename;fs.rename=async(from,to)=>{
      if(to.endsWith(${JSON.stringify(`-${operationId}.json`)})&&JSON.parse(await fs.readFile(from,'utf8')).status==='committed'){throw Error('test terminal interruption')}
      return workspaceSmoke.rename(from,to)};return true})()`)
    const pendingResult = await renderer.evaluate(`window.apidocDesktop.workspace.commit({requestId:${JSON.stringify(randomUUID())},payload:${JSON.stringify(payload)}})`)
    assert.equal(pendingResult.error?.code, 'WORKSPACE_RECOVERY_REQUIRED')
    await main.evaluate("process.mainModule.require('node:fs/promises').rename=workspaceSmoke.rename;delete workspaceSmoke.rename;true")
    await main.evaluate(`(()=>{const dialog=process.mainModule.require('electron').dialog;workspaceSmoke.messageBox=dialog.showMessageBox;workspaceSmoke.recoveryResponses=[2,${response}];
      dialog.showMessageBox=async(window,options)=>{workspaceSmoke.recoveryOptions=options;return {response:workspaceSmoke.recoveryResponses.shift()}};return true})()`)
    try {
      const activeName = await renderer.evaluate(`document.querySelector('${visible} .workspace-selected-name').textContent`)
      await openFolder(empty)
      assert.equal(await renderer.evaluate(`document.querySelector('${visible} .workspace-selected-name').textContent`), activeName)
      const options = await main.evaluate('workspaceSmoke.recoveryOptions')
      assert.deepEqual(options.buttons, ['저장 완료', '저장 전으로 되돌리기', '취소'])
      assert.equal(options.defaultId, 2)
      assert.equal(options.cancelId, 2)
      const status = await renderer.evaluate(`window.apidocDesktop.workspace.commitStatus({requestId:${JSON.stringify(randomUUID())},payload:${JSON.stringify({ handle: connection.handle, operationId })}})`)
      assert.equal(status.data?.status, 'pending')
      await openFolder(empty)
      assert.equal(await renderer.evaluate(`document.querySelector('${visible} .workspace-selected-name').textContent`), '폴더 생성 테스트')
      const recovered = await readFile(recoveryManifest, 'utf8')
      if (response === 0) { assert.deepEqual(JSON.parse(recovered), manifest) }
      else { assert.equal(recovered, before) }
    } finally { await main.evaluate("process.mainModule.require('electron').dialog.showMessageBox=workspaceSmoke.messageBox;true") }
  }
  assert.ok(JSON.parse(await readFile(recoveryManifest, 'utf8')).collections.length > JSON.parse(recoveryBefore).collections.length)
  console.log('Recovery UI passed with simulated native responses: cancel, complete, rollback.')
  console.log(JSON.stringify({ result: 'passed', fixture: root, checked: ['open', 'create', 'snapshot IPC', 'cancel/failure preservation', 'session draft preservation', 'save and reopen', 'edits during save preserved', 'external conflict preserves edit', 'other presets/files preserved', 'live HTTP execution', 'reload invalidates handle'], screenshot: 'out/workspace-smoke.png' }))
} finally {
  if (patched) { try { await main.evaluate(`process.mainModule.require('electron').dialog.showOpenDialog=workspaceSmoke.original;if(workspaceSmoke.rename){process.mainModule.require('node:fs/promises').rename=workspaceSmoke.rename;workspaceSmoke.resume?.()}true`) } catch { /* 앱이 종료된 경우 복원할 대상이 없습니다. */ } }
  try { await main.evaluate(`process.mainModule.require('electron').dialog.showMessageBox=async()=>({response:1,checkboxChecked:false});setImmediate(()=>process.mainModule.require('electron').app.quit());true`) } catch { /* 이미 종료된 경우입니다. */ }
  renderer.close(); main.close()
}
