import { useLayoutEffect } from 'react'
import { useStore } from 'zustand'
import type { WorkbenchSync } from '@/compat/workbench'
import { MossJsonView } from '@/components/shared/MossJsonView'

export function MossPromptPanel({ sync }: { sync: WorkbenchSync }) {
  const caption = useStore(sync, state => state.caption)
  useLayoutEffect(() => {
    const host = document.getElementById('wbMossPromptHost')!
    const preview = document.getElementById('mossView')!
    preview.hidden = true
    host.hidden = false
    return () => {
      host.hidden = true
      preview.hidden = false
    }
  }, [])
  return <MossJsonView value={caption} defaultMode="cards" editable onChange={sync.edit}
    collapsible editableMetadata modeHost={document.querySelector('#secMoss .sec-head')}
    rawPlaceholder="还没有正文" />
}
