import { afterAll, beforeAll, expect, it } from 'vitest'
import { bootPage, disposePage, page } from '../legacyPage'

beforeAll(bootPage)
afterAll(disposePage)

const first = 'unet:current.safetensors'
const second = 'unet:second.safetensors'
const otherFirst = { sel: 'unet:inactive.safetensors', steps: 20, cfg: 2 }
const pair = {
  base: 'unet:old-first.safetensors', sampleStage: 2, pass2Moss: true,
  pass2: { enabled: true, sel: 'unet:old-second.safetensors', steps: 21, denoise: 0.45 },
}

it.each([
  { name: 'fixed', current: { enabled: true, sel: second }, image: pair },
  { name: 'follow first', current: { enabled: true, sel: '' }, image: pair },
  { name: 'disabled', current: { enabled: false, sel: second, otherFirst }, image: pair },
  { name: 'first output', current: undefined, image: { ...pair, sampleStage: 1 } },
  { name: 'independent encoders', current: {
    enabled: true, sel: second, clipType: 'other', clip: 'second-clip', vae: 'second-vae',
  }, image: pair },
  { name: 'direct image', current: { enabled: true, sel: second, otherFirst }, image: { sampleStage: 'direct' } },
])('keeps active models and sampling mode on prompt backfill ($name)', ({ current, image }) => {
  const wb: {
    cfg: { comfy: { sel: string; pass2?: object }; seed: number }
    ST: { caption: string; neg: string[] }
    cfxCur(): { comfy: { sel: string; pass2?: object } }
    syncCfxForm(): void
    openLightbox(items: { full: string; meta: object }[], at: number): void
  } = Reflect.get(page, 'WB')
  Object.assign(wb.cfg.comfy, { arch: 'mossSft', sel: first, pass2: current })
  wb.syncCfxForm()
  const meta = { ...image, pos: 'Blue sailboat', neg: 'blue tint', seed: 42, steps: 11, cfg: 1 }
  wb.openLightbox([{ full: 'about:blank', meta }], 0)
  page.document.getElementById('lbBackfill')!.click()

  expect(wb.ST.caption).toBe(meta.pos)
  expect(wb.ST.neg).toContain(meta.neg)
  expect(wb.cfg.seed).toBe(meta.seed)
  for (const c of [wb.cfg.comfy, wb.cfxCur().comfy]) {
    expect(c.sel).toBe(first)
    if (current) expect(c.pass2).toMatchObject(current)
    else expect(c.pass2).toBeUndefined()
    if (current?.enabled && image === pair) {
      expect(c.pass2).toMatchObject({ steps: pair.pass2.steps, denoise: pair.pass2.denoise })
    }
  }
  for (const id of ['ckpt', 'cfxModel']) {
    expect(page.document.querySelector<HTMLSelectElement>('#' + id)!.value).toBe(first)
  }
  for (const id of ['pass2On', 'cfxPass2']) {
    expect(page.document.querySelector<HTMLInputElement>('#' + id)!.checked).toBe(!!current?.enabled)
  }
  if (current?.enabled) {
    for (const id of ['pass2Model', 'cfxPass2Model']) {
      expect(page.document.querySelector<HTMLSelectElement>('#' + id)!.value).toBe(current.sel)
    }
  }
  expect(pair.pass2.sel).toBe('unet:old-second.safetensors')
})
