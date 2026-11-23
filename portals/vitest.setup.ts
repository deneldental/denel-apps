import '@testing-library/jest-dom'
import { configure } from '@testing-library/dom'

// Testing Library waits 1000 ms for a `waitFor` / `findBy*` condition by default. Under a full
// parallel run a busy machine can take longer than that to render, and the test then fails although
// the condition would have become true (seen 2026-10-30: crm-automations-section "Save CRM policies"
// enabled, timed out once in the full run, passed alone). This only lengthens the wait for something
// that happens; a passing test does not wait longer.
configure({ asyncUtilTimeout: 5000 })
