import { useSyncExternalStore } from 'react'
import {
  BookOpen, ChevronDown, FileText, Images, ScanSearch, Layers, LayoutTemplate,
  Library, Moon, PanelsTopLeft, Settings, Shield, SlidersHorizontal, Sun, UserRound, X,
} from 'lucide-react'
import { readGlobals } from '@/adapters/catalogs/readGlobals'
import type { Snapshot, View } from '@/compat/topbar'
import { Button } from '@/components/ui/Button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/DropdownMenu'
import { cn } from '@/lib/cn'

const materials = [
  ['lib', '词库', BookOpen, 'tabLibN'],
  ['tpl', '模板', LayoutTemplate, 'tabTplN'],
  ['char', '角色', UserRound, 'tabCharN'],
] as const
const settings = [
  ['ctx', '上下文配置', Layers],
  ['set', 'AI 与设置', Settings],
  ['eng', '破甲 / 防截断', Shield],
] as const

function ComfyCluster({ state }: { state: Readonly<Snapshot> }) {
  const { comfyStatus, comfyPopOpen, comfyStarting } = state
  return (
    <div className="wrap-comfy">
      <Button variant="ghost" id="comfyStatus" aria-expanded={comfyPopOpen} aria-controls="comfyPop"
        onClick={() => window.onComfyStatusClick()}>
        <span className={cn('dot', comfyStatus !== 'idle' && comfyStatus)} />
        <span aria-live="polite">{state.comfyText}</span>
      </Button>
      <Button variant="soft" size="sm" id="btnStartComfy" aria-label="启动 ComfyUI"
        hidden={!state.comfyStartAvailable || comfyStatus === 'ok'} disabled={!!comfyStarting}
        onClick={() => window.onStartComfyClick()}>{comfyStarting || '启动'}</Button>
      <div id="comfyPop" className={cn('comfy-pop', comfyPopOpen && 'on')} hidden={!comfyPopOpen}
        role="region" aria-label="ComfyUI 连接" onClick={event => {
          const action = (event.target as Element).closest<HTMLElement>('[data-act]')?.dataset.act
          if (action) void window.onComfyAction(action)
        }}>
        <div className="cp-head"><b>ComfyUI 连接</b>
          <Button id="btnCpClose" variant="icon" size="xs" aria-label="关闭" onClick={() => window.onCpCloseClick()}>
            <X size={16} />
          </Button>
        </div>
        {/* Only renderComfyPop populates these four stable, always-mounted nodes. */}
        <div className="cp-body">
          <div>地址 <code id="cpAddr" /></div>
          <div className="cp-diag" id="cpDiag" aria-live="polite" />
          <div className="row" id="cpActs" />
          <div className="cp-tip" id="cpTip" />
        </div>
      </div>
    </div>
  )
}

export function Topbar() {
  const bridge = window.__WB_TOPBAR_SYNC__
  return bridge ? <ConnectedTopbar {...bridge} /> : null
}

function ConnectedTopbar({ subscribe, getSnapshot }: NonNullable<Window['__WB_TOPBAR_SYNC__']>) {
  const state = useSyncExternalStore(subscribe, getSnapshot)
  const { mainView, activeDrawer, logCount, theme } = state
  const { tags, templates, characters } = readGlobals()
  // Both the compressed catalog and the older object array remain supported.
  const counts = {
    lib: tags.length, tpl: templates.length,
    char: characters ? ('c' in characters ? characters.c.length : characters.length) : 0,
  }
  const open = (view: View) => window.openDrawerByView(view)
  const on = (view: View) => activeDrawer === view
  const ThemeIcon = theme === 'dark' ? Sun : Moon

  return (
    <div className="topbar wb-topbar">
      <div className="wb-left">
        <div className="brand">
          <span className="logo" aria-hidden="true" />
          <div><b>绘图工作台</b>
            <small id="libStat">{counts.lib} 标签 · {counts.tpl} 模板 · {counts.char} 角色</small>
          </div>
        </div>
        <nav className="wb-workspaces" aria-label="工作区">
          <Button variant="ghost" data-view="work" aria-pressed={mainView === 'work'} onClick={() => open('work')}>
            <Images />工作台
          </Button>
          <Button variant="ghost" data-view="comic" id="btnComicView" aria-pressed={mainView === 'comic'} onClick={() => open('comic')}>
            <PanelsTopLeft />剧情连图
          </Button>
        </nav>
      </div>
      <nav className="wb-center" aria-label="创作">
        <Button variant="ghost" data-view="rev" aria-expanded={on('rev')} onClick={() => open('rev')}>
          <ScanSearch />图片反推
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" data-active={materials.some(([view]) => on(view))}>
              <Library />素材库<ChevronDown className="wb-chevron" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center">
            {materials.map(([view, label, Icon, id]) => (
              <DropdownMenuItem key={view} data-view={view} data-active={on(view)} onSelect={() => open(view)}
                trailing={<span id={id}>{counts[view]}</span>}>
                <Icon />{label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="soft" data-view="cfx" aria-expanded={on('cfx')} onClick={() => open('cfx')}>
          <SlidersHorizontal />生图配置
        </Button>
      </nav>
      <div className="wb-right">
        <ComfyCluster state={state} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" data-active={on('log') || settings.some(([view]) => on(view))}>
              <Settings />配置{logCount > 0 && <span className="wb-log-count">{logCount}</span>}
              <ChevronDown className="wb-chevron" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {settings.map(([view, label, Icon]) => (
              <DropdownMenuItem key={view} data-view={view} data-active={on(view)} onSelect={() => open(view)}>
                <Icon />{label}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem data-view="log" data-active={on('log')} onSelect={() => open('log')}
              trailing={logCount > 0 ? <span id="tabLogN">{logCount}</span> : null}>
              <FileText />日志
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="icon" id="btnTheme" aria-label="切换深色/浅色" onClick={() => window.toggleTheme()}>
          <ThemeIcon />
        </Button>
      </div>
    </div>
  )
}
