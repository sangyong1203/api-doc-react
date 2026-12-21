import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, protocol, safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { formatMcpConfig } from '../src/types/desktopData.js'
import type { McpPreparedRequest, McpTestCommand } from '../src/types/desktopData.js'
import { object, text, uuid } from './personal-data/personal-data-validation.cjs'
import { McpTestError } from './workspace/workspace-mcp-test.cjs'
import type { AppCloseState } from '../src/types/desktop.js'
import { openPersonalDatabase } from './personal-data/personal-database.cjs'
import type { PersonalDatabase } from './personal-data/personal-database.cjs'
import { WorkspaceService, workspaceResult } from './workspace/workspace-service.cjs'
import { WorkspaceMcp } from './workspace/workspace-mcp.cjs'
import { WorkspaceMcpIdentity } from './workspace/workspace-mcp-identity.cjs'
import { WorkspaceWriter } from './workspace/workspace-writer.cjs'
import { WorkspaceGitAuth } from './workspace/workspace-git-auth.cjs'
import { WORKSPACE_UUID, WorkspaceError } from './workspace/workspace-format.cjs'
import { writeResponseFile } from './request-runner/http-response-file.cjs'
import { isAppCloseState, isTrustedAppUrl, isTrustedIpcSender } from './ipc-security.cjs'

const APP_ORIGIN = 'apidoc://app'
protocol.registerSchemesAsPrivileged([{ scheme: 'apidoc', privileges: { standard: true, secure: true, supportFetchAPI: true } }])
app.setName('APIDOC')

// 테스트/개발 프로필은 배포 앱의 개인 데이터와 분리합니다. 배포본에서는 외부 경로 설정을 받지 않습니다.
if (!app.isPackaged) {
  app.setPath('userData', process.env.APIDOC_DEV_USER_DATA ?? path.join(app.getPath('appData'), 'APIDOC Development'))
}

let mainWindow: BrowserWindow | null = null
let exitApproved = false
let pendingClose: { id: string; resolve: (state: AppCloseState | null) => void } | null = null
let closeInProgress = false
let personalDatabase: Promise<PersonalDatabase> | undefined
let workspaceService: Promise<WorkspaceService> | undefined
const workspaceMcp = new WorkspaceMcp()
let mcpAutostart = true
let mcpStarting: Promise<void> | undefined
let mcpStartError: unknown


function getWorkspaceService(): Promise<WorkspaceService> {
  if (!workspaceService) {
    personalDatabase = openPersonalDatabase({ userData: app.getPath('userData'), appVersion: app.getVersion() })
    workspaceService = Promise.all([personalDatabase, WorkspaceWriter.open(app.getPath('userData'))]).then(([database, writer]) => new WorkspaceService(database, async (_owner, title = '작업 폴더 선택') => {
      const window = mainWindow
      if (!window || window.isDestroyed()) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
      const result = await dialog.showOpenDialog(window, { title, properties: ['openDirectory', 'createDirectory'] })
      return result.canceled ? null : result.filePaths[0] ?? null
    }, owner => !closeInProgress && Boolean(mainWindow && !mainWindow.isDestroyed()
      && mainWindow.webContents.id === owner.windowId && mainWindow.webContents.mainFrame === owner.frame), writer, async (_owner, name) => {
      const window = mainWindow
      if (!window || window.isDestroyed()) { return 'cancel' }
      const result = await dialog.showMessageBox(window, {
        type: 'warning',
        title: '미완료 저장 복구',
        message: '이전에 끝나지 않은 파일 저장이 있습니다.',
        detail: `${name}\n이전 저장을 마저 적용하거나 저장 전 파일 상태로 되돌릴 수 있습니다. 현재 파일이 저장 기록과 일치하는지 확인한 후 처리합니다.`,
        buttons: ['저장 완료', '저장 전으로 되돌리기', '취소'],
        defaultId: 2,
        cancelId: 2,
        noLink: true,
      })
      if (result.response === 0) { return 'complete' }
      if (result.response === 1) { return 'rollback' }
      return 'cancel'
    }, new WorkspaceGitAuth(path.join(app.getPath('userData'), 'git-auth'),
      process.platform === 'darwin' || process.platform === 'win32' ? safeStorage : undefined)))
  }
  return workspaceService
}

