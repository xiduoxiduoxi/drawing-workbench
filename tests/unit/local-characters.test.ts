import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { bootPage, disposePage, page } from '../legacyPage'

type Card = {
  id: string; name: string; group: string; tr: string; tg: string[]; raw: string
  favorite: boolean; source: string; usedAt: number; useCount: number; img: string
}
const wb = () => Reflect.get(page, 'WB')
const items = (): Card[] => wb().localChars.items
const stat = () => page.__WB_TOPBAR_SYNC__!.getSnapshot().charCount
const stored = () => JSON.parse(page.localStorage.getItem('wb_local_chars')!)
const field = (id: string) => document.getElementById(id) as HTMLInputElement
const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click()
const open = () => field('drawerChar').classList.contains('on')
const body = (index: number) => document.querySelector<HTMLElement>('#charGrid [data-char="' + index + '"] .char-body')!
const submit = () => field('charForm').dispatchEvent(new page.Event('submit', { cancelable: true }))
function input(id: string, value: string) {
  field(id).value = value
  field(id).dispatchEvent(new page.Event('input', { bubbles: true }))
}
const typeLock = (value: string) => input('charLock', value)
function pick(c: Card) {
  page.openDrawerByView('char')
  click('#charNav [data-group=""]')
  body(items().indexOf(c)).click()
  return field('charLock').value
}
async function load(cards: Partial<Card>[], seeded = true, groups = ['自建']) {
  page.localStorage.setItem('wb_local_chars', JSON.stringify({ v: 1, groups, items: cards, seeded }))
  return wb().loadLocalChars()
}
const custom = (n: number) => ({ id: 'c' + n, name: '本地' + n, source: 'custom', group: '自建' })
let offline: typeof page.fetch
beforeAll(async () => {
  bootPage()
  offline = page.fetch
  await vi.waitFor(() => expect(stat()).toBe(50))
  Object.assign(field('charEditor'), { showModal() {}, close() {} })
})
beforeEach(async () => {
  page.fetch = offline
  page.openDrawerByView('work')
  typeLock('')
  await load([], false)
})
afterAll(disposePage)

it('preserves all 50 names and triggers with only stable appearance tags', () => {
  expect(stored().seeded).toBe(true)
  expect(items()).toHaveLength(50)
  expect(new Set(items().map(c => c.tr)).size).toBe(50)
  expect(new Set(items().map(c => c.name)).size).toBe(50)
  const catalog: Card[] = wb().CHARS
  expect(['东方Project', '碧蓝航线', '蔚蓝档案', '明日方舟', '原神', '其他热门']
    .map(group => items().filter(c => c.group === group).length)).toEqual([8, 8, 8, 8, 8, 10])
  const noise = /\b(1girl|playboy bunny|fake animal ears|leotard|dress|skirt|bikini|swimsuit|maid|hand up|floating hair|cleavage|sideboob|ass|thighs|feet|armpits|sweat|nail polish|breasts|shirt|sleeves|gloves|hat|jacket|ribbon|bow|uniform|boots|pantyhose|thighhighs|kimono|bodysuit|collar|ornament|earrings|weapon|katana)\b/i
  for (const c of items()) {
    const hit = catalog.find(r => r.tr === c.tr)!
    expect(c).toMatchObject({ source: 'preset', favorite: false, name: hit.name, raw: '' })
    expect(c.tg.length).toBeGreaterThanOrEqual(4)
    expect(c.tg.length).toBeLessThanOrEqual(9)
    expect(new Set(c.tg).size).toBe(c.tg.length)
    expect(c.tg.join(', '), c.name).not.toMatch(noise)
    expect(wb().charLockText(c)).toBe([c.tr, ...c.tg].join(', '))
    if (['明日奈', '佳凛', '时'].includes(c.name)) expect(c.tg.join(', ')).not.toMatch(/rabbit/)
  }
  expect(items().find(c => c.name === '塑心')!.tg.length).toBeLessThanOrEqual(8)
  expect(items().find(c => c.name === '阿米娅')!.tg).toContain('rabbit ears')
  expect(items().find(c => c.name === '德克萨斯')?.tr).toBe('texas (arknights), arknights')
})

