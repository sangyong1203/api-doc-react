import { useEffect, useEffectEvent, useState } from 'react'
import { createMultipartParts } from '@/features/api-editor/requestSchema'
import { prepareRequest, type SecretLookup } from '@/features/api-editor/requestVariables'
import { applyPayload } from '@/features/payload-presets/types'
import { decodeFolderWorkspace } from '@/features/workspace/storageModel'
import type { RequestField } from '@/features/workspace/types'
import type { McpPreparedRequest, McpTestAction, McpTestJob, McpTestState, SharedApi, SharedCell, WorkspaceConnection, WorkspaceSnapshot } from '@/types/desktopData'

const emptyState: McpTestState = { policy: null, job: null }

async function prepareSavedTest(connection: WorkspaceConnection, snapshot: WorkspaceSnapshot, job: McpTestJob, lookup: SecretLookup): Promise<McpPreparedRequest | null> {
  if (snapshot.revision !== job.revision) { return null }
  const workspace = decodeFolderWorkspace(connection, snapshot)
  const saved = workspace.requests.find(request => request.id === job.apiId)
  const environment = workspace.environments.find(item => item.id === job.environmentId)
  const preset = workspace.presetsByApi[job.apiId]?.find(item => item.id === job.presetId)
  const document = snapshot.apis.find(item => item.id === job.apiId)
  if (!saved || !environment || !preset || !document) { return null }
  const stored = (JSON.parse(document.json) as SharedApi).presets.find(item => item.id === job.presetId)
  if (!stored) { return null }

  const request = applyPayload(saved, preset.values)
  let missingSecret = false
  function secret(reference: string): string {
    const value = lookup(reference)
    if (!value) { missingSecret = true }
    return value ?? ''
  }
  function hydrate(rows: RequestField[], cells: Record<string, SharedCell>) {
    for (const row of rows) {
      const cell = cells[row.id]
      if (row.enabled && cell?.secretRef) { row.value = secret(cell.secretRef) }
    }
  }
  hydrate(request.pathParams, stored.values.path)
  hydrate(request.queryParams, stored.values.query)
  hydrate(request.headers, stored.values.headers)
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    if (request.bodyFormat === 'urlencoded') { hydrate(request.urlencodedFields ?? [], stored.values.urlencoded ?? {}) }
    if (request.bodyFormat === 'multipart') { hydrate(request.multipartFields ?? [], stored.values.multipart) }
    if (request.bodyFormat === 'json' && request.bodyValues) {
      const fields = new Map(request.schema?.body.map(field => [field.id, field]))
      for (const [id, value] of Object.entries(stored.values.body.fields)) {
        if (typeof value === 'string') { continue }
        let current: string | null = id
        while (current && request.bodyEnabled?.[current] !== false) { current = fields.get(current)?.parentId ?? null }
        if (!current) { request.bodyValues[id] = secret(value.secretRef) }
      }
    }
  }
  if (missingSecret) { return null }
  const prepared = prepareRequest(request, environment.variables, lookup)
  if (!prepared.request) { return null }
  const format = prepared.request.bodyFormat ?? 'none'
  return {
    url: prepared.url,
    headers: prepared.request.headers.filter(field => field.enabled && field.name.trim()).map(({ name, value }) => ({ name, value })),
    body: format === 'multipart' ? { format, parts: await createMultipartParts(prepared.request) } : { format, text: prepared.body },
  }
}

export function useMcpTestSession(connection: WorkspaceConnection | undefined, visible: boolean,
  lookupSecret: (environmentId: string, reference: string) => string | undefined) {
  const [state, setState] = useState<McpTestState>(emptyState)
  const handle = connection?.handle
  // 비밀값은 테스트가 지정한 환경의 세션에서만 읽습니다.
  const prepare = useEffectEvent(async (snapshot: WorkspaceSnapshot, job: McpTestJob) => {
    if (!connection) { return null }
    return prepareSavedTest(connection, snapshot, job, reference => lookupSecret(job.environmentId, reference))
  })

  useEffect(() => {
    const workspace = window.apidocDesktop?.workspace
    if (!workspace || !visible || !handle) { return }
    let timer: ReturnType<typeof setTimeout>
    let stopped = false
    async function poll() {
      if (!workspace || !handle || stopped) { return }
      try {
        const result = await workspace.mcpTest({ requestId: crypto.randomUUID(), payload: { handle, action: 'status' } })
        if (stopped || !result.ok) { return }
        setState(result.data)
        const { job } = result.data
        if (job?.status !== 'preparing') { return }
        let request: McpPreparedRequest | null = null
        let revisionChanged = false
        try {
          const snapshot = await workspace.snapshot({ requestId: crypto.randomUUID(), payload: { handle } })
          if (!stopped && snapshot.ok) {
            revisionChanged = snapshot.data.revision !== job.revision
            if (!revisionChanged) { request = await prepare(snapshot.data, job) }
          }
        } catch { request = null }
        if (stopped) { return }
        const response = await workspace.mcpTest({ requestId: crypto.randomUUID(),
          payload: { handle, action: 'prepared', approvalId: job.approvalId, request, ...(revisionChanged ? { revisionChanged: true } : {}) },
        })
        if (!stopped && response.ok) { setState(response.data) }
      } finally {
        if (!stopped) { timer = setTimeout(() => void poll(), 1000) }
      }
    }
    void poll()
    return () => { stopped = true; clearTimeout(timer) }
  }, [handle, visible])

  async function command(action: McpTestAction) {
    const workspace = window.apidocDesktop?.workspace
    if (!workspace || !handle) { throw new Error('작업 공간을 먼저 열어 주세요.') }
    const result = await workspace.mcpTest({ requestId: crypto.randomUUID(), payload: { handle, ...action } })
    if (!result.ok) { throw new Error(result.error.message) }
    setState(result.data)
  }

  return { state, command }
}
