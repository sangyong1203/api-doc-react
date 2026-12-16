import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { McpPreview } from '@/types/desktopData'

const statusLabel = { new: '신규', changed: '변경', unchanged: '동일', conflict: '충돌' }

export function WorkspaceMcpPreview({ preview, onBack }: { preview: McpPreview; onBack: () => void }) {
  const [selectedId, setSelectedId] = useState(preview.items[0]?.candidateId)
  const selected = preview.items.find(item => item.candidateId === selectedId) ?? preview.items[0]

  return (
    <section className="workspace-mcp-preview grid gap-3" aria-label="등록 미리보기 목록">
      <div className="workspace-mcp-preview-heading flex items-center justify-between gap-3">
        <span className="workspace-mcp-preview-collection break-all text-sm">{preview.collectionName}</span>
        <Button variant="outline" size="sm" onClick={onBack}>연결 설정</Button>
      </div>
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
          {selected.changes.length ? (
            <div className="workspace-mcp-preview-changes overflow-x-auto rounded-md border">
              <table className="workspace-mcp-preview-table w-full table-fixed text-left text-sm">
                <thead><tr className="bg-muted"><th className="p-2">항목</th><th className="p-2">저장된 명세</th><th className="p-2">분석 결과</th></tr></thead>
                <tbody>
                  {selected.changes.map(change => (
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
