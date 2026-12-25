import { realpathSync } from 'node:fs'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type ProxyOptions } from 'vite'

const root = realpathSync(new URL('.', import.meta.url))
// Vite 7 resolves esbuild output keys relative to cwd, which can be on a junction's other drive.
const cwd = process.cwd()
if (cwd !== root && realpathSync(cwd) === root) process.chdir(root)

const backend = new URL('http://127.0.0.1:8200')
const routes = ['/comfy_r/', '/comfy', '/relay', '/__wb_', '/api/agent/']

const proxy: ProxyOptions = {
  target: backend.origin,
  configure(server) {
    server.on('proxyReq', (outgoing, request) => {
      outgoing.setHeader('Host', backend.host)
      const origin = request.headers.origin
      if (origin === 'http://127.0.0.1:5173' || origin === 'http://localhost:5173') {
        outgoing.setHeader('Origin', backend.origin)
      }
    })
  },
}

export default defineConfig({
  root,
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'workbench-classic-page',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          // Keep the unbuilt page usable without a TSX loader. Only Vite adds the module.
          // The Python server supplies the original stylesheet, images and ordered scripts.
          return {
            html: html.replace(
              /<(script src="(?:data|js)\/[^"]+\.js"|link rel="stylesheet" href="app\.css")>/g,
              '<$1 vite-ignore>',
            ),
            tags: [{ tag: 'script', attrs: { type: 'module', src: '/src/main.tsx' }, injectTo: 'body' }],
          }
        },
      },
    },
  ],
  resolve: { alias: { '@': path.resolve(root, 'src') } },
  css: {
    postcss: {
      plugins: [{
        postcssPlugin: 'workbench-static-lakes',
        // Keep the proxy's two live URLs out of Vite's asset rewrite pass.
        prepare() {
          const restore: Array<() => void> = []
          return {
            Once(sheet) {
              sheet.walkDecls('--lake', declaration => {
                const url = declaration.value
                if (!/^url\(["']?\/assets\/lake-(day|night)\.png["']?\)$/.test(url)) return
                restore.push(() => { declaration.value = url })
                declaration.value = 'none'
              })
            },
            OnceExit() { for (const reset of restore) reset() },
          }
        },
      }],
    },
  },
  build: { outDir: 'dist' },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: Object.fromEntries(routes.map(route => [route, proxy])),
  },
})
