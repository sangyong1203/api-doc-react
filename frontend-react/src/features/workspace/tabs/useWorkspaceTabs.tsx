import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { PayloadPreset } from '@/features/payload-presets/types'
import type { FolderWorkspace } from '@/features/workspace/storageModel'
import type { SampleRequest, WorkspaceTab } from '@/features/workspace/types'
import type { EditorPreferences, WorkspaceSnapshot } from '@/types/desktopData'
import { createInitialPreset, createTab, restoreEditorTabs } from './workspaceEditorTabs'

type CloseTabOptions = {
  getSnapshot: () => WorkspaceSnapshot | undefined
  getPendingSaveApiId: () => string | null
  isDirty: (tab: WorkspaceTab, snapshot: WorkspaceSnapshot | undefined) => boolean
  /** 닫기 취소 후 포커스를 돌려줄 버튼을 확인창에 전달합니다. */
  requestConfirmation: (
    confirmation: { title: string; description: ReactNode; actionLabel: string; onConfirm: () => void },
    trigger?: HTMLButtonElement,
  ) => void
  discardPresetEdits: (apiId: string, snapshot: WorkspaceSnapshot | undefined) => void
  discardSampleExecution: (apiId: string) => void
  setRequestError: (error: { id: string; message: string }) => void
}

/** 열린 API 탭과 활성 탭을 관리합니다. */
export function useWorkspaceTabs(initialRequests: SampleRequest[], loaded: FolderWorkspace | undefined, editorPreferences: EditorPreferences | undefined) {
  const [tabs, setTabs] = useState(() => restoreEditorTabs(initialRequests, loaded, editorPreferences))
  const [activeId, setActiveId] = useState<string | null>(() => {
    const savedId = editorPreferences?.activeApiId
    return tabs.some(tab => tab.request.id === savedId) ? savedId ?? null : tabs[0]?.request.id ?? null
  })
  // 파일 반영과 저장 이력은 비동기 작업이 끝날 때 현재 화면의 탭을 읽습니다.
  const latestTabs = useRef(tabs)
  useLayoutEffect(() => { latestTabs.current = tabs }, [tabs])
  const activeTab = tabs.find((tab) => tab.request.id === activeId)

  function updateTab(id: string, update: (tab: WorkspaceTab) => WorkspaceTab) {
    setTabs((current) => current.map((tab) => tab.request.id === id ? update(tab) : tab))
  }

  function openRequest(request: SampleRequest, presetsByApi: Record<string, PayloadPreset[]>, defaultPresets: Record<string, string | null>) {
    // 이미 열린 탭은 재생성하지 않아 편집값과 실행 결과를 유지합니다.
    if (!tabs.some((tab) => tab.request.id === request.id)) {
      const presets = presetsByApi[request.id] ?? [createInitialPreset(request)]
      const preset = presets.find((item) => item.id === defaultPresets[request.id]) ?? presets[0]
      const tab = createTab(request, preset)
      setTabs((current) => [...current, tab])
    }
    setActiveId(request.id)
  }

  function closeTab(options: CloseTabOptions, id: string, trigger?: HTMLButtonElement, confirmed = false) {
    const { getSnapshot, getPendingSaveApiId, isDirty, requestConfirmation, discardPresetEdits, discardSampleExecution, setRequestError } = options
    if (loaded && latestTabs.current.some(tab => tab.request.id === id && tab.execution.status === 'running')) {
      setRequestError({ id, message: 'HTTP 실행이 끝난 뒤 탭을 닫아 주세요.' })
      return
    }
    if (getPendingSaveApiId() === id) { setRequestError({ id, message: '저장 작업의 상태를 먼저 확인해 주세요.' }); return }
    const target = tabs.find((tab) => tab.request.id === id)
    if (!target) {
      return
    }
    const snapshot = getSnapshot()
    const dirty = isDirty(target, snapshot)
    if (!confirmed && (dirty || target.execution.status === 'running')) {
      requestConfirmation({ title: `${target.request.name} 탭 닫기`,
        description: <>{dirty && <><span className="tab-close-unsaved-warning text-warning">미저장</span>{' 변경이 사라집니다. '}</>}{target.execution.status === 'running' && '실행 중인 요청을 중단합니다. '}탭을 닫으시겠습니까?</>,
        actionLabel: '탭 닫기', onConfirm: () => closeTab(options, id, undefined, true) }, trigger)
      return
    }
    // 닫기가 확정된 뒤에만 입력 세트의 미저장 변경과 샘플 실행을 정리합니다.
    discardPresetEdits(id, snapshot)
    discardSampleExecution(id)
    const remaining = tabs.filter((tab) => tab.request.id !== id)
    const index = tabs.findIndex((tab) => tab.request.id === id)
    setTabs(remaining)
    // 닫힌 탭의 오른쪽을 우선 선택하고, 마지막 탭이었다면 왼쪽으로 이동합니다.
    if (activeId === id) {
      setActiveId(remaining[Math.min(index, remaining.length - 1)]?.request.id ?? null)
    }
  }

  return { tabs, setTabs, activeId, setActiveId, activeTab, latestTabs, updateTab, openRequest, closeTab }
}
