import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.test.ts'],
    // Tests run with Doppler `dev` injected (scripts/dev-local.mjs): never with
    // real-recipient SMS on and never with a redirect phone. These three are a
    // convenience, not the protection: Hubtel, R2 and Resend are also saved in the
    // owner's database (clinic_settings), and a test that reaches a sender
    // unmocked is "simulated" (texts no one) only when it runs as development;
    // otherwise `env` throws before anything is sent. The protection is
    // tests/setup-no-network.ts below.
    // Every e-mail send reads RESEND_API_KEY from the environment, so a test
    // that reaches a real sender unmocked sends nothing. A test that needs a key
    // passes a fake one itself.
    env: {
      SMS_DEV_SEND_TO_REAL_RECIPIENTS: '',
      SMS_REDIRECT_PHONE: '',
      RESEND_API_KEY: '',
    },
    // No test reaches a real provider (Hubtel, Resend, R2, Google, Cloudinary,
    // Sentry, QStash/Upstash): the setup file makes `fetch` and node's http(s)
    // request throw for those hosts. A test that stubs `fetch` itself replaces
    // the wrapper. tests/unit/no-network-guard.test.ts proves it.
    setupFiles: ['./tests/setup-no-network.ts'],
    // Integration tests run many sequential queries against the remote dev DB
    // (Neon); the 5s default is not enough once network latency is in the mix.
    // 60s (was 30s) absorbs Neon serverless cold-starts after the branch has
    // been idle — the first query of a run can spike to 20s+ before the
    // compute wakes. Unit tests are unaffected — they finish in milliseconds.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Run test FILES one at a time. The integration suite hits one shared
    // remote DB, and `concurrency.test.ts` deliberately holds row locks across
    // two transactions — running other files in parallel saturates the DB and
    // makes those lock-waits flake on timeout. Files are sequential; tests
    // within a file still run fast.
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      include: ['src/lib/**/*.ts', 'src/routes/**/*.ts'],
    },
  },
})
