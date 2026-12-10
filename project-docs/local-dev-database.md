# Local development database

How the backend gets a database on a developer's machine. Written 2026-10-30 from the scripts as they are
(`backend/scripts/db-local.mjs`, `dev-local.mjs`, `own-postgres.mjs`, `backend/docker-compose.dev.yml`); the scripts win if this
page and they ever differ.

**Why a local database.** The remote Neon dev branch costs 1.5–18 s per authenticated request (the Neon WebSocket driver, not the
network). A local Postgres answers in a few milliseconds, so it is the default for backend work. Production runs Postgres 18 (Neon, Frankfurt; moved from 17 on 2026-12-10, before the first production deploy).

## Two ways to have one

| | Container | A Postgres you run yourself |
|---|---|---|
| What it is | `backend/docker-compose.dev.yml`: `postgres:18-alpine`, container `framada-dev-db`, volume `denel-local_framada-dev-db`, port **5433**, user / password / database `framada` | Any Postgres on this machine (for example a Windows service), with its own role and database |
| Needs | Podman or Docker (`FRAMADA_CONTAINER_ENGINE=podman\|docker` forces one; otherwise Podman is used if installed, else Docker) | Nothing else. No container engine |
| How the scripts find it | By default | Put its **whole URL** in `backend/.db-local-url` (gitignored; one line; blank lines and `#` comments allowed) **or** in the `LOCAL_DATABASE_URL` environment variable. The variable wins. Prefer the file: every terminal reads it at once, whereas a Windows user variable only reaches programs started after it was set |

If neither the variable nor the file is set, the container is used. The Compose project is pinned to `denel-local` (top-level `name:`)
so that another clone's `backend/` Compose project cannot collide with it — never touch containers or volumes that belong to other
projects.

## Commands

All from the repo root. `pnpm --filter backend <script>`:

| Command | Container | Your own Postgres |
|---|---|---|
| `db:local:up` | Starts the container and waits until it accepts connections | Waits until the database answers |
| `db:local:setup` | **First time only.** Runs the migrations, seeds RBAC, seeds the administrator login | Same |
| `dev:local` | Runs the backend (`tsx watch`) on `:3000` against the local database, with every other secret from Doppler `dev` | Same |
| `db:local:down` | Stops the container (the volume, and your data, survive) | Nothing to stop |
| `db:local:reset` | Wipes the volume, then `up` and `setup` | Drops and re-creates its database, then `setup` |

`reset` is destructive. For your own Postgres it refuses anything that is not on this machine (`localhost`, `127.0.0.1`, `::1`; a
`?host=` or `?hostaddr=` in the URL is refused too) and never touches the `postgres` maintenance database; it closes open connections,
so **restart `dev:local` afterwards**. Do it only when you really want an empty system.

## How the backend is pointed at it

`node scripts/dev-local.mjs <command>` (what `dev:local` and `db:local:setup` call) overrides only `DATABASE_URL` (plus
`FRAMADA_LOCAL_DB=1` and `SEED_ADMIN_PASSWORD`) and hands the command to `doppler run --preserve-env=…`, so Doppler `dev` still supplies
every other secret. Three things to know:

- **Read the first line it prints on stderr:** `[dev-local] database: localhost:5434/denel (backend/.db-local-url)`. If that is not the
  database you meant, stop before running anything that writes.
- The flag is `--preserve-env=DATABASE_URL,SEED_ADMIN_PASSWORD,FRAMADA_LOCAL_DB`, **one** comma-separated flag. Passing it twice silently
  drops the first list and the backend ends up on the remote Neon database.
- The command is handed to the shell (`shell: true`): never put `>` or `|` inside a `node -e "…"` argument — cmd treats it as a
  redirect and creates stray files in `backend/`. Write a script file instead.

Plain `pnpm dev` in `backend/` fails (“Backend env validation failed: DATABASE_URL, BETTER_AUTH_SECRET, BETTER_AUTH_URL”) because it
bypasses Doppler. The Neon fallback (no local database) is `cd backend && doppler run -- pnpm dev`.

## The seeded administrator

`db:local:setup` runs `seed-admin.ts`: the e-mail is `SEED_ADMIN_EMAIL` (default `admin@deneldental.com`), the password is
`SEED_ADMIN_PASSWORD` (`dev-local.mjs` supplies a development default when it is not set in the environment). This login signs in to the
portal (`:5173`) and the HR app (`:5176`); it has no staff record, so it cannot use the Team app. In production the seed re-syncs this
password from Doppler on every deploy, so a password changed in My profile is replaced at the next update.

## Running the backend tests against it

From `backend/`: `node scripts/dev-local.mjs vitest run` (the unit and route tests need no database; the integration files do).

- Check the `[dev-local] database:` line first. Real-database files are skipped, not failed, when there is no usable database, so
  read the summary for `skipped`: on a full run it must be 0.
- Integration files that commit rows tag them in the e-mail or name (`mustchange-…`, `authtrail-…`, `smslog-…`) and clean up after
  themselves. Run **one file at a time** (`node scripts/dev-local.mjs vitest run tests/integration/<file>`), and after any failure
  look for leftovers by that tag before running again.
- Tests must never send a real text or e-mail: SMS, e-mail and storage senders are mocked per test, and the owner's machine usually has
  the real providers switched on in Doppler `dev`.

## Troubleshooting

- **The apps show `ECONNREFUSED` on `/api`.** The backend is not running, or exited at start-up on an environment error (see the plain
  `pnpm dev` note above). Start `dev:local`.
- **`tsx watch` stopped reloading.** It can silently ignore saves. Compare the `:3000` process start time with your last edit before
  trusting a live result, and restart `dev:local` yourself.
- **`doppler` is not found right after installing it.** A CLI installed with winget is not on the `PATH` of already-open terminals or
  editors until they are restarted; call it by its full path or restart the program.
- **The container does not start / the port is taken.** The container uses `5433` (not `5432`) so it does not clash with a system
  Postgres; change it with `FRAMADA_DB_PORT` (both the Compose file and `dev-local.mjs` read it).
