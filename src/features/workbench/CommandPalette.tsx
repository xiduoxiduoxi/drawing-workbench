import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import {
  BookOpen, Check, Columns2, Copy, Cpu, FileText, History, Images, Layers, LayoutTemplate,
  PanelLeft, PanelsTopLeft, ScanSearch, Search, Settings, Shield, SlidersHorizontal, SunMoon, UserRound,
  type LucideIcon,
} from 'lucide-react'
import { Dialog } from '@/components/ui/Dialog'
import type { View } from '@/compat/topbar'
import type { createUiStore } from '@/stores/ui'

interface Presets {
  cfg: { cfx: { current: string }; ai: { current: string } }
  cfxList(): { name: string }[]
  aiPresetList(): { name: string }[]
  cfxApply(name: string): void
  aiPresetApply(name: string): void
}

interface Command {
  group: string
  label: string
  icon?: LucideIcon
  current?: boolean
  run(): void
}

function readCommands(): Command[] {
  const wb: Presets | undefined = Reflect.get(window, 'WB')
  const commands: Command[] = []
  if (wb) {
    for (const preset of wb.cfxList?.() ?? []) {
      const name = preset?.name
      if (typeof name === 'string') commands.push({
        group: '生图预设', label: name, current: name === wb.cfg.cfx.current, run: () => wb.cfxApply(name),
      })
    }
    for (const preset of wb.aiPresetList?.() ?? []) {
      const name = preset?.name
      if (typeof name === 'string') commands.push({
        group: 'AI 接口预设', label: name, current: name === wb.cfg.ai.current, run: () => wb.aiPresetApply(name),
      })
    }
  }

  const click = (id: string) => document.getElementById(id)?.click()
  const views: [View | 'requests', string, LucideIcon][] = [
    ['work', '工作台', Images], ['comic', '剧情连图', PanelsTopLeft], ['rev', '图片反推', ScanSearch],
    ['lib', '词库', BookOpen], ['tpl', '模板', LayoutTemplate], ['char', '角色库', UserRound],
    ['cfx', 'ComfyUI 生图配置', SlidersHorizontal], ['ctx', '上下文配置', Layers],
    ['set', 'AI 与设置', Settings], ['eng', '破甲 / 防截断', Shield],
    ['requests', '需求历史', History], ['log', '日志', FileText],
  ]
  for (const [view, label, icon] of views) {
    commands.push({ group: '视图与工具', label, icon, run() {
      if (document.querySelector('#lightbox.on')) click('lbClose')
      if (view === 'requests') click('btnReqHis')
      else window.openDrawerByView(view)
    } })
  }
  const group = '快捷操作'
  commands.push(
    { group, label: '切换深色 / 浅色主题', icon: SunMoon, run: () => window.toggleTheme() },
    { group, label: '折叠 / 展开左栏', icon: PanelLeft, run: () => window.__WB_SPLIT_PANES__?.toggleLeftPane() },
    { group, label: '开启 / 关闭历史双图对比', icon: Columns2, run: () => click('btnHistCompare') },
    { group, label: '复制 MOSS 正文', icon: Copy, run: () => click('btnMossCopy') },
    { group, label: '清理显存', icon: Cpu, run: () => click('btnFreeVram') },
  )
  return commands
}

function matches(text: string, query: string) {
  const value = text.toLowerCase()
  let at = 0
  for (const letter of query) {
    const next = value.indexOf(letter, at)
    if (next < 0) return false
    at = next + letter.length
  }
  return true
}

export function CommandPalette({ ui }: { ui: ReturnType<typeof createUiStore> }) {
  const open = ui(state => state.paletteOpen)
  return open ? <PaletteDialog close={() => ui.setState({ paletteOpen: false })} /> : null
}

function PaletteDialog({ close }: { close(): void }) {
  const [opener] = useState(() => document.activeElement)
  const [commands] = useState(readCommands)
  const [search, setSearch] = useState('')
  const [index, setIndex] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const query = search.toLowerCase().replace(/\s+/g, '')
  const results = query ? commands.filter(c => matches(c.label, query) || matches(c.group, query)) : commands
  const selected = results[index]
  useLayoutEffect(() => {
    const active = list.current?.querySelector('[aria-selected="true"]')
    if (index === 0 && list.current) list.current.scrollTop = 0
    else active?.scrollIntoView?.({ block: 'nearest' })
  }, [index, search])

  function restore() {
    if (document.activeElement === document.body && opener instanceof HTMLElement && opener.isConnected) {
      opener.focus({ preventScroll: true })
    }
  }
  function execute(command: Command) {
    // Release Radix's focus trap before a classic drawer takes focus. Keep
    // clipboard commands in the original keyboard/click gesture.
    flushSync(close)
    restore()
    command.run()
  }
  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return
    if (!results.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const offset = event.key === 'ArrowDown' ? 1 : -1
      setIndex((index + offset + results.length) % results.length)
    } else if (event.key === 'Enter' && selected) {
      event.preventDefault()
      if (!event.repeat) execute(selected)
    }
  }

  return <Dialog open variant="palette" title="快捷命令" className="wb-command-palette"
    onOpenChange={open => { if (!open) close() }} onCloseAutoFocus={restore}>
    <div className="wb-command-search">
      <Search size={20} aria-hidden />
      <input role="combobox" aria-label="搜索预设、工具或操作" placeholder="搜索预设、工具或操作…"
        autoComplete="off" spellCheck={false} value={search} aria-expanded="true" aria-autocomplete="list"
        aria-controls="wb-command-list" aria-activedescendant={selected ? 'wb-command-' + index : undefined}
        onChange={event => { setSearch(event.target.value); setIndex(0) }} onKeyDown={onKey} />
    </div>
    <div className="wb-command-list" id="wb-command-list" role="listbox" aria-label="快捷命令" ref={list}>
      {results.map(({ group, label, icon: Icon, current }, i) =>
        <div key={group + ':' + label} role="presentation">
          {results[i - 1]?.group !== group && <div className="wb-command-group">{group}</div>}
          <div id={'wb-command-' + i} role="option" aria-selected={i === index} aria-current={current}
            onPointerMove={() => setIndex(i)} onMouseDown={event => event.preventDefault()}
            onClick={() => execute(results[i])}>
            {Icon && <Icon size={16} aria-hidden />}
            <span>{label}</span>
            {current && <Check size={17} aria-hidden />}
          </div>
        </div>)}
    </div>
  </Dialog>
}
