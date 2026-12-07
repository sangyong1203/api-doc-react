import { useRef, useState, type ReactNode } from 'react'

export type WorkspaceConfirmation = {
  title: string
  description: ReactNode
  actionLabel: string
  onConfirm: () => void
}

export function useWorkspaceConfirmation() {
  const [confirmation, setConfirmation] = useState<WorkspaceConfirmation | null>(null)
  const returnFocus = useRef<HTMLElement | null>(null)

  /** `trigger`는 탭 닫기를 취소했을 때 포커스를 돌려줄 버튼입니다. */
  function requestConfirmation(next: WorkspaceConfirmation, trigger?: HTMLElement) {
    returnFocus.current = trigger ?? null
    setConfirmation(next)
  }

  function dismissConfirmation() {
    setConfirmation(null)
  }

  function restoreConfirmationFocus(event: Event) {
    const trigger = returnFocus.current
    returnFocus.current = null
    // 탭이 실제로 닫혔다면 버튼도 제거되므로 다이얼로그의 기본 포커스 처리를 따릅니다.
    if (trigger?.isConnected) {
      event.preventDefault()
      trigger.focus()
    }
  }

  return { confirmation, requestConfirmation, dismissConfirmation, restoreConfirmationFocus }
}