it('refreshes only untouched saved presets once without restoring deleted cards', async () => {
  const [reimu, deleted, third, fourth] = items()
  const stale = { ...reimu, tr: 'HAKUREI_REIMU ， TOUHOU', tg: ['playboy bunny'], group: '自建',
    favorite: true, img: 'cover.jpg', usedAt: 123, useCount: 7 }
  const customCard = { ...third, source: 'custom', tg: ['silver hair'] }
  const edited = { ...fourth, raw: 'my description', tg: ['green eyes'] }
  let disk = { ...stored(), items: [stale, customCard, edited] }
  let saves = 0
  page.fetch = async (path, init) => {
    if (path !== '/__wb_chars') return Response.error()
    if (init?.body) { disk = JSON.parse(String(init.body)); saves++ }
    return Response.json({ ok: true, data: disk })
  }

  await wb().loadLocalChars()
  expect(items()).toEqual([{ ...stale, tg: reimu.tg }, customCard, edited])
  expect(items().some(c => c.tr === deleted.tr)).toBe(false)
  expect(disk.items).toEqual(items())
  expect(stored()).toEqual(disk)
  await wb().loadLocalChars()
  expect(saves).toBe(1)
})

it('seeds only once and keeps the characters when a group is removed', async () => {
  page.openDrawerByView('char')
  vi.spyOn(page, 'confirm').mockReturnValue(true)
  vi.spyOn(page, 'prompt').mockReturnValue('幻想乡')
  click('[data-rename="东方Project"]')
  click('[data-remove="碧蓝航线"]')
  click('#charGrid .char-edit')
  click('#charDelete')
  expect(stat()).toBe(49)
  await wb().loadLocalChars()
  expect(items()).toHaveLength(49)
  expect(items().some(c => c.name === '博丽灵梦')).toBe(false)
  expect(items().filter(c => c.group === '幻想乡')).toHaveLength(7)
  expect(items().filter(c => c.group === '原创')).toHaveLength(8)
  expect(document.querySelector('[data-remove="原创"]')).toBeNull()
})

it('searches globally from favorites or a group, then restores the selected view and hides the count', () => {
  page.openDrawerByView('char')
  const tools = document.querySelector('#drawerChar .drawer-tools')!
  expect(Array.from(tools.children, el => el.id)).toEqual(['charSearch', 'charCount'])
  expect(document.querySelector('#charMode, #charFill, #charFilter, #charTrigger, #charTags')).toBeNull()
  expect(field('charCount').hidden).toBe(true)
  click('#charGrid .char-star')
  expect(items()[0].group).toBe('东方Project')
  for (const [group, count] of [['常用', 1], ['东方Project', 8]] as const) {
    click('#charNav [data-group="' + group + '"]')
    input('charSearch', '  雷电  ')
    expect(field('charCount').hidden).toBe(false)
    expect(field('charCount').textContent).toBe('命中 1 个')
    expect(body(0).textContent).toContain('雷电将军')
    input('charSearch', 'absent')
    expect(field('charCount').textContent).toBe('命中 0 个')
    input('charSearch', '   ')
    expect(field('charCount').hidden).toBe(true)
    expect(document.querySelectorAll('#charGrid [data-char]')).toHaveLength(count)
    expect(body(0).textContent).toContain('博丽灵梦')
  }
})

it('normalizes legacy groups, keeps stars independent and never offers 常用 as a group', async () => {
  await load([{ ...custom(1), group: '常用', favorite: true },
    { ...custom(2), group: '常用', source: 'auto', favorite: false }], true, ['自建', '常用'])
  expect(stored().groups).toEqual(['原创', '自建', '自动缓存'])
  expect(items().map(c => c.group)).toEqual(['原创', '自动缓存'])
  expect(wb().charMatches('常用', '')).toEqual([items()[0]])
  page.openDrawerByView('char')
  click('#btnCharNew')
  expect(Array.from(document.querySelectorAll<HTMLOptionElement>('#charGroup option'), o => o.value))
    .toEqual(['原创', '自建', '自动缓存'])
  expect(field('charGroup').value).toBe('原创')
  expect(field('charFavorite').checked).toBe(true)
  expect(field('charFromLock').hidden).toBe(true)
  click('#charCancel')
  click('#charGrid .char-star')
  expect(wb().charMatches('常用', '')).toEqual([])
  expect(items()[0].group).toBe('原创')
})

