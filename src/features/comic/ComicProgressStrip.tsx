import { useStore } from 'zustand'
import type { ComicSync } from '@/compat/comic'

export function ComicProgressStrip({ sync }: { sync: ComicSync }) {
  const { expanded, total, compiled, generated, pages, busy, compiling, step } = useStore(sync)
  const done = compiling ? compiled : generated
  return <div className="cm-progress" data-step={step}>
    <span>扩写 <b>{expanded ? '1' : '0'}/1</b></span>
    <span>分镜 <b>{total}</b> 格</span>
    <span>JSON <b>{compiled}/{total}</b></span>
    <span>出图 <b>{generated}/{total}</b></span>
    <span>漫画页 <b>{pages}</b></span>
    {busy && <div className="cm-progress-track" role="progressbar"
      aria-label={total ? (compiling ? 'JSON 编译' : '逐格出图') : '剧情连图'}
      aria-valuemin={0} aria-valuemax={total || undefined} aria-valuenow={total ? done : undefined}>
      <div style={total ? { transform: `scaleX(${done / total})` } : undefined} />
    </div>}
  </div>
}
