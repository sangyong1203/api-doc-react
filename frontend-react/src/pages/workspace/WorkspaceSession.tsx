import { useEffect, useCallback, useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { ApiDocumentationDialog } from '@/features/documentation/components/ApiDocumentationDialog'
import { ApiDocumentationEditor } from '@/features/documentation/components/ApiDocumentationEditor'
import { ApiSaveHistoryDialog } from '@/features/history/components/ApiSaveHistoryDialog'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent } from '@/components/ui/tabs'
import { CollectionSidebar } from '@/features/collections/components/CollectionSidebar'
import { CollectionEditDialog } from '@/features/collections/components/CollectionEditDialog'
import type { CollectionDeleteTarget } from '@/features/collections/types'
import { validateRequest } from '@/features/api-editor/requestSchema'
import { RequestEditor } from '@/features/api-editor/components/RequestEditor'
import { RequestToolbar } from '@/features/api-editor/components/RequestToolbar'
import { PayloadPicker } from '@/features/payload-presets/components/PayloadPicker'
import { applyPayload, copyPayload } from '@/features/payload-presets/types'
import { ResponseViewer } from '@/features/request-runner/components/ResponseViewer'
import { WorkspaceTabs } from '@/features/workspace/components/WorkspaceTabs'
import { RemoteChangesDialog } from '@/features/workspace/components/RemoteChangesDialog'
import { GitLocalReviewDialog } from '@/features/workspace/components/GitLocalReviewDialog'
import { SAMPLE_COLLECTIONS, SAMPLE_FOLDERS, SAMPLE_REQUESTS } from '@/features/workspace/fixtures/sampleWorkspace'
import type { Workspace, WorkspaceTab } from '@/features/workspace/types'
import type { EditorPreferences, McpImportApproval, WorkspaceSnapshot } from '@/types/desktopData'
import type { FolderWorkspace } from '@/features/workspace/storageModel'
import type { CreateWorkspaceResult } from '@/features/workspace/types'
import { useAppCloseProtection } from '@/hooks/useAppCloseProtection'
import { CollectionDeleteDialog } from '@/features/collections/components/CollectionDeleteDialog'
import { ExternalFileChangeDialog } from '@/features/workspace/components/ExternalFileChangeDialog'
import { WorkspaceConfirmationDialog } from './components/WorkspaceConfirmationDialog'
import { WorkspaceHeader } from './components/WorkspaceHeader'
import { WorkspacePanels } from './components/WorkspacePanels'
import { WorkspaceToasts } from './components/WorkspaceToasts'
import { useWorkspaceConfirmation } from './hooks/useWorkspaceConfirmation'
import { useWorkspaceCollectionManagement } from './hooks/useWorkspaceCollectionManagement'
import { useWorkspaceDelete } from './hooks/useWorkspaceDelete'
import { useWorkspaceEditorPreferences } from '@/features/workspace/tabs/useWorkspaceEditorPreferences'
import { useWorkspaceEnvironments } from './hooks/useWorkspaceEnvironments'
import { useWorkspaceFileChanges } from '@/features/workspace/persistence/useWorkspaceFileChanges'
import { useMcpTestSession } from '@/features/request-runner/hooks/useMcpTestSession'
import { useWorkspaceRequestExecution } from '@/features/request-runner/hooks/useWorkspaceRequestExecution'
import { useWorkspacePayloadPresets } from './hooks/useWorkspacePayloadPresets'
import { useWorkspaceRequestSave } from '@/features/workspace/persistence/useWorkspaceRequestSave'
import { useWorkspaceSaveHistory } from '@/features/history/hooks/useWorkspaceSaveHistory'
import { useWorkspaceTreePersistence } from '@/features/workspace/persistence/useWorkspaceTreePersistence'
import { useWorkspaceTabs } from '@/features/workspace/tabs/useWorkspaceTabs'

export type SessionWorkspace = Workspace & { loaded?: FolderWorkspace; editorPreferences?: EditorPreferences; editorPreferencesWarning?: string }

type WorkspaceSessionProps = {
  workspace: SessionWorkspace
  visible: boolean
  showSampleData: boolean
  workspaces: Workspace[]
  onSelect: (id: string) => void
  onCreate: (name: string) => Promise<CreateWorkspaceResult>
  onOpen: () => void
  native: boolean
  busy: boolean
  folderError: string | null
  onSnapshot: (snapshot: WorkspaceSnapshot, refreshed?: FolderWorkspace) => void
}