it('preserves an old library and fills only free slots, skipping normalized names and triggers', async () => {
  const users = Array.from({ length: 98 }, (_, i) => custom(i))
  const old = [{ ...users[0], tr: 'HAKUREI_REIMU ， TOUHOU' }, { ...users[1], name: ' 雾雨魔理沙 ' }, ...users.slice(2)]
  await load(old, false)
  expect(stat()).toBe(100)
  expect(items().slice(0, 98).map(c => c.id)).toEqual(users.map(c => c.id))
  expect(items().slice(98).map(c => c.name)).toEqual(['十六夜咲夜', '蕾米莉亚·斯卡蕾特'])
  expect(wb().localChars.groups.at(-1)).toBe('自建')
})

it('evicts the oldest unstarred preset, then the oldest auto card, and protects custom cards', async () => {
  const users = Array.from({ length: 96 }, (_, i) => custom(i))
  await load([...users, { ...items()[0], favorite: true }, { ...items()[1], usedAt: 12 },
    { ...items()[2], usedAt: 5 }, { id: 'old', source: 'auto', usedAt: 1 }])
  for (const [lock, victim] of [['甲', '十六夜咲夜'], ['乙', '雾雨魔理沙'], ['丙', 'old']]) {
    await wb().recordGeneratedCharacter({ lock })
    expect(items().some(c => c.name === victim || c.id === victim)).toBe(false)
    expect(items().some(c => c.name === '博丽灵梦')).toBe(true)
    expect(items().filter(c => c.source === 'custom')).toHaveLength(96)
    expect(stat()).toBe(100)
  }
  await load(Array.from({ length: 100 }, (_, i) => custom(i)))
  expect(await wb().recordGeneratedCharacter({ lock: '丁' })).toBeUndefined()
  expect(items().every(c => c.source === 'custom')).toBe(true)
})

it('round-trips raw descriptions losslessly and never equates a generic tag or shared appearance to a trigger', async () => {
  const locks = ['红蔷薇，暗红长卷发，琥珀瞳', '1girl, silver_hair,  red eyes, black coat',
    '1girl, silver hair, red eyes, white coat', '1boy, solo, green eyes',
    '{"summary":{"caption":"Hero, in a coat."},\n "items":[]}']
  await load([{ id: 'legacy', tr: '1girl', name: 'old', tg: ['red eyes'] }])
  for (const raw of locks) {
    typeLock(raw)
    const c = await wb().recordGeneratedCharacter({ lock: wb().cfg.charLock, charId: 'legacy' })
    expect(c).toMatchObject({ raw, tr: '', source: 'auto', favorite: true, group: '自动缓存' })
    expect(wb().activeCharId(raw)).toBe(c.id)
    expect(c.name).not.toMatch(/^(?:1girl|1boy|solo)$/)
  }
  expect(stat()).toBe(6)
  expect(wb().localChars.groups.filter((g: string) => g === '自动缓存')).toHaveLength(1)
  typeLock(locks[1])
  page.openDrawerByView('char')
  click('#charNav [data-group=""]')
  expect(document.querySelector('#charGrid [data-char="0"].locked')).toBeNull()
  await wb().loadLocalChars()
  typeLock('')
  for (const [i, raw] of locks.entries()) {
    expect(pick(items()[i + 1])).toBe(raw)
    expect(wb().cfg.charLock).toBe(raw)
  }
  const revised = '1girl，silver hair, red eyes, BLACK COAT'
  const c = await wb().recordGeneratedCharacter({ lock: revised })
  expect(c).toMatchObject({ id: items()[2].id, raw: locks[1], useCount: 3 })
  expect(stat()).toBe(6)
})

it('replaces, appends once on Shift, and clears a selection without closing on unlock', () => {
  const [a, b, c] = items()
  const first = [a.tr, ...a.tg].join(', '), second = [b.tr, ...b.tg].join(', ')
  typeLock('unrelated')
  expect(pick(a)).toBe(first)
  expect(open()).toBe(false)
  expect(wb().activeCharId(first)).toBe(a.id)
  expect(a.useCount).toBe(1)
  expect(pick(b)).toBe(second)
  expect(open()).toBe(false)
  page.openDrawerByView('char')
  const shift = () => body(0).dispatchEvent(new page.MouseEvent('click', { bubbles: true, shiftKey: true }))
  shift()
  shift()
  expect(open()).toBe(true)
  expect(field('charLock').value).toBe(second + '\n' + first)
  expect(document.querySelectorAll('#charGrid .locked')).toHaveLength(2)
  expect(a.useCount).toBe(2)
  body(2).click()
  expect(open()).toBe(false)
  expect(field('charLock').value).toBe(wb().charLockText(c))
  expect(pick(c)).toBe('')
  expect(open()).toBe(true)
  expect(wb().cfg.charLock).toBe('')
  expect(wb().activeCharId(wb().charLockText(c))).toBe('')
  expect(document.querySelector('#charGrid .locked')).toBeNull()
})

