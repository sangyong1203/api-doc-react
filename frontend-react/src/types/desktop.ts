import type { DesktopDataApi, DesktopRequest, DesktopResult, ExecuteHttp, HttpResponse, HttpSaveStatus, SaveHttpResponse } from './desktopData.js'

export type AppCloseState = { dirty: boolean; running: boolean }

export type DesktopBridge = {
  workspace: Pick<DesktopDataApi['workspace'], 'open' | 'create' | 'snapshot' | 'release' | 'commit' | 'commitStatus'>
  personal: Pick<DesktopDataApi['personal'], 'history' | 'historyEntry' | 'environmentSelection'>
  http: {
    execute: (request: DesktopRequest<ExecuteHttp>) => Promise<DesktopResult<HttpResponse>>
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
