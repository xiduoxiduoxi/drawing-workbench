import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { ZoomIn } from 'lucide-react'
import type { ReverseSync } from '@/compat/reverse'
import { MossJsonView } from '@/components/shared/MossJsonView'

function ReferenceZoom({ src }: { src: string }) {
  const [open, setOpen] = useState(false)
  const preview = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    const dialog = preview.current
    if (!dialog || !open) return
    const view = dialog.ownerDocument.defaultView!
    function keydown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
    view.addEventListener('keydown', keydown, true)
    if (dialog.showModal) dialog.showModal()
    else dialog.open = true
    return () => {
      view.removeEventListener('keydown', keydown, true)
      dialog.close?.()
      trigger.current?.focus({ preventScroll: true })
    }
  }, [open])

  return <>
    <button type="button" className="btn mini rev-zoom" aria-label="放大参考图"
      ref={trigger} onClick={() => setOpen(true)}><ZoomIn size={16} /></button>
    {open && <dialog ref={preview} className="rev-preview" aria-label="参考图预览"
      onClick={() => setOpen(false)} onCancel={() => setOpen(false)}>
      <img src={src} alt="参考图" />
    </dialog>}
  </>
}

interface ReverseProps {
  sync: ReverseSync
  raw: HTMLTextAreaElement
  zoomRoot: HTMLElement
}

export function ReverseResultView({ sync, raw, zoomRoot }: ReverseProps) {
  const { value, image } = useSyncExternalStore(sync.subscribe, sync.getSnapshot)
  return <>
    <MossJsonView value={value} onChange={sync.edit} editable
      rawPlaceholder={raw.placeholder} rawRows={raw.rows} />
    {image && createPortal(<ReferenceZoom key={image} src={image} />, zoomRoot)}
  </>
}

export function ReversePanel(props: ReverseProps) {
  return createPortal(<ReverseResultView {...props} />, props.raw.parentElement!)
}