it('selects across groups and searches, then removes just the clicked card and returns to single pick', () => {
  const [a, b] = items()
  const third = items().find(c => c.name === '雷电将军')!
  const text = (c: Card) => wb().charLockText(c)
  click('#btnCharLib')
  click('#charMulti')
  body(0).click()
  expect(open()).toBe(true)
  expect(body(0).getAttribute('aria-pressed')).toBe('true')
  click('[data-group="东方Project"]')
  body(1).click()
  input('charSearch', third.name)
  body(0).click()
  expect(field('charLock').value).toBe([a, b, third].map(text).join('\n'))
  input('charSearch', '')
  body(1).click()
  expect(body(1).getAttribute('aria-pressed')).toBe('false')
  expect(field('charLock').value).toBe([a, third].map(text).join('\n'))
  expect(Reflect.get(page, 'charOutputIds')(wb().cfg.charLock)).toEqual([a.id, third.id])
  click('#drawerChar [data-close]')
  expect(open()).toBe(false)
  click('#btnCharLib')
  expect(field('charMulti').checked).toBe(false)
  expect(document.querySelectorAll('#charGrid .locked')).toHaveLength(2)
  body(1).click()
  expect(open()).toBe(false)
  expect(field('charLock').value).toBe(text(b))
})

it('keeps the first Shift pick open and hides multi-select for borrowed pickers', () => {
  click('#btnCharLib')
  body(0).dispatchEvent(new page.MouseEvent('click', { bubbles: true, shiftKey: true }))
  expect(open()).toBe(true)
  const lock = field('charLock').value
  click('#charMulti')
  const receive = vi.fn()
  wb().openCharPicker(receive)
  expect(field('charMulti').closest('label')!.classList.contains('hidden')).toBe(true)
  body(1).click()
  expect(receive).toHaveBeenCalledOnce()
  expect(field('charLock').value).toBe(lock)
})

it('can append and remove a name-only custom card without losing the preceding description', async () => {
  const raw = '  霁蓝，短发\nblue eyes  '
  await load([{ ...custom(1), raw }, custom(2)])
  click('#btnCharLib')
  click('#charMulti')
  body(0).click()
  body(1).click()
  expect(field('charLock').value).toBe(raw + '\n本地2')
  expect(document.querySelectorAll('#charGrid .locked')).toHaveLength(2)
  body(1).click()
  expect(field('charLock').value).toBe(raw)
})

it('edits and deselects only the intended Shift selection, including multi-line descriptions', async () => {
  const first = '  霁蓝，短发\nblue eyes  ', second = '流萤\nbrown hair'
  await load([{ ...custom(1), raw: first }, { ...custom(2), raw: second }])
  pick(items()[0])
  page.openDrawerByView('char')
  body(1).dispatchEvent(new page.MouseEvent('click', { bubbles: true, shiftKey: true }))
  expect(field('charLock').value).toBe(first + '\n' + second)
  wb().openCharEditor(items()[1])
  const revised = '流萤\nred hair'
  field('charContent').value = revised
  submit()
  expect(field('charLock').value).toBe(first + '\n' + revised)
  expect(document.querySelectorAll('#charGrid .locked')).toHaveLength(2)
  body(0).click()
  expect(field('charLock').value).toBe(revised)
  expect(wb().activeCharId(revised)).toBe(items()[1].id)
  expect(document.querySelectorAll('#charGrid .locked')).toHaveLength(1)
})

it('selects just the exact variant and ignores a stale id after replacing the lock', async () => {
  const a = items()[0], b = { ...a, id: 'alt', source: 'custom', raw: a.tr + ', green eyes' }
  await load([a, b])
  pick(items()[0])
  expect(pick(items()[1])).toBe(b.raw)
  page.openDrawerByView('char')
  expect(document.querySelectorAll('#charGrid .locked')).toHaveLength(1)
  wb().cfg.charLock = '手工回填'
  wb().openCharEditor(items()[1])
  field('charContent').value = '编辑后的角色'
  submit()
  expect(wb().cfg.charLock).toBe('手工回填')
})

