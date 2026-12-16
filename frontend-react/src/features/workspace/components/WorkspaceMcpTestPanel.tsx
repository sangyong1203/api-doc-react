import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { Environment } from '@/features/environments/types'
import type { McpTestAction, McpTestState } from '@/types/desktopData'

const labels = {
  preparing: '요청 구성 중', pending_approval: '실행 승인 대기', running: '실행 중',
  completed: '응답 수신 완료', rejected: '실행 거절', failed: '실행 실패',
}

const failureLabels: Record<string, string> = {
  DESTINATION_DENIED: '요청 주소가 허용한 주소와 다릅니다.',
  MISSING_VALUE: '저장된 요청을 구성할 수 없습니다. 환경 변수, 비밀값 및 입력 세트를 확인하세요.',
  FILE_CONFLICT: '저장된 API 또는 환경이 변경되었습니다. 에이전트에서 새 테스트를 요청하세요.',
  HTTP_TIMEOUT: '응답 시간이 초과되었습니다. 재실행 전에 서버에서 처리 여부를 확인하세요.',
  HTTP_NETWORK_FAILED: '서버 연결에 실패했습니다. 재실행 전에 서버에서 처리 여부를 확인하세요.',
  APPROVAL_EXPIRED: '실행 승인 시간이 만료되었습니다.',
  POLICY_CHANGED: '테스트 허용 범위가 변경되었습니다.',
  PREPARATION_TIMEOUT: '요청 구성 시간이 초과되었습니다.',
  BUSY: '다른 HTTP 요청이 실행 중입니다.',
}

export type McpTestPanelProps = {
  state: McpTestState
  environments: Environment[]
  onCommand: (action: McpTestAction) => Promise<void>
}

export function WorkspaceMcpTestPanel({ state, environments, onCommand }: McpTestPanelProps) {
  const [environmentId, setEnvironmentId] = useState(state.policy?.environmentId ?? '')
  const [origin, setOrigin] = useState(state.policy?.origin ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { policy, job } = state

  async function submit(action: McpTestAction) {
    if (busy) { return }
    setBusy(true)
    setError('')
    try { await onCommand(action) }
    catch (error) { setError(error instanceof Error ? error.message : '테스트 요청을 처리하지 못했습니다.') }
    finally { setBusy(false) }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void submit({ action: 'configure', policy: { environmentId, origin: origin.trim() } })
  }

  return (
    <section className="workspace-mcp-test-panel grid gap-3 border-t pt-3" aria-label="MCP 테스트 요청">
      <h3 className="workspace-mcp-test-heading text-sm font-medium">테스트 요청</h3>
      <form className="workspace-mcp-test-policy grid gap-2" onSubmit={save}>
        <label className="workspace-mcp-test-environment-label grid gap-1 text-sm">
          허용 환경
          <select className="workspace-mcp-test-environment rounded-md border bg-background p-2" required
            value={environmentId} onChange={event => setEnvironmentId(event.target.value)}>
            <option value="">개발 환경 선택</option>
            {environments.map(environment => <option key={environment.id} value={environment.id}>{environment.name}</option>)}
          </select>
        </label>
        <label className="workspace-mcp-test-origin-label grid gap-1 text-sm">
          허용 주소
          <Input className="workspace-mcp-test-origin" required type="url" placeholder="http://127.0.0.1:4319"
            value={origin} onChange={event => setOrigin(event.target.value)} />
        </label>
        <div className="workspace-mcp-test-policy-actions flex gap-2">
          <Button className="workspace-mcp-test-enable" size="sm" disabled={busy || job?.status === 'running'}>테스트 허용</Button>
          {policy && <Button type="button" variant="outline" size="sm" disabled={busy || job?.status === 'running'}
            onClick={() => void submit({ action: 'configure', policy: null })}>허용 해제</Button>}
        </div>
        {policy && <p className="workspace-mcp-test-policy-status break-all text-sm text-muted-foreground">
          허용됨 · {environments.find(item => item.id === policy.environmentId)?.name} · {policy.origin}
        </p>}
      </form>
      {job && (
        <div className="workspace-mcp-test-job grid gap-2 rounded-md border p-3 text-sm">
          <p className="workspace-mcp-test-job-status font-medium" role="status">{labels[job.status]}</p>
          <p className="workspace-mcp-test-job-api break-all">{job.apiName} · {job.method} {job.path ?? ''}</p>
          <p className="workspace-mcp-test-job-environment break-all">{job.environmentName} · {job.presetName} · {job.origin}</p>
          {job.status === 'failed' && job.failureCode && (
            <p className="workspace-mcp-test-job-error break-all text-destructive" role="alert">
              {failureLabels[job.failureCode] ?? job.failureCode}
            </p>
          )}
          {job.status === 'pending_approval' && (
            <div className="workspace-mcp-test-decision flex justify-end gap-2">
              <Button variant="outline" size="sm" disabled={busy}
                onClick={() => void submit({ action: 'decide', approvalId: job.approvalId, approve: false })}>실행 거절</Button>
              <Button className="workspace-mcp-test-approve" size="sm" disabled={busy}
                onClick={() => void submit({ action: 'decide', approvalId: job.approvalId, approve: true })}>한 번 실행</Button>
            </div>
          )}
        </div>
      )}
      {error && <p className="workspace-mcp-test-error text-sm text-destructive" role="alert">{error}</p>}
    </section>
  )
}
