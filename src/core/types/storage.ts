import type { CharacterLora, Extensible, WorkbenchConfig } from './config'

export interface WorkState extends Extensible {
  pos: string[]
  neg: string[]
  texts: (Extensible & { en: string; zh: string })[]
  caption: string
  reply: string
  req?: string
  follow?: string
  override?: string
  handEdited?: boolean
  mode?: 'shot' | 'ai'
}

export interface RequestHistoryItem extends Extensible {
  id: string
  t: number
  kind: 'new' | 'follow'
  req: string
  follow: string
  prev: string
  out: string
  res: string
  lock: string
  dialect: 'anima' | 'moss'
}

export interface LogItem extends Extensible {
  id: string
  t: number
  kind: 'ai' | 'img'
  ok: boolean
  title: string
  sub: string
  dur: number
  meta: (Extensible & { k: string; v: string })[]
  secs: (Extensible & { name: string; text: string; open: boolean })[]
}

interface ComicCharacter extends Extensible {
  id: string
  name: string
  perm: string
  desc?: string
  outfit: string
  refImg: string
}

interface ImageRef extends Extensible {
  url: string
  full: string
  savedPath?: string
  seed: number
  w: number
  h: number
}

interface ComicPanel extends Extensible {
  id: string
  stage: string
  title: string
  wear: 'outfit' | 'partial' | 'nude' | 'custom'
  req?: string
  pose: string
  camera: string
  mood: string
  dialogue: string
  planChanged: boolean
  promptChanged: boolean
  prompt: string
  neg: string
  fixNote: string
  state: string
  imgs: (ImageRef & { savedPath: string; took: number; pos?: string })[]
  imgAt: number
}

type Box = [left: number, top: number, right: number, bottom: number]

interface Cell extends Extensible {
  type: 'cell'
  id: string
  ref: string
  box: Box
  shape: 'rect' | 'slant' | 'circle' | 'bleed'
  desc: string
  detail: boolean
  fit: 'cover' | 'contain'
  panX: number
  panY: number
  dialogueSource?: string
}

interface Bubble extends Extensible {
  type: 'bubble'
  parent: string
  box: Box
  text: string
  kind: 'speech' | 'quiet' | 'shout' | 'thought' | 'narration' | 'sfx' | 'free'
  speaker: string
  vertical: boolean
  tail: 'left' | 'right' | 'none'
  font: number
  fromScript?: boolean
  lineSource?: string
  sourceKind?: Bubble['kind']
}

interface ComicPage extends Extensible {
  scene: string
  layers: (Cell | Bubble)[]
  result?: ImageRef & { modelText: boolean }
}

export interface ComicBook extends Extensible {
  w: number
  h: number
  at: number
  count: number
  pattern: 'hero' | 'rows' | 'grid'
  style: 'color' | 'mono' | 'line'
  rtl: boolean
  modelText: boolean
  pages: ComicPage[]
}

export interface ComicState extends Extensible {
  id: string
  name: string
  brief: string
  outline: string
  maleRule: 'avoid_shadow' | 'pov_only' | 'shadow_free'
  count: number
  rw: number
  rh: number
  rbase: number
  charLora: CharacterLora
  book: ComicBook | null
  chars: ComicCharacter[]
  panels: ComicPanel[]
}

export interface ComicRecord extends Extensible {
  id: string
  title: string
  savedAt: number
  panelCount: number
  imgCount: number
  w: number
  h: number
  data: ComicState
}

// Values after JSON decoding. A missing key is not a default or an instruction to persist one.
export interface WorkbenchStorage {
  wb_cfg: WorkbenchConfig
  wb_work: WorkState
  wb_comic: ComicState
  wb_comic_rec: ComicRecord[]
  wb_hist_mode: 'session' | 'files'
  wb_hist_thumb: number
  wb_reqhis: RequestHistoryItem[]
  wb_log: LogItem[]
  wb_migrated: 0 | 1
}

export type StorageKey = keyof WorkbenchStorage