it('opens on a selected non-favorite even when other favorites exist', () => {
  items()[0].favorite = true
  pick(items()[1])
  page.openDrawerByView('char')
  expect(document.querySelector('#charGrid .locked b')?.textContent).toBe(items()[1].name)
})

function layout(summary: string, ...people: string[]) {
  return JSON.stringify({ summary: { caption: summary }, items: [
    ...people.map(caption => ({ label: 'character', caption })),
    { label: 'photo_background', caption: 'Kirisame Marisa, touhou, on a poster.' },
    { label: 'text', text: '雾雨魔理沙', caption: 'A sign.' },
  ] })
}

it('never saves a lock, generic prose, appearance, partial name, work alone or incidental text as a pair', async () => {
  const card = items()[1]
  const lock = wb().charLockText(card)
  const white = 'A tall, slender young adult woman. Long glossy pure white hair. Warm amber-brown irises. Black wings.'
  card.img = 'keep.jpg'
  const original = structuredClone(items())
  const saved = page.localStorage.getItem('wb_local_chars')
  const fetch = vi.fn()
  page.fetch = fetch
  for (const pos of [
    white, '', 'touhou, long hair, single braid', 'Kirisame Marisabelle, touhou.',
    'Kirisame Marisa, Touhouvania.', 'Notkirisame Marisa, touhou.', 'Kirisame Marisa. Blonde hair and yellow eyes.',
    layout('Lake scene.', white), layout('Portrait.', 'A girl with gold hair, yellow eyes and a single braid.'),
    layout('Lake scene.', 'Aster, Blue Eyes. A woman under the stars.'),
    'kirisame_marisa, touhou, ' + layout('Different cast.', white),
    '{"summary":{"caption":"kirisame marisa, touhou"},"items":[',
    JSON.stringify({ summary: { caption: 'Portrait.' }, shot: { action: card.tr }, negative: card.tr,
      items: [{ label: 'object', caption: card.tr }, { label: 'text', text: card.tr }] }),
  ]) {
    expect(await wb().recordGeneratedCharacter({ lock, charIds: [card.id], pos, viewUrl: '/view?bad' }), pos).toBeUndefined()
  }
  expect(await wb().recordGeneratedCharacter({ lock: white, pos: white })).toBeUndefined()
  expect(items()).toEqual(original)
  expect(page.localStorage.getItem('wb_local_chars')).toBe(saved)
  expect(fetch).not.toHaveBeenCalled()
})

it('extracts paired identities from positive text with no lock or a stale lock, irrespective of appearance', async () => {
  const [reimu, marisa] = items()
  const lock = pick(reimu)
  const old = structuredClone(reimu)
  const cases = [
    'KIRISAME_MARISA，Touhou. White hair and green eyes.', '雾雨魔理沙（东方Project），金发黄瞳',
    'A portrait of Kirisame Marisa from Touhou in the rain.', '1girl, solo, kirisame_marisa, touhou, yellow eyes',
    'Kirisame Marisa, a witch from Touhou.', layout('A scene from Touhou.', 'Kirisame Marisa. White hair.'),
    'style, ' + layout(marisa.tr, 'A woman with white hair.') + ', finish',
    layout('A lakeside scene.', 'Kirisame Marisa (Touhou). Her face is turned away.'),
    '《东方Project》雾雨魔理沙，靠在栏杆上。',
  ]
  for (const pos of cases) {
    expect(await wb().recordGeneratedCharacter({ lock, charIds: [reimu.id], pos }), pos).toBe(marisa)
  }
  expect(marisa.useCount).toBe(cases.length)
  expect(reimu).toEqual(old)
  expect(wb().cfg.charLock).toBe(lock)
  expect(wb().activeCharId(lock)).toBe(reimu.id)
  expect(items()).toHaveLength(50)
})

it('distinguishes namesakes by work, caches a catalog identity only once and keeps the clean trigger', async () => {
  const asuna = items().find(c => c.name === '明日奈')!
  const lock = wb().charLockText(asuna)
  const pos = layout('asuna_\\(sao\\)，sword_art_online. Watercolor.', 'Asuna. Blue eyes.')
  const captured = await wb().recordGeneratedCharacter({ lock, pos })
  expect(captured).toMatchObject({ name: '亚丝娜', cp: '刀剑神域', source: 'auto', favorite: true, tg: [] })
  expect(wb().charLockText(captured)).toBe('asuna (sao), sword art online')
  expect(asuna.favorite).toBe(false)
  expect(await wb().recordGeneratedCharacter({ pos: 'Asuna from Sword Art Online.' })).toBe(captured)
  expect(await wb().recordGeneratedCharacter({ pos: 'Asuna (Blue Archive), Blue Archive.' })).toBe(asuna)
  expect(items()).toHaveLength(51)
})

