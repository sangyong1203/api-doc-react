import type { DesktopDataApi, DesktopRequest, DesktopResult, ExecuteHttp, HttpResponse, HttpSaveStatus, SaveHttpResponse } from './desktopData.js'

export type AppCloseState = { dirty: boolean; running: boolean }

export type DesktopBridge = {
  saveApiDocument: (request: DesktopRequest<{ name: string; bytes: Uint8Array }>) => Promise<DesktopResult<HttpSaveStatus>>
  workspace: Pick<DesktopDataApi['workspace'], 'open' | 'create' | 'snapshot' | 'release' | 'commit' | 'commitStatus' | 'previewRemote' | 'applyRemote' | 'reviewGitChanges' | 'readGitDiff' | 'commitGitChanges' | 'reviewGitPush' | 'pushGitChanges' | 'gitAuthStatus' | 'updateGitAuth' | 'mcpConnection' | 'mcpCopyConfig' | 'onMcpWorkspaceCreated' | 'onMcpCollectionCreated' | 'mcpPreview' | 'mcpImportDecision' | 'mcpTest'>
  personal: Pick<DesktopDataApi['personal'], 'history' | 'historyEntry' | 'environmentSelection' | 'editorPreferences'>
  http: {
    execute: (request: DesktopRequest<ExecuteHttp>) => Promise<DesktopResult<HttpResponse>>
    cancel: (request: DesktopRequest<Pick<ExecuteHttp, 'handle' | 'executionId'>>) => Promise<DesktopResult<boolean>>
    saveResponse: (request: DesktopRequest<SaveHttpResponse>) => Promise<DesktopResult<HttpSaveStatus>>
  }
  versions: Readonly<{ electron: string; node: string; chrome: string }>
  onCloseRequested: (listener: (requestId: string) => void) => () => void
  respondToClose: (requestId: string, state: AppCloseState) => void
}

declare global {
  interface Window {
    apidocDesktop?: DesktopBridge
  }
}
