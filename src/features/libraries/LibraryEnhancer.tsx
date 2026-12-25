import { createPortal } from 'react-dom'
import { useStore } from 'zustand'
import { libraries, type Library, type LibrarySync } from '@/compat/libraries'

const views = Object.keys(libraries) as Library[]
const drawers = { lib: 'drawerLib', tpl: 'drawerTpl', char: 'drawerChar' }

export function LibraryEnhancer({ sync }: { sync: LibrarySync }) {
  const picking = useStore(sync.picking)
  if (picking) return null
  return views.map(current => {
    const header = sync.doc.querySelector(`#${drawers[current]} .drawer-head`)
    return header && createPortal(
      <div className="library-switch" role="group" aria-label="素材库">
        {views.map(view => <button key={view} type="button" aria-pressed={current === view}
          onClick={() => { if (current !== view) sync.open(view) }}>{libraries[view]}</button>)}
      </div>, header, current,
    )
  })
}