it('recognizes an explicit new identity and does not create or evict anything for unpaired prose', async () => {
  const pos = layout('Aster (Luna Harbor), Luna Harbor. Soft morning light.', 'Aster in a long coat.')
  const c = await wb().recordGeneratedCharacter({ pos })
  expect(c).toMatchObject({ name: 'Aster', cp: 'Luna Harbor', tr: 'Aster (Luna Harbor), Luna Harbor', tg: [], source: 'auto' })
  expect(await wb().recordGeneratedCharacter({ pos: 'ASTER_(LUNA_HARBOR), luna harbor, wearing a hat.' })).toBe(c)
  expect(items()).toHaveLength(51)
  expect(await wb().recordGeneratedCharacter({ pos: '《白银之城》阿芙，站在窗边。' }))
    .toMatchObject({ name: '阿芙', cp: '白银之城', source: 'auto' })
  expect(await wb().recordGeneratedCharacter({ pos: 'A portrait of Afu (Silver Palace), Silver Palace.' }))
    .toMatchObject({ name: 'Afu', cp: 'Silver Palace' })
  expect(await wb().recordGeneratedCharacter({ pos: layout('Iris, Moonlit Harbor. Soft light.', 'Iris. Short hair.') }))
    .toMatchObject({ name: 'Iris', cp: 'Moonlit Harbor', tg: [] })
  expect(await wb().recordGeneratedCharacter({ pos: '芙蕊（夜航纪事），蓝发。' }))
    .toMatchObject({ name: '芙蕊', cp: '夜航纪事' })
  await load(Array.from({ length: 100 }, (_, i) => ({ ...custom(i), source: 'preset' })))
  const before = structuredClone(items())
  expect(await wb().recordGeneratedCharacter({ lock: 'silver hair, blue eyes', pos: 'Long silver hair.' })).toBeUndefined()
  expect(items()).toEqual(before)
})

it('saves every distinct named person once, preserving descriptions and skipping absent people', async () => {
  const [reimu, marisa, sakuya] = items()
  const lock = [reimu, sakuya].map(wb().charLockText).join('\n')
  const pos = layout(reimu.tr + '. ' + marisa.tr, 'Hakurei Reimu (Touhou). Black hair.',
    'Kirisame Marisa. A long braid.')
  await wb().recordGeneratedCharacter({ lock, pos })
  expect([reimu.useCount, marisa.useCount, sakuya.useCount]).toEqual([1, 1, 0])
  await wb().recordGeneratedCharacter({ pos: 'Kirisame Marisa and Hakurei Reimu from Touhou.' })
  expect([reimu.useCount, marisa.useCount, sakuya.useCount]).toEqual([2, 2, 0])
  expect(items()).toHaveLength(50)
  expect(await wb().recordGeneratedCharacter({ pos: 'W (Arknights), Arknights.' })).toMatchObject({ name: 'W' })
})

it('uses a selected id only to disambiguate cards with the same name and series', async () => {
  const a = items()[1]
  const b = { ...a, id: 'alt', source: 'custom', raw: a.tr + ', silver hair' }
  await load([a, b])
  const pos = layout(a.tr, 'Kirisame Marisa in a black dress.')
  expect(await wb().recordGeneratedCharacter({ pos })).toBeUndefined()
  expect(await wb().recordGeneratedCharacter({ pos, charIds: ['alt'] })).toBe(items()[1])
  expect(items()[1].raw).toBe(b.raw)
  expect(items()[0].favorite).toBe(false)
})

