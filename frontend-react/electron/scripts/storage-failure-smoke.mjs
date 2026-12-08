// 개발 Electron의 전용 테스트 프로필에서 IPC 실패와 화면 복원을 검증합니다.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, access, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createRequire } from 'node:module'
import { connect } from './debug-client.mjs'

const renderer = await connect(Number(process.env.APIDOC_RENDERER_PORT ?? 19433))
const main = await connect(Number(process.env.APIDOC_MAIN_PORT ?? 19434))
assert.ok(process.env.APIDOC_TEST_USER_DATA_DIR, '검증용 임시 프로필을 APIDOC_TEST_USER_DATA_DIR로 지정해야 합니다.')
assert.equal(await main.evaluate("process.mainModule.require('node:path').resolve(process.mainModule.require('electron').app.getPath('userData'))"), path.resolve(process.env.APIDOC_TEST_USER_DATA_DIR), '검증용 프로필이 아닌 앱에는 테스트를 실행하지 않습니다.')
const root = await mkdtemp(path.join(tmpdir(), 'apidoc-storage-failure-ui-'))
const sample = JSON.parse(await readFile('../doc/storage-v1.samples.json', 'utf8')).valid.find(item => item.name === 'main').files
for (const [relative, data] of Object.entries(sample)) {
  const file = path.join(root, relative)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(data))
}
const apiId = sample['workspace.json'].collections.flatMap(collection => [...collection.apiIds, ...collection.folders.flatMap(folder => folder.apiIds)])[0]
const apiFile = path.join(root, 'apis', `${apiId}.json`)
const visible = '.workspace-session:not([hidden])'
const profile = process.env.APIDOC_TEST_USER_DATA_DIR
const dbFile = path.join(profile, 'personal.sqlite')
const future = process.argv.includes('--future-db')
const urlSelector = JSON.stringify(`${visible} .url-input`)
const urlValue = () => renderer.evaluate(`document.querySelector(${urlSelector}).value`)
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
async function openFolder(choice) {
  await main.evaluate(`workspaceSmoke.choices.push(${JSON.stringify(choice)});true`)
  await click(`${visible} .workspace-name`)
  await click('.workspace-open-action')
  await wait(`!document.querySelector(${JSON.stringify(`${visible} .workspace-name`)})?.disabled`)
}

try {
  await assert.rejects(access(dbFile), { code: 'ENOENT' })
  await wait(`Boolean(document.querySelector(${urlSelector}))`)
  await main.evaluate(`(()=>{
    const app=process.mainModule.require('electron','workspace')
    const threads=process.mainModule.require('node:worker_threads')
    const modulePath=process.mainModule.require('node:path').join(app.app.getAppPath(),'dist-electron','electron','workspace')
    const {WorkspaceService}=process.mainModule.require(modulePath+'/workspace-service.cjs')
    const {WorkspaceError}=process.mainModule.require(modulePath+'/workspace-format.cjs')
    const proto=WorkspaceService.prototype
    const probe=globalThis.workspaceSmoke={choices:[], writes:[], queries:[], proto, commit:proto.commit,
      status:proto.commitStatus, Worker:threads.Worker, picker:app.dialog.showOpenDialog}
    app.dialog.showOpenDialog=async()=>({canceled:false,filePaths:[probe.choices.shift()]})
    threads.Worker=class extends probe.Worker {
      constructor(filename,options) {
        super(filename,options)
        if(filename.endsWith('personal-database-worker.cjs')) probe.worker=this
      }
    }
    proto.commit=async function(owner,payload) {
      probe.writes.push(payload.operationId)
      await probe.commit.call(this,owner,payload)
      throw new WorkspaceError('IPC_TIMEOUT','테스트 저장 응답 유실')
    }
    proto.commitStatus=function(owner,payload) {
      probe.queries.push(payload.operationId)
      return probe.status.call(this,owner,payload)
    }
    return true
  })()`)

  if (future) {
    const require = createRequire(import.meta.url)
    const { openPersonalDatabaseConnection } = require('../../dist-electron/electron/personal-data/personal-database-schema.cjs')
    const database = openPersonalDatabaseConnection(profile, 'future-test')
    database.exec('PRAGMA user_version = 2')
    database.close()
    const before = await readFile(dbFile)
    await input(`${visible} .url-input`, '/unsaved-on-folder-open')
    await openFolder(root)
    await wait("document.querySelector('.workspace-folder-error')?.textContent.includes('지원하지 않는 개인 저장소 버전')")
    assert.equal(await urlValue(), '/unsaved-on-folder-open')
    assert.deepEqual(await readFile(dbFile), before)
    console.log('Unsupported SQLite version UI passed: error, edit and database preservation.')
  } else {
    await openFolder(root)
    await input(`${visible} .url-input`, '/saved-without-response')
    await click(`${visible} .request-save`)
    await wait(`document.querySelector('${visible} .workspace-toasts .workspace-request-toast [role="alert"]')?.textContent.includes('기존 작업의 상태')`)
    assert.equal(JSON.parse(await readFile(apiFile, 'utf8')).url, '/saved-without-response')
    assert.equal(await urlValue(), '/saved-without-response')
    await input(`${visible} .url-input`, '/unsaved-while-checking-status')
    await click(`${visible} .request-save`)
    await wait(`document.querySelector('${visible} .workspace-request-toast .workspace-toast-text')?.textContent==='저장했습니다.'`)
    assert.equal(await urlValue(), '/unsaved-while-checking-status')
    assert.equal(JSON.parse(await readFile(apiFile, 'utf8')).url, '/saved-without-response')
    const { writes, queries, historyCount } = await main.evaluate(`(()=>{
      const {DatabaseSync}=process.mainModule.require('node:sqlite')
      const db=new DatabaseSync(${JSON.stringify(dbFile)},{readOnly:true})
      const {writes,queries}=workspaceSmoke
      try { return {writes,queries,historyCount:db.prepare('SELECT count(*) AS count FROM api_save_history WHERE operation_id = ?').get(writes[0]).count} }
      finally { db.close() }
    })()`)
    assert.equal(writes.length, 1)
    assert.deepEqual(queries, writes)
    assert.equal(historyCount, 1)
    console.log('Lost save response UI passed: one commit, same operation ID status query, one history entry.')

    await input(`${visible} .url-input`, '/unsaved-after-worker-stop')
    await main.evaluate('workspaceSmoke.worker.terminate()')
    await click(`${visible} .request-history`)
    await wait("document.body.textContent.includes('개인 저장소 처리가 중단됐습니다')")
    assert.equal(await urlValue(), '/unsaved-after-worker-stop')
    assert.equal(JSON.parse(await readFile(apiFile, 'utf8')).url, '/saved-without-response')
    console.log('Worker stop UI passed: error and current edit preservation.')
  }
} finally {
  try {
    await main.evaluate(`(()=>{
      const app=process.mainModule.require('electron','workspace')
      if(globalThis.workspaceSmoke){
        const probe=workspaceSmoke
        app.dialog.showOpenDialog=probe.picker
        process.mainModule.require('node:worker_threads').Worker=probe.Worker
        probe.proto.commit=probe.commit
        probe.proto.commitStatus=probe.status
      }
      app.dialog.showMessageBox=async()=>({response:1})
      setImmediate(()=>app.app.quit())
      return true
    })()`)
  } finally {
    renderer.close()
    main.close()
    await rm(root, { recursive: true, force: true })
  }
}
