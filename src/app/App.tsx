import { createPortal } from 'react-dom'
import { Topbar } from '@/components/shell/Topbar'
import { TooltipProvider } from '@/components/ui/Tooltip'
import { CompareOverlay } from '@/features/history/CompareOverlay'
import { CommandPalette } from '@/features/workbench/CommandPalette'

export function App({ topbar }: { topbar: HTMLElement | null }) {
  const compare = window.__WB_COMPARE_SYNC__
  const ui = window.__WB_MODERN__?.stores.ui
  return <TooltipProvider>
    {topbar && createPortal(<Topbar />, topbar)}
    {compare && createPortal(<CompareOverlay sync={compare} />, document.body)}
    {ui && <CommandPalette ui={ui} />}
  </TooltipProvider>
}
