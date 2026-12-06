import { useEffect, useRef, useState } from 'react'
import type { WorkspaceTab } from '@/features/workspace/types'
import type { EditorPreferences } from '@/types/desktopData'

/** 편집 내용과 별개로 열린 탭의 구성만 개인 설정에 저장합니다. */
export function useWorkspaceEditorPreferences(
  handle: string | undefined,
  tabs: WorkspaceTab[],
  activeId: string | null,
  initialWarning: string | undefined,
): string | null {
  const [error, setError] = useState<string | null>(initialWarning ?? null)
  const storedTabs = tabs.slice(0, 200)
  const editorSettings = JSON.stringify({
    openTabs: storedTabs.map(tab => ({ apiId: tab.request.id, selectedPresetId: tab.selectedPresetId })),
    activeApiId: activeId,
    editorViews: storedTabs.flatMap(tab => tab.request.bodyView ? [{ apiId: tab.request.id, bodyView: tab.request.bodyView }] : []),
  } satisfies EditorPreferences)
  const lastEditorSettings = useRef(editorSettings)

  useEffect(() => {
    const personal = window.apidocDesktop?.personal
    if (!handle || !personal || lastEditorSettings.current === editorSettings) { return }
    lastEditorSettings.current = editorSettings
    void personal.editorPreferences({
      requestId: crypto.randomUUID(), payload: { handle, settings: JSON.parse(editorSettings) as EditorPreferences },
    }).then(result => {
      if (lastEditorSettings.current === editorSettings) {
        setError(result.ok ? null : `탭 설정을 저장하지 못했습니다. ${result.error.message} 현재 편집은 유지됩니다.`)
      }
    })
  }, [editorSettings, handle])

  return error
}
