import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

// The emulator smoke (docs/SMOKE.md), apart from `npm test`: it needs a booted emulator with the APK.
export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  resolve: {
    alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['smoke/**/*.smoke.ts'],
    testTimeout: 150_000,
    hookTimeout: 120_000,
  },
})
