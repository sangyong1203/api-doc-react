import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode } from 'react'

const MIN_SIDEBAR_WIDTH = 180
const MAX_SIDEBAR_WIDTH = 480
const MIN_EDITOR_WIDTH = 480
const DIVIDER_WIDTH = 9
const KEYBOARD_STEP = 16

export function WorkspacePanels({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  const sidebarId = useId()
  const panelsRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null)
  const [availableWidth, setAvailableWidth] = useState<number | null>(null)
  const [preferredWidth, setPreferredWidth] = useState<number | null>(null)

  useEffect(() => {
    const panels = panelsRef.current
    if (!panels) { return }
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      if (width > 0) { setAvailableWidth(Math.floor(width)) }
    })
    observer.observe(panels)
    return () => observer.disconnect()
  }, [])

  const maxWidth = availableWidth === null ? MAX_SIDEBAR_WIDTH
    : Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, availableWidth - MIN_EDITOR_WIDTH - DIVIDER_WIDTH))
  const defaultWidth = availableWidth !== null && availableWidth <= 1000 ? 240 : 280
  const clampWidth = (width: number) => Math.min(maxWidth, Math.max(MIN_SIDEBAR_WIDTH, width))
  const sidebarWidth = clampWidth(preferredWidth ?? defaultWidth)
  const style = availableWidth === null ? undefined : { '--workspace-sidebar-width': `${sidebarWidth}px` } as CSSProperties

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) { return }
    event.preventDefault()
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: sidebarWidth }
  }

  function moveDivider(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) { return }
    setPreferredWidth(clampWidth(active.startWidth + event.clientX - active.startX))
  }

  function finishDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === event.pointerId) { drag.current = null }
  }

  function resizeWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    switch (event.key) {
      case 'ArrowLeft': setPreferredWidth(clampWidth(sidebarWidth - KEYBOARD_STEP)); break
      case 'ArrowRight': setPreferredWidth(clampWidth(sidebarWidth + KEYBOARD_STEP)); break
      case 'Home': setPreferredWidth(MIN_SIDEBAR_WIDTH); break
      case 'End': setPreferredWidth(maxWidth); break
      default: return
    }
    event.preventDefault()
  }

  return (
    <div ref={panelsRef} className="workspace-body" style={style}>
      <div id={sidebarId} className="workspace-sidebar-pane">{sidebar}</div>
      <div className="workspace-sidebar-divider" role="separator" tabIndex={0}
        aria-label="컬렉션 패널 너비" aria-orientation="vertical" aria-controls={sidebarId}
        aria-valuemin={MIN_SIDEBAR_WIDTH} aria-valuemax={maxWidth} aria-valuenow={sidebarWidth}
        aria-valuetext={`${sidebarWidth} 픽셀`}
        onPointerDown={startDrag} onPointerMove={moveDivider}
        onPointerUp={finishDrag} onLostPointerCapture={finishDrag} onKeyDown={resizeWithKeyboard} />
      {children}
    </div>
  )
}
