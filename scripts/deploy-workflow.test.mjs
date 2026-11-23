/**
 * Tests for .github/workflows/deploy.yml (G11, F13). Run with:
 *
 *   pnpm run test:deploy-workflow
 *
 * Production deploys by hand only: a push to `main` runs the quality gates and stops; the
 * "Run workflow" button on `main` is the one way to production. Staging still deploys on every push to
 * `staging`. A mistake in a condition here is invisible until the day it matters (a deploy that did
 * not run, or one that ran on a push nobody meant to ship), so the shape of the workflow is pinned.
 *
 * The workflow is read as text, job by job: no YAML parser is needed for conditions this plain, and
 * it keeps the test free of dependencies.
 */

import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

// DEPLOY_WORKFLOW_FILE points the test at another copy of the workflow: that is how a mutated copy,
// kept outside the repository, proves that each assertion below fails when the thing it pins is broken.
const WORKFLOW =
  process.env.DEPLOY_WORKFLOW_FILE ??
  join(dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows', 'deploy.yml')
const text = readFileSync(WORKFLOW, 'utf8')

/** The text of one top-level job (from its `  name:` line to the next job). */
function job(name) {
  const lines = text.split('\n')
  const start = lines.findIndex((l) => l === `  ${name}:`)
  assert.ok(start >= 0, `no job called "${name}" in deploy.yml`)
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}[A-Za-z0-9_-]+:$/.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

/** The `needs:` of a job, as a list of job names. */
function needs(name) {
  const m = job(name).match(/^ {4}needs: \[([^\]]*)\]$/m)
  assert.ok(m, `job "${name}" has no needs: [...]`)
  return m[1]
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean)
}

/** The `if:` of a job, as written. */
function condition(name) {
  const m = job(name).match(/^ {4}if: (.+)$/m)
  assert.ok(m, `job "${name}" has no if:`)
  return m[1]
}

const onlyOnPushToStaging = "github.event_name == 'push' && github.ref_name == 'staging'"
const onlyOnManualRunOnMain = "github.event_name == 'workflow_dispatch' && github.ref_name == 'main'"

describe('how the workflow is started', () => {
  const on = text.slice(text.indexOf('\non:'), text.indexOf('\nconcurrency:'))

  it('runs on pushes to main and staging, on pull requests, and by hand', () => {
    assert.match(on, /push:\n\s+branches: \[main, staging\]/)
    assert.match(on, /pull_request:\n\s+branches: \[main, staging, dev\]/)
    assert.match(on, /^ {2}workflow_dispatch:$/m)
  })

  it('never cancels a manual run, and keeps manual and automatic runs in separate groups', () => {
    assert.match(
      text,
      /concurrency:\n {2}group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}-\$\{\{ github\.event_name == 'workflow_dispatch' && 'manual' \|\| 'auto' \}\}\n {2}cancel-in-progress: \$\{\{ github\.event_name != 'workflow_dispatch' \}\}/
    )
  })
})

describe('production', () => {
  it('the backend reaches production only from a manual run on main', () => {
    assert.equal(condition('deploy-backend-production'), onlyOnManualRunOnMain)
  })

  it('the backend deploy still waits for the quality gates and the schema-drift check', () => {
    assert.match(job('deploy-backend-production'), /^ {4}needs: \[check, schema-drift, changes\]$/m)
  })

  it('the frontends and the website go out on a push to staging, or a manual run on main — nothing else', () => {
    const expected = (what) =>
      `((${onlyOnPushToStaging}) || (${onlyOnManualRunOnMain})) && ${what}`
    assert.equal(
      condition('deploy-frontends'),
      expected("needs.changes.outputs.frontend_matrix != '{\"include\":[]}'")
    )
    assert.equal(condition('deploy-website'), expected("needs.changes.outputs.website == 'true'"))
  })

  it('no job deploys because of a push to main', () => {
    for (const name of ['deploy-backend-production', 'deploy-frontends', 'deploy-website']) {
      assert.doesNotMatch(
        condition(name),
        /github\.event_name == 'push' && github\.ref_name == 'main'/,
        `${name} must not run on a push to main`
      )
      assert.doesNotMatch(condition(name), /github\.event_name == 'push'(?! && github\.ref_name == 'staging')/)
    }
  })
})

describe('staging stays automatic', () => {
  for (const name of ['deploy-backend-staging', 'migrate-staging']) {
    it(`${name} runs on a push to staging that changed the backend`, () => {
      assert.equal(
        condition(name),
        `${onlyOnPushToStaging} && needs.changes.outputs.backend == 'true'`
      )
    })
  }

  it('the post-deploy smoke tests run for staging pushes only', () => {
    for (const name of ['e2e-smoke', 'e2e-smoke-pwa', 'e2e-smoke-reports']) {
      assert.match(condition(name), /github\.event_name == 'push' && github\.ref_name == 'staging'$/)
    }
  })
})

