import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { mossJsonOf, mossLayoutParts, mossSyncBboxMeta, type MossDocument } from '@/core/moss/json'

type Mode = 'cards' | 'raw'

export interface MossJsonViewProps {
  value: string
  onChange?: (nextSingleLineJson: string) => void
  readOnly?: boolean
  editable?: boolean
  defaultMode?: Mode
  modeHost?: Element | null
  collapsible?: boolean
  editableMetadata?: boolean
  className?: string
  rawId?: string
  rawPlaceholder?: string
  rawRows?: number
}

const shotFields = [['camera', '镜头'], ['composition', '构图'], ['action', '动作']] as const
const labels: Record<string, string> = {
  character: '角色', object: '物件', text: '文字', photo_background: '背景',
}

function BboxField({ index, box, update }: { index: number; box: number[]; update: (box: number[]) => void }) {
  // Keep partial coordinates local until the whole box is valid.
  const [draft, setDraft] = useState<string | null>(null)
  return <input type="text" className="mj-bbox" aria-label={`items[${index}].bbox`}
    value={draft ?? '[' + box.join(', ') + ']'} onBlur={() => setDraft(null)}
    onChange={event => {
      const text = event.target.value
      setDraft(text)
      const values = text.trim().replace(/^\[|\]$/g, '').split(',')
      if (values.length !== 4 || values.some(v => !v.trim())) return
      const next = values.map(Number)
      if (next.every(Number.isFinite) && next[0] < next[2] && next[1] < next[3]) update(next)
    }} />
}

function parseCards(value: string, inline: boolean) {
  try {
    // Parse strictly first. mossJsonOf alone can repair a truncated object.
    const { doc } = mossLayoutParts(value)
    if (!doc?.summary || !Array.isArray(doc.items)) return null
    const result = mossJsonOf(JSON.stringify(doc), true)
    // A required string can be temporarily empty while editing a validated card.
    if (!result.ok && !inline) return null
    return {
      doc, prefix: value.slice(0, value.indexOf('{')), suffix: value.slice(value.lastIndexOf('}') + 1),
    }
  } catch {
    return null
  }
}

export function MossJsonView({
  value, onChange, readOnly = false, editable = true, defaultMode = 'cards', className = '',
  rawId, rawPlaceholder, rawRows = 12, modeHost, collapsible = false, editableMetadata = false,
}: MossJsonViewProps) {
  const [mode, setMode] = useState(defaultMode)
  const [inlineValue, setInlineValue] = useState<string | null>(null)
  const parts = useMemo(() => parseCards(value, inlineValue === value), [value, inlineValue])
  const canEdit = editable && !readOnly && !!onChange
  const editMeta = canEdit && editableMetadata
  const cards = mode === 'cards' && parts !== null
  const Card = collapsible ? 'details' : 'section'
  const Head = collapsible ? 'summary' : 'div'

  function change(edit: (doc: MossDocument) => void) {
    if (!canEdit || !parts) return
    const doc = structuredClone(parts.doc)
    edit(doc)
    mossSyncBboxMeta(doc)
    const next = parts.prefix + JSON.stringify(doc) + parts.suffix
    setInlineValue(next)
    onChange?.(next)
  }

  function field(path: string, label: string, content: unknown, update: (doc: MossDocument, text: string) => void) {
    const text = String(content ?? '')
    return <label className="mj-field">
      <span>{label}</span>
      {canEdit
        ? <textarea aria-label={path} spellCheck={false} rows={Math.min(8, Math.max(2, Math.ceil(text.length / 56)))}
            value={text} onChange={e => change(doc => update(doc, e.target.value))} />
        : <span className="mj-prose">{text}</span>}
    </label>
  }

  const doc = parts?.doc
  const meta = doc?.summary.meta
  const tags = Array.isArray(meta) ? meta : [meta]
  const canvas = doc?.summary.canvas
  const modes = <div className="mj-modes" role="group" aria-label="显示方式">
    <button type="button" aria-pressed={cards} disabled={!parts} onClick={() => setMode('cards')}>分块</button>
    <button type="button" aria-pressed={!cards} onClick={() => setMode('raw')}>源码</button>
  </div>
  return <div className={`moss-json ${className}`}>
    {modeHost ? createPortal(modes, modeHost) : modes}
    <textarea className="mj-raw" id={rawId} hidden={cards} aria-label="JSON 源码"
      placeholder={rawPlaceholder} rows={rawRows} value={value} readOnly={!canEdit} spellCheck={false}
      onChange={e => {
        if (!canEdit) return
        setMode('raw')
        setInlineValue(null)
        onChange?.(e.target.value)
      }} />
    {cards && doc && <div className="mj-cards">
      <Card className="mj-card" open={collapsible || undefined}>
        <Head className="mj-head">
          {collapsible && <ChevronDown size={15} aria-hidden />}
          <strong>概述</strong>
          {tags.map((tag, i) => typeof tag !== 'string' ? null : editMeta
            ? <input type="text" className="mj-tag" key={i} aria-label={`summary.meta[${i}]`} value={tag}
                onChange={e => change(d => {
                  if (Array.isArray(d.summary.meta)) d.summary.meta[i] = e.target.value
                  else d.summary.meta = e.target.value
                })} />
            : <span className="mj-tag" key={i}>{tag}</span>)}
          {(canvas === 'single' || canvas === 'split') && (canEdit
            ? <select className="mj-canvas" value={canvas} aria-label="summary.canvas"
                onChange={e => change(d => { d.summary.canvas = e.target.value })}>
                <option>single</option><option>split</option>
              </select>
            : <span className="mj-canvas">{canvas}</span>)}
        </Head>
        {field('summary.caption', '画面', doc.summary.caption, (d, v) => { d.summary.caption = v })}
      </Card>
      {doc.shot && <Card className="mj-card" open={collapsible || undefined}>
        <Head className="mj-head">
          {collapsible && <ChevronDown size={15} aria-hidden />}
          <strong>镜头与调度</strong>
        </Head>
        {shotFields.map(([key, label]) => <div key={key}>
          {field('shot.' + key, label, doc.shot?.[key], (d, v) => { if (d.shot) d.shot[key] = v })}
        </div>)}
      </Card>}
      {doc.items.map((item, i) => <details className="mj-card" data-label={item.label} key={i} open>
        <summary className="mj-head">
          <ChevronDown size={15} aria-hidden />
          {editMeta
            ? <select aria-label={`items[${i}].label`} value={item.label}
                onChange={e => change(d => { d.items[i].label = e.target.value })}>
                {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label} {i + 1}</option>)}
              </select>
            : <strong>{labels[item.label ?? '']} {i + 1}</strong>}
          {item.bbox && (editMeta
            ? <BboxField index={i} box={item.bbox} update={box => change(d => { d.items[i].bbox = box })} />
            : <code>[{item.bbox.join(', ')}]</code>)}
        </summary>
        {item.label === 'text' && field(`items[${i}].text`, '原文', item.text, (d, v) => { d.items[i].text = v })}
        {field(`items[${i}].caption`, '描述', item.caption, (d, v) => { d.items[i].caption = v })}
      </details>)}
    </div>}
  </div>
}
