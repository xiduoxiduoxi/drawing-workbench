import { readFileSync } from 'node:fs'
import { Script, type Context } from 'node:vm'
import { vi } from 'vitest'
import { bootstrapWorkbench } from '@/app/bootstrap'

declare const jsdom: { window: Window & typeof globalThis; getInternalVMContext(): Context }
export const page = jsdom.window

export function bootPage() {
  const html = readFileSync('index.html', 'utf8')
  document.body.innerHTML = html.split('<body>')[1].split('</body>')[0]
  class Observer { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', Observer)
  Object.assign(page, { ResizeObserver: Observer, structuredClone, fetch: async () => ({ ok: false }) })
  for (const [, filename] of html.matchAll(/<script src="((?:data|js)\/[^"]+\.js)"/g)) {
    new Script(readFileSync(filename, 'utf8'), { filename }).runInContext(jsdom.getInternalVMContext())
  }
  bootstrapWorkbench(page)
}

export function disposePage() {
  page.__WB_MODERN__?.dispose()
  vi.unstubAllGlobals()
}