it('rechecks the identity when a card is edited during generation and never overwrites its new identity', async () => {
  const a = 'Aster (Luna Harbor), Luna Harbor', b = 'Beryl (Sun Cove), Sun Cove'
  await load([{ ...custom(1), tr: a, raw: a }, { ...custom(2), tr: b, raw: b }])
  page.fetch = async (path, init) => {
    if (path === '/__wb_char_img') return Response.json({ ok: true, img: JSON.parse(String(init?.body)).id + '.jpg' })
    return Response.json({ ok: true, data: stored() })
  }
  await wb().loadLocalChars()
  const lock = pick(items()[0]) + '\n' + b
  typeLock(lock)
  const charIds = Reflect.get(page, 'charOutputIds')(lock)
  wb().openCharEditor(items()[1])
  field('charContent').value = '改过的描述'
  submit()
  click('#btnCharClear')
  const pos = layout('Pair.', a, 'A woman in a red coat.')
  Reflect.get(page, 'captureCharOutput')({ lock, charIds, pos }, ['/view?filename=pair.png'], Promise.resolve([]))
  await vi.waitFor(() => expect(stored().items.map((c: Card) => [c.raw, c.favorite, c.img]))
    .toEqual([[a, true, 'c1.jpg'], ['改过的描述', false, '']]))
  expect(wb().cfg.charLock).toBe('')
})

it('clears the remembered card on button and manual clear, including after a temporary edit', () => {
  for (const clear of [() => click('#btnCharClear'), () => typeLock('')]) {
    const card = items()[0]
    const text = pick(card)
    typeLock(text + ', swimsuit')
    expect(wb().activeCharId(field('charLock').value)).toBe(card.id)
    clear()
    expect(wb().activeCharId(text)).toBe('')
    wb().openCharEditor(card)
    field('charContent').value = text + ', new'
    submit()
    expect(field('charLock').value).toBe('')
    expect(wb().cfg.charLock).toBe('')
  }
})

it('saves one verbatim field, reparses the trigger and immediately syncs the locked card', async () => {
  const card = items().find(c => c.name === '初音未来')!
  const text = pick(card)
  page.openDrawerByView('char')
  wb().openCharEditor(card)
  expect(field('charContent').value).toBe(text)
  expect(field('charFromLock').hidden).toBe(true)
  expect(field('charDelete').hidden).toBe(false)
  const raw = '  aster_(luna)，luna,\nblack_coat,  red eyes, red eyes  '
  field('charContent').value = raw
  submit()
  expect(card).toMatchObject({ source: 'custom', raw, tr: 'aster (luna), luna',
    tg: ['black coat', 'red eyes', 'red eyes'], useCount: 1 })
  expect(wb().cfg.charLock).toBe(raw)
  expect(field('charLock').value).toBe(raw)
  expect(wb().activeCharId(raw)).toBe(card.id)
  expect(document.querySelector('#charGrid .locked .mono')?.textContent).toBe(raw)
  expect(wb().searchChars('black coat')[0]).toBe(card)
  typeLock('')
  expect(pick(card)).toBe(raw)
  await wb().recordGeneratedCharacter({ lock: card.tr + ', swimsuit' })
  expect(card).toMatchObject({ raw, tg: ['black coat', 'red eyes', 'red eyes'], favorite: true })
  await wb().loadLocalChars()
  expect(items().find(c => c.id === card.id)?.raw).toBe(raw)
})

it('fills a new card from the lock and detects an already locked description without a remembered id', () => {
  const raw = '  星沙，白发\nsilver_hair,  blue coat  '
  typeLock(raw)
  page.openDrawerByView('char')
  click('#btnCharNew')
  expect(field('charFromLock').hidden).toBe(false)
  expect(field('charDelete').hidden).toBe(true)
  click('#charFromLock')
  expect(field('charContent').value).toBe(raw)
  submit()
  const card = items().at(-1)!
  expect(card).toMatchObject({ raw, name: '星沙', tr: '', source: 'custom', group: '原创' })
  expect(wb().activeCharId(raw)).toBe('')
  wb().openCharEditor(card)
  field('charContent').value = '星沙，深蓝短发'
  submit()
  expect(field('charLock').value).toBe('星沙，深蓝短发')
})

