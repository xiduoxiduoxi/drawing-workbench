import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { bootPage, disposePage, page } from '../legacyPage'

const el = <T extends HTMLElement = HTMLButtonElement>(s: string) => page.document.querySelector<T>(s)!
const input = (id: string) => el<HTMLTextAreaElement>('#' + id)
const click = (s: string) => el(s).click()
const mode = (key: string) => click('[data-request="' + key + '"]')
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const chat = vi.fn(), draw = vi.fn(), send = vi.fn()
const original = {
  summary: { caption: 'Jo and May in the rain.', meta: ['ink'] },
  shot: { camera: 'Eye level.', composition: 'Jo on the left.', action: 'May waves.' },
  bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx',
  items: [
    { label: 'character', caption: 'Jo stands still.', bbox: [-200, -300, 300, -100] },
    { label: 'text', text: 'May', caption: 'White letters.' },
    { label: 'character', caption: 'May has black hair. Red coat. Smiling.', bbox: [-200, 120, 300, 310] },
  ],
}
const request = '换掉正在挥手的人，保留原来的笑容'
const rewritten = {
  ...original,
  summary: { ...original.summary, caption: 'Jo and Lin in the rain.' },
  shot: { ...original.shot, composition: 'Jo on the left and Lin on the right.', action: 'Lin waves.' },
  items: [original.items[0], { ...original.items[1], text: 'Lin' },
    { label: 'character', caption: 'Lin has silver hair. Red coat. Smiling.' }],
}
const finished = { type: 'finish', data: { caption: JSON.stringify(rewritten) } }
const wb = (): {
  cfg: { charLock: string; ai: { fill: object; meow: object } }
  ST: { caption: string; override: string; neg: string[] }
  chatWithTools: (...args: unknown[]) => Promise<unknown>
  ctxCurPreset(): Record<string, unknown>
  engApply(name: string, quiet: boolean): void
  renderMoss(): void
  reqHisClear(quiet: boolean): void
} => Reflect.get(page, 'WB')

beforeAll(() => {
  page.localStorage.setItem('wb_cfg', JSON.stringify({
    ctx: { current: 'A', presets: { A: { dialect: 'moss', mossJson: true, entries: [] } } },
  }))
  bootPage()
  Object.assign(page, { chatWithTools: chat, generateImage: draw, aiCall: send })
})
afterAll(disposePage)
beforeEach(() => {
  chat.mockReset().mockResolvedValue(finished)
  draw.mockReset()
  wb().reqHisClear(true)
  mode('new')
  wb().cfg.charLock = 'unrelated anchor'
  input('req').value = 'untouched request'
  input('follow').value = 'untouched follow'
  Object.assign(wb().ST, { override: '', caption: JSON.stringify(original), neg: ['dust'], reqLinked: true })
  wb().renderMoss()
  mode('swap')
  click('input[name="swapOutfit"][value="keep"]')
  input('swapPerson').value = 'Lin, silver hair'
  input('swapPerson').dispatchEvent(new page.Event('input'))
  input('swapRequest').value = request
})

it('exposes one pair of current actions and one direct draw button, retaining drafts across modes', () => {
  const visible = () => Array.from(page.document.querySelectorAll('.left .work-actions button:not([hidden])'), b => b.textContent)
  expect(visible()).toEqual(['替换人物', '换人并出图'])
  expect(el('.right .work-actions').querySelectorAll('button')).toHaveLength(1)
  mode('new')
  expect(visible()).toEqual(['生成提示词', '生成并出图'])
  mode('follow')
  expect(visible()).toEqual(['应用修改', '修改并出图'])
  expect(input('follow').value).toBe('untouched follow')
  mode('swap')
  expect(input('swapPerson').value).toBe('Lin, silver hair')
  expect(input('swapRequest').value).toBe(request)
  expect(page.document.activeElement).toBe(input('swapRequest'))
  expect(page.document.querySelector('#requestSwap select')).toBeNull()
})

