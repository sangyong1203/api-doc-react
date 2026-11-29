import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useAppCloseProtection } from '@/hooks/useAppCloseProtection'

type Props = {
  initial: { mode: 'add' | 'edit' | 'copy'; name: string; description: string }
  onClose: () => void
  onSubmit: (name: string, description: string) => string | null
}

export function PayloadDetailsDialog({ initial, onClose, onSubmit }: Props) {
  const [name, setName] = useState(initial.name)
  const [description, setDescription] = useState(initial.description)
  const [error, setError] = useState<string | null>(null)
  useAppCloseProtection(name !== initial.name || description !== initial.description)
  const action = { add: '추가', edit: '편집', copy: '복제' }[initial.mode]

  return (
    <Dialog open onOpenChange={open => { if (!open) { onClose() } }}>
      <DialogContent className="payload-details-dialog">
        <DialogTitle>입력 세트 {action}</DialogTitle>
        <DialogDescription>입력 세트의 이름과 설명을 지정합니다.</DialogDescription>
        <form className="payload-details-form flex flex-col gap-4" onSubmit={event => {
          event.preventDefault()
          const message = name.trim() ? onSubmit(name.trim(), description.trim()) : '이름을 입력하세요.'
          if (message) { setError(message); return }
          onClose()
        }}>
          <label className="payload-name-field grid gap-2 text-sm">이름
            <Input value={name} onChange={event => { setName(event.target.value); setError(null) }} />
          </label>
          <label className="payload-description-field grid gap-2 text-sm">설명
            <Input value={description} onChange={event => setDescription(event.target.value)} />
          </label>
          {error && <p className="payload-details-error text-sm text-error" role="alert">{error}</p>}
          <div className="payload-details-actions flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>취소</Button>
            <Button type="submit">{initial.mode === 'edit' ? '적용' : action}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