describe('a manual run has no diff, so it builds everything', () => {
  const changes = job('changes')

  it('reports the backend and the website as changed', () => {
    assert.match(changes, /website: \$\{\{ github\.event_name == 'workflow_dispatch' && 'true' \|\| steps\.filter\.outputs\.website \}\}/)
    assert.match(changes, /backend: \$\{\{ github\.event_name == 'workflow_dispatch' && 'true' \|\| steps\.filter\.outputs\.backend \}\}/)
  })

  it('does not ask the path filter (there is nothing to compare against)', () => {
    assert.match(changes, /id: filter\n {8}if: github\.event_name != 'workflow_dispatch'/)
  })

  it('puts every frontend in the build matrix', () => {
    assert.match(changes, /ALL: \$\{\{ github\.event_name == 'workflow_dispatch' \}\}/)
    for (const app of ['portal', 'team', 'patient', 'reports', 'hr']) {
      assert.match(changes, new RegExp(`\\[\\[ "\\$ALL" == 'true' \\|\\| "\\$\\{\\{ steps\\.filter\\.outputs\\.${app} \\}\\}" == 'true' \\]\\] && apps\\+=`))
    }
  })
})

describe('the checks a manual deploy must not skip', () => {
  const check = job('check')

  it('keeps the lint ratchet, the contract audit and its self-test as hard gates', () => {
    for (const step of [
      'Lint ratchet (no new warnings)',
      'API contract audit — self-test',
      'API contract audit (backend ↔ frontend)',
      'Deploy workflow — self-test',
    ]) {
      assert.ok(check.includes(`- name: ${step}`), `the quality gates lost the step "${step}"`)
    }
    assert.doesNotMatch(check, /continue-on-error: true/)
    assert.doesNotMatch(job('schema-drift'), /continue-on-error: true/)
  })

  it('does not condition the gates on how the run was started', () => {
    assert.doesNotMatch(check, /^ {4}if:/m)
    assert.doesNotMatch(job('schema-drift'), /^ {4}if:/m)
  })
})

describe('the production environment file', () => {
  const production = job('deploy-backend-production')

  it('refuses to restart the container without the keys the backend needs to start', () => {
    const m = production.match(/for required in ([A-Z_ ]+); do/)
    assert.ok(m, 'the required-key loop is gone')
    const keys = m[1].trim().split(/\s+/)
    for (const key of [
      'DATABASE_URL',
      'BETTER_AUTH_SECRET',
      'BETTER_AUTH_URL',
      'ALLOWED_ORIGINS',
      'PRIVATE_FILE_REF_SECRET',
      'PORTAL_URL', // F13
      'PATIENT_PORTAL_URL', // F13
    ]) {
      assert.ok(keys.includes(key), `${key} is no longer required before the container restarts`)
    }
  })

  it('removes the rendered file from the runner whatever happens', () => {
    assert.match(production, /- name: Remove rendered env file from runner\n {8}if: always\(\)/)
  })
})

// Audit 2 of the production walk (L2-3, L2-4, L2-5). The migrate-first order is the most important
// deploy change of that round, and nothing pinned it: four mutated copies of the workflow (staging
// deploy no longer waiting for its migration, production migrating after `up -d`, a failed migration
// leaving the new .env in place, the smoke jobs not waiting for the backend) all passed.
describe('staging: the database is migrated before the new backend serves', () => {
  it('the Render deploy waits for the staging migration', () => {
    assert.ok(
      needs('deploy-backend-staging').includes('migrate-staging'),
      'deploy-backend-staging must need migrate-staging, or Render can start the new image on an unmigrated database'
    )
  })

  for (const name of ['e2e-smoke', 'e2e-smoke-pwa']) {
    it(`${name} waits for the backend deploy AND the migration, and does not run when the migration failed`, () => {
      const waitsFor = needs(name)
      assert.ok(
        waitsFor.includes('deploy-backend-staging'),
        `${name} must need deploy-backend-staging`
      )
      assert.ok(waitsFor.includes('migrate-staging'), `${name} must need migrate-staging`)
      // A job that is skipped is not a failure: with the backend deploy skipped by a failed migration,
      // the smoke tests would run against the OLD backend and go green. The refusal is stated.
      assert.match(condition(name), /needs\.migrate-staging\.result != 'failure'/)
      assert.match(condition(name), /!contains\(needs\.\*\.result, 'failure'\)/)
    })
  }
})

