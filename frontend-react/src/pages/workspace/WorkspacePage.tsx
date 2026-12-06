import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Braces, FolderOpen, X } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { ApiDocumentationDialog } from '@/features/documentation/components/ApiDocumentationDialog'
import { ApiDocumentationEditor } from '@/features/documentation/components/ApiDocumentationEditor'
import { ApiSaveHistoryDialog } from '@/features/history/components/ApiSaveHistoryDialog'
import { copyHistoryRequest, restoreHistoryRequest, type ApiSaveHistory } from '@/features/history/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent } from '@/components/ui/tabs'
import { CollectionSidebar } from '@/features/collections/components/CollectionSidebar'
import { CollectionEditDialog } from '@/features/collections/components/CollectionEditDialog'
import type { CollectionDeleteTarget, CollectionDialogTarget, CollectionFormValues } from '@/features/collections/types'
import { createMultipartParts, importBody, serializeBody, validateRequest, withDefaultBodyView } from '@/features/api-editor/requestSchema'
import { prepareRequest } from '@/features/api-editor/requestVariables'
import { RequestEditor } from '@/features/api-editor/components/RequestEditor'
import { RequestToolbar } from '@/features/api-editor/components/RequestToolbar'
import { PayloadPicker } from '@/features/payload-presets/components/PayloadPicker'
import { applyPayload, copyPayload, type PayloadPreset } from '@/features/payload-presets/types'
import { ResponseViewer } from '@/features/request-runner/components/ResponseViewer'
import { WorkspaceTabs } from '@/features/workspace/components/WorkspaceTabs'
import { RemoteChangesDialog } from '@/features/workspace/components/RemoteChangesDialog'
import { GitAuthDialog } from '@/features/workspace/components/GitAuthDialog'
import { GitLocalReviewDialog } from '@/features/workspace/components/GitLocalReviewDialog'
import { WorkspacePicker } from '@/features/workspace/components/WorkspacePicker'
import { EnvironmentPicker } from '@/features/environments/components/EnvironmentPicker'
import type { Environment, EnvironmentSecretEdit } from '@/features/environments/types'
import { createSampleResponse, SAMPLE_COLLECTIONS, SAMPLE_FOLDERS, SAMPLE_REQUESTS } from '@/features/workspace/fixtures/sampleWorkspace'
import type { RequestField, SampleRequest, Workspace, WorkspaceTab } from '@/features/workspace/types'
import '@/styles/workspace.css'
import { decodeFolderWorkspace, decodeHistoryRequest, encodeApiEdit } from '@/features/workspace/storageModel'
import { managedApi, type CommittedWorkspace, type EditorPreferences, type PutDocument, type RemoteWorkspaceCheck, type SaveHistorySummary, type SharedApi, type WorkspaceCommit, type WorkspaceSnapshot } from '@/types/desktopData'
import type { FolderWorkspace } from '@/features/workspace/storageModel'
import type { CreateWorkspaceResult } from '@/features/workspace/types'
import { Badge } from '@/components/ui/badge'
import { useAppCloseLifecycle, useAppCloseProtection } from '@/hooks/useAppCloseProtection'

function createInitialPreset(request: SampleRequest): PayloadPreset {
  return { id: `${request.id}-preset-1`, name: '입력 세트 1', description: '', values: copyPayload(request) }
}

function createTab(request: SampleRequest, preset = createInitialPreset(request)): WorkspaceTab {
  const values = withDefaultBodyView(applyPayload(request, preset.values))
  return { request: values, saved: values, selectedPresetId: preset.id, execution: { status: 'idle' }, requestSnapshot: null }
}

function copyActiveFields(fields: RequestField[]): Array<Pick<RequestField, 'name' | 'value'>> {
  return fields
    .filter((field) => field.enabled && field.name.trim())
    .map(({ name, value }) => ({ name, value }))
}

const INITIAL_WORKSPACE: Workspace = { id: 'robot-workspace', name: 'Robot workspace' }

type SessionWorkspace = Workspace & { loaded?: FolderWorkspace; editorPreferences?: EditorPreferences; editorPreferencesWarning?: string }
type TreeFolder = { id: string; name: string; apiIds: string[] }
type TreeCollection = TreeFolder & { folders: TreeFolder[] }

function WorkspaceToast({ message, severity, className }: { message: string; severity: 'error' | 'warning' | 'info'; className: string }) {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) { return null }
  const alert = severity === 'error'
  const label = alert ? '오류' : severity === 'warning' ? '경고' : '안내'
  const color = alert ? 'border-error/40 text-error' : severity === 'warning' ? 'border-warning/40 text-warning' : 'text-popover-foreground'
  return (
    <div className={`${className} pointer-events-auto flex items-start gap-3 rounded-md border bg-popover px-4 py-3 text-sm shadow-lg ${color}`}>
      <p className="workspace-toast-message min-w-0 flex-1 break-words pt-1" role={alert ? 'alert' : 'status'}>
        <span className="font-semibold">{label}</span>{' '}{message}
      </p>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={`${label} 알림 닫기`}
        onClick={(event) => {
          const workspace = event.currentTarget.closest('.workspace-page')
          workspace?.querySelector<HTMLElement>('.workspace-name')?.focus()
          setDismissed(true)
        }}><X aria-hidden="true" /></Button>
    </div>
  )
}

function shiftTreeItem<T extends { id: string }>(items: T[], id: string, direction: -1 | 1) {
  const index = items.findIndex(item => item.id === id)
  const next = index + direction
  if (index >= 0 && next >= 0 && next < items.length) {
    const item = items[index]
    items[index] = items[next]
    items[next] = item
  }
}

export function WorkspacePage() {
  useAppCloseLifecycle()
  const [workspaces, setWorkspaces] = useState<SessionWorkspace[]>([INITIAL_WORKSPACE])
  const [selectedId, setSelectedId] = useState(INITIAL_WORKSPACE.id)

  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [folderError, setFolderError] = useState<string | null>(null)
  const native = Boolean(window.apidocDesktop?.workspace)
  useAppCloseProtection(false, busy)

  async function folderAction(action: 'open' | 'create', name = ''): Promise<CreateWorkspaceResult> {
    const desktop = window.apidocDesktop?.workspace
    if (!desktop || pending.current) { return { status: 'failed', message: '폴더 연결을 진행할 수 없습니다. 잠시 후 다시 시도해 주세요.' } }
    pending.current = true; setBusy(true); setFolderError(null)
    try {
      const requestId = crypto.randomUUID()
      const result = action === 'open' ? await desktop.open({ requestId, payload: { source: 'dialog' } }) : await desktop.create({ requestId, payload: { name } })
      if (!result.ok) { return { status: 'failed', message: result.error.message } }
      if (result.data.status === 'cancelled') { return { status: 'cancelled' } }
      const { connection, snapshot } = result.data
      const id = `${connection.localFolderId}:${connection.workspaceId}`
      const existing = workspaces.find(item => item.id === id)
      if (existing) {
        if (existing.loaded?.connection.handle !== connection.handle) { await desktop.release({ requestId: crypto.randomUUID(), payload: { handle: connection.handle } }) }
        setSelectedId(id)
      } else {
        try {
          const loaded = decodeFolderWorkspace(connection, snapshot)
          const editor = await window.apidocDesktop?.personal.editorPreferences({
            requestId: crypto.randomUUID(), payload: { handle: connection.handle },
          })
          setWorkspaces(current => [...current, { ...loaded.workspace, loaded,
            editorPreferences: editor?.ok ? editor.data ?? undefined : undefined,
            editorPreferencesWarning: editor && !editor.ok ? `탭 설정을 불러오지 못했습니다. ${editor.error.message}` : undefined }])
          setSelectedId(loaded.workspace.id)
        } catch {
          await desktop.release({ requestId: crypto.randomUUID(), payload: { handle: connection.handle } })
          return { status: 'failed', message: '작업 공간의 화면 데이터를 구성할 수 없습니다.' }
        }
      }
      return { status: 'created' }
    } catch { return { status: 'failed', message: '작업 폴더 연결을 확인할 수 없습니다. 기존 화면은 유지했습니다.' } }
    finally { pending.current = false; setBusy(false) }
  }

  async function openWorkspace() {
    const result = await folderAction('open')
    if (result.status === 'failed') { setFolderError(result.message) }
  }

  async function createWorkspace(name: string): Promise<CreateWorkspaceResult> {
    const trimmedName = name.trim()
    if (!trimmedName) { return { status: 'failed', message: '작업 공간 이름을 입력하세요.' } }
    if (native) { return folderAction('create', trimmedName) }
    if (workspaces.some((workspace) => workspace.name.toLowerCase() === trimmedName.toLowerCase())) {
      return { status: 'failed', message: '같은 이름의 작업 공간이 있습니다.' }
    }
    const workspace = { id: crypto.randomUUID(), name: trimmedName }
    setWorkspaces((current) => [...current, workspace])
    setSelectedId(workspace.id)
    return { status: 'created' }
  }

  return (
    <div className="workspace-sessions">
      {workspaces.map((workspace) => (
        // 편집 화면을 유지해 미저장 초안·파일 선택·열린 탭과 기능별 로컬 상태를 보존합니다.
        <div className="workspace-session" key={workspace.id} hidden={workspace.id !== selectedId}>
          <WorkspaceSession workspace={workspace} workspaces={workspaces} visible={workspace.id === selectedId} onSelect={setSelectedId} onCreate={createWorkspace} onOpen={() => { void openWorkspace() }} native={native} busy={busy} folderError={folderError} onSnapshot={(snapshot, refreshed) => setWorkspaces(current => current.map(item => {
            if (item.id !== workspace.id || !item.loaded) { return item }
            return refreshed ? { ...item, ...refreshed.workspace, loaded: refreshed } : { ...item, loaded: { ...item.loaded, snapshot } }
          }))} />
        </div>
      ))}
    </div>
  )
}

