import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { importBody } from '@/features/api-editor/requestSchema'
import { applyPayload, copyPayload, type PayloadPreset } from '@/features/payload-presets/types'
import { decodeFolderWorkspace, encodeApiEdit } from '@/features/workspace/storageModel'
import type { SampleRequest, WorkspaceTab } from '@/features/workspace/types'
import type { CommittedWorkspace, SharedApi, WorkspaceCommit, WorkspaceConnection, WorkspaceSnapshot } from '@/types/desktopData'

/** 최초 전송한 작업 ID와 편집 내용을 결과가 확정될 때까지 보관합니다. */
type PendingRequestSave = { payload: WorkspaceCommit; request: SampleRequest; presetId: string }

type RequestSaveOptions = {
  connection: WorkspaceConnection | undefined
  /** 클릭 시점에 세션이 확인한 파일 원문과 리비전을 읽습니다. */
  getSnapshot: () => WorkspaceSnapshot | undefined
  /** 컬렉션·환경 저장과 외부 변경 반영에 쓰는 세션의 잠금 상태를 확인합니다. */
  canSave: () => boolean
  setSaveInProgress: (saving: boolean) => void
  onSavedSnapshot: (snapshot: WorkspaceSnapshot) => void
  presetsByApi: Record<string, PayloadPreset[]>
  defaultPresets: Record<string, string | null>
  presetDirty: (apiId: string, snapshot: WorkspaceSnapshot) => boolean
  /** 아직 파일에 없는 입력 세트의 공유 값을 읽습니다. */
  getNewPresetValues: (presetId: string) => SharedApi['presets'][number]['values'] | undefined
  forgetNewPresetValues: (presetId: string) => void
  updateTab: (apiId: string, update: (tab: WorkspaceTab) => WorkspaceTab) => void
  setPresetsByApi: Dispatch<SetStateAction<Record<string, PayloadPreset[]>>>
  setRequests: Dispatch<SetStateAction<SampleRequest[]>>
  setRequestError: (error: { id: string; message: string; kind?: 'success' }) => void
}

/**
 * JSON 원문을 저장할 스키마와 필드 값으로 변환합니다.
 * `preset`은 변환 전 공유 값을 담은 입력 세트입니다. 비밀 참조가 있으면 원문 변환으로 참조가 사라질 수 있어 필드 보기에서 저장하도록 안내합니다.
 */
export function preparePresetRequest(request: SampleRequest, preset: SharedApi['presets'][number]) {
  if (request.bodyView !== 'json') { return request }
  if (Object.values(preset.values.body.fields).some(value => typeof value === 'object')) {
    throw new Error('비밀 참조가 있는 JSON 본문은 필드 보기에서 저장해 주세요.')
  }
  const imported = request.body.trim() ? importBody(request.body, request.schema?.body ?? []) : { fields: [], values: {} }
  return { ...request, schema: { fields: request.schema?.fields ?? {}, body: imported.fields }, bodyValues: imported.values }
}

