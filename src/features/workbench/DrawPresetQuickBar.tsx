import { Settings2 } from 'lucide-react'
import { useStore } from 'zustand'
import type { WorkbenchSync } from '@/compat/workbench'

export function DrawPresetQuickBar({ sync }: { sync: WorkbenchSync }) {
  const { names, current, brief } = useStore(sync, state => state.presets)
  return <div className="draw-preset-bar">
    <label htmlFor="cfxPresetQuick">生图预设</label>
    <select id="cfxPresetQuick" aria-label="生图预设" title={brief} value={current}
      onChange={event => sync.apply(event.target.value)}>
      {names.map(name => <option key={name} value={name}>{name}</option>)}
    </select>
    <button id="btnOpenCfxQuick" type="button" className="btn mini" aria-label="打开生图配置"
      title="打开 ComfyUI 生图配置" onClick={sync.open}>
      <Settings2 size={16} aria-hidden />
    </button>
  </div>
}
