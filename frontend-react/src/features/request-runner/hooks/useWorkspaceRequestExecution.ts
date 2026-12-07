import { useEffect, useRef } from 'react'
import { createMultipartParts } from '@/features/api-editor/requestSchema'
import { prepareRequest, type SecretLookup } from '@/features/api-editor/requestVariables'
import type { Environment } from '@/features/environments/types'
import { createSampleResponse } from '@/features/workspace/fixtures/sampleWorkspace'
import type { RequestField, SampleRequest, WorkspaceTab } from '@/features/workspace/types'
import type { HttpRequestBody } from '@/types/desktopData'

/** 응답이 없어도 서버가 요청을 처리했을 수 있으므로 재전송 전 확인을 안내합니다. */
const missingResponseMessage = '응답을 받지 못했습니다. 요청을 다시 보내기 전에 서버에서 처리 성공 여부를 확인해 주세요.'

function copyActiveFields(fields: RequestField[]): Array<Pick<RequestField, 'name' | 'value'>> {
  return fields
    .filter((field) => field.enabled && field.name.trim())
    .map(({ name, value }) => ({ name, value }))
}

type RequestExecutionOptions = {
  handle: string | undefined
  variables: Environment['variables'] | undefined
  lookupSecret: SecretLookup
  /** 클릭 시점의 저장·파일 반영 상태를 확인합니다. */
  canRunLiveRequest: () => boolean
  updateTab: (apiId: string, update: (tab: WorkspaceTab) => WorkspaceTab) => void
  setRequestError: (error: { id: string; message: string } | null) => void
}

/** 세션의 탭을 갱신하며 실제 HTTP 요청과 샘플 응답의 실행 상태를 관리합니다. */
export function useWorkspaceRequestExecution({
  handle, variables, lookupSecret, canRunLiveRequest, updateTab, setRequestError,
}: RequestExecutionOptions) {
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const httpRunning = useRef<{ executionId: string; apiId: string; sent: boolean; cancelled: boolean } | null>(null)

  useEffect(() => {
    const pendingTimers = timers.current
    return () => {
      pendingTimers.forEach(timer => clearTimeout(timer))
    }
  }, [])

  /** 탭이나 API를 지울 때 대기 중인 샘플 응답도 폐기합니다. */
  function discardSampleExecution(apiId: string) {
    clearTimeout(timers.current.get(apiId))
    timers.current.delete(apiId)
  }

  // 파일 반영이 요청의 전송 준비 단계부터 대기하도록 즉시 실행 상태를 읽습니다.
  function isLiveRequestRunning() {
    return httpRunning.current !== null
  }

  async function runRequest(draft: SampleRequest) {
    if (httpRunning.current || timers.current.has(draft.id)) {
      return
    }
    if (handle && !canRunLiveRequest()) { return }
    const prepared = prepareRequest(draft, variables, lookupSecret)
    if (!prepared.request) { setRequestError({ id: draft.id, message: prepared.error }); return }
    const { request, preview } = prepared
    const format = request.bodyFormat ?? 'none'
    setRequestError(null)
    // 최초 API ID와 전송 미리보기를 잡아 두어 탭 전환이나 이후 편집에 영향을 받지 않습니다.
    const requestSnapshot = {
      requestUrl: preview.url,
      bodyFormat: request.bodyFormat,
      body: preview.body,
      pathParams: copyActiveFields(preview.pathParams),
      queryParams: preview.query.fields,
      queryString: preview.query.queryString,
      headers: copyActiveFields(preview.headers),
    }
    updateTab(request.id, (tab) => ({ ...tab, execution: { status: 'running' }, requestSnapshot }))
    if (handle) {
      const running = { executionId: crypto.randomUUID(), apiId: request.id, sent: false, cancelled: false }
      httpRunning.current = running
      try {
        // 파일 읽기는 IPC 전송 전에 끝납니다. 읽는 중 취소한 경우 전송하지 않습니다.
        let body: HttpRequestBody
        try {
          body = format === 'multipart' ? { format, parts: await createMultipartParts(request) } : { format, text: prepared.body }
        } catch (error) {
          updateTab(request.id, tab => ({ ...tab, execution: running.cancelled
            ? { status: 'cancelled' }
            : { status: 'error', message: error instanceof Error ? error.message : '요청 본문을 준비할 수 없습니다.' } }))
          return
        }
        if (running.cancelled) {
          updateTab(request.id, tab => ({ ...tab, execution: { status: 'cancelled' } }))
          return
        }
        running.sent = true
        const result = await window.apidocDesktop?.http.execute({ requestId: crypto.randomUUID(), payload: {
          handle, executionId: running.executionId, apiId: request.id, method: request.method, url: prepared.url,
          headers: copyActiveFields(request.headers), body,
        } })
        updateTab(request.id, tab => {
          if (!result?.ok) {
            if (result?.error.code === 'HTTP_CANCELLED') {
              return { ...tab, execution: { status: 'cancelled' } }
            }
            // 서버에서 처리했을 수 있는 요청은 재전송하지 않고 처리 여부 확인을 안내합니다.
            const message = !result || ['IPC_TIMEOUT', 'IPC_UNAVAILABLE', 'HTTP_TIMEOUT', 'HTTP_NETWORK_FAILED'].includes(result.error.code)
              ? missingResponseMessage
              : result.error.message
            return { ...tab, execution: { status: 'error', message } }
          }
          const { sent } = result.data
          const headers = sent.generatedContentType
            ? [...requestSnapshot.headers.filter(header => header.name.toLowerCase() !== 'content-type'), { name: 'Content-Type', value: sent.generatedContentType }]
            : requestSnapshot.headers
          return { ...tab, execution: { status: 'complete', response: result.data }, requestSnapshot: { ...requestSnapshot, headers, sentBodyBytes: sent.bodyBytes } }
        })
      } catch {
        updateTab(request.id, tab => ({ ...tab, execution: { status: 'error', message: missingResponseMessage } }))
      } finally { httpRunning.current = null }
      return
    }
    const timer = setTimeout(() => {
      timers.current.delete(request.id)
      updateTab(request.id, (tab) => ({ ...tab,
        execution: { status: 'complete', response: createSampleResponse(request.id, request.method) },
      }))
    }, 1200)
    timers.current.set(request.id, timer)
  }

  async function cancelRequest(apiId: string) {
    if (handle) {
      const running = httpRunning.current
      if (!running || running.apiId !== apiId) { return }
      // 아직 Main에 전달되지 않은 실행은 파일 읽기 이후 취소 플래그를 확인합니다.
      if (!running.sent) { running.cancelled = true; return }
      // 실제 전송이 시작됐으면 같은 실행 ID로 Main의 요청을 취소합니다.
      const result = await window.apidocDesktop?.http.cancel({
        requestId: crypto.randomUUID(),
        payload: { handle, executionId: running.executionId },
      })
      if (!result?.ok && httpRunning.current === running) {
        setRequestError({ id: apiId, message: result?.error.message ?? 'HTTP 취소 요청을 확인할 수 없습니다.' })
      }
      return
    }
    discardSampleExecution(apiId)
    updateTab(apiId, (tab) => ({ ...tab, execution: { status: 'cancelled' } }))
  }

  return { runRequest, cancelRequest, isLiveRequestRunning, discardSampleExecution }
}
