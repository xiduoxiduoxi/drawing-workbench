import { createStore } from 'zustand/vanilla'

export const libraries = { lib: '词库', tpl: '模板', char: '角色' } as const
export type Library = keyof typeof libraries
export type LibrarySync = ReturnType<typeof bindLibraries>

declare global {
  interface Window {
    charPickerActive?(): boolean
    __WB_LIBRARIES_SYNC__?: LibrarySync
  }
}

export function bindLibraries(host: Window) {
  const doc = host.document
  const view = doc.defaultView!
  const drawer = doc.getElementById('drawerChar')
  const grid = doc.getElementById('charGrid')
  const picker = doc.getElementById('lyCharacters')
  const borrowed = () => !!drawer?.closest('#lyCharacters') || !!host.charPickerActive?.()
  const picking = createStore(borrowed)
  let button: HTMLButtonElement | null = null
  const loader = grid && view.IntersectionObserver && new view.IntersectionObserver(entries => {
    if (!button || !drawer?.classList.contains('on') || !grid.contains(button)) return
    if (entries.some(entry => entry.isIntersecting && entry.target === button)) button.click()
  }, { root: grid, rootMargin: '0px 0px 300px' })

  function refresh() {
    picking.setState(borrowed())
    if (!loader || !grid) return
    const next = drawer?.classList.contains('on')
      ? grid.querySelector<HTMLButtonElement>('button[data-more="1"]') : null
    if (next === button) return
    loader.disconnect()
    button = next
    if (button) loader.observe(button)
  }
  const observer = new view.MutationObserver(refresh)
  if (grid) observer.observe(grid, { childList: true })
  if (drawer) observer.observe(drawer, { attributeFilter: ['class'] })
  if (picker) observer.observe(picker, { childList: true })
  refresh()

  const sync = {
    doc, picking,
    open(view: Library) {
      if (!borrowed()) host.openDrawerByView(view)
    },
    dispose() {
      button = null
      observer.disconnect()
      loader?.disconnect()
      if (host.__WB_LIBRARIES_SYNC__ === sync) delete host.__WB_LIBRARIES_SYNC__
    },
  }
  host.__WB_LIBRARIES_SYNC__ = sync
  return sync
}
