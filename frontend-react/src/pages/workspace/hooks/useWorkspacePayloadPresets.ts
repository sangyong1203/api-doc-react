import { useRef, useState } from 'react'
import { withDefaultBodyView } from '@/features/api-editor/requestSchema'
import { applyPayload, copyPayload, type PayloadPreset } from '@/features/payload-presets/types'
import { decodeFolderWorkspace, encodeApiEdit, type FolderWorkspace } from '@/features/workspace/storageModel'
import type { SampleRequest, WorkspaceTab } from '@/features/workspace/types'
import type { SharedApi, WorkspaceSnapshot } from '@/types/desktopData'
import type { useWorkspaceConfirmation } from './useWorkspaceConfirmation'
import { preparePresetRequest, type useWorkspaceRequestSave } from '@/features/workspace/persistence/useWorkspaceRequestSave'
import { createInitialPreset } from '@/features/workspace/tabs/workspaceEditorTabs'

type PayloadPresetsOptions = {
  loaded: FolderWorkspace | undefined
  initialRequests: SampleRequest[]
  requests: SampleRequest[]
  activeId: string | null
  activeTab: WorkspaceTab | undefined
  getSnapshot: () => WorkspaceSnapshot | undefined
  requestConfirmation: ReturnType<typeof useWorkspaceConfirmation>['requestConfirmation']
  updateTab: (id: string, update: (tab: WorkspaceTab) => WorkspaceTab) => void
}

type CollectSharedPresets = ReturnType<typeof useWorkspaceRequestSave>['collectSharedPresets']

