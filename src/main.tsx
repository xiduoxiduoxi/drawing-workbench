import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import { App } from '@/app/App'
import { bootstrapWorkbench } from '@/app/bootstrap'
import { createCfxSync } from '@/compat/cfx'
import { bindReverse } from '@/compat/reverse'
import { ComicProgressStrip } from '@/features/comic/ComicProgressStrip'
import { LibraryEnhancer } from '@/features/libraries/LibraryEnhancer'
import { LoraStackPanel } from '@/features/presets/LoraStackPanel'
import { ReversePanel } from '@/features/reverse/ReversePanel'
import { DrawPresetQuickBar } from '@/features/workbench/DrawPresetQuickBar'
import { MossPromptPanel } from '@/features/workbench/MossPromptPanel'
import '@/styles/tailwind.css'

const container = document.getElementById('wb-react-root')
if (container) {
  const runtime = bootstrapWorkbench()
  const root = createRoot(container)
  const list = document.getElementById('loraList')
  const cfx = list && window.wbSetLoraOwner ? createCfxSync(window) : null
  if (cfx) window.wbSetLoraOwner?.(cfx)
  const raw = document.querySelector<HTMLTextAreaElement>('#revOut')
  const zoomRoot = document.getElementById('revZoomRoot')
  const reverse = raw && zoomRoot ? bindReverse(window, raw) : null
  const bar = document.querySelector('#mainComic .cm-bar')
  const comic = window.__WB_COMIC_SYNC__
  const libraries = window.__WB_LIBRARIES_SYNC__
  const workbench = window.__WB_WORKBENCH_SYNC__
  const presets = document.getElementById('wbDrawPresetHost')
  const moss = document.getElementById('wbMossPromptHost')
  root.render(<>
    <App topbar={document.getElementById('wb-topbar-root')} />
    {workbench && presets && createPortal(<DrawPresetQuickBar sync={workbench} />, presets)}
    {workbench && moss && createPortal(<MossPromptPanel sync={workbench} />, moss)}
    {comic && bar && createPortal(<ComicProgressStrip sync={comic} />, bar)}
    {libraries && <LibraryEnhancer sync={libraries} />}
    {cfx && list && createPortal(<LoraStackPanel sync={cfx} />, list)}
    {reverse && raw && zoomRoot && <ReversePanel sync={reverse} raw={raw} zoomRoot={zoomRoot} />}
  </>)

  import.meta.hot?.dispose(() => {
    root.unmount()
    if (cfx) window.wbSetLoraOwner?.(undefined)
    reverse?.dispose()
    runtime.dispose()
  })
}