it('accepts a self-contained sentence for multiple people without a second input', async () => {
  const sentence = '把挥手的人换成银发的 Lin，旁边的人保持不变'
  input('swapRequest').value = sentence
  input('swapPerson').value = ''
  input('swapRequest').dispatchEvent(new page.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await tick()
  expect(chat).toHaveBeenCalledOnce()
  expect(JSON.parse(chat.mock.calls[0][0][0].content)).toEqual({
    request: sentence, replacement: '', currentPrompt: JSON.stringify(original),
  })
  expect(JSON.parse(wb().ST.caption).shot).toEqual(rewritten.shot)
  expect(draw).not.toHaveBeenCalled()
  click('#btnReqHis')
  input('swapRequest').value = ''
  click('[data-rhload="swap"]')
  expect(input('swapRequest').value).toBe(sentence)
})

it('does not send an empty request', async () => {
  input('swapRequest').value = ' '
  input('swapPerson').value = ''
  click('#btnFollowBoth')
  await tick()
  expect(chat).not.toHaveBeenCalled()
  expect(draw).not.toHaveBeenCalled()
})

it('borrows the library and updates only unmodified suggestions when switching clothing', () => {
  click('#btnSwapLibrary')
  expect(el('#drawerChar').classList.contains('custom-pick')).toBe(true)
  Object.assign(page, { __charList: [{ name: 'Lin', tr: 'Lin', tg: ['silver hair', 'blue shirt'] }] })
  click('#charGrid [data-char="0"]')
  expect(input('swapPerson').value).toMatch(/^Lin, silver hair$/i)
  click('input[name="swapOutfit"][value="replace"]')
  expect(input('swapPerson').value).toContain('blue shirt')
  input('swapPerson').value = 'pasted character'
  input('swapPerson').dispatchEvent(new page.Event('input'))
  click('input[name="swapOutfit"][value="keep"]')
  expect(input('swapPerson').value).toBe('pasted character')
  expect(wb().cfg.charLock).toBe('unrelated anchor')
  click('#btnCharLib')
  expect(el('#drawerChar').classList.contains('custom-pick')).toBe(false)
  click('#drawerChar [data-close]')
})

it('sends the full manual prompt, accepts a complete rewrite, retains framing and queues once', async () => {
  wb().ST.override = 'prefix, ' + JSON.stringify(original) + ', suffix'
  wb().renderMoss()
  click('#btnFollowBoth')
  expect(el('#btnGenPrompt').hidden).toBe(false)
  expect(el('#btnGenPrompt').hasAttribute('data-abort')).toBe(true)
  await tick()
  const [messages, , options] = chat.mock.calls[0]
  expect(options).toMatchObject({ noReplay: true, noDraft: true })
  expect(options.sys).toContain('Keep the original outfit')
  expect(options.sys).toContain('eye visibility')
  expect(options.tools[0].function.parameters.required).toContain('caption')
  expect(options.sys).toContain('Infer who to replace')
  expect(messages[0].content).not.toMatch(/unrelated anchor|untouched/)
  expect(JSON.parse(messages[0].content)).toEqual({
    request, replacement: 'Lin, silver hair', currentPrompt: 'prefix, ' + JSON.stringify(original) + ', suffix',
  })
  const caption = wb().ST.caption
  expect(caption.startsWith('prefix, ')).toBe(true)
  expect(caption.endsWith(', suffix')).toBe(true)
  const doc = JSON.parse(caption.slice(8, -8))
  expect(doc.items.slice(0, 2)).toEqual(original.items.slice(0, 2))
  expect(doc.items[2]).toEqual({ ...original.items[2], caption: 'Lin has silver hair. Red coat. Smiling.' })
  expect(doc.shot).toEqual(rewritten.shot)
  expect(doc.summary.caption).toBe('Jo and Lin in the rain.')
  expect(wb().ST.neg).toEqual(['dust'])
  expect(draw).toHaveBeenCalledOnce()
  expect(input('req').value).toBe('untouched request')
  expect(input('follow').value).toBe('untouched follow')
  click('#btnRewriteVer')
  expect(wb().ST.override).toBe('prefix, ' + JSON.stringify(original) + ', suffix')
  expect(el('#btnRewriteVer').textContent).toBe('返回换人版')
  click('#btnRewriteVer')
  expect(wb().ST.caption).toBe(caption)
  expect(input('swapRequest').value).toBe(request)
  expect(chat).toHaveBeenCalledOnce()
})

it('reuses swap history and respects the new outfit without replacing the new prompt draft', async () => {
  click('input[name="swapOutfit"][value="replace"]')
  click('#btnFollow')
  await tick()
  expect(chat.mock.calls[0][2].sys).toContain('Use the new character')
  expect(draw).not.toHaveBeenCalled()
  input('swapPerson').value = 'other'
  input('swapRequest').value = 'other request'
  click('input[name="swapOutfit"][value="keep"]')
  mode('new')
  click('#btnReqHis')
  click('[data-rhload="swap"]')
  expect(input('swapRequest').value).toBe(request)
  expect(input('swapPerson').value).toBe('Lin, silver hair')
  expect(el<HTMLInputElement>('input[name="swapOutfit"][value="replace"]').checked).toBe(true)
  expect(input('req').value).toBe('untouched request')
})

it.each([
  { caption: '', reply: '请说明要换的是哪一位' },
  { edits: [{ field: 'character', before: 'May', after: 'Lin' }] },
  { caption: 'A silver-haired woman.' },
  { caption: JSON.stringify(original) },
  { caption: JSON.stringify({ ...rewritten, items: rewritten.items.slice(0, 1) }) },
  { caption: JSON.stringify({ ...rewritten, shot: undefined }) },
])('rejects ambiguous, partial or unchanged rewrites without drawing', async data => {
  chat.mockResolvedValue({ type: 'finish', data })
  click('#btnFollowBoth')
  await tick()
  expect(draw).not.toHaveBeenCalled()
  expect(wb().ST.caption).toBe(JSON.stringify(original))
  expect(el('#btnFollowBoth').hidden).toBe(false)
})

it('discards stale replies and never submits the newly loaded draft', async () => {
  click('#btnFollowBoth')
  wb().ST.caption = 'new manual edit'
  await tick()
  expect(wb().ST.caption).toBe('new manual edit')
  expect(draw).not.toHaveBeenCalled()
})

it('keeps a modified request and ignores a pending swap for someone else', async () => {
  click('#btnFollowBoth')
  input('swapRequest').value = '换左边的人'
  await tick()
  expect(wb().ST.caption).toBe(JSON.stringify(original))
  expect(input('swapRequest').value).toBe('换左边的人')
  expect(draw).not.toHaveBeenCalled()
})

it('allows cancelling from the visible action, even when the response arrives late', async () => {
  click('#btnFollowBoth')
  click('#btnGenPrompt')
  await tick()
  expect(wb().ST.caption).toBe(JSON.stringify(original))
  expect(draw).not.toHaveBeenCalled()
  expect(el('#btnFollow').hidden).toBe(false)
  expect(el('#leftMsg').textContent).toContain('已中断')
})

it('reads free-form source material and handles modified Enter once, leaving IME input alone', async () => {
  const source = 'May waves in the rain. Jo stands beside her.'
  wb().ST.caption = source
  wb().renderMoss()
  chat.mockResolvedValue({ type: 'text', text: JSON.stringify(rewritten) })
  const box = input('swapRequest')
  box.focus()
  const enter = (extra: KeyboardEventInit) => box.dispatchEvent(new page.KeyboardEvent('keydown', {
    key: 'Enter', bubbles: true, cancelable: true, ...extra,
  }))
  enter({ isComposing: true })
  enter({ shiftKey: true })
  expect(chat).not.toHaveBeenCalled()
  enter({ ctrlKey: true })
  await tick()
  expect(chat).toHaveBeenCalledOnce()
  expect(draw).toHaveBeenCalledOnce()
  expect(JSON.parse(chat.mock.calls[0][0][0].content).currentPrompt).toBe(source)
  expect(JSON.parse(wb().ST.caption).summary.caption).toBe(rewritten.summary.caption)
})

it('keeps ordinary follow edits on the swapped prompt free of the previous lock', async () => {
  click('#btnFollow')
  await tick()
  mode('follow')
  chat.mockResolvedValue({ type: 'finish', data: { caption: wb().ST.caption, negative: [] } })
  click('#btnFollow')
  await tick()
  const text = chat.mock.calls[1][0][0].content
  expect(text).toContain('Lin has silver hair')
  expect(text).toContain('untouched follow')
  expect(text).not.toContain('unrelated anchor')
})

// Keep the actual context builder and engine in the loop. Only intercept the outgoing model call.
function useEngine(engine: string) {
  const app = wb()
  const preset = app.ctxCurPreset()
  const saved = { ...preset }
  onTestFinished(() => {
    for (const key of Object.keys(preset)) if (!(key in saved)) delete preset[key]
    Object.assign(preset, saved)
    app.engApply('创世回廊', true)
  })
  app.engApply(engine, true)
  chat.mockImplementation(app.chatWithTools)
  send.mockReset().mockResolvedValue({ choices: [{ message: { role: 'assistant', tool_calls: [
    { id: 'answer', function: { name: 'finish', arguments: JSON.stringify(finished.data) } },
  ] } }] })
  return { app, preset }
}

it.each(['创世回廊', '小猫之神'])('uses the active %s tool chain and only the current swap context', async engine => {
  const { app, preset } = useEngine(engine)
  Object.assign(app.cfg.ai.fill, { sysOn: true, sysText: 'CHAT_FILL', pos: 'chat' })
  Object.assign(preset, {
    jailPrompt: 'SWAP_PERSONA', preface: 'SWAP_PREFACE',
    entries: [
      { role: 'system', content: 'EDIT {{追问}} / {{需求}} / {{锁定词}}', triggerMode: 'trigger', triggerWords: 'silver hair' },
      { role: 'assistant', content: 'STALE_CONTEXT', triggerMode: 'trigger', triggerWords: 'untouched,unrelated' },
      { role: 'user', content: 'REFERENCE "A"' },
    ],
  })
  click(engine === '创世回廊' ? '#btnFollow' : '#btnFollowBoth')
  await tick()
  expect(send).toHaveBeenCalledOnce()
  const [messages, tools, choice] = send.mock.calls[0]
  const names = tools.map((t: { function: { name: string } }) => t.function.name)
  const tool = (name: string) => messages.find((m: { name: string }) => m.name === name)?.content
  const corridor = engine === '创世回廊'
  const rules = tool(corridor ? 'corridor_load_rules' : 'context')
  expect(rules).toContain('SWAP_PERSONA')
  expect(rules).toContain('EDIT ' + request)
  expect(rules).toContain('Keep the original outfit')
  expect(JSON.stringify(messages)).not.toMatch(/unrelated anchor|untouched|STALE_CONTEXT/)
  expect(JSON.stringify(messages)).toContain('SWAP_PREFACE')
  if (corridor) {
    expect(names).toContain('corridor_load_rules')
    expect(tool('corridor_load_world')).toContain('CHAT_FILL')
    expect(tool('corridor_prepare_stage')).toContain('Skip the draft')
    expect(choice).toMatchObject({ mode: 'named', allowed: ['finish'] })
  } else {
    expect(names).toContain('context')
    expect(choice).toBe('required')
    expect(draw).toHaveBeenCalledOnce()
  }
  const payload = corridor ? tool('corridor_get_player_input') : messages.findLast((m: { role: string }) => m.role === 'user').content
  expect(JSON.parse(payload)).toMatchObject({ request, replacement: 'Lin, silver hair', currentPrompt: JSON.stringify(original), referenceContext: 'REFERENCE "A"' })
  expect(JSON.parse(app.ST.caption).shot).toEqual(rewritten.shot)
})

it('keeps prose swap rules in system when the context tool is off, without replaying an old caption', async () => {
  const { app, preset } = useEngine('小猫之神')
  Object.assign(preset, { mossJson: false, jailPrompt: 'DISABLED_PERSONA', jailOn: false })
  Object.assign(app.cfg.ai.meow, { ctxTool: false, noThink: true })
  app.ST.caption = 'Old automatic preface.'
  app.ST.override = 'May waves in the rain.'
  click('#btnFollow')
  await tick()
  const [messages, tools] = send.mock.calls[0]
  expect(tools).toHaveLength(1)
  expect(messages[0].role).toBe('system')
  expect(messages[0].content).toContain('Keep the original outfit')
  expect(messages[0].content).toContain('entire rewritten English prose')
  expect(JSON.stringify(messages)).not.toMatch(/Old automatic preface|DISABLED_PERSONA/)
})

it('expands configured input markers before encoding the swap, leaving the source intact', async () => {
  const { app } = useEngine('创世回廊')
  const marker = '{{LATEST_USER_INPUT}}'
  const fill = 'silver "hair"\nblue scarf'
  Object.assign(app.cfg.ai.fill, { usrOn: true, usrText: fill })
  input('swapRequest').value = 'Lin: ' + marker
  const source = 'Sign reads ' + marker + '. May waves.'
  app.ST.override = source
  click('#btnFollow')
  await tick()
  const [messages] = send.mock.calls[0]
  const payload = messages.find((m: { name: string }) => m.name === 'corridor_get_player_input').content
  expect(JSON.parse(payload)).toMatchObject({ request: 'Lin: ' + fill, currentPrompt: source })
})
