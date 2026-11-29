import { useState } from 'react'
import { ChevronDown, Pencil, Plus, Trash2, Copy, Star } from 'lucide-react'
import { Popover } from 'radix-ui'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { PayloadDetailsDialog } from './PayloadDetailsDialog'
import type { PayloadPreset } from '../types'

type Props = {
  readOnly?: boolean
  presets: PayloadPreset[]
  selectedId: string | null
  defaultId: string | null
  onSelect: (id: string | null) => void
  onDefault: (id: string | null) => void
  onAdd: (name: string, description: string, source?: PayloadPreset) => string | null
  onEdit: (id: string, name: string, description: string) => void
  onDelete: (id: string) => void
}

export function PayloadPicker({ presets, selectedId, defaultId, onSelect, onDefault, onAdd, onEdit, onDelete, readOnly = false }: Props) {
  const [open, setOpen] = useState(false)
  const [details, setDetails] = useState<{ mode: 'add' | 'edit' | 'copy'; name: string; description: string; source?: PayloadPreset } | null>(null)
  const options = presets
  function showDetails(mode: 'add' | 'edit' | 'copy', source?: PayloadPreset) {
    const base = mode === 'copy' ? `${source?.name} 복사본` : '입력 세트'
    let index = mode === 'copy' ? 1 : 2
    let name = mode === 'edit' ? source!.name : mode === 'copy' ? base : `${base} 1`
    while (mode !== 'edit' && presets.some(item => item.name.trim().toLowerCase() === name.toLowerCase())) {
      name = `${base} ${index++}`
    }
    setOpen(false)
    setDetails({ mode, name, description: source?.description ?? '', source })
  }

  return (
    <>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild><Button className="payload-picker max-w-44 text-xs" variant="outline" size="sm" aria-label="입력 세트 선택"><span className="truncate">{options.find((item) => item.id === selectedId)?.name ?? '입력 세트 선택'}</span><ChevronDown aria-hidden="true" /></Button></Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="payload-menu z-50 w-72 max-w-[calc(100vw-24px)] overflow-hidden rounded-lg border bg-popover p-2 text-popover-foreground shadow-md" align="end" sideOffset={4} aria-label="입력 세트">
          <div className="payload-menu-heading mb-1 border-b px-1 pb-2 pt-1 text-xs font-medium">입력 세트 목록</div>
          <div className="payload-options max-h-64 overflow-x-hidden overflow-y-auto">
            {options.map((item) => <div className={`payload-option flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 ${selectedId === item.id ? 'bg-primary/15 text-foreground' : 'hover:bg-accent/50'}`} key={item.id ?? 'base'}>
              <Button className="payload-select h-auto min-w-0 flex-1 justify-start px-1 py-1 text-xs" variant="ghost" size="sm" aria-pressed={selectedId === item.id} onClick={() => { onSelect(item.id); setOpen(false) }}>
                <span className="min-w-0 text-left"><span className="block truncate">{item.name}</span>{item.description && <span className="block truncate text-muted-foreground" title={item.description}>{item.description}</span>}</span>
                {defaultId === item.id && <Badge className="payload-default-badge shrink-0 px-1 py-0 text-[10px]" variant="secondary">기본</Badge>}
              </Button>
              {!readOnly && <>
                <Button size="icon-xs" variant="ghost" aria-label={`${item.name} 편집`} onClick={() => showDetails('edit', item)}><Pencil /></Button>
                <Button size="icon-xs" variant="ghost" aria-label={`${item.name} 복제`} onClick={() => showDetails('copy', item)}><Copy /></Button>
                <Button size="icon-xs" variant="ghost" aria-label={`${item.name} 삭제`} disabled={presets.length === 1} onClick={() => { setOpen(false); onDelete(item.id) }}><Trash2 /></Button>
              </>}
              {!readOnly && <Button className="payload-default shrink-0" size="icon-xs" variant="ghost" aria-label={`${item.name} 기본 세트 지정`} aria-pressed={defaultId === item.id} title="API를 열 때 기본으로 적용" onClick={() => onDefault(item.id)}><Star className={defaultId === item.id ? 'fill-primary text-primary' : 'text-muted-foreground'} /></Button>}
            </div>)}
          </div>
          {!readOnly && <div className="payload-menu-footer mt-1 border-t pt-1"><Button className="w-full justify-start" variant="ghost" size="sm" onClick={() => showDetails('add')}><Plus />입력 세트 추가</Button></div>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    {details && <PayloadDetailsDialog initial={details} onClose={() => setDetails(null)} onSubmit={(name, description) => {
      const editedId = details.mode === 'edit' ? details.source?.id : undefined
      if (presets.some(item => item.id !== editedId && item.name.trim().toLowerCase() === name.toLowerCase())) { return '같은 이름의 입력 세트가 있습니다.' }
      if (editedId) { onEdit(editedId, name, description); return null }
      return onAdd(name, description, details.mode === 'copy' ? details.source : undefined)
    }} />}
    </>
  )
}