function registerWorkspaceIpc() {
  for (const operation of ['previewRemote', 'applyRemote', 'gitAuthStatus', 'updateGitAuth', 'reviewGitChanges', 'readGitDiff', 'commitGitChanges', 'reviewGitPush', 'pushGitChanges', 'open', 'create', 'snapshot', 'release', 'commit', 'commitStatus'] as const) {
    const channel = operation.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
    ipcMain.handle(`workspace:${channel}`, (event, request: unknown) => {
      const trusted = !closeInProgress && isTrustedIpcSender(event, mainWindow?.webContents ?? null, devUrl)
      const owner = { windowId: event.sender.id, frame: event.senderFrame! }
      return workspaceResult(request, trusted, async payload => {
        const service = await getWorkspaceService()
        const result = await service[operation](owner, payload)
        if (operation === 'release' && payload && typeof payload === 'object' && 'handle' in payload && typeof payload.handle === 'string') {
          workspaceMcp.releaseWorkspace(payload.handle)
        }
        return result
      })
    })
  }
  for (const [channel, operation] of [['personal:history', 'history'], ['personal:history-entry', 'historyEntry'], ['personal:environment-selection', 'environmentSelection'], ['personal:editor-preferences', 'editorPreferences'], ['http:cancel', 'cancelHttp']] as const) {
    ipcMain.handle(channel, (event, request: unknown) => {
      const trusted = !closeInProgress && isTrustedIpcSender(event, mainWindow?.webContents ?? null, devUrl)
      const owner = { windowId: event.sender.id, frame: event.senderFrame! }
      return workspaceResult(request, trusted, async payload => (await getWorkspaceService())[operation](owner, payload))
    })
  }
  ipcMain.handle('workspace:mcp-test', (event, request: unknown) => {
    const trusted = !closeInProgress && isTrustedIpcSender(event, mainWindow?.webContents ?? null, devUrl)
    const owner = { windowId: event.sender.id, frame: event.senderFrame! }
    return workspaceResult(request, trusted, async payload => {
      const data = object(payload, ['handle', 'action', 'policy', 'approvalId', 'approve', 'request', 'revisionChanged'], ['handle', 'action'])
      const service: WorkspaceService = await getWorkspaceService()
      const { handle, action } = data
      service.assertWorkspaceHandle(owner, handle)
      let command: McpTestCommand
      switch (action) {
        case 'status':
          object(payload, ['handle', 'action'])
          command = { handle, action }
          break
        case 'configure': {
          object(payload, ['handle', 'action', 'policy'])
          if (data.policy === null) { command = { handle, action, policy: null }; break }
          const policy = object(data.policy, ['environmentId', 'origin'])
          const { environmentId, origin } = policy
          uuid(environmentId); text(origin)
          if (origin.length > 2048) { throw new WorkspaceError('INVALID_REQUEST') }
          const snapshot = await service.snapshot(owner, { handle })
          if (!snapshot.environments.some(doc => doc.id === environmentId)) { throw new WorkspaceError('NOT_FOUND') }
          command = { handle, action, policy: { environmentId, origin } }
          break
        }
        case 'prepared': {
          object(payload, ['handle', 'action', 'approvalId', 'request', 'revisionChanged'], ['handle', 'action', 'approvalId', 'request'])
          uuid(data.approvalId)
          if (data.request !== null) {
            const prepared = object(data.request, ['url', 'headers', 'body'])
            text(prepared.url)
            if (prepared.url.length > 32768 || !Array.isArray(prepared.headers) || prepared.headers.length > 100) { throw new WorkspaceError('INVALID_REQUEST') }
          }
          if (data.revisionChanged !== undefined && (data.revisionChanged !== true || data.request !== null)) { throw new WorkspaceError('INVALID_REQUEST') }
          command = { handle, action, approvalId: data.approvalId, request: data.request as McpPreparedRequest | null,
            ...(data.revisionChanged ? { revisionChanged: true } : {}) }
          break
        }
        case 'decide':
          object(payload, ['handle', 'action', 'approvalId', 'approve'])
          uuid(data.approvalId)
          if (typeof data.approve !== 'boolean') { throw new WorkspaceError('INVALID_REQUEST') }
          command = { handle, action, approvalId: data.approvalId, approve: data.approve }
          break
        default: throw new WorkspaceError('INVALID_REQUEST')
      }
      try { return workspaceMcp.testCommand(command) }
      catch (error) {
        if (error instanceof McpTestError) {
          throw new WorkspaceError(error.code === 'BUSY' ? 'BUSY' : 'INVALID_REQUEST', error.message)
        }
        throw error
      }
    })
  })
  ipcMain.handle('workspace:mcp-import-decision', (event, request: unknown) => {
    const trusted = !closeInProgress && isTrustedIpcSender(event, mainWindow?.webContents ?? null, devUrl)
    const owner = { windowId: event.sender.id, frame: event.senderFrame! }
    return workspaceResult(request, trusted, async payload => {
      if (!payload || typeof payload !== 'object' || Object.keys(payload).length !== 4
        || !('handle' in payload) || !('previewId' in payload) || typeof payload.previewId !== 'string' || !WORKSPACE_UUID.test(payload.previewId)
        || !('approve' in payload) || typeof payload.approve !== 'boolean'
        || !('dirtyApiIds' in payload) || !Array.isArray(payload.dirtyApiIds) || payload.dirtyApiIds.length > 1000
        || payload.dirtyApiIds.some(id => typeof id !== 'string' || !WORKSPACE_UUID.test(id))) {
        throw new WorkspaceError('INVALID_REQUEST')
      }
      const service: WorkspaceService = await getWorkspaceService()
      const { handle, previewId, approve, dirtyApiIds } = payload
      service.assertWorkspaceHandle(owner, handle)
      return workspaceMcp.decide({ handle, previewId, approve, dirtyApiIds })
    })
  })
  ipcMain.handle('workspace:mcp-preview', (event, request: unknown) => {
    const trusted = !closeInProgress && isTrustedIpcSender(event, mainWindow?.webContents ?? null, devUrl)
    const owner = { windowId: event.sender.id, frame: event.senderFrame! }
    return workspaceResult(request, trusted, async payload => {
      if (!payload || typeof payload !== 'object' || Object.keys(payload).length !== 1 || !('handle' in payload)) {
        throw new WorkspaceError('INVALID_REQUEST')
      }
      const service: WorkspaceService = await getWorkspaceService()
      const { handle } = payload
      service.assertWorkspaceHandle(owner, handle)
      return workspaceMcp.preview(handle)
    })
  })
  ipcMain.handle('workspace:mcp-copy-config', (event, request: unknown) => {
    const trusted = !closeInProgress && isTrustedIpcSender(event, mainWindow?.webContents ?? null, devUrl)
    return workspaceResult(request, trusted, payload => {
      const { handle, client } = object(payload, ['handle', 'client'])
      if (handle !== null) { uuid(handle) }
      if (client !== 'codex' && client !== 'antigravity') { throw new WorkspaceError('INVALID_REQUEST') }
      const connection = workspaceMcp.status(handle)
      if (!connection) { throw new WorkspaceError('WORKSPACE_NOT_OPEN', 'MCP 연결을 먼저 켜 주세요.') }
      clipboard.writeText(formatMcpConfig(client, connection))
      return Promise.resolve(null)
    })
  })
  ipcMain.handle('workspace:mcp-connection', (event, request: unknown) => {
    const trusted = !closeInProgress && isTrustedIpcSender(event, mainWindow?.webContents ?? null, devUrl)
    const owner = { windowId: event.sender.id, frame: event.senderFrame! }
    return workspaceResult(request, trusted, async payload => {
      if (!payload || typeof payload !== 'object' || Object.keys(payload).length !== 2 || !('handle' in payload)
        || !('action' in payload) || (payload.action !== 'status' && payload.action !== 'start' && payload.action !== 'stop' && payload.action !== 'select')) {
        throw new WorkspaceError('INVALID_REQUEST')
      }
      const { handle, action } = payload
      if (handle !== null && typeof handle !== 'string') { throw new WorkspaceError('INVALID_REQUEST') }
      await mcpStarting
      const access = handle === null ? null : await resolveWorkspaceMcpAccess(owner, handle)
      if (!isTrustedIpcSender(event, mainWindow?.webContents ?? null, devUrl) || closeInProgress) {
        throw new WorkspaceError('WORKSPACE_NOT_OPEN')
      }
      if (action === 'stop') {
        mcpAutostart = false
        mcpStartError = undefined
        workspaceMcp.stop()
        return null
      }
      if (action === 'status') {
        if (mcpStartError) { throw mcpStartError }
        return workspaceMcp.status(handle)
      }
      if (action === 'select') {
        if (access) { workspaceMcp.selectWorkspace(...access) }
        else { workspaceMcp.selectWorkspace(null) }
        return workspaceMcp.status(handle)
      }
      const window = mainWindow
      if (!window) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
      mcpAutostart = true
      mcpStarting = Promise.resolve(mcpStarting).then(async () => {
        mcpStartError = undefined
        await startWorkspaceMcp(window, handle)
      }).catch(error => { mcpStartError = error })
      await mcpStarting
      if (mcpStartError) { throw mcpStartError }
      return workspaceMcp.status(handle)
    })
  })
  ipcMain.handle('http:execute', (event, request: unknown) => {
    const trusted = !closeInProgress && isTrustedIpcSender(event, mainWindow?.webContents ?? null, devUrl)
    const owner = { windowId: event.sender.id, frame: event.senderFrame! }
    return workspaceResult(request, trusted, async payload => (await getWorkspaceService()).executeHttp(owner, payload))
  })
  ipcMain.handle('document:save-xlsx', (event, request: unknown) => {
    const window = mainWindow
    const frame = event.senderFrame
    const trusted = () => !closeInProgress && Boolean(window && !window.isDestroyed() && mainWindow === window
      && window.webContents.mainFrame === frame && isTrustedIpcSender(event, window.webContents, devUrl))
    const assertCurrent = () => {
      if (!trusted()) { throw new WorkspaceError('ACCESS_DENIED') }
    }
    return workspaceResult(request, trusted(), async payload => {
      if (!payload || typeof payload !== 'object' || Object.keys(payload).length !== 2
        || !('name' in payload) || typeof payload.name !== 'string' || !payload.name || payload.name.length > 100
        || /[<>:"/\\|?*]/.test(payload.name) || Array.from(payload.name).some(char => char.charCodeAt(0) < 32)
        || !('bytes' in payload) || !(payload.bytes instanceof Uint8Array)
        || payload.bytes.byteLength < 4 || payload.bytes.byteLength > 32 * 1024 * 1024) {
        throw new WorkspaceError('INVALID_REQUEST')
      }
      const bytes = Buffer.from(payload.bytes)
      if (bytes.readUInt32LE(0) !== 0x04034b50) { throw new WorkspaceError('INVALID_REQUEST') }
      assertCurrent()
      const { canceled, filePath } = await dialog.showSaveDialog(window!, {
        title: 'API 문서 저장',
        defaultPath: path.join(app.getPath('downloads'), payload.name + '.xlsx'),
        filters: [{ name: 'Excel', extensions: ['xlsx'] }],
      })
      if (canceled || !filePath) { return 'cancelled' as const }
      const target = /\.xlsx$/i.test(filePath) ? filePath : filePath + '.xlsx'
      return writeResponseFile(target, bytes, async () => {
        assertCurrent()
        const result = await dialog.showMessageBox(window!, {
          type: 'warning',
          title: '파일 덮어쓰기',
          message: '같은 이름의 파일을 덮어쓰시겠습니까?',
          buttons: ['덮어쓰기', '취소'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        })
        return result.response === 0
      }, assertCurrent)
    })
  })
  ipcMain.handle('http:save-response', (event, request: unknown) => {
    const window = mainWindow
    const trusted = !closeInProgress && isTrustedIpcSender(event, window?.webContents ?? null, devUrl)
    const owner = { windowId: event.sender.id, frame: event.senderFrame! }
    return workspaceResult(request, trusted, async payload => {
      const service = await getWorkspaceService()
      return service.saveHttpResponse(owner, payload, async filename => {
        if (!window || window.isDestroyed()) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
        const result = await dialog.showSaveDialog(window, {
          title: '응답 파일 저장',
          defaultPath: path.join(app.getPath('downloads'), filename),
        })
        return result.canceled ? null : result.filePath ?? null
      }, async () => {
        if (!window || window.isDestroyed()) { return false }
        const result = await dialog.showMessageBox(window, {
          type: 'warning',
          title: '파일 덮어쓰기',
          message: '선택한 위치에 같은 이름의 파일이 있습니다. 덮어쓰시겠습니까?',
          buttons: ['덮어쓰기', '취소'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        })
        return result.response === 0
      })
    })
  })
}

function getDevUrl(): string | null {
  if (app.isPackaged) { return null }
  const argument = process.argv.find((value) => value.startsWith('--dev-url='))
  if (!argument) { return null }
  const url = new URL(argument.slice('--dev-url='.length))
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('개발 화면은 127.0.0.1의 HTTP 루트 주소만 허용합니다.')
  }
  return url.href
}

const devUrl = getDevUrl()

function isAppUrl(value: string): boolean {
  return isTrustedAppUrl(value, devUrl)
}

function registerAppProtocol() {
  const rendererRoot = path.join(app.getAppPath(), 'dist')
  protocol.handle('apidoc', async (request) => {
    const url = new URL(request.url)
    if (!isAppUrl(request.url) || request.method !== 'GET') { return new Response(null, { status: 403 }) }
    let pathname: string
    try { pathname = decodeURIComponent(url.pathname) } catch { return new Response(null, { status: 400 }) }
    if (pathname.includes('\\') || pathname.includes('\0') || pathname.split('/').includes('..')) {
      return new Response(null, { status: 403 })
    }
    const requestedFile = path.resolve(rendererRoot, `.${pathname}`)
    if (requestedFile !== rendererRoot && !requestedFile.startsWith(`${rendererRoot}${path.sep}`)) {
      return new Response(null, { status: 403 })
    }
    // SPA 경로는 index.html로 연결하고 누락된 정적 자원은 404로 구분합니다.
    const target = pathname === '/' || (!path.extname(pathname) && request.headers.get('accept')?.includes('text/html'))
      ? path.join(rendererRoot, 'index.html') : requestedFile
    if (!existsSync(target)) { return new Response(null, { status: 404 }) }
    const response = await net.fetch(pathToFileURL(target).href)
    const headers = new Headers(response.headers)
    headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'none'")
    headers.set('X-Content-Type-Options', 'nosniff')
    return new Response(response.body, { status: response.status, headers })
  })
}

// 무응답 화면을 정상/저장 완료로 취급하지 않습니다. 사용자에게 별도 종료 확인을 제공합니다.
function queryCloseState(window: BrowserWindow): Promise<AppCloseState | null> {
  return new Promise((resolve) => {
    const id = randomUUID()
    const timeout = setTimeout(() => finish(null), 5000)
    const finish = (state: AppCloseState | null) => {
      clearTimeout(timeout)
      pendingClose = null
      resolve(state)
    }
    pendingClose = { id, resolve: finish }
    if (window.webContents.isDestroyed()) { finish(null); return }
    window.webContents.send('app:close-request', id)
  })
}

async function requestClose() {
  const window = mainWindow
  if (!window || window.isDestroyed() || closeInProgress) { return }
  closeInProgress = true
  try {
    const state = await queryCloseState(window)
    if (window.isDestroyed()) { return }
    const running = state?.running || workspaceMcp.isTestRunning()
    if (!state || state.dirty || running) {
      const detail = !state ? '화면의 종료 상태를 확인할 수 없습니다. 저장하지 않은 내용이 사라질 수 있습니다.'
        : [state.dirty ? '미저장 변경이 사라집니다.' : '', running ? '실행 중인 요청을 중단합니다.' : ''].filter(Boolean).join(' ')
      const result = await dialog.showMessageBox(window, {
        type: 'warning', title: 'APIDOC 종료', message: '앱을 종료하시겠습니까?', detail,
        buttons: ['취소', '종료'], defaultId: 0, cancelId: 0, noLink: true,
      })
      if (result.response !== 1) { return }
    }
    workspaceMcp.stop()
    await workspaceService?.then(service => service.drain()).catch(() => {})
    await personalDatabase?.then(database => database.close()).catch(() => {})
    exitApproved = true
    window.destroy()
    app.quit()
  } finally { closeInProgress = false }
}

function workspaceMcpAccess(owner: { windowId: number; frame: Electron.WebFrameMain }, service: WorkspaceService, handle: string): Parameters<WorkspaceMcp['attach']> {
  return [handle, () => service.snapshot(owner, { handle }),
    (operationId, revision, changes) => service.commitMcpImport(owner, handle, operationId, revision, changes),
    (http, revision, signal) => service.executeHttp(owner, { ...http, handle }, { revision, signal })]
}

async function resolveWorkspaceMcpAccess(owner: Parameters<typeof workspaceMcpAccess>[0], handle: string) {
  const service: WorkspaceService = await getWorkspaceService()
  service.assertWorkspaceHandle(owner, handle)
  return workspaceMcpAccess(owner, service, handle)
}

async function startWorkspaceMcp(window: BrowserWindow, handle: string | null): Promise<void> {
  if (workspaceMcp.status(handle)) { return }
  const contents = window.webContents
  const frame = contents.mainFrame
  const owner = { windowId: contents.id, frame }
  const isCurrent = () => !closeInProgress && mainWindow === window && !contents.isDestroyed()
    && contents.mainFrame === frame && isAppUrl(frame.url)
  const assertCurrent = () => {
    if (!isCurrent()) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
  }
  const notify = (channel: 'workspace:mcp-created' | 'workspace:mcp-collection-created', data: unknown) => {
    if (isCurrent()) { contents.send(channel, data) }
  }
  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
    throw new WorkspaceError('FILE_WRITE_FAILED', 'MCP 설정을 보호할 OS 보안 저장소를 사용할 수 없습니다.')
  }
  const identityStore = new WorkspaceMcpIdentity(path.join(app.getPath('userData'), 'mcp-identity.bin'), safeStorage)
  const identity = await identityStore.read()
  const [, readSnapshot, saveImport, runHttp] = handle === null ? [] : await resolveWorkspaceMcpAccess(owner, handle)
  assertCurrent()
  try {
    const connection = await workspaceMcp.start(handle, readSnapshot, saveImport, runHttp, {
      async createWorkspace(name, canCreate) {
        const assertSetup = () => {
          assertCurrent()
          if (!canCreate()) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
        }
        const service = await getWorkspaceService()
        assertSetup()
        const selected = await service.create(owner, { name }, assertSetup)
        if (selected.status === 'cancelled') { return null }
        if (!canCreate()) {
          await service.release(owner, { handle: selected.connection.handle })
          throw new WorkspaceError('WORKSPACE_NOT_OPEN')
        }
        workspaceMcp.attach(...workspaceMcpAccess(owner, service, selected.connection.handle))
        notify('workspace:mcp-created', selected)
        return { id: selected.connection.workspaceId, name: selected.connection.name }
      },
      collectionCreated: handle => notify('workspace:mcp-collection-created', handle),
    }, identity)
    if (!identity) {
      try { await identityStore.save({ port: Number(new URL(connection.url).port), token: connection.token }) }
      catch (error) { workspaceMcp.stop(); throw error }
    }
    mcpStartError = undefined
  } catch (error) {
    if (identity && error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') {
      throw new WorkspaceError('BUSY', `저장된 MCP 포트 ${identity.port}가 사용 중입니다. 해당 포트를 비운 후 연결을 다시 켜 주세요.`)
    }
    throw error
  }
}

function createWindow() {
  const window = new BrowserWindow({
    title: 'APIDOC', width: 1500, height: 960, minWidth: 900, minHeight: 640, show: false, backgroundColor: '#171d1c',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false },
  })
  mainWindow = window
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.webContents.session.setPermissionCheckHandler(() => false)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => { if (!isAppUrl(url)) { event.preventDefault() } })
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  window.on('close', (event) => { if (!exitApproved) { event.preventDefault(); void requestClose() } })
  const ownerWindowId = window.webContents.id
  const releaseHandles = () => {
    workspaceMcp.stop()
    void workspaceService?.then(service => service.releaseOwner(ownerWindowId)).catch(() => {})
  }
  window.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => { if (isMainFrame && !isInPlace) { releaseHandles() } })
  window.webContents.on('render-process-gone', releaseHandles)
  window.on('closed', () => { releaseHandles(); mainWindow = null })
  window.webContents.on('did-finish-load', () => {
    if (mcpAutostart) {
      mcpStarting = startWorkspaceMcp(window, null).catch(error => { mcpStartError = error })
    }
  })
  window.once('ready-to-show', () => window.show())
  const load = devUrl ? window.loadURL(devUrl) : window.loadURL(`${APP_ORIGIN}/`)
  void load.catch((error: unknown) => {
    dialog.showErrorBox('APIDOC 실행 오류', error instanceof Error ? error.message : '화면을 불러오지 못했습니다.')
    exitApproved = true
    app.quit()
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) { mainWindow.restore() }
      mainWindow.show()
      mainWindow.focus()
    }
  })
  app.on('before-quit', (event) => { if (!exitApproved && mainWindow) { event.preventDefault(); void requestClose() } })
  app.on('window-all-closed', () => app.quit())
  void app.whenReady().then(() => {
    registerAppProtocol()
    registerWorkspaceIpc()
    ipcMain.on('app:close-state', (event, requestId: unknown, state: unknown) => {
      if (!isTrustedIpcSender(event, mainWindow?.webContents ?? null, devUrl)
        || typeof requestId !== 'string' || requestId !== pendingClose?.id || !isAppCloseState(state)) { return }
      pendingClose?.resolve({ dirty: state.dirty, running: state.running })
    })
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: '파일', submenu: [{ label: '종료', accelerator: 'Alt+F4', click: () => app.quit() }] },
      { label: '편집', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: '보기', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, ...(!app.isPackaged ? [{ role: 'toggleDevTools' as const }] : [])] },
    ]))
    createWindow()
  })
}