export function WorkspaceSession({ workspace, workspaces, visible, showSampleData, onSelect, onCreate, onOpen, native, busy, folderError, onSnapshot }: WorkspaceSessionProps) {
  const loaded = workspace.loaded
  const initialRequests = loaded?.requests ?? (showSampleData ? SAMPLE_REQUESTS : [])
  const [documentOpen, setDocumentOpen] = useState(false)
  const [remoteChangesOpen, setRemoteChangesOpen] = useState(false)
  const [gitLocalReviewOpen, setGitLocalReviewOpen] = useState(false)
  const [gitAuthOpen, setGitAuthOpen] = useState(false)
  const gitLocalReviewTrigger = useRef<HTMLButtonElement>(null)
  const requestEditorWidth = useRef<number | null>(null)
  const [collections, setCollections] = useState(loaded?.collections ?? (showSampleData ? SAMPLE_COLLECTIONS : []))
  const [folders, setFolders] = useState(loaded?.folders ?? (showSampleData ? SAMPLE_FOLDERS : []))
  const [requests, setRequests] = useState(initialRequests)
  const [requestError, setRequestError] = useState<{ id: string; message: string; kind?: 'success' } | null>(null)
  // 다음 파일 작업은 부모가 다시 렌더링하기 전에도 확정된 최신 리비전을 읽어야 합니다.
  const snapshotRef = useRef(loaded?.snapshot)
  const saveBusy = useRef(false)
  const [saving, setSaving] = useState(false)
  const { confirmation, requestConfirmation, dismissConfirmation, restoreConfirmationFocus } = useWorkspaceConfirmation()
  const { tabs, setTabs, activeId, setActiveId, activeTab, latestTabs, updateTab, openRequest, closeTab } =
    useWorkspaceTabs(initialRequests, loaded, workspace.editorPreferences)
  const getSnapshot = useCallback(() => snapshotRef.current, [])
  const {
    presetsByApi, setPresetsByApi, defaultPresets, presetDirty, getNewPresetValues, forgetNewPresetValues,
    mergePresetRefresh, discardPresetEdits, selectPreset, addPreset, deletePreset, setDefaultPreset, editPreset,
  } = useWorkspacePayloadPresets({ loaded, initialRequests, requests, activeId, activeTab, getSnapshot, requestConfirmation, updateTab })
  // 화면은 공개된 snapshot으로 표시하고 비동기 파일 작업은 시작할 때 잡은 기준을 전달합니다.
  const isDirty = (tab: WorkspaceTab, snapshot: WorkspaceSnapshot | undefined) =>
    presetDirty(tab.request.id, snapshot) || JSON.stringify(tab.request) !== JSON.stringify(tab.saved)

  const handle = loaded?.connection.handle
  const { saveFolderRequest, pendingSaveId, saveUnconfirmed, getPendingSaveApiId, collectSharedPresets } = useWorkspaceRequestSave({
    connection: loaded?.connection,
    getSnapshot,
    canSave: canSaveRequest,
    setSaveInProgress,
    onSavedSnapshot,
    presetsByApi,
    defaultPresets,
    presetDirty,
    getNewPresetValues,
    forgetNewPresetValues,
    updateTab,
    setPresetsByApi,
    setRequests,
    setRequestError,
  })
  const { persistTree, treePending, treeError, setTreeError, hasTreeSave, hasEnvironmentSave } = useWorkspaceTreePersistence({
    connection: loaded?.connection,
    getSnapshot,
    canSave: () => !saveBusy.current && !getPendingSaveApiId(),
    setSaveInProgress,
    onSavedSnapshot,
    tabs, setTabs, setActiveId, setCollections, setFolders, setRequests, mergePresetRefresh,
  })
  const canUseWorkspaceFiles = useCallback(() => !saveBusy.current && !hasTreeSave() && !getPendingSaveApiId(), [hasTreeSave, getPendingSaveApiId])
  const { editTarget, beginEdit, closeEdit, submitEntity, reorderEntity } = useWorkspaceCollectionManagement({
    fileWorkspace: Boolean(loaded), getSnapshot, collections, folders, requests, tabs, persistTree, setTreeError,
    setCollections, setFolders, setRequests, setTabs, setPresetsByApi, setActiveId, updateTab,
  })
  const { activeEnvironment, setActiveEnvironment, hasSecret, lookupSecret, lookupEnvironmentSecret, retainEnvironmentSecrets, saveEnvironments } =
    useWorkspaceEnvironments({ getSnapshot, persistTree, hasEnvironmentSave, treePending })

  // API 저장의 자체 미확정 작업은 결과를 재조회할 수 있도록 여기서 막지 않습니다.
  function canSaveRequest() {
    return !saveBusy.current && !hasTreeSave()
  }
  const {
    historyOpen, historyEntries, historyBusy, historyError, openHistory, closeHistory,
    restoreHistoryEntry, recordSampleHistory, removeSampleHistory,
  } = useWorkspaceSaveHistory({
    connection: loaded?.connection,
    activeTab,
    canOpenHistory: canUseWorkspaceFiles,
    getSnapshot,
    getTab: apiId => latestTabs.current.find(tab => tab.request.id === apiId),
    updateTab,
    requestConfirmation,
    clearRequestNotice: () => setRequestError(null),
  })
  const mcpTest = useMcpTestSession(loaded?.connection, visible, lookupEnvironmentSecret)
  const { runRequest, cancelRequest, isLiveRequestRunning, discardSampleExecution } = useWorkspaceRequestExecution({
    handle,
    variables: activeEnvironment?.variables,
    lookupSecret,
    canRunLiveRequest: canUseWorkspaceFiles,
    updateTab,
    setRequestError,
  })
  const {
    externalChangeKind, hasUndismissedChange, fileCheckInfo, externalError, applyingFiles,
    checkFileStatus, dismissExternalChange, applyExternalFiles, applyRemoteChanges,
  } = useWorkspaceFileChanges({
    connection: loaded?.connection,
    visible,
    getSnapshot,
    canCheckFiles: canUseWorkspaceFiles,
    canApplyFiles: () => canUseWorkspaceFiles() && !isLiveRequestRunning(),
    setApplyLock: locked => { saveBusy.current = locked },
    getTabs: () => latestTabs.current,
    isDirty,
    onSnapshotApplied: acceptWorkspaceSnapshot,
  })
  useAppCloseProtection(
    tabs.some(tab => isDirty(tab, loaded?.snapshot)),
    saving || applyingFiles || tabs.some((tab) => tab.execution.status === 'running'),
  )
  useEffect(() => {
    if (!visible || !handle) { return }
    return window.apidocDesktop?.workspace.onMcpCollectionCreated(changedHandle => {
      if (changedHandle === handle) { void applyExternalFiles() }
    })
  }, [visible, handle, applyExternalFiles])
  const editorPreferencesError = useWorkspaceEditorPreferences(handle, tabs, activeId, workspace.editorPreferencesWarning)
  const { deleteTarget, impact, deleteDisabled, requestDelete, dismissDelete, deleteEntity } = useWorkspaceDelete({
    fileWorkspace: Boolean(loaded), saving, treePending, requests, folders, tabs,
    isDirty: tab => isDirty(tab, loaded?.snapshot),
    persistTree,
    removeSampleEntries,
    setTreeError,
  })

  /**
   * 외부 파일 변경이나 Git 반영이 검증된 뒤 세션의 목록과 탭을 함께 갱신합니다.
   * base는 반영 전 스냅샷이며, 미저장 입력 세트를 판별할 때 사용합니다.
   * updated는 파일 변경 훅이 충돌을 검사하고 조정한 열린 탭 목록입니다.
   */
  function acceptWorkspaceSnapshot(snapshot: WorkspaceSnapshot, next: FolderWorkspace, base: WorkspaceSnapshot, updated: WorkspaceTab[]) {
    const remaining = new Set(updated.map(tab => tab.request.id))
    snapshotRef.current = snapshot
    onSnapshot(snapshot, next)
    retainEnvironmentSecrets(next.environments)
    setCollections(next.collections)
    setFolders(next.folders)
    setRequests(next.requests)
    mergePresetRefresh(next, base)
    setTabs(updated)
    setActiveId(id => id && remaining.has(id) ? id : updated[0]?.request.id ?? null)
    setRequestError(null)
  }

  /** 작업 시작 즉시 공유 잠금을 갱신하고, 화면에도 저장 상태를 표시합니다. */
  function setSaveInProgress(inProgress: boolean) {
    saveBusy.current = inProgress
    setSaving(inProgress)
  }

  /** 확정된 리비전을 게시합니다. 공유 환경 목록도 바뀌었으면 다시 읽은 작업 공간을 함께 전달합니다. */
  function onSavedSnapshot(snapshot: WorkspaceSnapshot, refreshed?: FolderWorkspace) {
    snapshotRef.current = snapshot
    onSnapshot(snapshot, refreshed)
  }

  /**
   * 삭제가 확정된 샘플 항목을 세션 메모리에서 정리합니다.
   * deleteRequestIds는 선택한 항목 아래에서 함께 제거할 API ID 전체입니다.
   */
  function removeSampleEntries(target: CollectionDeleteTarget, deleteRequestIds: ReadonlySet<string>) {
    // 포함 API의 실행을 먼저 해제하여 삭제 이후 결과가 다시 생성되지 않게 합니다.
    deleteRequestIds.forEach(discardSampleExecution)
    setRequests((current) => current.filter((request) => !deleteRequestIds.has(request.id)))
    setPresetsByApi((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !deleteRequestIds.has(id))))
    removeSampleHistory(deleteRequestIds)
    const remaining = tabs.filter((tab) => !deleteRequestIds.has(tab.request.id))
    setTabs(remaining)
    if (activeId && deleteRequestIds.has(activeId)) { setActiveId(remaining[0]?.request.id ?? null) }
    if (target.kind === 'collection') {
      setCollections((current) => current.filter((item) => item.id !== target.id))
      setFolders((current) => current.filter((item) => item.collectionId !== target.id))
    } else if (target.kind === 'folder') {
      setFolders((current) => current.filter((item) => item.id !== target.id))
    }
  }

  function saveRequest() {
    if (!activeTab) { return }
    if (loaded) { void saveFolderRequest(activeTab); return }
    const error = validateRequest(activeTab.request)
    if (error) { setRequestError({ id: activeTab.request.id, message: error }); return }
    const presetName = presetsByApi[activeTab.request.id]?.find(preset => preset.id === activeTab.selectedPresetId)?.name
    recordSampleHistory(activeTab.request, presetName ?? '기본 입력')
    setRequestError(null)
    updateTab(activeTab.request.id, (tab) => ({ ...tab, saved: tab.request }))
    if (activeTab.selectedPresetId) {
      const selectedId = activeTab.selectedPresetId
      setPresetsByApi((current) => ({ ...current, [activeTab.request.id]: (current[activeTab.request.id] ?? []).map((preset) =>
        preset.id === selectedId ? { ...preset, values: copyPayload(activeTab.request) } : preset) }))
    }
    // 선택한 세트의 입력값은 세트에만 저장하고, API 목록에는 기존 기본 입력을 유지합니다.
    setRequests((current) => current.map((request) => request.id === activeTab.request.id
      ? (activeTab.selectedPresetId ? applyPayload(activeTab.request, copyPayload(request)) : activeTab.request) : request))
  }

  async function decideMcpImport(previewId: string, approve: boolean): Promise<McpImportApproval> {
    const desktop = window.apidocDesktop?.workspace
    if (!desktop || !handle || (approve && (!canUseWorkspaceFiles() || isLiveRequestRunning()))) {
      throw new Error('현재 작업이 끝난 뒤 등록을 승인해 주세요.')
    }
    const snapshot = getSnapshot()
    const dirtyApiIds = latestTabs.current.filter(tab => isDirty(tab, snapshot)).map(tab => tab.request.id)
    if (approve) { setSaveInProgress(true) }
    let approval: McpImportApproval
    try {
      const result = await desktop.mcpImportDecision({ requestId: crypto.randomUUID(), payload: { handle, previewId, approve, dirtyApiIds } })
      if (!result.ok) { throw new Error(result.error.message) }
      approval = result.data
    } finally {
      if (approve) { setSaveInProgress(false) }
    }
    if (approval.status === 'applied') { await applyExternalFiles() }
    return approval
  }

  const fileActionsBusy = busy || saving || applyingFiles || treePending || Boolean(pendingSaveId)
  // 외부 변경이 감지돼도 이미 열린 대화상자의 조작을 가로채지 않습니다.
  const externalChangeOpen = Boolean(visible && hasUndismissedChange
    && !busy && !editTarget && !deleteTarget && !confirmation && !documentOpen && !historyOpen && !remoteChangesOpen && !gitLocalReviewOpen && !gitAuthOpen)

  return (
    <main className="workspace-page">
      <WorkspaceHeader
        workspacePicker={{ workspace, workspaces, onSelect, onCreate, onOpen, native, busy }}
        environmentPicker={{
          initialEnvironments: loaded?.environments,
          handle,
          hasSecret,
          onEnvironmentChange: setActiveEnvironment,
          onSave: loaded ? saveEnvironments : undefined,
          busy: fileActionsBusy,
          pending: treePending,
        }}
        localReviewTriggerRef={gitLocalReviewTrigger}
        fileActions={loaded ? {
          checkDisabled: fileActionsBusy,
          onCheck: checkFileStatus,
          onReviewRemote: () => setRemoteChangesOpen(true),
          onReviewLocal: () => setGitLocalReviewOpen(true),
        } : undefined}
        mcp={visible && native ? { handle: handle ?? null, onDecision: decideMcpImport, testPanel: { state: mcpTest.state, environments: loaded?.environments ?? [], onCommand: mcpTest.command } } : undefined}
        gitAuth={visible && handle ? { handle, open: gitAuthOpen, onOpenChange: setGitAuthOpen } : undefined}
      />
      {visible && <WorkspaceToasts
        folderError={folderError}
        editorPreferencesError={editorPreferencesError}
        fileCheckInfo={fileCheckInfo}
        requestNotice={requestError && requestError.id === activeTab?.request.id ? requestError : null}
        onDismissRequestNotice={() => setRequestError(current => current === requestError ? null : current)}
      />}
      <WorkspacePanels primary={
        <CollectionSidebar readOnly={saving || treePending || applyingFiles} collections={collections} folders={folders} requests={requests} selectedId={activeId ?? undefined} onSelect={request => openRequest(request, presetsByApi, defaultPresets)} onEdit={beginEdit}
          onDuplicateApi={loaded ? request => beginEdit({ kind: 'api', collectionId: request.collectionId, folderId: request.folderId, copySource: request }) : undefined}
          onDelete={requestDelete}
          onReorder={loaded ? reorderEntity : undefined} />
      }>
        <Tabs className="workspace-main" value={activeId ?? ''} onValueChange={setActiveId}>
          <div className="workspace-tab-bar">
            <WorkspaceTabs tabs={tabs} onClose={(id, trigger) => closeTab({
              getSnapshot, getPendingSaveApiId, isDirty, requestConfirmation, discardPresetEdits, discardSampleExecution, setRequestError,
            }, id, trigger)} />
          </div>
          <Separator />
          {activeTab ? (
            <TabsContent className="workspace-content" key={activeTab.request.id} value={activeTab.request.id}>
              <RequestToolbar
                fileWorkspace={Boolean(loaded)}
                saving={saving || applyingFiles}
                savePending={saveUnconfirmed && pendingSaveId === activeTab.request.id}
                saveBlocked={treePending || Boolean(pendingSaveId && pendingSaveId !== activeTab.request.id)}
                request={activeTab.request}
                collectionName={collections.find((item) => item.id === activeTab.request.collectionId)?.name ?? ''}
                folderName={folders.find((item) => item.id === activeTab.request.folderId)?.name}
                dirty={isDirty(activeTab, loaded?.snapshot)}
                running={activeTab.execution.status === 'running'}
                onChange={(request) => { setRequestError(null); updateTab(request.id, (tab) => ({ ...tab, request })) }}
                onSave={saveRequest}
                onDocument={() => setDocumentOpen(true)}
                onHistory={() => { void openHistory() }}
                runBlocked={Boolean(loaded && (saving || applyingFiles || treePending || pendingSaveId || tabs.some(tab => tab.execution.status === 'running')))}
                onRun={() => { void runRequest(activeTab.request) }}
                onCancel={() => { void cancelRequest(activeTab.request.id) }}
              />
              <WorkspacePanels layout="request" preferredWidthRef={requestEditorWidth} primary={
                <RequestEditor
                  environment={activeEnvironment}
                  lookupSecret={lookupSecret}
                  documentationEditor={<ApiDocumentationEditor request={activeTab.request}
                    onChange={(request) => { setRequestError(null); updateTab(request.id, (tab) => ({ ...tab, request })) }} />}
                  payloadPicker={<PayloadPicker readOnly={saving || applyingFiles || treePending || Boolean(pendingSaveId)} presets={presetsByApi[activeTab.request.id] ?? []} selectedId={activeTab.selectedPresetId}
                    defaultId={defaultPresets[activeTab.request.id] ?? presetsByApi[activeTab.request.id]?.[0]?.id ?? null}
                    onSelect={id => selectPreset(id, getPendingSaveApiId)}
                    onAdd={(name, description, source) => addPreset(collectSharedPresets, name, description, source)}
                    onDelete={deletePreset} onDefault={setDefaultPreset} onEdit={editPreset} />}
                  request={activeTab.request}
                  onChange={(request) => { setRequestError(null); updateTab(request.id, (tab) => ({ ...tab, request })) }}
                />
              }>
                <ResponseViewer execution={activeTab.execution} requestSnapshot={activeTab.requestSnapshot} live={Boolean(loaded)} workspaceHandle={loaded?.connection.handle} />
              </WorkspacePanels>
              {documentOpen && <ApiDocumentationDialog request={activeTab.request}
                onClose={() => setDocumentOpen(false)} /> }
              {historyOpen && <ApiSaveHistoryDialog apiName={activeTab.request.name}
                entries={historyEntries} busy={historyBusy} error={historyError}
                onRestore={(id) => { void restoreHistoryEntry(id) }} onClose={closeHistory} />}
            </TabsContent>
          ) : (
            <Empty className="workspace-empty">
              <EmptyHeader>
                <EmptyMedia variant="icon"><FolderOpen aria-hidden="true" /></EmptyMedia>
                <EmptyTitle>{loaded && requests.length === 0 ? '이 작업 공간에 API가 없습니다' : '작업할 API를 선택하세요'}</EmptyTitle>
                <EmptyDescription>{loaded && requests.length === 0 ? '다른 작업 폴더를 열거나 공유 파일을 준비한 뒤 다시 열어 주세요.' : '컬렉션에서 API를 선택하면 편집 탭이 열립니다.'}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </Tabs>
      </WorkspacePanels>
      {visible && remoteChangesOpen && handle && <RemoteChangesDialog handle={handle} onApply={applyRemoteChanges}
        onClose={() => { setRemoteChangesOpen(false) }} />}
      {visible && gitLocalReviewOpen && handle && <GitLocalReviewDialog handle={handle} trigger={gitLocalReviewTrigger}
        onClose={() => { setGitLocalReviewOpen(false) }} />}
      <ExternalFileChangeDialog
        open={externalChangeOpen}
        kind={externalChangeKind}
        error={externalError}
        applying={applyingFiles}
        applyDisabled={applyingFiles || saving || treePending || Boolean(pendingSaveId) || tabs.some(tab => tab.execution.status === 'running')}
        onApply={() => { void applyExternalFiles() }}
        onDismiss={dismissExternalChange}
      />
      <WorkspaceConfirmationDialog confirmation={confirmation} onDismiss={dismissConfirmation} onCloseAutoFocus={restoreConfirmationFocus} />
      {editTarget && <CollectionEditDialog target={editTarget} collections={collections} folders={folders} onClose={closeEdit} onSubmit={submitEntity} />}
      {(treeError || treePending) && <div className="collection-save-status fixed bottom-4 left-4 z-40 max-w-sm rounded-md border bg-popover p-3 text-sm shadow" role="status">
        {treeError && <p>{treeError}</p>}
        {treePending && <Button variant="outline" disabled={saving} onClick={() => {
          void persistTree().then(error => { if (error) { setTreeError(error) } })
        }}>저장 상태 확인</Button>}
      </div>}
      <CollectionDeleteDialog
        target={deleteTarget}
        impact={impact}
        fileWorkspace={Boolean(loaded)}
        saving={saving}
        deleteDisabled={deleteDisabled}
        error={treeError}
        onDismiss={dismissDelete}
        onDelete={() => { void deleteEntity() }}
      />
    </main>
  )
}
