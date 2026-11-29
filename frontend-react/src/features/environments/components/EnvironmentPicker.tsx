import { useEffect, useState } from 'react'
import { Check, ChevronDown, Settings2 } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { EnvironmentSettingsDialog } from './EnvironmentSettingsDialog'
import type { Environment, EnvironmentSecretEdit } from '../types'
import { useAppCloseProtection } from '@/hooks/useAppCloseProtection'

const INITIAL_ENVIRONMENTS: Environment[] = [
  { id: 'local', name: 'Local', variables: [{ id: 'local-base-url', enabled: true, name: 'baseUrl', value: 'http://localhost:8080' }] },
  { id: 'dev', name: 'Development', variables: [] },
]

type Props = { initialEnvironments?: Environment[]; handle?: string; onSave?: (environments: Environment[], edits: EnvironmentSecretEdit[]) => Promise<string | null>; busy?: boolean; pending?: boolean; onEnvironmentChange?: (environment: Environment | undefined) => void; hasSecret?: (environmentId: string, reference: string) => boolean }

export function EnvironmentPicker({ initialEnvironments = INITIAL_ENVIRONMENTS, handle, onSave, busy, pending, onEnvironmentChange, hasSecret }: Props) {
  const [editableEnvironments, setEnvironments] = useState(initialEnvironments)
  const [selectedId, setSelectedId] = useState<string | null>(initialEnvironments[0]?.id ?? null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [selectionReady, setSelectionReady] = useState(false)
  const [selectionError, setSelectionError] = useState<string | null>(null)
  const environments = handle ? initialEnvironments : editableEnvironments
  const selected = environments.find((environment) => environment.id === selectedId) ?? environments[0]
  useAppCloseProtection(false, selecting)
  useEffect(() => {
    if (!handle || selectionReady) { onEnvironmentChange?.(selected) }
  }, [handle, onEnvironmentChange, selected, selectionReady])

  useEffect(() => {
    const personal = window.apidocDesktop?.personal
    if (!handle || !personal) { return }
    let active = true
    void personal.environmentSelection({ requestId: crypto.randomUUID(), payload: { handle } }).then(result => {
      if (!active) { return }
      if (result.ok) { setSelectedId(result.data.selectedId ?? null) }
      else { setSelectionError(result.error.message) }
      setSelectionReady(true)
    })
    return () => { active = false }
  }, [handle])

  async function selectEnvironment(id: string | null) {
    if (!handle) { setSelectedId(id); return }
    if (selecting) { return }
    setSelecting(true)
    setSelectionError(null)
    try {
      const result = await window.apidocDesktop?.personal.environmentSelection({ requestId: crypto.randomUUID(), payload: { handle, selectedId: id } })
      if (result?.ok && result.data.selectedId === id) { setSelectedId(id) }
      else { setSelectionError(result && !result.ok ? result.error.message : '환경 선택을 저장하지 못했습니다.') }
    } finally { setSelecting(false) }
  }

  return (
    <div className="environment-picker">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button className="environment-trigger max-w-56 text-xs" variant="outline" size="sm" aria-label="환경 선택" disabled={busy || selecting || Boolean(handle && !selectionReady)}>
            <span className="environment-selected-name truncate">{selected?.name ?? '환경 없음'}</span>
            <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="environment-menu z-50 min-w-44 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md" align="end" sideOffset={4}>
            <DropdownMenu.RadioGroup value={selected?.id ?? ''} onValueChange={id => { void selectEnvironment(id) }} className="environment-options max-h-64 overflow-y-auto">
              {environments.map((environment) => (
                <DropdownMenu.RadioItem className="environment-option relative flex cursor-pointer items-center rounded-md py-1.5 pr-3 pl-7 text-sm outline-none focus:bg-accent focus:text-accent-foreground" key={environment.id} value={environment.id}>
                  <DropdownMenu.ItemIndicator className="environment-option-check absolute left-2"><Check className="size-3.5" aria-hidden="true" /></DropdownMenu.ItemIndicator>
                  <span className="max-w-64 truncate">{environment.name}</span>
                </DropdownMenu.RadioItem>
              ))}
              {environments.length === 0 && <p className="environment-menu-empty px-2 py-2 text-xs text-muted-foreground">등록된 환경이 없습니다.</p>}
            </DropdownMenu.RadioGroup>
            <DropdownMenu.Separator className="environment-menu-divider my-1 h-px bg-border" />
            <DropdownMenu.Item className="environment-settings-action flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none focus:bg-accent focus:text-accent-foreground" onSelect={() => setSettingsOpen(true)}>
              <Settings2 className="size-4" aria-hidden="true" />환경 설정
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {selectionError && <span className="environment-selection-error text-xs text-error" role="alert">{selectionError}</span>}
      {settingsOpen && (
        <EnvironmentSettingsDialog environments={environments} selectedId={selected?.id ?? null} shared={Boolean(handle)} pending={pending} hasSecret={hasSecret} onClose={() => setSettingsOpen(false)} onSave={async (next, edits) => {
          const error = onSave ? await onSave(next, edits) : null
          if (error) { return error }
          if (!handle) { setEnvironments(next) }
          setSettingsOpen(false)
          if (selectedId && !next.some(environment => environment.id === selectedId)) { void selectEnvironment(next[0]?.id ?? null) }
          return null
        }} />
      )}
    </div>
  )
}
