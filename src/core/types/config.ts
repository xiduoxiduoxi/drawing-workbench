// Persisted objects can contain fields added by earlier versions or imported presets.
export interface Extensible {
  [unknownField: string]: unknown
}

export interface PresetGroup<T> extends Extensible {
  current: string
  presets: T[] | null
}

interface AntiTruncation extends Extensible {
  on: boolean
  repair: boolean
  resume: boolean
  hint: boolean
}

interface Mixing extends Extensible {
  mode: 'off' | 'esc' | 'hex' | 'image'
}

interface Fill extends Extensible {
  sysOn: boolean
  usrOn: boolean
  pos?: 'chat' | 'system'
  sysText: string
  usrText: string
  sysChars: number
  usrChars: number
}

interface Genesis extends Extensible {
  corridor: boolean
  toolChoice: 'named' | 'required' | 'auto'
  noThink: boolean
  partial: boolean
}

interface Meow extends Extensible {
  force: boolean
  ctxTool: boolean
  noThink: boolean
  veto: boolean
  partial: boolean
  replay: boolean
  veto1: string
  veto2: string
}

export interface EnginePreset extends Extensible {
  name: string
  engine: 'genesis' | 'meow'
  anti: AntiTruncation
  mix: Mixing
  fill: Fill
  meow: Meow
  genesis: Genesis
}

interface Connection extends Extensible {
  kind: 'openai' | 'gemini' | 'codex'
  base: string
  model: string
  key: string
  project: string
  auth: 'key' | 'sa'
  saJson: string
  think: Extensible & { level: 'auto' | 'off' | 'low' | 'medium' | 'high' }
  stream: boolean
}

export interface AiPreset extends Connection {
  name: string
  anti?: AntiTruncation
  mix?: Mixing
  fill?: Fill
}

export interface AiConfig extends Connection, PresetGroup<AiPreset> {
  vision: string
  codexOffered?: boolean
  anti: AntiTruncation
  mix: Mixing
  fill: Fill
  meow: Meow | null
  genesis: Genesis | null
}

export interface ContextEntry extends Extensible {
  id: string
  name: string
  role: 'system' | 'user' | 'assistant'
  content: string
  enabled: boolean
  triggerMode: 'always' | 'trigger'
  triggerWords: string
  andTriggerWords: string
}

export interface ContextPreset extends Extensible {
  entries: ContextEntry[]
  dialect?: 'anima' | 'moss'
  mossJson?: boolean
  jailPrompt?: string
  jailOn?: boolean
  defaultPrompt?: string
  defaultOn?: boolean
  libPrompt?: string
  libOn?: boolean
  mossPrompt?: string
  mossLibPrompt?: string
  preface?: string
  prefaceOn?: boolean
}

export interface ContextConfig extends Extensible {
  current: string
  presets: Record<string, ContextPreset> | null
  text: string
  head: boolean
  tail: boolean
  user: boolean
  replace: boolean
  on: boolean
  mossJsonSeed?: 0 | 1
  anti?: AntiTruncation
  mix?: Mixing
  fill?: Fill
}

export interface Lora extends Extensible {
  name: string
  w: number
  c?: number
  off?: boolean | 0 | 1
}

export interface CharacterLora extends Lora {
  off: boolean
}

export interface Sampling extends Extensible {
  steps: number
  cfg: number
}

interface ModelSelection extends Extensible {
  sel: string
  sampler: string
  scheduler: string
}

type Slg = 0 | 0.5 | 1 | (Extensible & { layer: number; start: number; end: number })

export interface SecondPass extends ModelSelection, Sampling {
  enabled: boolean
  saveFirst: boolean
  clipType?: string
  clip?: string
  vae?: string
  otherFirst?: ModelSelection & Sampling
  seed: number | ''
  denoise: number
  scale: number
  method: 'lanczos' | 'bicubic' | 'bilinear' | 'area' | 'nearest-exact'
  firstShift: number
  shift: number | ''
  firstSlg: Slg
  slg: Slg | ''
}

// cfxSnap stores the workflow settings without the live connection or canvas size.
export interface WorkflowConfig extends ModelSelection {
  clip: string
  clipType: string
  vae: string
  workflow: string
  loras: Lora[]
  arch: '' | 'mossSft' | 'workflowReplay'
  accel: boolean
  directSlg?: Slg
  pass2?: SecondPass
}

export interface ComfyConfig extends WorkflowConfig {
  mode: 'local' | 'cloud'
  localBase: string
  cloudBase: string
  base: string
  loraW?: number
  ckpt?: string
  unet?: string
}

interface FixedPrompts extends Extensible {
  pos: string
  neg: string
  posAt: 'pre' | 'post'
  negOn: boolean
}

export interface GenerationPreset extends Extensible {
  name: string
  fixed: FixedPrompts
  comfy: WorkflowConfig
  params: Sampling
}

export interface GenerationParams extends Sampling {
  size: string
  w: number
  h: number
  rw: number
  rh: number
  rbase: number
  batch: number
}

interface PresetSelection extends Extensible {
  api?: string
  eng?: string
}

export interface WorkbenchConfig extends Extensible {
  ai: AiConfig
  eng: PresetGroup<EnginePreset>
  ctx: ContextConfig
  comfy: ComfyConfig
  cfx: PresetGroup<GenerationPreset>
  params: GenerationParams
  fixed: FixedPrompts
  save: Extensible & { on: boolean; dir: string; sub: boolean }
  charLock: string
  charLockH: number
  charLora: CharacterLora
  charMode: 'lock' | 'pos'
  charFill: 'trig' | 'full'
  charFilter: boolean
  charAuto?: boolean
  midSplit: number
  moss: Extensible & { lang: 'zh' | 'en'; style: string; neg: string }
  nsfw: boolean
  theme: 'light' | 'dark'
  style: string
  seedLock: boolean
  seed: number
  rev?: PresetSelection
  comic?: PresetSelection & { execApi?: string; execEng?: string }
}
