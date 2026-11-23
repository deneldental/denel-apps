import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Most of the HR app's tests are for the pure decision logic behind its screens (what a role may be
// offered, when a first password is needed, ...), so a plain Node environment is the default. A
// test that needs a DOM (T1 / 6-6: the Sessions tab, the staff list's status and Delete controls,
// My profile's devices) is a `.test.tsx` file that opts in with `// @vitest-environment jsdom` on
// its first line; the setup file loads Testing Library only there, so the Node tests stay fast.
export default defineConfig({
  plugins: [react()],
  resolve: {
    // One React for the app and `@denel/ui` (and its radix deps), as in the portal's config:
    // otherwise radix hooks meet a null dispatcher in jsdom.
    dedupe: ['react', 'react-dom'],
    alias: { '@': resolve(__dirname, 'src') },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['./vitest.setup.ts'],
  },
})
