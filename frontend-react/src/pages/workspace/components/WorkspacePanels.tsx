import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode, RefObject } from 'react'

const KEYBOARD_STEP = 16

const panelLayouts = {
  sidebar: { root: 'workspace-body', pane: 'workspace-sidebar-pane', divider: 'workspace-sidebar-divider',
    dividerWidth: 9, label: '컬렉션 패널 너비', minPrimary: 180, maxPrimary: 480, minSecondary: 480 },
  request: { root: 'request-response-layout', pane: 'request-editor-pane', divider: 'request-response-divider',
    dividerWidth: 14, label: 'API 편집 영역 너비', minPrimary: 420, maxPrimary: Infinity, minSecondary: 260 },
}

type WorkspacePanelsProps = {
  primary: ReactNode
  children: ReactNode
  layout?: keyof typeof panelLayouts
  preferredWidthRef?: RefObject<number | null>
}

export function WorkspacePanels({ primary, children, layout = 'sidebar', preferredWidthRef }: WorkspacePanelsProps) {
  const primaryId = useId()
  const panelsRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null)
  const [availableWidth, setAvailableWidth] = useState<number | null>(null)
  const [preferredWidth, setPreferredWidth] = useState(() => preferredWidthRef?.current ?? null)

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

  const { root, pane, divider, dividerWidth, label, minPrimary, maxPrimary, minSecondary } = panelLayouts[layout]
  const contentWidth = availableWidth === null ? null : availableWidth - dividerWidth
  const maxWidth = contentWidth === null ? Math.max(minPrimary, Math.min(maxPrimary, 650))
    : Math.max(minPrimary, Math.min(maxPrimary, contentWidth - minSecondary))
  const defaultWidth = layout === 'sidebar' ? (availableWidth !== null && availableWidth <= 1000 ? 240 : 280)
    : Math.floor((contentWidth ?? 920) * 0.7)
  const clampWidth = (width: number) => Math.min(maxWidth, Math.max(minPrimary, width))
  const primaryWidth = clampWidth(preferredWidth ?? defaultWidth)
  const stacked = layout === 'request' && contentWidth !== null && contentWidth < minPrimary + minSecondary
  const style = {
    '--workspace-divider-width': `${dividerWidth}px`,
    '--workspace-primary-width': availableWidth === null ? undefined : `${primaryWidth}px`,
  } as CSSProperties

  function changeWidth(width: number) {
    const nextWidth = clampWidth(width)
    setPreferredWidth(nextWidth)
    if (preferredWidthRef) { preferredWidthRef.current = nextWidth }
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) { return }
    event.preventDefault()
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: primaryWidth }
  }

  function moveDivider(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) { return }
    changeWidth(active.startWidth + event.clientX - active.startX)
  }

  function finishDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === event.pointerId) { drag.current = null }
  }

  function resizeWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    switch (event.key) {
      case 'ArrowLeft': changeWidth(primaryWidth - KEYBOARD_STEP); break
      case 'ArrowRight': changeWidth(primaryWidth + KEYBOARD_STEP); break
      case 'Home': changeWidth(minPrimary); break
      case 'End': changeWidth(maxWidth); break
      default: return
    }
    event.preventDefault()
  }

  return (
    <div ref={panelsRef} className={root} style={style} data-stacked={stacked || undefined}>
      <div id={primaryId} className={pane}>{primary}</div>
      <div className={`workspace-panel-divider ${divider}`} role="separator" tabIndex={0}
        aria-label={label} aria-orientation="vertical" aria-controls={primaryId}
        aria-valuemin={minPrimary} aria-valuemax={maxWidth} aria-valuenow={primaryWidth}
        aria-valuetext={`${primaryWidth} 픽셀`}
        onPointerDown={startDrag} onPointerMove={moveDivider}
        onPointerUp={finishDrag} onLostPointerCapture={finishDrag} onKeyDown={resizeWithKeyboard} />
      {children}
    </div>
  )
}
