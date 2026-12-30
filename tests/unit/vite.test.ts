// @vitest-environment node
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { build, createServer, normalizePath } from 'vite'
import { afterEach, expect, it } from 'vitest'

const root = realpathSync(new URL('../../', import.meta.url))
const source = readFileSync(path.join(root, 'index.html'), 'utf8')
const config = { configFile: path.join(root, 'vite.config.ts'), logLevel: 'error' } as const

const initialCwd = process.cwd()
afterEach(() => {
  if (process.cwd() !== initialCwd) process.chdir(initialCwd)
})

function classicScripts(html: string) {
  return Array.from(html.matchAll(/<script\s+src="\/?((?:js|data)\/[^"]+\.js)"[^>]*>/g), m => m[1])
}

function checkPage(html: string) {
  expect(classicScripts(html)).toEqual(classicScripts(source))
  const js = classicScripts(html).filter(src => src.startsWith('js/'))
  expect(js).toHaveLength(21)
  expect(js[js.indexOf('js/drawers.js') - 1]).toBe('js/char-presets.js')
  expect(classicScripts(html).filter(src => src.startsWith('data/'))).toHaveLength(8)
  expect(html).toContain('<header id="wb-topbar-root" class="topbar-host"></header>')
  expect(html).not.toContain('id="btnTheme"')
  expect(html).toMatch(/<link rel="stylesheet" href="\/?app\.css"/)
  expect(html).toContain('<div id="wb-react-root"></div>')
  expect(html.match(/\bid="[^"]+"/g)).toEqual(source.match(/\bid="[^"]+"/g))
}

function checkImages(css: string, inlinedSvgOk = false) {
  for (const name of ['lake-day.png', 'lake-night.png', 'ripples.svg']) {
    const file = 'assets/' + name
    if (inlinedSvgOk && name === 'ripples.svg') {
      expect(css).toMatch(/assets\/ripples\.svg|data:image\/svg\+xml/)
    } else {
      expect(css).toContain(file)
    }
    expect(readFileSync(path.join(root, file)).length).toBeGreaterThan(0)
  }
}

it('serves the original page and background files in development', async () => {
  const server = await createServer({
    ...config,
    server: { middlewareMode: true, hmr: false, watch: null, preTransformRequests: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  try {
    expect(server.config.root).toBe(normalizePath(root))
    const html = await server.transformIndexHtml('/index.html', source)
    checkPage(html)
    expect(html).toContain('/src/main.tsx')
    const css = await server.transformRequest('/app.css?direct')
    checkImages(css?.code ?? '', true)
  } finally {
    await server.close()
  }
}, 30000)

it('bundles only the modern entry and leaves the classic assets live', async () => {
  const result = await build({ ...config, build: { write: false } })
  const bundle = Array.isArray(result) ? result[0] : result
  if (!('output' in bundle)) throw new Error('Expected a single Vite build')
  const index = bundle.output.find(file => file.fileName === 'index.html')
  if (index?.type !== 'asset') throw new Error('Missing index.html')
  const html = String(index.source)
  checkPage(html)
  checkImages(readFileSync(path.join(root, 'app.css'), 'utf8'))
  const entry = bundle.output.find(file => file.type === 'chunk' && file.isEntry)
  expect(entry?.fileName).toMatch(/^assets\/.+\.js$/)
  expect(html).toContain('src="/' + entry?.fileName + '"')
  expect(html).toMatch(/<script type="module"/)
  expect(html).not.toContain('/src/main.tsx')
  const styles = bundle.output.filter(file => file.type === 'asset' && file.fileName.endsWith('.css'))
  expect(styles.length).toBeGreaterThan(0)
  const css = styles.map(file => file.type === 'asset' ? String(file.source) : '').join('\n')
  expect(css).toContain('.wb-topbar')
  expect(css).toContain('/assets/lake-day.png')
  expect(css).toContain('/assets/lake-night.png')
  expect(css).not.toContain('/assets/assets/')
  expect(bundle.output.some(file => /\blake-(day|night).*\.png$/.test(file.fileName))).toBe(false)
  for (const file of bundle.output) {
    if (file.type === 'asset' && file.fileName.endsWith('.css')) {
      expect(String(file.source)).not.toMatch(/\.fixed\s*\{|box-sizing:\s*border-box/)
    }
  }
}, 30000)