type WorkspaceSessionProps = {
  workspace: SessionWorkspace
  visible: boolean
  workspaces: Workspace[]
  onSelect: (id: string) => void
  onCreate: (name: string) => Promise<CreateWorkspaceResult>
  onOpen: () => void
  native: boolean
  busy: boolean
  folderError: string | null
  onSnapshot: (snapshot: WorkspaceSnapshot, refreshed?: FolderWorkspace) => void
}

function WorkspaceSession({ workspace, workspaces, visible, onSelect, onCreate, onOpen, native, busy, folderError, onSnapshot }: WorkspaceSessionProps) {
  const loaded = workspace.loaded
  const [activeEnvironment, setActiveEnvironment] = useState<Environment>()
  const [environmentSecrets, setEnvironmentSecrets] = useState<ReadonlyMap<string, string>>(() => new Map())
  const lookupSecret = (reference: string) => activeEnvironment && environmentSecrets.get(`${activeEnvironment.id}:${reference}`)
  const initialRequests = loaded?.requests ?? (workspace.id === INITIAL_WORKSPACE.id ? SAMPLE_REQUESTS : [])
  const [documentOpen, setDocumentOpen] = useState(false)
  const [remoteChangesOpen, setRemoteChangesOpen] = useState(false)
  const [gitLocalReviewOpen, setGitLocalReviewOpen] = useState(false)
  const [gitAuthOpen, setGitAuthOpen] = useState(false)
  const gitLocalReviewTrigger = useRef<HTMLButtonElement>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyByApi, setHistoryByApi] = useState<Record<string, ApiSaveHistory[]>>({})
  const [storedHistory, setStoredHistory] = useState<SaveHistorySummary[]>([])
  const [historyBusy, setHistoryBusy] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [collections, setCollections] = useState(loaded?.collections ?? (workspace.id === INITIAL_WORKSPACE.id ? SAMPLE_COLLECTIONS : []))
  const [folders, setFolders] = useState(loaded?.folders ?? (workspace.id === INITIAL_WORKSPACE.id ? SAMPLE_FOLDERS : []))
  const [requests, setRequests] = useState(initialRequests)
  const [presetsByApi, setPresetsByApi] = useState<Record<string, PayloadPreset[]>>(() => loaded?.presetsByApi ?? Object.fromEntries(initialRequests.map((request) => [request.id, [createInitialPreset(request)]])))
  const [defaultPresets, setDefaultPresets] = useState<Record<string, string | null>>(loaded?.defaultPresets ?? {})
  const [requestError, setRequestError] = useState<{ id: string; message: string; kind?: 'success' } | null>(null)
  const snapshotRef = useRef(loaded?.snapshot)
  const folderSave = useRef<{ payload: WorkspaceCommit; request: SampleRequest; presetId: string } | null>(null)
  const saveBusy = useRef(false)
  const treeSave = useRef<WorkspaceCommit | null>(null)
  const [treePending, setTreePending] = useState(false)
  const [treeError, setTreeError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [externalChange, setExternalChange] = useState<{ kind: 'changed' | 'unreadable'; key: string } | null>(null)
  const [dismissedExternalKey, setDismissedExternalKey] = useState<string | null>(null)
  const [fileCheckInfo, setFileCheckInfo] = useState<{ message: string } | null>(null)
  const checkFilesRef = useRef<(() => Promise<void>) | null>(null)
  const externalDialogReturnFocus = useRef<HTMLElement | null>(null)
  const [externalError, setExternalError] = useState<string | null>(null)
  const [applyingFiles, setApplyingFiles] = useState(false)
  const [pendingSaveId, setPendingSaveId] = useState<string | null>(null)
  const [saveUnconfirmed, setSaveUnconfirmed] = useState(false)
  const [confirmation, setConfirmation] = useState<{
    title: string
    description: ReactNode
    actionLabel: string
    onConfirm: () => void
  } | null>(null)
  const tabCloseFocus = useRef<HTMLButtonElement | null>(null)
  const [editTarget, setEditTarget] = useState<CollectionDialogTarget | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CollectionDeleteTarget | null>(null)
  const [tabs, setTabs] = useState<WorkspaceTab[]>(() => {
    const settings = workspace.editorPreferences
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
  })
  const [activeId, setActiveId] = useState<string | null>(() => {
    const savedId = workspace.editorPreferences?.activeApiId
    return tabs.some(tab => tab.request.id === savedId) ? savedId ?? null : tabs[0]?.request.id ?? null
  })
  const latestTabs = useRef(tabs)
  useLayoutEffect(() => { latestTabs.current = tabs }, [tabs])
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const httpRunning = useRef<{ executionId: string; apiId: string; sent: boolean; cancelled: boolean } | null>(null)
  const newValues = useRef(new Map<string, SharedApi['presets'][number]['values']>())
  const activeTab = tabs.find((tab) => tab.request.id === activeId)
  const deleteRequests = deleteTarget ? requests.filter((request) => deleteTarget.kind === 'collection'
    ? request.collectionId === deleteTarget.id : deleteTarget.kind === 'folder'
      ? request.folderId === deleteTarget.id : request.id === deleteTarget.id) : []
  const deleteRequestIds = new Set(deleteRequests.map((request) => request.id))
  const deleteFolderCount = deleteTarget?.kind === 'collection' ? folders.filter((folder) => folder.collectionId === deleteTarget.id).length : 0
  const affectedTabs = tabs.filter((tab) => deleteRequestIds.has(tab.request.id))
  function presetDirty(id: string, snapshot = snapshotRef.current) {
    const doc = snapshot?.apis.find(item => item.id === id)
    if (!doc) { return false }
    const original = JSON.parse(doc.json) as SharedApi
    const metadata = (items: Pick<PayloadPreset, 'id' | 'name' | 'description'>[]) => items.map(({ id, name, description }) => [id, name, description])
    return defaultPresets[id] !== original.defaultPresetId || JSON.stringify(metadata(presetsByApi[id] ?? [])) !== JSON.stringify(metadata(original.presets))
  }
  const isDirty = (tab: WorkspaceTab) => presetDirty(tab.request.id) || JSON.stringify(tab.request) !== JSON.stringify(tab.saved)
  const dirtyDeleteCount = affectedTabs.filter(isDirty).length
  const runningDeleteCount = affectedTabs.filter((tab) => tab.execution.status === 'running').length
  useAppCloseProtection(
    tabs.some(isDirty),
    saving || applyingFiles || tabs.some((tab) => tab.execution.status === 'running'),
  )

  useEffect(() => {
    const pendingTimers = timers.current
    return () => {
      pendingTimers.forEach((timer) => clearTimeout(timer))
    }
  }, [])

  const handle = loaded?.connection.handle
  const [editorPreferencesError, setEditorPreferencesError] = useState<string | null>(workspace.editorPreferencesWarning ?? null)
  const editorSettings = JSON.stringify({
    openTabs: tabs.slice(0, 200).map(tab => ({ apiId: tab.request.id, selectedPresetId: tab.selectedPresetId })),
    activeApiId: activeId,
    editorViews: tabs.slice(0, 200).flatMap(tab => tab.request.bodyView ? [{ apiId: tab.request.id, bodyView: tab.request.bodyView }] : []),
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
        setEditorPreferencesError(result.ok ? null : `탭 설정을 저장하지 못했습니다. ${result.error.message} 현재 편집은 유지됩니다.`)
      }
    })
  }, [editorSettings, handle])

  useEffect(() => {
    const desktop = window.apidocDesktop?.workspace
    if (!visible || !handle || !desktop) { return }
    const { snapshot } = desktop
    const workspaceHandle = handle
    let stopped = false, checking = false
    let manualRequested = false
    async function checkFiles(manual = false) {
      const base = snapshotRef.current
      if (!base || saveBusy.current || treeSave.current || folderSave.current) { return }
      if (manual) {
        manualRequested = true
        setFileCheckInfo(null)
      }
      if (checking) { return }
      checking = true
      try {
        const result = await snapshot({ requestId: crypto.randomUUID(), payload: { handle: workspaceHandle } })
        if (!stopped && !saveBusy.current && !treeSave.current && !folderSave.current && snapshotRef.current === base) {
          if (result.ok && result.data.revision === base.revision) {
            setExternalChange(null)
            setExternalError(null)
            setDismissedExternalKey(null)
            if (manualRequested) { setFileCheckInfo({ message: '외부 파일 변경이 없습니다.' }) }
          } else {
            const change = result.ok
              ? { kind: 'changed' as const, key: result.data.revision }
              : { kind: 'unreadable' as const, key: 'unreadable' }
            setExternalChange(current => current?.key === change.key ? current : change)
            setFileCheckInfo(null)
            if (manualRequested) { setDismissedExternalKey(null) }
          }
        }
      } catch {
        if (!stopped && !saveBusy.current && !treeSave.current && !folderSave.current && snapshotRef.current === base) {
          setExternalChange(current => current?.kind === 'unreadable' ? current : { kind: 'unreadable', key: 'unreadable' })
          setFileCheckInfo(null)
          if (manualRequested) { setDismissedExternalKey(null) }
        }
      } finally { checking = false; manualRequested = false }
    }
    const onWindowFocus = () => { void checkFiles() }
    checkFilesRef.current = () => checkFiles(true)
    window.addEventListener('focus', onWindowFocus)
    return () => {
      stopped = true
      checkFilesRef.current = null
      window.removeEventListener('focus', onWindowFocus)
    }
  }, [handle, visible])

  function showWorkspaceSnapshot(snapshot: WorkspaceSnapshot, base: WorkspaceSnapshot): string | null {
    if (!loaded) { return '작업 폴더를 열어 주세요.' }
    const { name } = JSON.parse(snapshot.workspace.json) as { name: string }
    const next = decodeFolderWorkspace({ ...loaded.connection, name }, snapshot)
    const nextRequests = new Map(next.requests.map(request => [request.id, request]))
    const previousHashes = new Map(base.apis.map(document => [document.id, document.hash]))
    const nextHashes = new Map(snapshot.apis.map(document => [document.id, document.hash]))
    const changed = (tab: WorkspaceTab) => {
      const request = nextRequests.get(tab.request.id)
      return !request || previousHashes.get(request.id) !== nextHashes.get(request.id)
        || request.collectionId !== tab.saved.collectionId || request.folderId !== tab.saved.folderId
    }
    const current = latestTabs.current
    const conflicts = current.filter(tab => changed(tab) && isDirty(tab))
    if (conflicts.length) {
      return `미저장 편집과 겹치는 API가 있습니다. 변경을 보관하거나 해당 탭에서 편집을 버린 뒤 다시 반영해 주세요. (${conflicts.map(tab => tab.saved.name).join(', ')})`
    }
    const updated = current.flatMap(tab => {
      if (!changed(tab)) { return [tab] }
      const request = nextRequests.get(tab.request.id)
      if (!request) { return [] }
      const presets = next.presetsByApi[request.id]
      return [createTab(request, presets.find(preset => preset.id === tab.selectedPresetId)
        ?? presets.find(preset => preset.id === next.defaultPresets[request.id]))]
    })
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
    return null
  }

  async function applyExternalFiles() {
    const desktop = window.apidocDesktop?.workspace, base = snapshotRef.current
    if (!desktop || !loaded || !base || saveBusy.current || treeSave.current || folderSave.current || httpRunning.current) { return }
    saveBusy.current = true
    setApplyingFiles(true)
    setExternalError(null)
    try {
      const result = await desktop.snapshot({ requestId: crypto.randomUUID(), payload: { handle: loaded.connection.handle } })
      if (!result.ok) { setExternalChange({ kind: 'unreadable', key: 'unreadable' }); setExternalError(result.error.message); return }
      if (result.data.revision === base.revision) { setExternalChange(null); return }
      const error = showWorkspaceSnapshot(result.data, base)
      if (error) { setExternalError(error); return }
      setExternalChange(null)
    } catch { setExternalError('작업 폴더를 읽지 못했습니다. 현재 편집을 유지한 채 다시 시도해 주세요.') }
    finally { saveBusy.current = false; setApplyingFiles(false) }
  }

  async function applyRemoteChanges(preview: RemoteWorkspaceCheck, apiId: string | null): Promise<RemoteWorkspaceCheck> {
    const desktop = window.apidocDesktop?.workspace
    const base = snapshotRef.current
    if (!desktop || !handle || !base || saveBusy.current || treeSave.current || folderSave.current || httpRunning.current) {
      throw new Error('현재 작업이 끝난 뒤 변경을 반영해 주세요.')
    }
    if (base.revision !== preview.localRevision) {
      throw new Error('화면과 디스크의 파일 상태가 다릅니다. 파일 상태를 먼저 확인해 주세요.')
    }
    const selected = new Set(apiId === null ? preview.apis.map(api => api.id) : [apiId])
    const wholeTree = apiId === null && preview.workspaceChanged
    const dirty = latestTabs.current.filter(tab => (wholeTree || selected.has(tab.request.id)) && isDirty(tab))
    if (dirty.length) {
      throw new Error(`미저장 편집을 먼저 처리해 주세요. (${dirty.map(tab => tab.request.name).join(', ')})`)
    }
    saveBusy.current = true
    setApplyingFiles(true)
    try {
      const response = await desktop.applyRemote({ requestId: crypto.randomUUID(), payload: {
        handle, checkId: preview.checkId, operationId: crypto.randomUUID(), apiId,
      } })
      if (!response.ok) {
        if (response.error.code === 'IPC_TIMEOUT' || response.error.code === 'IPC_UNAVAILABLE') {
          throw new Error('반영 응답을 확인하지 못했습니다. 파일 상태를 먼저 확인해 주세요.')
        }
        throw new Error(response.error.message)
      }
      const error = showWorkspaceSnapshot(response.data.snapshot, base)
      if (error) { throw new Error(error) }
      setExternalChange(null)
      setExternalError(null)
      return response.data.preview
    } finally { saveBusy.current = false; setApplyingFiles(false) }
  }

  function mergePresetRefresh(next: FolderWorkspace, base: WorkspaceSnapshot) {
    const ids = Object.keys(next.presetsByApi).filter(id => presetDirty(id, base))
    setPresetsByApi({ ...next.presetsByApi, ...Object.fromEntries(ids.map(id => [id, presetsByApi[id]])) })
    setDefaultPresets({ ...next.defaultPresets, ...Object.fromEntries(ids.map(id => [id, defaultPresets[id]])) })
  }

  function updateTab(id: string, update: (tab: WorkspaceTab) => WorkspaceTab) {
    setTabs((current) => current.map((tab) => tab.request.id === id ? update(tab) : tab))
  }

  function openRequest(request: SampleRequest) {
    if (!tabs.some((tab) => tab.request.id === request.id)) {
      const presets = presetsByApi[request.id] ?? [createInitialPreset(request)]
      const preset = presets.find((item) => item.id === defaultPresets[request.id]) ?? presets[0]
      const tab = createTab(request, preset)
      setTabs((current) => [...current, tab])
    }
    setActiveId(request.id)
  }

  function beginEdit(target: CollectionDialogTarget) {
    // API 기본 정보는 저장 전 열린 탭의 최신 값으로 편집합니다.
    if (!loaded && target.kind === 'api' && target.request) {
      const draft = tabs.find((tab) => tab.request.id === target.request?.id)?.request
      setEditTarget(draft ? { ...target, request: draft, collectionId: draft.collectionId, folderId: draft.folderId } : target)
    } else {
      setEditTarget(target)
    }
  }

  async function persistTree(edit?: (items: TreeCollection[]) => void, apiManagement?: WorkspaceCommit['apiManagement'], apiPut?: PutDocument,
    environmentEdit?: { ids: string[]; changes: WorkspaceCommit['changes'] }): Promise<string | null> {
    const desktop = window.apidocDesktop?.workspace, snapshot = snapshotRef.current
    if (!loaded || !desktop || !snapshot || saveBusy.current || folderSave.current) { return '먼저 진행 중인 저장 작업을 확인해 주세요.' }
    const submitting = Boolean(edit || environmentEdit)
    if (submitting && treeSave.current) { return '먼저 관리 변경의 저장 결과를 확인해 주세요.' }
    if (submitting) {
      const manifest = JSON.parse(snapshot.workspace.json) as { collections: TreeCollection[]; environmentIds: string[] }
      edit?.(manifest.collections)
      if (environmentEdit) { manifest.environmentIds = environmentEdit.ids }
      const apiIds = new Set(manifest.collections.flatMap(item => [...item.apiIds, ...item.folders.flatMap(folder => folder.apiIds)]))
      treeSave.current = { handle: loaded.connection.handle, operationId: crypto.randomUUID(), expectedRevision: snapshot.revision,
        ...(apiManagement ? { apiManagement } : {}),
        ...(environmentEdit ? { environmentManagement: true as const } : {}),
        changes: [{ action: 'put', kind: 'workspace', id: snapshot.workspace.id, expectedHash: snapshot.workspace.hash, json: JSON.stringify(manifest) },
          ...(apiPut ? [apiPut] : []),
          ...(environmentEdit?.changes ?? []),
          ...snapshot.apis.filter(item => !apiIds.has(item.id)).map(item => ({ action: 'delete' as const, kind: 'api' as const, id: item.id, expectedHash: item.hash }))] }
    }
    const payload = treeSave.current
    if (!payload) { return null }
    saveBusy.current = true
    setSaving(true)
    function clearPending() {
      treeSave.current = null
      setTreePending(false)
    }
    try {
      let result: CommittedWorkspace
      if (submitting) {
        const response = await desktop.commit({ requestId: crypto.randomUUID(), payload })
        if (!response.ok) {
          if (['IPC_TIMEOUT', 'IPC_UNAVAILABLE', 'WORKSPACE_RECOVERY_REQUIRED'].includes(response.error.code)) { setTreePending(true) }
          else { clearPending() }
          return response.error.message
        }
        result = response.data
      } else {
        const response = await desktop.commitStatus({ requestId: crypto.randomUUID(), payload: { handle: payload.handle, operationId: payload.operationId } })
        if (!response.ok) { return response.error.message }
        if (response.data.status === 'failed') { clearPending(); return response.data.error.message }
        if (response.data.status !== 'committed') { return '아직 저장 결과를 확인할 수 없습니다.' }
        result = response.data.result
      }
      const response = await desktop.snapshot({ requestId: crypto.randomUUID(), payload: { handle: payload.handle } })
      if (!response.ok || response.data.revision !== result.revision) {
        setTreePending(true)
        return '저장은 완료됐지만 화면에 적용할 파일 상태를 확인하지 못했습니다.'
      }
      const next = decodeFolderWorkspace(loaded.connection, response.data)
      const locations = new Map(next.requests.map(request => [request.id, request]))
      const remaining = tabs.find(tab => locations.has(tab.request.id))
      const created = payload.changes.find(change => change.kind === 'api' && change.action === 'put' && change.expectedHash === null)
      const newRequest = created && locations.get(created.id)
      snapshotRef.current = response.data
      onSnapshot(response.data, payload.environmentManagement ? next : undefined)
      setCollections(next.collections)
      setFolders(next.folders)
      setRequests(next.requests)
      mergePresetRefresh(next, snapshot)
      setTabs(current => {
        const updated = current.flatMap(tab => {
          const request = locations.get(tab.request.id)
          if (!request) { return [] }
          const patch = { collectionId: request.collectionId, folderId: request.folderId,
            ...(request.name !== tab.saved.name ? { name: request.name } : {}),
            ...(request.method !== tab.saved.method ? { method: request.method } : {}),
            ...(request.url !== tab.saved.url ? { url: request.url } : {}) }
          return [{ ...tab, request: { ...tab.request, ...patch }, saved: { ...tab.saved, ...patch } }]
        })
        if (newRequest && !updated.some(tab => tab.request.id === newRequest.id)) {
          updated.push(createTab(newRequest, next.presetsByApi[newRequest.id]?.find(item => item.id === next.defaultPresets[newRequest.id])))
        }
        return updated
      })
      setActiveId(current => newRequest?.id ?? (current && !locations.has(current) ? remaining?.request.id ?? null : current))
      clearPending()
      setTreeError(result.personalCleanup === 'failed' || result.personalCleanup === 'unknown'
        ? 'API 파일을 삭제했습니다. 개인 저장 이력과 탭 설정의 정리 결과를 확인하지 못했습니다.'
        : null)
      return null
    } catch {
      setTreePending(true)
      return '저장 결과를 확인하지 못했습니다. 저장 상태를 다시 확인해 주세요.'
    } finally {
      saveBusy.current = false
      setSaving(false)
    }
  }

  function retainEnvironmentSecrets(environments: Environment[], edits: EnvironmentSecretEdit[] = []) {
    const references = new Set(environments.flatMap(environment => environment.variables
      .filter(variable => variable.secretRef).map(variable => `${environment.id}:${variable.secretRef}`)))
    setEnvironmentSecrets(current => {
      const next = new Map([...current].filter(([reference]) => references.has(reference)))
      for (const edit of edits) {
        const key = `${edit.environmentId}:${edit.reference}`
        if (!references.has(key)) { continue }
        if (edit.value === null) { next.delete(key) }
        else { next.set(key, edit.value) }
      }
      return next
    })
  }

  async function saveEnvironments(environments: Environment[], edits: EnvironmentSecretEdit[]): Promise<string | null> {
    if (treeSave.current?.environmentManagement && treePending) {
      const error = await persistTree()
      if (!error) { retainEnvironmentSecrets(environments, edits) }
      return error
    }
    const snapshot = snapshotRef.current
    if (!snapshot) { return '작업 폴더를 열어 주세요.' }
    const current = new Map(snapshot.environments.map(item => [item.id, item]))
    const ids = environments.map(environment => environment.id)
    const changes: WorkspaceCommit['changes'] = []
    for (const environment of environments) {
      const document = current.get(environment.id)
      const original = document ? JSON.parse(document.json) as { name: string; variables: Array<{ id: string; name: string; enabled: boolean; value?: string; secretRef?: string }> } : undefined
      const secrets = new Map(original?.variables.map(variable => [variable.id, variable.secretRef]))
      const variables = environment.variables.map(({ id, name, enabled, value, secretRef: proposed }) => {
        const secretRef = secrets.get(id) ?? proposed
        return { id, name, enabled, ...(secretRef ? { secretRef } : { value }) }
      })
      const json = JSON.stringify({ formatVersion: 1, id: environment.id, name: environment.name, variables })
      const unchanged = original?.name === environment.name && original.variables.length === variables.length
        && variables.every((variable, index) => {
          const previous = original.variables[index]
          return previous.id === variable.id && previous.name === variable.name && previous.enabled === variable.enabled
            && ('secretRef' in variable ? previous.secretRef === variable.secretRef : previous.value === variable.value)
        })
      if (!unchanged) {
        changes.push({ action: 'put', kind: 'environment', id: environment.id, expectedHash: document?.hash ?? null, json })
      }
      current.delete(environment.id)
    }
    for (const document of current.values()) {
      changes.push({ action: 'delete', kind: 'environment', id: document.id, expectedHash: document.hash })
    }
    const manifest = JSON.parse(snapshot.workspace.json) as { environmentIds: string[] }
    const error = changes.length || JSON.stringify(ids) !== JSON.stringify(manifest.environmentIds)
      ? await persistTree(undefined, undefined, undefined, { ids, changes }) : null
    if (!error) { retainEnvironmentSecrets(environments, edits) }
    return error
  }

  function submitEntity(values: CollectionFormValues): string | null | Promise<string | null> {
    if (!editTarget) { return '편집할 항목을 선택하세요.' }
    const { name, collectionId, folderId, method, url } = values
    if (editTarget.kind === 'collection') {
      const id = editTarget.collection?.id
      if (collections.some((item) => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) {
        return '같은 이름의 컬렉션이 있습니다.'
      }
      if (loaded) {
        return persistTree(items => {
          const item = items.find(entry => entry.id === id)
          if (item) { item.name = name }
          else { items.push({ id: crypto.randomUUID(), name, apiIds: [], folders: [] }) }
        })
      }
      setCollections((current) => id ? current.map((item) => item.id === id ? { ...item, name } : item) : [...current, { id: crypto.randomUUID(), name }])
    } else if (editTarget.kind === 'folder') {
      const id = editTarget.folder?.id
      if (folders.some((item) => item.id !== id && item.collectionId === collectionId && item.name.toLowerCase() === name.toLowerCase())) {
        return '이 컬렉션에 같은 이름의 폴더가 있습니다.'
      }
      if (loaded) {
        return persistTree(items => {
          const destination = items.find(item => item.id === collectionId)!
          const origin = items.find(item => item.folders.some(folder => folder.id === id))
          const existing = origin?.folders.find(folder => folder.id === id)
          if (existing && origin === destination) { existing.name = name }
          else {
            if (origin) { origin.folders = origin.folders.filter(folder => folder.id !== id) }
            destination.folders.push({ id: existing?.id ?? crypto.randomUUID(), name, apiIds: existing?.apiIds ?? [] })
          }
        })
      }
      setFolders((current) => id ? current.map((item) => item.id === id ? { ...item, name, collectionId } : item) : [...current, { id: crypto.randomUUID(), collectionId, name }])
      if (id) {
        setRequests(current => current.map(request => request.folderId === id ? { ...request, collectionId } : request))
        setTabs(current => current.map(tab => tab.request.folderId === id ? { ...tab, request: { ...tab.request, collectionId }, saved: { ...tab.saved, collectionId } } : tab))
      }
    } else {
      if (!collections.some((item) => item.id === collectionId)
        || (folderId !== null && !folders.some((item) => item.id === folderId && item.collectionId === collectionId))) {
        return '유효한 컬렉션과 폴더를 선택하세요.'
      }
      const id = editTarget.request?.id
      if (requests.some((item) => item.id !== id && item.collectionId === collectionId && item.folderId === folderId && item.name.toLowerCase() === name.toLowerCase())) {
        return '이 위치에 같은 이름의 API가 있습니다.'
      }
      const patch = { name, collectionId, folderId, method, url }
      if (loaded) {
        const snapshot = snapshotRef.current!
        const apiId = id ?? crypto.randomUUID()
        const sourceId = editTarget.copySource?.id
        const base = snapshot.apis.find(item => item.id === (id ?? sourceId))
        if ((id || sourceId) && !base) { return '원본 API를 찾을 수 없습니다.' }
        const api = managedApi(apiId, crypto.randomUUID(), { name, method, url }, base ? JSON.parse(base.json) as SharedApi : undefined)
        return persistTree(items => {
          const collection = items.find(item => item.id === collectionId)!
          const destination = folderId === null ? collection : collection.folders.find(item => item.id === folderId)!
          if (destination.apiIds.includes(apiId)) { return }
          for (const item of items) {
            for (const parent of [item, ...item.folders]) { parent.apiIds = parent.apiIds.filter(value => value !== apiId) }
          }
          destination.apiIds.push(apiId)
        }, { apiId, ...(sourceId ? { sourceId } : {}) },
        { action: 'put', kind: 'api', id: apiId, expectedHash: id ? base!.hash : null, json: JSON.stringify(api) })
      }
      if (id) {
        setRequests((current) => current.map((request) => request.id === id ? { ...request, ...patch } : request))
        // 기본 정보만 적용해 params·body·오류 응답의 미저장 편집은 보존합니다.
        updateTab(id, (tab) => ({ ...tab, request: { ...tab.request, ...patch }, saved: { ...tab.saved, ...patch } }))
      } else {
        const request: SampleRequest = { id: crypto.randomUUID(), ...patch, pathParams: [], queryParams: [], headers: [], body: '', errorResponses: [] }
        setRequests((current) => [...current, request])
        setPresetsByApi((current) => ({ ...current, [request.id]: [createInitialPreset(request)] }))
        setTabs((current) => [...current, createTab(request)])
        setActiveId(request.id)
      }
    }
    return null
  }

  async function deleteEntity() {
    if (!deleteTarget) { return }
    if (loaded && runningDeleteCount) { return }
    if (loaded) {
      const message = await persistTree(items => {
        if (deleteTarget.kind === 'collection') {
          const index = items.findIndex(item => item.id === deleteTarget.id)
          if (index >= 0) { items.splice(index, 1) }
        } else if (deleteTarget.kind === 'folder') {
          for (const item of items) { item.folders = item.folders.filter(folder => folder.id !== deleteTarget.id) }
        } else {
          for (const item of items) {
            for (const parent of [item, ...item.folders]) { parent.apiIds = parent.apiIds.filter(id => id !== deleteTarget.id) }
          }
        }
      }, deleteTarget.kind === 'api' ? { apiId: deleteTarget.id } : undefined)
      if (message) { setTreeError(message) }
      if (!message) { setDeleteTarget(null) }
      return
    }
    // 포함 API의 실행을 먼저 해제하여 삭제 이후 결과가 다시 생성되지 않게 합니다.
    deleteRequestIds.forEach((id) => { clearTimeout(timers.current.get(id)); timers.current.delete(id) })
    setRequests((current) => current.filter((request) => !deleteRequestIds.has(request.id)))
    setPresetsByApi((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !deleteRequestIds.has(id))))
    setHistoryByApi((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !deleteRequestIds.has(id))))
    const remaining = tabs.filter((tab) => !deleteRequestIds.has(tab.request.id))
    setTabs(remaining)
    if (activeId && deleteRequestIds.has(activeId)) { setActiveId(remaining[0]?.request.id ?? null) }
    if (deleteTarget.kind === 'collection') {
      setCollections((current) => current.filter((item) => item.id !== deleteTarget.id))
      setFolders((current) => current.filter((item) => item.collectionId !== deleteTarget.id))
    } else if (deleteTarget.kind === 'folder') {
      setFolders((current) => current.filter((item) => item.id !== deleteTarget.id))
    }
    setDeleteTarget(null)
  }

  function closeTab(id: string, trigger?: HTMLButtonElement, confirmed = false) {
    if (loaded && latestTabs.current.some(tab => tab.request.id === id && tab.execution.status === 'running')) {
      setRequestError({ id, message: 'HTTP 실행이 끝난 뒤 탭을 닫아 주세요.' })
      return
    }
    if (folderSave.current?.request.id === id) { setRequestError({ id, message: '저장 작업의 상태를 먼저 확인해 주세요.' }); return }
    const target = tabs.find((tab) => tab.request.id === id)
    if (!target) {
      return
    }
    const dirty = isDirty(target)
    if (!confirmed && (dirty || target.execution.status === 'running')) {
      tabCloseFocus.current = trigger ?? null
      setConfirmation({ title: `${target.request.name} 탭 닫기`,
        description: <>{dirty && <><span className="tab-close-unsaved-warning text-warning">미저장</span>{' 변경이 사라집니다. '}</>}{target.execution.status === 'running' && '실행 중인 요청을 중단합니다. '}탭을 닫으시겠습니까?</>,
        actionLabel: '탭 닫기', onConfirm: () => closeTab(id, undefined, true) })
      return
    }
    const snapshot = snapshotRef.current
    if (loaded && snapshot && presetDirty(id)) {
      const original = decodeFolderWorkspace(loaded.connection, snapshot)
      for (const preset of presetsByApi[id] ?? []) { newValues.current.delete(preset.id) }
      setPresetsByApi(current => ({ ...current, [id]: original.presetsByApi[id] }))
      setDefaultPresets(current => ({ ...current, [id]: original.defaultPresets[id] }))
    }
    clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    const remaining = tabs.filter((tab) => tab.request.id !== id)
    const index = tabs.findIndex((tab) => tab.request.id === id)
    setTabs(remaining)
    if (activeId === id) {
      setActiveId(remaining[Math.min(index, remaining.length - 1)]?.request.id ?? null)
    }
  }

  function selectPreset(id: string | null, confirmed = false) {
    if (folderSave.current?.request.id === activeId) { return }
    if (!activeTab || id === activeTab.selectedPresetId) { return }
    const base = requests.find((request) => request.id === activeTab.request.id)
    const preset = (presetsByApi[activeTab.request.id] ?? []).find((item) => item.id === id)
    if (!base || (id && !preset)) { return }
    if (!confirmed && JSON.stringify(copyPayload(activeTab.request)) !== JSON.stringify(copyPayload(activeTab.saved))) {
      setConfirmation({ title: '입력 세트 전환', description: '현재 입력값의 미저장 변경을 버리고 세트를 전환하시겠습니까?',
        actionLabel: '변경 버리고 전환', onConfirm: () => selectPreset(id, true) })
      return
    }
    const values = copyPayload(preset?.values ?? base)
    updateTab(activeTab.request.id, (tab) => ({ ...tab, selectedPresetId: id,
      request: withDefaultBodyView(applyPayload(tab.request, values)), saved: withDefaultBodyView(applyPayload(tab.saved, values)) }))
  }

  function addPreset(name: string, description: string, source?: PayloadPreset) {
    if (!activeTab) { return 'API를 선택하세요.' }
    const presets = presetsByApi[activeTab.request.id] ?? []
    const preset = { id: crypto.randomUUID(), name, description, values: copyPayload(source?.values ?? activeTab.request) }
    const snapshot = snapshotRef.current
    let prepared = activeTab.request
    if (source) { preset.values.multipartFiles = undefined }
    if (loaded && snapshot) {
      try {
        const staged = sharedPresets(snapshot, activeTab.request.id)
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
      setConfirmation({ title: '복제한 입력 세트로 전환', description: '현재 입력의 미저장 변경을 버리고 복제한 세트로 전환하시겠습니까?',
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
      setConfirmation({ title: '입력 세트 삭제',
        description: `'${target.name}' 입력 세트를 삭제하시겠습니까?${dirty ? ' 현재 입력의 미저장 변경도 사라집니다.' : ''}`,
        actionLabel: '삭제', onConfirm: () => deletePreset(id, true) })
      return
    }
    if (activeTab.selectedPresetId === id) {
      updateTab(activeTab.request.id, (tab) => ({ ...tab, selectedPresetId: fallback.id,
        request: withDefaultBodyView(applyPayload(tab.request, fallback.values)), saved: withDefaultBodyView(applyPayload(tab.saved, fallback.values)) }))
    }
    newValues.current.delete(id)
    setPresetsByApi((current) => ({ ...current, [activeTab.request.id]: presets.filter((item) => item.id !== id) }))
    if (defaultPresets[activeTab.request.id] === id) { setDefaultPresets((current) => ({ ...current, [activeTab.request.id]: fallback.id })) }
  }

  // 요청 ID별 타이머를 관리해 탭 전환·취소·닫기 후 다른 탭에 결과가 섞이지 않게 합니다.
  async function runRequest() {
    if (!activeTab || httpRunning.current || timers.current.has(activeTab.request.id)) {
      return
    }
    if (loaded && (saveBusy.current || treeSave.current || folderSave.current)) { return }
    const prepared = prepareRequest(activeTab.request, activeEnvironment?.variables, lookupSecret)
    if (!prepared.request) { setRequestError({ id: activeTab.request.id, message: prepared.error }); return }
    const { request, preview } = prepared
    const format = request.bodyFormat ?? 'none'
    setRequestError(null)
    // 실행 이후 편집과 독립적으로 당시 본문·파라미터·헤더를 유지합니다.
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
    if (loaded) {
      const running = { executionId: crypto.randomUUID(), apiId: request.id, sent: false, cancelled: false }
      httpRunning.current = running
      try {
        let body: import('@/types/desktopData').HttpRequestBody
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
          handle: loaded.connection.handle, executionId: running.executionId, apiId: request.id, method: request.method, url: prepared.url,
          headers: copyActiveFields(request.headers), body,
        } })
        updateTab(request.id, tab => {
          if (!result?.ok) {
            if (result?.error.code === 'HTTP_CANCELLED') {
              return { ...tab, execution: { status: 'cancelled' } }
            }
            const message = !result || ['IPC_TIMEOUT', 'IPC_UNAVAILABLE', 'HTTP_TIMEOUT', 'HTTP_NETWORK_FAILED'].includes(result.error.code)
              ? '응답을 받지 못했습니다. 요청을 다시 보내기 전에 서버에서 처리 성공 여부를 확인해 주세요.'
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
        updateTab(request.id, tab => ({ ...tab, execution: { status: 'error', message: '응답을 받지 못했습니다. 요청을 다시 보내기 전에 서버에서 처리 성공 여부를 확인해 주세요.' } }))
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

  async function cancelRequest() {
    if (!activeId) {
      return
    }
    if (loaded) {
      const running = httpRunning.current
      if (!running || running.apiId !== activeId) { return }
      if (!running.sent) { running.cancelled = true; return }
      const result = await window.apidocDesktop?.http.cancel({
        requestId: crypto.randomUUID(),
        payload: { handle: loaded.connection.handle, executionId: running.executionId },
      })
      if (!result?.ok && httpRunning.current === running) {
        setRequestError({ id: activeId, message: result?.error.message ?? 'HTTP 취소 요청을 확인할 수 없습니다.' })
      }
      return
    }
    clearTimeout(timers.current.get(activeId))
    timers.current.delete(activeId)
    updateTab(activeId, (tab) => ({ ...tab, execution: { status: 'cancelled' } }))
  }

  async function finishFolderSave(result: CommittedWorkspace) {
    const pending = folderSave.current, desktop = window.apidocDesktop?.workspace
    if (!pending || !desktop || !loaded) { return }
    const response = await desktop.snapshot({ requestId: crypto.randomUUID(), payload: { handle: loaded.connection.handle } })
    if (!response.ok || response.data.revision !== result.revision) {
      setRequestError({ id: pending.request.id, message: '파일은 저장됐지만 현재 파일 상태가 달라졌거나 확인되지 않았습니다. 화면의 편집은 유지했습니다. 폴더 파일을 확인해 주세요.' })
      folderSave.current = null; setPendingSaveId(null); setSaveUnconfirmed(false)
      return
    }
    snapshotRef.current = response.data; onSnapshot(response.data)
    const submitted = pending.request, selectedId = pending.presetId
    const persisted = decodeFolderWorkspace(loaded.connection, response.data).presetsByApi[submitted.id]
    for (const preset of persisted) { newValues.current.delete(preset.id) }
    // 저장 중 추가한 편집은 request에 남기고, 실제로 보낸 복사본까지만 saved로 갱신합니다.
    updateTab(submitted.id, tab => ({ ...tab, saved: submitted }))
    setPresetsByApi(current => ({ ...current, [submitted.id]: persisted.map(preset => preset.id === selectedId ? { ...preset, values: copyPayload(submitted) } : preset) }))
    setRequests(current => current.map(request => request.id === submitted.id ? applyPayload(submitted, copyPayload(request)) : request))
    setRequestError({ id: submitted.id, kind: 'success', message: result.history === 'recorded' ? '저장했습니다.' : '파일은 저장했습니다. 개인 저장 이력은 확인하지 못했습니다.' })
    folderSave.current = null; setPendingSaveId(null); setSaveUnconfirmed(false)
  }

  function sharedPresets(snapshot: WorkspaceSnapshot, apiId: string) {
    const original = JSON.parse(snapshot.apis.find(document => document.id === apiId)!.json) as SharedApi
    return {
      defaultPresetId: defaultPresets[apiId] ?? original.defaultPresetId,
      presets: (presetsByApi[apiId] ?? []).map(({ id, name, description }) => ({
        id, name, description, values: original.presets.find(preset => preset.id === id)?.values ?? newValues.current.get(id)!,
      })),
    }
  }

  function preparePresetRequest(request: SampleRequest, preset: SharedApi['presets'][number]) {
    if (request.bodyView !== 'json') { return request }
    if (Object.values(preset.values.body.fields).some(value => typeof value === 'object')) {
      throw new Error('비밀 참조가 있는 JSON 본문은 필드 보기에서 저장해 주세요.')
    }
    const imported = request.body.trim() ? importBody(request.body, request.schema?.body ?? []) : { fields: [], values: {} }
    return { ...request, schema: { fields: request.schema?.fields ?? {}, body: imported.fields }, bodyValues: imported.values }
  }

  async function saveFolderRequest() {
    const desktop = window.apidocDesktop?.workspace, snapshot = snapshotRef.current
    if (!loaded || !activeTab || !desktop || !snapshot || saveBusy.current || treeSave.current) { return }
    const pending = folderSave.current
    if (!pending) {
      const presetId = activeTab.selectedPresetId
      if (!presetId) { return }
      try {
        const staged = sharedPresets(snapshot, activeTab.request.id)
        const document = snapshot.apis.find(item => item.id === activeTab.request.id)!
        const management = presetDirty(activeTab.request.id)
        const onlyPresets = management && JSON.stringify(activeTab.request) === JSON.stringify(activeTab.saved)
        const submitted = onlyPresets ? activeTab.request : preparePresetRequest(activeTab.request, staged.presets.find(preset => preset.id === presetId)!)
        // 관리 변경만 저장할 때는 복제한 값과 원본 명세를 직렬화 과정에서 바꾸지 않습니다.
        const api: SharedApi = onlyPresets ? { ...JSON.parse(document.json) as SharedApi, ...staged } : encodeApiEdit(snapshot, submitted, presetId, staged)
        folderSave.current = { request: submitted, presetId, payload: { handle: loaded.connection.handle, operationId: crypto.randomUUID(), expectedRevision: snapshot.revision, selectedPresetId: presetId,
          ...(management ? { presetManagement: true as const } : {}),
          changes: [{ action: 'put', kind: 'api', id: api.id, expectedHash: document.hash, json: JSON.stringify(api) }] } }
        setPendingSaveId(submitted.id)
        updateTab(submitted.id, tab => ({ ...tab, request: submitted }))
      } catch (error) { setRequestError({ id: activeTab.request.id, message: error instanceof Error ? error.message : '저장할 내용을 확인하세요.' }); return }
    }
    saveBusy.current = true; setSaving(true)
    try {
      const current = folderSave.current!
      if (pending) {
        const response = await desktop.commitStatus({ requestId: crypto.randomUUID(), payload: { handle: current.payload.handle, operationId: current.payload.operationId } })
        if (response.ok && response.data.status === 'committed') { await finishFolderSave(response.data.result); return }
        if (response.ok && response.data.status === 'failed') {
          folderSave.current = null; setPendingSaveId(null); setSaveUnconfirmed(false)
          setRequestError({ id: current.request.id, message: response.data.error.message }); return
        }
        setRequestError({ id: current.request.id, message: '저장 결과를 아직 확정할 수 없습니다. 편집은 유지하며 자동으로 다시 저장하지 않습니다.' })
      } else {
        const response = await desktop.commit({ requestId: crypto.randomUUID(), payload: current.payload })
        if (response.ok) { await finishFolderSave(response.data); return }
        const unconfirmed = ['IPC_TIMEOUT', 'IPC_UNAVAILABLE', 'WORKSPACE_RECOVERY_REQUIRED'].includes(response.error.code)
        if (!unconfirmed) { folderSave.current = null; setPendingSaveId(null); setSaveUnconfirmed(false) }
        setRequestError({ id: current.request.id, message: unconfirmed
          ? `${response.error.message} 저장 버튼으로 기존 작업의 상태를 확인해 주세요.`
          : response.error.message })
      }
      if (folderSave.current) { setSaveUnconfirmed(true) }
    } catch {
      setSaveUnconfirmed(true)
      setRequestError({ id: activeTab.request.id, message: '저장 응답을 확인하지 못했습니다. 저장 버튼으로 상태를 확인해 주세요. 편집은 유지했습니다.' })
    } finally { saveBusy.current = false; setSaving(false) }
  }

  function saveRequest() {
    if (loaded) { void saveFolderRequest(); return }
    if (!activeTab) { return }
    const error = validateRequest(activeTab.request)
    if (error) { setRequestError({ id: activeTab.request.id, message: error }); return }
    const entry: ApiSaveHistory = {
      id: crypto.randomUUID(), savedAt: new Date().toISOString(),
      presetName: presetsByApi[activeTab.request.id]?.find((preset) => preset.id === activeTab.selectedPresetId)?.name ?? '기본 입력',
      request: copyHistoryRequest(activeTab.request),
    }
    setHistoryByApi((current) => ({ ...current, [activeTab.request.id]: [entry, ...(current[activeTab.request.id] ?? [])] }))
    setRequestError(null)
    updateTab(activeTab.request.id, (tab) => ({ ...tab, saved: tab.request }))
    if (activeTab.selectedPresetId) {
      const selectedId = activeTab.selectedPresetId
      setPresetsByApi((current) => ({ ...current, [activeTab.request.id]: (current[activeTab.request.id] ?? []).map((preset) =>
        preset.id === selectedId ? { ...preset, values: copyPayload(activeTab.request) } : preset) }))
    }
    setRequests((current) => current.map((request) => request.id === activeTab.request.id
      ? (activeTab.selectedPresetId ? applyPayload(activeTab.request, copyPayload(request)) : activeTab.request) : request))
  }

  async function openHistory() {
    if (!activeTab || saveBusy.current || folderSave.current || treeSave.current) { return }
    setHistoryOpen(true)
    setStoredHistory([])
    setHistoryError(null)
    if (!loaded) { return }
    const personal = window.apidocDesktop?.personal
    if (!personal) { setHistoryError('개인 저장 이력에 연결할 수 없습니다.'); return }
    setHistoryBusy(true)
    try {
      const result = await personal.history({ requestId: crypto.randomUUID(),
        payload: { handle: loaded.connection.handle, apiId: activeTab.request.id, beforeId: null, limit: 100 } })
      if (result.ok) { setStoredHistory(result.data.items) }
      else { setHistoryError(result.error.message) }
    } catch { setHistoryError('저장 이력을 불러올 수 없습니다.') }
    finally { setHistoryBusy(false) }
  }

  async function restoreHistoryEntry(id: string) {
    if (!activeTab || historyBusy) { return }
    const apiId = activeTab.request.id
    if (!loaded) {
      const entry = historyByApi[apiId]?.find(item => item.id === id)
      if (entry) { restoreHistory(entry.request) }
      return
    }
    const personal = window.apidocDesktop?.personal
    const base = snapshotRef.current
    const presetId = activeTab.selectedPresetId
    if (!personal || !base || !presetId) { setHistoryError('복원할 API와 입력 세트를 확인해 주세요.'); return }
    setHistoryBusy(true)
    setHistoryError(null)
    try {
      const result = await personal.historyEntry({ requestId: crypto.randomUUID(),
        payload: { handle: loaded.connection.handle, apiId, historyId: id } })
      if (!result.ok) { setHistoryError(result.error.message); return }
      if (snapshotRef.current !== base || latestTabs.current.find(tab => tab.request.id === apiId)?.selectedPresetId !== presetId) {
        setHistoryError('편집 기준이 바뀌었습니다. 저장 이력을 다시 열어 주세요.')
        return
      }
      restoreHistory(decodeHistoryRequest(loaded.connection, base, apiId, presetId, result.data.json))
    } catch { setHistoryError('선택한 저장 이력을 복원할 수 없습니다.') }
    finally { setHistoryBusy(false) }
  }

  function restoreHistory(request: SampleRequest, confirmed = false) {
    const current = latestTabs.current.find(tab => tab.request.id === request.id)
    if (!current) { return }
    if (!confirmed && JSON.stringify(current.request) !== JSON.stringify(current.saved)) {
      setHistoryOpen(false)
      setConfirmation({ title: '저장 이력 되돌리기', description: '현재 폼의 미저장 변경을 버리고 선택한 저장 이력을 적용하시겠습니까?',
        actionLabel: '변경 버리고 되돌리기', onConfirm: () => restoreHistory(request, true) })
      return
    }
    // 저장 원본·다른 세트·실행 결과는 수정하지 않고 현재 폼만 갱신합니다.
    updateTab(request.id, (tab) => ({ ...tab, request: restoreHistoryRequest(tab.request, request) }))
    setRequestError(null)
    setHistoryOpen(false)
  }

  return (
    <main className="workspace-page">
      <header className="workspace-header">
        <div className="workspace-brand"><Braces aria-hidden="true" />API Doc</div>
        <Separator orientation="vertical" className="header-divider" />
        <WorkspacePicker workspace={workspace} workspaces={workspaces} onSelect={onSelect} onCreate={onCreate} onOpen={onOpen} native={native} busy={busy} />
        <Badge className="workspace-storage-badge" variant="secondary">{loaded ? '폴더 연결' : '샘플 · 메모리'}</Badge>
        {loaded && (
          <Button className="workspace-external-review" variant="outline" size="sm" disabled={busy || saving || applyingFiles || treePending || Boolean(pendingSaveId)}
            onClick={() => { void checkFilesRef.current?.() }}>
            파일 상태 확인
          </Button>
        )}
        {loaded && <Button className="workspace-remote-check" variant="outline" size="sm" onClick={() => { setRemoteChangesOpen(true) }}>
          원격 변경 확인
        </Button>}
        {loaded && <Button ref={gitLocalReviewTrigger} className="workspace-git-local-trigger" variant="outline" size="sm"
          onClick={() => { setGitLocalReviewOpen(true) }}>로컬 변경 검토</Button>}
        {visible && handle && <GitAuthDialog key={handle} handle={handle} open={gitAuthOpen} onOpenChange={setGitAuthOpen} />}
        <EnvironmentPicker initialEnvironments={loaded?.environments} handle={loaded?.connection.handle}
          hasSecret={(environmentId, reference) => environmentSecrets.has(`${environmentId}:${reference}`)}
          onEnvironmentChange={setActiveEnvironment}
          onSave={loaded ? saveEnvironments : undefined} busy={busy || saving || applyingFiles || treePending || Boolean(pendingSaveId)} pending={treePending} />
      </header>
      <Separator />
      {visible && (folderError || editorPreferencesError || fileCheckInfo) && (
        <div className="workspace-toasts pointer-events-none fixed top-4 left-1/2 z-40 flex w-[min(32rem,calc(100%-2rem))] -translate-x-1/2 flex-col gap-2">
          {folderError && <WorkspaceToast key={`folder:${folderError}`} message={folderError} severity="error" className="workspace-folder-error" />}
          {editorPreferencesError && <WorkspaceToast key={`preferences:${editorPreferencesError}`} message={editorPreferencesError} severity="warning" className="workspace-preferences-error" />}
          {fileCheckInfo && <WorkspaceToast message={fileCheckInfo.message} severity="info" className="workspace-file-check-notice" />}
        </div>
      )}
      <div className="workspace-body">
        <CollectionSidebar readOnly={saving || treePending || applyingFiles} collections={collections} folders={folders} requests={requests} selectedId={activeId ?? undefined} onSelect={openRequest} onEdit={beginEdit}
          onDuplicateApi={loaded ? request => beginEdit({ kind: 'api', collectionId: request.collectionId, folderId: request.folderId, copySource: request }) : undefined}
          onDelete={(target) => { setTreeError(null); setDeleteTarget(target) }}
          onReorder={loaded ? (kind, id, direction) => {
            setTreeError(null)
            void persistTree(items => {
              if (kind === 'collection') { shiftTreeItem(items, id, direction) }
              else {
                const parent = items.find(item => item.folders.some(folder => folder.id === id))
                if (parent) { shiftTreeItem(parent.folders, id, direction) }
              }
            }).then(setTreeError)
          } : undefined} />
        <Separator orientation="vertical" className="workspace-sidebar-divider" />
        <Tabs className="workspace-main" value={activeId ?? ''} onValueChange={setActiveId}>
          <div className="workspace-tab-bar">
            <WorkspaceTabs tabs={tabs} onClose={closeTab} />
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
                dirty={isDirty(activeTab)}
                running={activeTab.execution.status === 'running'}
                onChange={(request) => { setRequestError(null); updateTab(request.id, (tab) => ({ ...tab, request })) }}
                onSave={saveRequest}
                onDocument={() => setDocumentOpen(true)}
                onHistory={() => { void openHistory() }}
                runBlocked={Boolean(loaded && (saving || applyingFiles || treePending || pendingSaveId || tabs.some(tab => tab.execution.status === 'running')))}
                onRun={() => { void runRequest() }}
                onCancel={cancelRequest}
              />
              {requestError?.id === activeTab.request.id && <p className={`request-validation-error px-6 pb-2 text-sm ${requestError.kind === 'success' ? 'text-muted-foreground' : 'text-error'}`} role={requestError.kind === 'success' ? 'status' : 'alert'}>{requestError.message}</p>}
              <div className="request-response-layout">
                <RequestEditor
                  environment={activeEnvironment}
                  lookupSecret={lookupSecret}
                  documentationEditor={<ApiDocumentationEditor request={activeTab.request}
                    onChange={(request) => { setRequestError(null); updateTab(request.id, (tab) => ({ ...tab, request })) }} />}
                  payloadPicker={<PayloadPicker readOnly={saving || applyingFiles || treePending || Boolean(pendingSaveId)} presets={presetsByApi[activeTab.request.id] ?? []} selectedId={activeTab.selectedPresetId}
                    defaultId={defaultPresets[activeTab.request.id] ?? presetsByApi[activeTab.request.id]?.[0]?.id ?? null} onSelect={selectPreset} onAdd={addPreset} onDelete={deletePreset}
                    onDefault={(id) => setDefaultPresets((current) => ({ ...current, [activeTab.request.id]: id }))}
                    onEdit={(id, name, description) => setPresetsByApi((current) => ({ ...current, [activeTab.request.id]: (current[activeTab.request.id] ?? []).map((preset) => preset.id === id ? { ...preset, name, description } : preset) }))} />}
                  request={activeTab.request}
                  onChange={(request) => { setRequestError(null); updateTab(request.id, (tab) => ({ ...tab, request })) }}
                />
                <ResponseViewer execution={activeTab.execution} requestSnapshot={activeTab.requestSnapshot} live={Boolean(loaded)} workspaceHandle={loaded?.connection.handle} />
              </div>
              {documentOpen && <ApiDocumentationDialog request={activeTab.request}
                onClose={() => setDocumentOpen(false)} /> }
              {historyOpen && <ApiSaveHistoryDialog apiName={activeTab.request.name}
                entries={loaded ? storedHistory.filter(entry => entry.apiId === activeTab.request.id).map(entry => ({
                  ...entry, request: { method: entry.method as SampleRequest['method'], url: entry.url },
                })) : historyByApi[activeTab.request.id] ?? []}
                stored={Boolean(loaded)} busy={historyBusy} error={historyError}
                onRestore={(id) => { void restoreHistoryEntry(id) }} onClose={() => setHistoryOpen(false)} />}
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
      </div>
      {visible && remoteChangesOpen && handle && <RemoteChangesDialog handle={handle} onApply={applyRemoteChanges}
        onClose={() => { setRemoteChangesOpen(false) }} />}
      {visible && gitLocalReviewOpen && handle && <GitLocalReviewDialog handle={handle} trigger={gitLocalReviewTrigger}
        onClose={() => { setGitLocalReviewOpen(false) }} />}
      <AlertDialog open={Boolean(visible && externalChange && externalChange.key !== dismissedExternalKey
        && !busy && !editTarget && !deleteTarget && !confirmation && !documentOpen && !historyOpen && !remoteChangesOpen && !gitLocalReviewOpen && !gitAuthOpen)}
        onOpenChange={(open) => { if (!open && externalChange) { setDismissedExternalKey(externalChange.key) } }}>
        <AlertDialogContent className="workspace-external-change"
          onOpenAutoFocus={() => { externalDialogReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null }}
          onCloseAutoFocus={(event) => {
            const previous = externalDialogReturnFocus.current
            externalDialogReturnFocus.current = null
            if (previous?.isConnected) {
              event.preventDefault()
              previous.focus()
            }
          }}>
          <AlertDialogTitle>{externalChange?.kind === 'unreadable' ? '작업 파일 확인 실패' : '외부 파일 변경 확인'}</AlertDialogTitle>
          <AlertDialogDescription>
            {externalError ?? (externalChange?.kind === 'unreadable'
              ? '작업 폴더의 파일을 확인할 수 없습니다. 파일 변경이 끝난 후 다시 시도해 주세요.'
              : '작업 폴더의 파일이 외부에서 변경됐습니다. 변경 내용을 반영할까요?')}
          </AlertDialogDescription>
          <div className="workspace-external-actions flex justify-end gap-2">
            <AlertDialogCancel asChild><Button className="workspace-external-later" variant="outline">나중에</Button></AlertDialogCancel>
            <Button className="workspace-external-apply" disabled={applyingFiles || saving || treePending || Boolean(pendingSaveId) || tabs.some(tab => tab.execution.status === 'running')}
              onClick={() => { void applyExternalFiles() }}>{applyingFiles ? '확인 중…' : '파일 변경 반영'}</Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={Boolean(confirmation)} onOpenChange={(open) => { if (!open) { setConfirmation(null) } }}>
        <AlertDialogContent className="workspace-confirmation-dialog" onCloseAutoFocus={(event) => {
          const trigger = tabCloseFocus.current
          tabCloseFocus.current = null
          // 취소해서 탭이 남아 있을 때만 이전 닫기 버튼으로 포커스를 돌립니다.
          if (trigger?.isConnected) {
            event.preventDefault()
            trigger.focus()
          }
        }}>
          <AlertDialogTitle>{confirmation?.title}</AlertDialogTitle>
          <AlertDialogDescription>{confirmation?.description}</AlertDialogDescription>
          <div className="confirmation-actions flex justify-end gap-2">
            <AlertDialogCancel asChild><Button variant="outline">취소</Button></AlertDialogCancel>
            <AlertDialogAction asChild><Button variant="destructive" onClick={() => confirmation?.onConfirm()}>{confirmation?.actionLabel}</Button></AlertDialogAction>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {editTarget && <CollectionEditDialog target={editTarget} collections={collections} folders={folders} onClose={() => setEditTarget(null)} onSubmit={submitEntity} />}
      {(treeError || treePending) && <div className="collection-save-status fixed bottom-4 left-4 z-40 max-w-sm rounded-md border bg-popover p-3 text-sm shadow" role="status">
        {treeError && <p>{treeError}</p>}
        {treePending && <Button variant="outline" disabled={saving} onClick={() => {
          void persistTree().then(error => { if (error) { setTreeError(error) } })
        }}>저장 상태 확인</Button>}
      </div>}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={(open) => { if (!open && !saving) { setDeleteTarget(null) } }}>
        <DialogContent className="collection-delete-dialog">
          <DialogTitle>{deleteTarget?.name} 삭제</DialogTitle>
          <DialogDescription>
            {deleteTarget?.kind === 'api' ? '이 API를 삭제하시겠습니까?' : '이 항목과 포함된 폴더·API를 함께 삭제하시겠습니까?'} {loaded ? '삭제하면 작업 폴더에 바로 반영됩니다.' : '현재 메모리의 변경은 되돌릴 수 없습니다.'}
          </DialogDescription>
          <div className="delete-impact grid gap-2 text-sm">
            {deleteTarget?.kind === 'collection' && <p>포함된 폴더 {deleteFolderCount}개</p>}
            <p>삭제할 API {deleteRequests.length}개 · 닫힐 작업 탭 {affectedTabs.length}개</p>
            {dirtyDeleteCount > 0 && <p className="delete-unsaved-warning text-warning">미저장 작업 {dirtyDeleteCount}개의 변경 사항이 사라집니다.</p>}
            {runningDeleteCount > 0 && <p className="delete-running-warning text-warning">{loaded ? 'HTTP 실행이 끝난 뒤 삭제할 수 있습니다.' : `실행 중인 요청 ${runningDeleteCount}개를 중단합니다.`}</p>}
            {treeError && <p className="collection-delete-error text-error" role="alert">{treeError}</p>}
          </div>
          <div className="collection-dialog-actions flex justify-end gap-2">
            <Button variant="outline" autoFocus disabled={saving} onClick={() => setDeleteTarget(null)}>취소</Button>
            <Button variant="destructive" disabled={saving || treePending || Boolean(loaded && runningDeleteCount)} onClick={() => { void deleteEntity() }}>삭제</Button>
          </div>
        </DialogContent>
      </Dialog>
    </main>
  )
}