it('uses the original proxy base and last generated image in the browser fallback', async () => {
  const pos = 'Aster (Luna Harbor), Luna Harbor, silver hair, black coat'
  const src = 'http://localhost:4321/comfy/view?filename=last.png'
  const decode = vi.fn()
  const image = page.Image
  Object.assign(page, { Image: class {
    width = 400
    height = 200
    src = ''
    async decode() { decode(this.src) }
  } })
  try {
    const thumb = 'data:image/jpeg;base64,AAAA'
    vi.spyOn(page.HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as unknown as CanvasRenderingContext2D)
    vi.spyOn(page.HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(thumb)
    const capture = Reflect.get(page, 'captureCharOutput')
    capture({ lock: '', pos, raw: 'http://localhost:8188', base: 'http://localhost:4321/comfy' },
      ['/view?filename=first.png', '/view?filename=last.png'], Promise.resolve([]))
    await vi.waitFor(() => expect(stored().items.at(-1).img).toBe(thumb))
    expect(decode).toHaveBeenCalledExactlyOnceWith(src)
    expect(stored().items.at(-1)).toMatchObject({ tr: 'Aster (Luna Harbor), Luna Harbor', favorite: true, source: 'auto', group: '自动缓存' })
  } finally { page.Image = image }
})

it('keeps browser-only items and thumbnails when an empty proxy first becomes available', async () => {
  const raw = '黑发，金瞳'
  await load([{ id: 'hero', name: '主角', raw, img: 'data:image/jpeg;base64,AAAA' }])
  const posted: string[] = []
  page.fetch = async (path, init) => {
    if (init?.body) posted.push(String(path))
    if (path === '/__wb_char_img') return Response.json({ ok: true, img: 'hero.jpg' })
    return Response.json({ ok: true, data: { v: 1, groups: ['原创'], items: [], seeded: false } })
  }
  await wb().loadLocalChars()
  expect(posted).toEqual(['/__wb_char_img', '/__wb_chars'])
  expect(stored().items).toHaveLength(1)
  expect(stored().items[0]).toMatchObject({ id: 'hero', raw, img: 'hero.jpg' })
})

it('updates the latest cover and favorite without copying temporary edits into selected or pasted cards', async () => {
  page.localStorage.removeItem('wb_local_chars')
  let disk = { v: 1, groups: ['原创'], items: [] as Card[], seeded: false }
  let saves = 0, images = 0
  page.fetch = async (path, init) => {
    if (path === '/__wb_char_img') return Response.json({ ok: true, img: 'pic.jpg?t=' + ++images })
    if (path !== '/__wb_chars') return Response.error()
    if (init?.body) { disk = JSON.parse(String(init.body)); saves++ }
    return Response.json({ ok: true, data: disk })
  }
  await wb().loadLocalChars()
  expect(saves).toBe(1)
  expect(disk.seeded).toBe(true)
  expect(stored()).toEqual(disk)
  const card = items().find(c => c.name === '雷电将军')!
  const tg = [...card.tg]
  const text = pick(card)
  const lock = text + ', swimsuit'
  typeLock(lock)
  const viewUrl = '/view?filename=image.png'
  await wb().recordGeneratedCharacter({ lock, pos: lock, charId: wb().activeCharId(lock), viewUrl })
  expect(disk.items.find(c => c.id === card.id)).toMatchObject({
    raw: '', tg, img: 'pic.jpg?t=1', favorite: true, useCount: 2,
  })
  await wb().recordGeneratedCharacter({ lock: 'raiden_shogun，genshin impact, white coat',
    pos: 'Raiden Shogun from Genshin Impact in a white coat.', viewUrl })
  expect(card).toMatchObject({ raw: '', tg, img: 'pic.jpg?t=2', favorite: true, useCount: 3 })
  const raw = '微光 (潮汐港), 潮汐港, silver_hair, long coat'
  typeLock(raw)
  const captured = await wb().recordGeneratedCharacter({ lock: raw, pos: raw, charId: card.id, viewUrl })
  expect(captured).toMatchObject({ tr: '微光 (潮汐港), 潮汐港', tg: [], group: '自动缓存', source: 'auto', favorite: true, img: 'pic.jpg?t=3' })
  expect(wb().cfg.charLock).toBe(raw)
  expect(wb().charMatches('常用', '')).toContain(captured)
  expect(disk.groups).toContain('自动缓存')
  expect(disk.groups).not.toContain('常用')
  expect(disk.items).toHaveLength(51)
  const matched = await wb().recordGeneratedCharacter({ lock: raw, pos: raw, viewUrl })
  expect(matched).toBe(captured)
  expect(matched.img).toBe('pic.jpg?t=4')
  expect(images).toBe(4)
  const beforeReload = saves
  disk.items = []
  await wb().loadLocalChars()
  expect(stat()).toBe(0)
  expect(saves).toBe(beforeReload)
  const known = await wb().recordGeneratedCharacter({ lock: 'hakurei reimu, touhou, white coat' })
  expect(known).toMatchObject({ source: 'auto', name: '博丽灵梦', tg: ['white coat'], group: '东方Project' })
})