/** 입력 세트 메타데이터와 저장 전 임시 값을 관리합니다. */
export function useWorkspacePayloadPresets({
  loaded, initialRequests, requests, activeId, activeTab, getSnapshot, requestConfirmation, updateTab,
}: PayloadPresetsOptions) {
  const [presetsByApi, setPresetsByApi] = useState<Record<string, PayloadPreset[]>>(() => loaded?.presetsByApi ?? Object.fromEntries(initialRequests.map((request) => [request.id, [createInitialPreset(request)]])))
  const [defaultPresets, setDefaultPresets] = useState<Record<string, string | null>>(loaded?.defaultPresets ?? {})
  // 새 세트는 아직 파일에서 읽을 수 없으므로 저장에 사용할 공유 값의 복사본을 보관합니다.
  const newValues = useRef(new Map<string, SharedApi['presets'][number]['values']>())
  const getNewPresetValues = (id: string) => newValues.current.get(id)
  const forgetNewPresetValues = (id: string) => { newValues.current.delete(id) }

  function presetDirty(id: string, snapshot: WorkspaceSnapshot | undefined) {
    const doc = snapshot?.apis.find(item => item.id === id)
    if (!doc) { return false }
    const original = JSON.parse(doc.json) as SharedApi
    const metadata = (items: Pick<PayloadPreset, 'id' | 'name' | 'description'>[]) => items.map(({ id, name, description }) => [id, name, description])
    return defaultPresets[id] !== original.defaultPresetId || JSON.stringify(metadata(presetsByApi[id] ?? [])) !== JSON.stringify(metadata(original.presets))
  }

  function mergePresetRefresh(next: FolderWorkspace, base: WorkspaceSnapshot) {
    // 새 파일 목록을 적용하기 전에 이전 리비전과 비교해 미저장 세트 편집을 보존합니다.
    const ids = Object.keys(next.presetsByApi).filter(id => presetDirty(id, base))
    setPresetsByApi({ ...next.presetsByApi, ...Object.fromEntries(ids.map(id => [id, presetsByApi[id]])) })
    setDefaultPresets({ ...next.defaultPresets, ...Object.fromEntries(ids.map(id => [id, defaultPresets[id]])) })
  }

  /** 탭을 닫을 때 해당 API의 세트 편집을 파일 기준으로 되돌립니다. */
  function discardPresetEdits(id: string, snapshot: WorkspaceSnapshot | undefined) {
    if (loaded && snapshot && presetDirty(id, snapshot)) {
      const original = decodeFolderWorkspace(loaded.connection, snapshot)
      for (const preset of presetsByApi[id] ?? []) { forgetNewPresetValues(preset.id) }
      setPresetsByApi(current => ({ ...current, [id]: original.presetsByApi[id] }))
      setDefaultPresets(current => ({ ...current, [id]: original.defaultPresets[id] }))
    }
  }

  function selectPreset(id: string | null, getPendingSaveApiId: () => string | null, confirmed = false) {
    if (getPendingSaveApiId() === activeId) { return }
    if (!activeTab || id === activeTab.selectedPresetId) { return }
    const base = requests.find((request) => request.id === activeTab.request.id)
    const preset = (presetsByApi[activeTab.request.id] ?? []).find((item) => item.id === id)
    if (!base || (id && !preset)) { return }
    // 세트 전환은 입력값을 교체하므로 현재 입력에 미저장 변경이 있을 때 확인합니다.
    if (!confirmed && JSON.stringify(copyPayload(activeTab.request)) !== JSON.stringify(copyPayload(activeTab.saved))) {
      requestConfirmation({ title: '입력 세트 전환', description: '현재 입력값의 미저장 변경을 버리고 세트를 전환하시겠습니까?',
        actionLabel: '변경 버리고 전환', onConfirm: () => selectPreset(id, getPendingSaveApiId, true) })
      return
    }
    const values = copyPayload(preset?.values ?? base)
    updateTab(activeTab.request.id, (tab) => ({ ...tab, selectedPresetId: id,
      request: withDefaultBodyView(applyPayload(tab.request, values)), saved: withDefaultBodyView(applyPayload(tab.saved, values)) }))
  }

  function addPreset(collectSharedPresets: CollectSharedPresets, name: string, description: string, source?: PayloadPreset) {
    if (!activeTab) { return 'API를 선택하세요.' }
    const presets = presetsByApi[activeTab.request.id] ?? []
    const preset = { id: crypto.randomUUID(), name, description, values: copyPayload(source?.values ?? activeTab.request) }
    const snapshot = getSnapshot()
    let prepared = activeTab.request
    if (source) { preset.values.multipartFiles = undefined }
    if (loaded && snapshot) {
      try {
        const staged = collectSharedPresets(snapshot, activeTab.request.id)
        const origin = staged.presets.find(item => item.id === (source?.id ?? activeTab.selectedPresetId))!
        if (!source) {
          prepared = preparePresetRequest(activeTab.request, origin)
          preset.values = copyPayload(prepared)
        }
        const values = source ? origin.values : encodeApiEdit(snapshot, prepared, origin.id, staged).presets.find(item => item.id === origin.id)!.values
        newValues.current.set(preset.id, structuredClone(values))
      } catch (error) {
        return error instanceof Error ? error.message : '입력 세트를 만들 수 없습니다.'
      }
    }
    setPresetsByApi((current) => ({ ...current, [activeTab.request.id]: [...presets, preset] }))
    const switchToNew = () => updateTab(activeTab.request.id, tab => ({ ...tab, selectedPresetId: preset.id,
      request: source ? withDefaultBodyView(applyPayload(tab.request, preset.values)) : prepared,
      saved: withDefaultBodyView(applyPayload(tab.saved, preset.values)) }))
    if (source && JSON.stringify(copyPayload(activeTab.request)) !== JSON.stringify(copyPayload(activeTab.saved))) {
      requestConfirmation({ title: '복제한 입력 세트로 전환', description: '현재 입력의 미저장 변경을 버리고 복제한 세트로 전환하시겠습니까?',
        actionLabel: '전환', onConfirm: switchToNew })
    } else { switchToNew() }
    return null
  }

  function deletePreset(id: string, confirmed = false) {
    if (!activeTab) { return }
    const presets = presetsByApi[activeTab.request.id] ?? []
    if (presets.length <= 1) { return }
    const remaining = presets.filter((item) => item.id !== id)
    const fallback = remaining.find((item) => item.id === defaultPresets[activeTab.request.id]) ?? remaining[0]
    const target = presets.find((item) => item.id === id)
    const dirty = activeTab.selectedPresetId === id && JSON.stringify(copyPayload(activeTab.request)) !== JSON.stringify(copyPayload(activeTab.saved))
    if (!target) { return }
    if (!confirmed) {
      requestConfirmation({ title: '입력 세트 삭제',
        description: `'${target.name}' 입력 세트를 삭제하시겠습니까?${dirty ? ' 현재 입력의 미저장 변경도 사라집니다.' : ''}`,
        actionLabel: '삭제', onConfirm: () => deletePreset(id, true) })
      return
    }
    if (activeTab.selectedPresetId === id) {
      updateTab(activeTab.request.id, (tab) => ({ ...tab, selectedPresetId: fallback.id,
        request: withDefaultBodyView(applyPayload(tab.request, fallback.values)), saved: withDefaultBodyView(applyPayload(tab.saved, fallback.values)) }))
    }
    forgetNewPresetValues(id)
    setPresetsByApi((current) => ({ ...current, [activeTab.request.id]: presets.filter((item) => item.id !== id) }))
    if (defaultPresets[activeTab.request.id] === id) { setDefaultPresets((current) => ({ ...current, [activeTab.request.id]: fallback.id })) }
  }

  function setDefaultPreset(id: string | null) {
    if (!activeTab) { return }
    setDefaultPresets(current => ({ ...current, [activeTab.request.id]: id }))
  }

  function editPreset(id: string, name: string, description: string) {
    if (!activeTab) { return }
    const apiId = activeTab.request.id
    setPresetsByApi(current => ({ ...current, [apiId]: (current[apiId] ?? []).map(preset =>
      preset.id === id ? { ...preset, name, description } : preset) }))
  }

  return {
    presetsByApi, setPresetsByApi, defaultPresets, presetDirty, getNewPresetValues, forgetNewPresetValues,
    mergePresetRefresh, discardPresetEdits, selectPreset, addPreset, deletePreset, setDefaultPreset, editPreset,
  }
}