/** 작업 폴더의 API와 입력 세트를 저장하고, 확인된 저장 결과를 세션에 반영합니다. */
export function useWorkspaceRequestSave({
  connection, getSnapshot, canSave, setSaveInProgress, onSavedSnapshot,
  presetsByApi, defaultPresets, presetDirty, getNewPresetValues, forgetNewPresetValues,
  updateTab, setPresetsByApi, setRequests, setRequestError,
}: RequestSaveOptions) {
  const pendingSave = useRef<PendingRequestSave | null>(null)
  const [pendingSaveId, setPendingSaveId] = useState<string | null>(null)
  const [saveUnconfirmed, setSaveUnconfirmed] = useState(false)
  // 파일 확인·탭 닫기·입력 세트 전환은 렌더링을 기다리지 않고 결과가 확정되지 않은 작업의 API를 확인합니다.
  const getPendingSaveApiId = useCallback(() => pendingSave.current?.request.id ?? null, [])

  function clearPendingSave() {
    pendingSave.current = null
    setPendingSaveId(null)
    setSaveUnconfirmed(false)
  }

  /** 세트 이름과 설명은 화면에서, 값은 기준 리비전의 파일이나 파일에 아직 없는 세트의 복사본에서 가져옵니다. */
  function collectSharedPresets(snapshot: WorkspaceSnapshot, apiId: string) {
    const original = JSON.parse(snapshot.apis.find(document => document.id === apiId)!.json) as SharedApi
    return {
      defaultPresetId: defaultPresets[apiId] ?? original.defaultPresetId,
      presets: (presetsByApi[apiId] ?? []).map(({ id, name, description }) => ({
        id, name, description, values: original.presets.find(preset => preset.id === id)?.values ?? getNewPresetValues(id)!,
      })),
    }
  }

  async function finishFolderSave(result: CommittedWorkspace) {
    const pending = pendingSave.current
    const desktop = window.apidocDesktop?.workspace
    if (!pending || !desktop || !connection) { return }
    const response = await desktop.snapshot({ requestId: crypto.randomUUID(), payload: { handle: connection.handle } })
    // 저장 결과와 현재 파일이 같은 리비전일 때만 화면의 저장 기준을 갱신합니다.
    if (!response.ok || response.data.revision !== result.revision) {
      setRequestError({ id: pending.request.id, message: '파일은 저장됐지만 현재 파일 상태가 달라졌거나 확인되지 않았습니다. 화면의 편집은 유지했습니다. 폴더 파일을 확인해 주세요.' })
      clearPendingSave()
      return
    }
    onSavedSnapshot(response.data)
    const submitted = pending.request
    const persisted = decodeFolderWorkspace(connection, response.data).presetsByApi[submitted.id]
    // 이제 파일에서 값을 읽을 수 있는 세트의 임시 복사본을 정리합니다.
    for (const preset of persisted) { forgetNewPresetValues(preset.id) }
    // 전송한 복사본만 saved에 기록해 저장 도중 입력한 내용은 미저장 편집으로 남깁니다.
    updateTab(submitted.id, tab => ({ ...tab, saved: submitted }))
    setPresetsByApi(current => ({ ...current, [submitted.id]: persisted.map(preset => preset.id === pending.presetId
      ? { ...preset, values: copyPayload(submitted) }
      : preset) }))
    setRequests(current => current.map(request => request.id === submitted.id ? applyPayload(submitted, copyPayload(request)) : request))
    setRequestError({ id: submitted.id, kind: 'success', message: result.history === 'recorded' ? '저장했습니다.' : '파일은 저장했습니다. 개인 저장 이력은 확인하지 못했습니다.' })
    clearPendingSave()
  }

  async function saveFolderRequest(tab: WorkspaceTab) {
    const desktop = window.apidocDesktop?.workspace
    const snapshot = getSnapshot()
    if (!connection || !desktop || !snapshot || !canSave()) { return }
    const pending = pendingSave.current
    if (!pending) {
      const presetId = tab.selectedPresetId
      if (!presetId) { return }
      try {
        // 작업 공간 리비전과 대상 API 파일 해시를 최초 저장 요청에 고정합니다.
        const staged = collectSharedPresets(snapshot, tab.request.id)
        const document = snapshot.apis.find(item => item.id === tab.request.id)!
        const management = presetDirty(tab.request.id, snapshot)
        const onlyPresets = management && JSON.stringify(tab.request) === JSON.stringify(tab.saved)
        const submitted = onlyPresets ? tab.request : preparePresetRequest(tab.request, staged.presets.find(preset => preset.id === presetId)!)
        // 세트 관리만 변경했으면 API 명세 원문에 변경된 세트 목록만 결합합니다.
        const api: SharedApi = onlyPresets ? { ...JSON.parse(document.json) as SharedApi, ...staged } : encodeApiEdit(snapshot, submitted, presetId, staged)
        pendingSave.current = {
          request: submitted, presetId, payload: { handle: connection.handle, operationId: crypto.randomUUID(), expectedRevision: snapshot.revision, selectedPresetId: presetId,
            ...(management ? { presetManagement: true as const } : {}),
            changes: [{ action: 'put', kind: 'api', id: api.id, expectedHash: document.hash, json: JSON.stringify(api) }] },
        }
        setPendingSaveId(submitted.id)
        updateTab(submitted.id, current => ({ ...current, request: submitted }))
      } catch (error) {
        setRequestError({ id: tab.request.id, message: error instanceof Error ? error.message : '저장할 내용을 확인하세요.' })
        return
      }
    }
    setSaveInProgress(true)
    try {
      const current = pendingSave.current!
      if (pending) {
        // 응답 유실 이후에는 저장 요청 대신 같은 작업 ID의 결과만 조회합니다.
        const response = await desktop.commitStatus({ requestId: crypto.randomUUID(), payload: { handle: current.payload.handle, operationId: current.payload.operationId } })
        if (response.ok && response.data.status === 'committed') { await finishFolderSave(response.data.result); return }
        if (response.ok && response.data.status === 'failed') {
          clearPendingSave()
          setRequestError({ id: current.request.id, message: response.data.error.message })
          return
        }
        setRequestError({ id: current.request.id, message: '저장 결과를 아직 확정할 수 없습니다. 편집은 유지하며 자동으로 다시 저장하지 않습니다.' })
      } else {
        const response = await desktop.commit({ requestId: crypto.randomUUID(), payload: current.payload })
        if (response.ok) { await finishFolderSave(response.data); return }
        const unconfirmed = ['IPC_TIMEOUT', 'IPC_UNAVAILABLE', 'WORKSPACE_RECOVERY_REQUIRED'].includes(response.error.code)
        if (!unconfirmed) { clearPendingSave() }
        setRequestError({ id: current.request.id, message: unconfirmed
          ? `${response.error.message} 저장 버튼으로 기존 작업의 상태를 확인해 주세요.`
          : response.error.message })
      }
      if (pendingSave.current) { setSaveUnconfirmed(true) }
    } catch {
      setSaveUnconfirmed(true)
      setRequestError({ id: tab.request.id, message: '저장 응답을 확인하지 못했습니다. 저장 버튼으로 상태를 확인해 주세요. 편집은 유지했습니다.' })
    } finally { setSaveInProgress(false) }
  }

  return { saveFolderRequest, pendingSaveId, saveUnconfirmed, getPendingSaveApiId, collectSharedPresets }
}
