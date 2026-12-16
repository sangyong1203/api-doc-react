import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { McpPreview } from '@/types/desktopData'

const statusLabel = { new: '신규', changed: '변경', unchanged: '동일', conflict: '충돌' }

const approvalLabel = {
  pending_approval: '등록 승인 대기', applying: '등록 중', applied: '등록 완료', rejected: '등록 거절', failed: '등록 실패',
}

type PreviewProps = { preview: McpPreview; busy: boolean; onBack: () => void; onDecision: (approve: boolean) => Promise<void> }

export function WorkspaceMcpPreview({ preview, busy, onBack, onDecision }: PreviewProps) {
  const [selectedId, setSelectedId] = useState(preview.items[0]?.candidateId)
  const { approval } = preview
  const selected = preview.items.find(item => item.candidateId === selectedId) ?? preview.items[0]
  const selection = approval?.selections.find(item => item.candidateId === selected?.candidateId)
  const changes = selection?.changes ?? selected?.changes ?? []

  return (
    <section className="workspace-mcp-preview grid gap-3" aria-label="등록 미리보기 목록">
      <div className="workspace-mcp-preview-heading flex items-center justify-between gap-3">
        <span className="workspace-mcp-preview-collection break-all text-sm">{preview.collectionName}</span>
        <Button variant="outline" size="sm" disabled={busy} onClick={onBack}>연결 설정</Button>
      </div>
      {approval && (
        <section className="workspace-mcp-import-approval grid gap-2 rounded-md border p-3 text-sm" aria-label="에이전트 등록 요청">
          <p className="workspace-mcp-import-status font-medium" role="status">{approvalLabel[approval.status]}</p>
          <ul className="workspace-mcp-import-selections grid max-h-32 gap-1 overflow-y-auto break-all">
            {approval.selections.map(selection => {
              const item = preview.items.find(candidate => candidate.candidateId === selection.candidateId)
              if (!item) { return null }
              return (
                <li key={selection.candidateId}>
                  {selection.action === 'add' ? '추가' : '업데이트'} · {item.method} {item.path}
                  {selection.action === 'update' && <p className="workspace-mcp-import-target text-muted-foreground">
                    기존 대상 · {selection.previousMethod} {selection.previousPath} · {selection.previousName}
                  </p>}
                </li>
              )
            })}
          </ul>
          {approval.issues.length > 0 && <ul className="workspace-mcp-import-issues grid gap-1 text-destructive">
            {approval.issues.map(issue => <li key={issue.candidateId}>
              {preview.items.find(item => item.candidateId === issue.candidateId)?.path} · {issue.message}
            </li>)}
          </ul>}
          {approval.error && <p className="workspace-mcp-import-error text-destructive" role="alert">{approval.error}</p>}
          {approval.status === 'pending_approval' && (
            <div className="workspace-mcp-import-actions flex justify-end gap-2">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void onDecision(false)}>요청 거절</Button>
              <Button className="workspace-mcp-import-approve" size="sm" disabled={busy || approval.issues.length > 0}
                onClick={() => void onDecision(true)}>선택 항목 등록</Button>
            </div>
          )}
        </section>
      )}
      <ul className="workspace-mcp-preview-list grid max-h-40 gap-1 overflow-y-auto rounded-md border p-1">
        {preview.items.map(item => (
          <li key={item.candidateId}>
            <Button className="workspace-mcp-preview-item h-auto w-full justify-start whitespace-normal break-all text-left" size="sm"
              variant={selected?.candidateId === item.candidateId ? 'secondary' : 'ghost'}
              aria-pressed={selected?.candidateId === item.candidateId}
              onClick={() => setSelectedId(item.candidateId)}>
              <span className="workspace-mcp-preview-item-status shrink-0">{statusLabel[item.status]}</span>
              <span className="workspace-mcp-preview-item-route">{item.method} {item.path}</span>
            </Button>
          </li>
        ))}
      </ul>
      {selected && (
        <section className="workspace-mcp-preview-detail grid gap-3" aria-label="선택한 API의 명세 비교">
          {selection && <p className="workspace-mcp-preview-detail-mode text-sm font-medium">등록할 변경</p>}
          <div className="workspace-mcp-preview-source break-all text-sm">
            <p className="workspace-mcp-preview-name font-medium">{selected.name}</p>
            <p className="workspace-mcp-preview-source-location text-muted-foreground">{selected.source.file}:{selected.source.line}</p>
          </div>
          {selected.matches.length > 0 && (
            <div className="workspace-mcp-preview-matches break-all text-sm">
              <p className="workspace-mcp-preview-matches-heading font-medium">기존 API 후보</p>
              <ul>
                {selected.matches.map(match => <li key={match.apiId}>{match.method} {match.path ?? match.name}</li>)}
              </ul>
            </div>
          )}
          {selected.reviewNotes.length > 0 && (
            <ul className="workspace-mcp-preview-notes list-disc space-y-1 break-all pl-5 text-sm">
              {selected.reviewNotes.map(note => <li key={note}>{note}</li>)}
            </ul>
          )}
          {changes.length ? (
            <div className="workspace-mcp-preview-changes overflow-x-auto rounded-md border">
              <table className="workspace-mcp-preview-table w-full table-fixed text-left text-sm">
                <thead><tr className="bg-muted"><th className="p-2">항목</th><th className="p-2">저장된 명세</th><th className="p-2">분석 결과</th></tr></thead>
                <tbody>
                  {changes.map(change => (
                    <tr key={change.field} className="border-t align-top">
                      <th scope="row" className="break-all p-2 font-medium">{change.field}</th>
                      <td className="break-all p-2">{change.previous ?? '—'}</td>
                      <td className="break-all p-2">{change.proposed ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="workspace-mcp-preview-no-changes text-sm text-muted-foreground">비교한 항목의 값이 같습니다.</p>}
        </section>
      )}
    </section>
  )
}
