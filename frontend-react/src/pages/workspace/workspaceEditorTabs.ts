import { serializeBody, withDefaultBodyView } from '@/features/api-editor/requestSchema'
import { applyPayload, copyPayload, type PayloadPreset } from '@/features/payload-presets/types'
import type { FolderWorkspace } from '@/features/workspace/storageModel'
import type { SampleRequest, WorkspaceTab } from '@/features/workspace/types'
import type { EditorPreferences } from '@/types/desktopData'

export function createInitialPreset(request: SampleRequest): PayloadPreset {
  return { id: `${request.id}-preset-1`, name: '입력 세트 1', description: '', values: copyPayload(request) }
}

export function createTab(request: SampleRequest, preset = createInitialPreset(request)): WorkspaceTab {
  const values = withDefaultBodyView(applyPayload(request, preset.values))
  return { request: values, saved: values, selectedPresetId: preset.id, execution: { status: 'idle' }, requestSnapshot: null }
}

/** 현재 폴더에 남은 API와 입력 세트를 기준으로 마지막 탭 구성을 복원합니다. */
export function restoreEditorTabs(
  initialRequests: SampleRequest[],
  loaded: FolderWorkspace | undefined,
  settings: EditorPreferences | undefined,
): WorkspaceTab[] {
  if (!loaded || !settings) {
    const first = initialRequests[0]
    return first ? [createTab(first, loaded?.presetsByApi[first.id]?.find(p => p.id === loaded.defaultPresets[first.id]))] : []
  }

  return settings.openTabs.flatMap(({ apiId, selectedPresetId }) => {
    const request = loaded.requests.find(item => item.id === apiId)
    if (!request) { return [] }
    const presets = loaded.presetsByApi[apiId] ?? []
    const preset = presets.find(item => item.id === selectedPresetId)
      ?? presets.find(item => item.id === loaded.defaultPresets[apiId]) ?? presets[0]
    const tab = createTab(request, preset)
    const view = settings.editorViews.find(item => item.apiId === apiId)?.bodyView
    if (view !== 'json' || tab.request.bodyFormat !== 'json' || tab.request.bodyView !== 'fields') { return [tab] }
    try {
      const body = serializeBody(tab.request.schema?.body ?? [], tab.request.bodyValues ?? {})
      const restored = { ...tab.request, bodyView: view, body }
      return [{ ...tab, request: restored, saved: restored }]
    } catch {
      return [tab]
    }
  })
}
