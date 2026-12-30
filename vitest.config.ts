import { realpathSync } from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vitest/config'

const root = realpathSync(new URL('.', import.meta.url))

export default defineConfig({
  root,
  resolve: { alias: { '@': path.resolve(root, 'src') } },
  // Vitest also derives its file allowlist from the launch directory, which may be a junction.
  server: { fs: { allow: [root] } },
  test: {
    root,
    environment: 'jsdom',
    include: ['tests/**/*.test.{ts,tsx}', 'tests/st-extension/**/*.test.js'],
    restoreMocks: true,
  },
})
