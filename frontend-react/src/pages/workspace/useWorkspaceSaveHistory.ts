import { useState } from 'react'
import { copyHistoryRequest, restoreHistoryRequest, type ApiSaveHistory } from '@/features/history/types'
import { decodeHistoryRequest } from '@/features/workspace/storageModel'
import type { SampleRequest, WorkspaceTab } from '@/features/workspace/types'
import type { SaveHistorySummary, WorkspaceConnection, WorkspaceSnapshot } from '@/types/desktopData'
import type { WorkspaceConfirmation } from './useWorkspaceConfirmation'

type SaveHistoryOptions = {
  connection: WorkspaceConnection | undefined
  activeTab: WorkspaceTab | undefined
  /** 결과가 확정되지 않은 저장이 있는 동안 이력 조회를 막습니다. */
  canOpenHistory: () => boolean
  getSnapshot: () => WorkspaceSnapshot | undefined
  /** 이력 응답이 도착했을 때 해당 API 탭의 최신 상태를 읽습니다. */
  getTab: (apiId: string) => WorkspaceTab | undefined
  updateTab: (apiId: string, update: (tab: WorkspaceTab) => WorkspaceTab) => void
  requestConfirmation: (confirmation: WorkspaceConfirmation) => void
  clearRequestNotice: () => void
}

/** 작업 폴더의 개인 저장 이력과 샘플 작업 공간의 메모리 이력을 조회하고 현재 탭에 복원합니다. */
export function useWorkspaceSaveHistory({
  connection, activeTab, canOpenHistory, getSnapshot, getTab, updateTab, requestConfirmation, clearRequestNotice,
}: SaveHistoryOptions) {
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyByApi, setHistoryByApi] = useState<Record<string, ApiSaveHistory[]>>({})
  const [storedHistory, setStoredHistory] = useState<SaveHistorySummary[]>([])
  const [historyBusy, setHistoryBusy] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)

  function recordSampleHistory(request: SampleRequest, presetName: string) {
    const entry: ApiSaveHistory = {
      id: crypto.randomUUID(), savedAt: new Date().toISOString(), presetName,
      request: copyHistoryRequest(request),
    }
    setHistoryByApi(current => ({ ...current, [request.id]: [entry, ...(current[request.id] ?? [])] }))
  }

  function removeSampleHistory(apiIds: ReadonlySet<string>) {
    setHistoryByApi(current => Object.fromEntries(Object.entries(current).filter(([id]) => !apiIds.has(id))))
  }

  async function openHistory() {
    if (!activeTab || !canOpenHistory()) { return }
    setHistoryOpen(true)
    setStoredHistory([])
    setHistoryError(null)
    if (!connection) { return }
    const personal = window.apidocDesktop?.personal
    if (!personal) { setHistoryError('개인 저장 이력에 연결할 수 없습니다.'); return }
    setHistoryBusy(true)
    try {
      const result = await personal.history({ requestId: crypto.randomUUID(),
        payload: { handle: connection.handle, apiId: activeTab.request.id, beforeId: null, limit: 100 } })
      if (result.ok) { setStoredHistory(result.data.items) }
      else { setHistoryError(result.error.message) }
    } catch { setHistoryError('저장 이력을 불러올 수 없습니다.') }
    finally { setHistoryBusy(false) }
  }

  async function restoreHistoryEntry(id: string) {
    if (!activeTab || historyBusy) { return }
    const apiId = activeTab.request.id
    if (!connection) {
      const entry = historyByApi[apiId]?.find(item => item.id === id)
      if (entry) { restoreHistory(entry.request) }
      return
    }
    const personal = window.apidocDesktop?.personal
    // 요청이 끝날 때까지 같은 파일 리비전과 입력 세트가 유지됐는지 확인할 기준입니다.
    const base = getSnapshot()
    const presetId = activeTab.selectedPresetId
    if (!personal || !base || !presetId) { setHistoryError('복원할 API와 입력 세트를 확인해 주세요.'); return }
    setHistoryBusy(true)
    setHistoryError(null)
    try {
      const result = await personal.historyEntry({ requestId: crypto.randomUUID(),
        payload: { handle: connection.handle, apiId, historyId: id } })
      if (!result.ok) { setHistoryError(result.error.message); return }
      if (getSnapshot() !== base || getTab(apiId)?.selectedPresetId !== presetId) {
        setHistoryError('편집 기준이 바뀌었습니다. 저장 이력을 다시 열어 주세요.')
        return
      }
      restoreHistory(decodeHistoryRequest(connection, base, apiId, presetId, result.data.json))
    } catch { setHistoryError('선택한 저장 이력을 복원할 수 없습니다.') }
    finally { setHistoryBusy(false) }
  }

  function restoreHistory(request: SampleRequest, confirmed = false) {
    const current = getTab(request.id)
    if (!current) { return }
    if (!confirmed && JSON.stringify(current.request) !== JSON.stringify(current.saved)) {
      setHistoryOpen(false)
      requestConfirmation({ title: '저장 이력 되돌리기', description: '현재 폼의 미저장 변경을 버리고 선택한 저장 이력을 적용하시겠습니까?',
        actionLabel: '변경 버리고 되돌리기', onConfirm: () => restoreHistory(request, true) })
      return
    }
    // 복원한 값은 현재 폼에 넣고, 저장 버튼을 누른 뒤에만 파일에 반영합니다.
    updateTab(request.id, (tab) => ({ ...tab, request: restoreHistoryRequest(tab.request, request) }))
    clearRequestNotice()
    setHistoryOpen(false)
  }

  function closeHistory() {
    setHistoryOpen(false)
  }

  const apiId = activeTab?.request.id
  const historyEntries = !historyOpen || !apiId ? [] : connection
    ? storedHistory.filter(entry => entry.apiId === apiId).map(entry => ({
      ...entry, request: { method: entry.method as SampleRequest['method'], url: entry.url },
    }))
    : historyByApi[apiId] ?? []

  return { historyOpen, historyEntries, historyBusy, historyError, openHistory, closeHistory, restoreHistoryEntry, recordSampleHistory, removeSampleHistory }
}