describe('production: migrate, then switch (the order of the deploy script)', () => {
  const production = job('deploy-backend-production')
  const at = (needle, from = 0) => {
    const i = production.indexOf(needle, from)
    assert.ok(i >= 0, `"${needle}" is no longer in the production deploy`)
    return i
  }
  const PULL = 'docker compose pull backend'
  const MIGRATE = 'docker compose run --rm backend node migrate.mjs'
  const UP = 'docker compose up -d'

  /** The text of a shell function defined in the script, from its name to its closing brace. */
  function shellFunction(name) {
    const start = at(`${name}() {`)
    const end = production.indexOf('\n            }', start)
    assert.ok(end > start, `${name}() is not closed`)
    return production.slice(start, end)
  }

  it('the migrations run between the pull and the first `up -d`', () => {
    const pull = at(PULL)
    const migrate = at(MIGRATE)
    const up = at(UP, pull)
    assert.ok(pull < migrate, 'the migrations must not run before the new image is pulled')
    assert.ok(migrate < up, 'the migrations must run before the new container starts, not after')
    // …and nothing started the new container before the pull either.
    assert.equal(production.slice(0, pull).includes(UP), false)
  })

  it('the environment file is replaced before any of those steps, so each of them can fail into a restore', () => {
    assert.ok(at('install -m 600 merged.env .env') < at('docker compose config'))
    assert.ok(at('docker compose config') < at(PULL))
  })

  it('the restore puts the previous .env back and stops the deploy with exit 1', () => {
    const restore = shellFunction('restore_env_and_exit')
    assert.match(restore, /install -m 600 "\.env\.bak\.\$TS" \.env/)
    assert.match(restore, /exit 1$/)
  })

  it('a failed migration restores .env and exits 1, before the new container starts', () => {
    const branch = production.slice(at(`if ! ${MIGRATE}; then`), at(UP, at(MIGRATE)))
    assert.match(branch, /restore_env_and_exit "migrations failed/)
    assert.equal(branch.includes(UP), false)
  })

  it('every step between replacing .env and the health gate restores it when it fails, the pull included', () => {
    assert.match(production, /docker compose config >\/dev\/null \|\| restore_env_and_exit /)
    assert.match(production, /docker compose pull backend \|\| restore_env_and_exit /)
    assert.match(production, /docker compose up -d \|\| restore_env_and_exit /)
  })

  it('the health gate says what it really does: the .env goes back, the image is not rolled back', () => {
    const gate = production.slice(at('Health gate.'), at('RBAC + admin seed'))
    assert.match(gate, /restoring the previous \.env; the image is not rolled back/)
    assert.doesNotMatch(gate, /rolling back \.env/)
    // It restores the file, starts the container on it again, and fails the deploy.
    assert.match(gate, /install -m 600 "\.env\.bak\.\$TS" \.env\n\s+docker compose up -d/)
    assert.match(gate, /exit 1/)
  })

  it('the backend image is tagged with the commit as well as `latest`, so a previous image can be named', () => {
    const build = production.slice(
      at('name: Build and push Docker image'),
      at('Install Doppler CLI')
    )
    assert.match(build, /framada-backend:latest/)
    assert.match(build, /framada-backend:\$\{\{ github\.sha \}\}/)
  })
})

// ── The test folders are typechecked (T1 / 6-15) ─────────────────────────────
// The tsconfigs of portal, hr, team, reports and app-kit include only `src`, so no `typecheck`
// looked at their tests: a mock that no longer matched the code passed every gate (audit 6 found 30
// errors in the portal's tests and a vacuous test that compared `undefined` with `undefined`).
describe('the test folders are typechecked', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const read = (path) => readFileSync(join(root, path), 'utf8')
  const PACKAGES = {
    portals: 'tests',
    hr: 'tests',
    team: 'tests',
    reports: 'tests',
    'packages/app-kit': 'tests/**/*',
  }

  it('the quality gates run `pnpm typecheck:tests`, once, as a hard step', () => {
    const check = job('check')
    assert.ok(
      check.includes('- name: Typecheck — tests (portal, hr, team, reports, app-kit)'),
      'the quality gates lost the step that typechecks the test folders'
    )
    assert.equal(check.split('run: pnpm typecheck:tests').length - 1, 1)
    assert.doesNotMatch(check, /typecheck:tests[^\n]*\n\s+continue-on-error/)
  })

  it('the root script runs the turbo task, and turbo knows the task', () => {
    assert.equal(
      JSON.parse(read('package.json')).scripts['typecheck:tests'],
      'turbo run typecheck:tests'
    )
    assert.match(read('turbo.json'), /"typecheck:tests": \{\s+"dependsOn": \["\^build"\]/)
  })

  for (const [dir, tests] of Object.entries(PACKAGES)) {
    it(`${dir} has the script, and a tsconfig that includes its tests and its source`, () => {
      const script = JSON.parse(read(`${dir}/package.json`)).scripts['typecheck:tests']
      assert.equal(script, 'tsc -p tsconfig.tests.json --noEmit')
      const config = JSON.parse(read(`${dir}/tsconfig.tests.json`))
      assert.ok(
        config.include.some((entry) => entry === tests || entry === `${tests}/**/*`),
        `${dir}/tsconfig.tests.json does not include ${tests}: ${JSON.stringify(config.include)}`
      )
      assert.ok(config.include.some((entry) => entry === 'src' || entry === 'src/**/*'))
      assert.ok(!(config.exclude ?? []).some((entry) => entry.startsWith('tests')))
    })
  }
})
