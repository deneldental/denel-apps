# Production-readiness walkthrough and staff guide — design

**Status:** design written and approved 2026-10-27, with the owner's change to real e-mails and
texts (§8, §10). Nothing has been walked yet.
After approval, a step-by-step plan is written from this document, and the walk starts from that plan.

## 1. Why

The clinic has **no written SOPs**. The owner wants three things:

- **proof from use, not from tests,** that the system's flows work;
- **the system's way to become the clinic's official way**: the SOPs are written *from* the flows we
  keep, not checked against an older document;
- to **learn every flow** themselves along the way.

So each flow is walked by hand, one role at a time (reception and doctor together, as one patient
visit, §3), and the owner decides **keep, change or remove**. The version that is settled on becomes the SOP for that job, and the staff guide teaches
it in the system.

## 2. What the walk produces

For **each flow** walked:

1. **A verdict** — keep, change or remove (the owner's call, §4).
2. **The SOP for that job** — who does it, when, and the rule they follow.
3. **A guide section** — how to do it in the system, step by step, with screenshots.

For **each role**: one guide chapter made of its kept (and fixed) flows.

## 3. Scope

### In — five parts, in this order

| # | Part | Apps |
|---|---|---|
| 1 | **Admin: setting up** — creating everyone's accounts (HR app *Add Staff*, portal *Add specialist*; see `project-docs/account-creation-workflows.md`) and the settings the clinic needs before it can see a patient (services and prices, payment methods, and whatever else the first patient visit turns out to need) | HR app, portal |
| 2 | **Receptionist** — registering patients, appointments, check-in, taking payments, receipts, and the rest of the front desk's portal work | portal |
| 3 | **Doctor** — the visit, records, charts, treatment plans, X-rays, estimates, sending work to the lab | portal only |
| 4 | **HR admin** — staff records, payroll, leave, and the HR side of training in full: writing a module, its quiz, assigning, publishing and grading — done on a **throwaway test module assigned to one test person**, never on a guide module (§7) | HR app |
| 5 | **Admin: back office** — finance, accounting, inventory, reports, the rest of the settings | portal, reports app, HR app |

Part 1 runs first because every later part needs the people and settings it creates. Part 5 is
last because it reads what the earlier parts produced.

**Parts 2 and 3 are walked together, as one patient visit.** Several reception jobs need the
doctor's work first (taking payment for treatment, receipts, confirming a doctor's estimate, the
patient's balance), so a receptionist-only walk could not reach them. The visit is walked in the
order a real one happens, switching between the receptionist's and the doctor's logins. After the
visit, each role's work that is not part of a visit (reception's stock and daily report, a doctor's
own reports, and so on) is walked role by role. One fix round covers both parts (§6); each role
still gets its own chapter.

### Out — a later walkthrough, not this one

- **Lab technician**, **Staff** (Team app), **External trainer**, **Patient** (patient app).
- **The Team app as a whole**, including a receptionist's own Team-app self-service.
- **The doctor screens still in the Team app's code** (`team/src/pages/doctor/`). Doctors sign in
  to the portal only, by design (`backend/src/config/roles.config.ts`), so those screens cannot be
  reached. Whether to delete them belongs to the Team app walkthrough.

### Hand-offs to an out-of-scope role

When a flow we walk hands something to a role or app that is out of scope (a lab case to a lab
technician, a payment-confirmation text to a patient, a training module to staff), we check **our
side** of the hand-off (it was created, sent or recorded) and stop there. The other side is not
judged now.

### Input that only an out-of-scope app can produce

Some in-scope screens need something that comes *in* from an out-of-scope app: HR requests,
breakfast and tasks come from staff in the Team app; grading needs a staff member's quiz
submission; attendance comes from Team-app clock-ins; approving a self-registration needs someone
to fill in the public form; a lab technician's progress on a case reaches the doctor. *(Driver's
call:)* the out-of-scope app is then used **only to produce that input**, with a test person. It is
not judged, gets no verdict and no chapter, and the register says which input was made that way.
This means the Team app (`:5175`) must also be running for the sessions that need it (part 4 at
least), and its sign-in codes arrive on the test person's real phone (§8).

## 4. Yardstick and verdicts

There is no written SOP to compare against. A flow is judged on three things:

- **Does it work?**
- **Does it make sense for a dental clinic?**
- **Does it feel right to the owner when they see it?**

The owner decides on the spot. The driver (§5) points out anything odd or risky (money, patient
privacy, data loss, security, a step that contradicts an earlier flow), so the owner never judges
blind.

| Verdict | Meaning |
|---|---|
| **Keep** | The flow becomes the SOP as it is. |
| **Change** | What to change is written down; the change is made in the part's fix round (§6); the SOP and the guide describe the **changed** version. A change too big for a fix round follows §6's rule for big changes. |
| **Remove** | The flow is taken out or hidden in the fix round; it never appears in an SOP or the guide. *How* it is removed (deleted, hidden, or closed by permission) is decided in the fix round with the owner. |
| **Undecided** | The owner may defer a verdict; it is recorded as undecided and settled in the fix round. *(Driver's call.)* |

## 5. How a walk session runs

- **The driver drives, the owner watches.** Claude drives a **visible** browser on the owner's
  screen, against the servers the owner already runs, one step at a time, saying what each step
  does. The owner watches and gives each verdict, and may take over the mouse at any time.
- **The first session is a trial.** If the owner does not like it, switch to the owner clicking
  while Claude guides and records.
- **Observe and record only.** No code is changed during a walk. Each problem is noted with what
  was done, what happened, what should have happened, and a screenshot (§6).
- **Screenshots for the guide** are taken as the walk goes.
- **The owner's servers are theirs.** Backend `:3000`, portal `:5173`, HR app `:5176` (plus the
  reports app when part 5 needs it, and the Team app `:5175` when a part needs input from it, §3)
  run in the owner's own terminal. Claude never starts, stops or
  restarts them; if one is down or running stale code, Claude asks the owner to restart it.
- **Pace:** roughly one session per part; parts 2–3 together and part 5 will probably each take
  more than one. Every session
  starts by reading the register (§7), because the work spans many sessions and its state must live
  in files, not in a chat.

## 6. Problems: note, keep walking, fix at the end of each part

1. **During the walk** — a problem is noted and the walk continues.
   *Driver's call:* if a problem **blocks** the flows after it (for example, a patient cannot be
   created, so nothing else can be walked), the driver first looks for another real screen that
   gets past it, and tells the owner which one. If there is none, that one fix is brought forward,
   with the owner's agreement, before walking on.
2. **Fix round, at the end of each part's walk** (one round for parts 2–3 together) — owner and
   Claude go through that part's problems together. Each fix that needs a policy or design choice
   is asked, not guessed. Fixes are made to the repo's normal standard: test first, typecheck,
   lint, the contract audit, the breakage check (each new protection proven by making its test
   fail), and the database residue check.
3. **Re-check** — every fixed flow is walked again in the browser. A fix that breaks a flow
   already kept is a problem like any other.
4. **Chapter** — only then is the role's chapter written, from flows seen working. The owner
   approves it, and it goes into the app (§7).

**Big changes.** A *change* that turns out to be a new feature rather than a fix (for example,
choosing which finance reports staff may see, which is not built at all) is decided **case by case
in the fix round**: build it inside the walkthrough, or split it off as its own project. A
split-off change is tracked in the register; until it is built, the chapter describes the flow as
it works today, or leaves it out if it does not work. There is no go-live date set (asked
2026-10-27), so the fix rounds are not cut to fit one.

## 7. Where things live

### In the repo (`project-docs/`) — the working state

- **The register** — `project-docs/production-walkthrough/register.md` *(path: driver's call)*.
  One row per flow: ID · part/role · flow · app and screen · what the system does (as observed) ·
  result (works / partly / broken / not walked) · problem IDs · verdict · owner's notes · fix status
  · re-check result · chapter. A problems section in the same file gives each problem an ID, the
  steps, what happened, what was expected, and its screenshot.
- **The guide's working copy** — one Markdown file per role chapter, with its screenshots, under
  `project-docs/staff-guide/` *(layout: driver's call)*.
- **The SOP** is the short "who, when, the rule" statement at the head of each flow's guide
  section, not a separate document. *(Driver's call.)*

### In the app — what the owner reads

- **One draft training module per role** in the HR app (Training, `/trainer/training`), e.g.
  *"Staff guide — Receptionist"*. A module is created and filled only **after** the owner approves
  the chapter. Screenshots are uploaded through the module's editor (they go to the real file
  storage).
- **Who can see a draft:** admins and HR admins (an external trainer at most their own
  materials). Receptionists, doctors and staff cannot, and the Team app never shows an unpublished
  module to anyone (`backend/src/routes/staff-portal.ts`, `GET /training`).
- **A guide module is never published in this walkthrough.** A module published with nobody
  assigned goes to **all** staff. Turning the chapters into Team-app training (quizzes, assigning,
  publishing) comes later, outside this walkthrough. The only module that is ever published is
  part 4's throwaway test module, and only after it is assigned to one test person.
- **Reaching production.** The modules live in the local database, which production does not
  share. The working copy in `project-docs/` is therefore the master: after go-live the chapters
  are loaded into the production HR app from it, with their screenshots uploaded again. *(Driver's
  call.)*

## 8. Environment

- **Database:** the owner's **native PostgreSQL 18** (Windows service, port `5434`, database and
  role `denel`; its address is in the gitignored `backend/.db-local-url`, which every terminal
  reads at once — plan, Task 0). The owner moved off
  Docker on 2026-10-27 to free memory (plan, Task 0). It was built fresh that day and holds only
  the admin login (`admin@deneldental.com`). Every other person is created through the real
  screens in part 1, which is itself the first thing tested. The old Docker database, with its
  2026-10-26 test records, is left untouched and is not used. No Hubtel or file-storage keys are
  saved anywhere (not in Integrations, not in Doppler `dev`), so no text can be sent until part 1
  sets Hubtel up.
- **E-mails and texts are sent for real, as in production** (owner's decision, 2026-10-27; the
  owner pays the credits). Uploaded files are really stored too.
  - **E-mail** already works this way locally: it goes through Resend to whatever address is typed
    in, with no redirect.
  - **Texts** do not, by design: local development sends every text to `SMS_REDIRECT_PHONE`, or
    nothing at all without it (`backend/src/lib/sms.ts`), and has no setting to turn that off. The
    plan's **first step** adds one: an explicit switch, set only in the owner's Doppler `dev`, that
    sends local texts to their real recipients. The redirect stays the default everywhere else,
    and staging and production are unchanged. It is built to the repo's normal standard, with a
    test. *(How: Claude's call.)*
- **Every phone number and e-mail typed in belongs to a real person who has agreed to receive
  messages:** the owner, staff, family. A made-up number could text a stranger. Automatic messages
  go out for real too: sign-in codes, appointment confirmations and reminders, payment
  confirmations, birthday and bulk messages, each text costing a Hubtel credit, under the Sender ID
  set in Integrations → Hubtel.
- **A rehearsal, with sample figures.** Prices, payment methods, tax bands, leave defaults and
  every other setting typed in part 1 are sample figures, not the clinic's real ones. Nothing in
  the local database carries over to the live system: at go-live the owner sets up the live system
  by following the admin-setup chapter, which also tests that chapter.
- **No reset.** The local database is never wiped (`db:local:reset`) during the walkthrough
  without the owner's say-so: the walk spans many sessions and each part builds on the last.
- **Invented data, real contacts.** Test patients' and people's names and clinical details are
  invented; no real patient's details are typed in, so no screenshot can carry one. Only their
  phone numbers and e-mails are real (above).
- **Not production.** Nothing from the walk is deployed. Other projects' containers on this machine
  (`denel-dev-db`, `melarc-db`, `star-pos`, `melarc-*`) are never touched.
- **Before the first session:** the real-texts switch is built and on; the owner's servers are
  running current code (the backend needs `PORTAL_URL` and
  `PATIENT_PORTAL_URL` since Step 9); and the browser can be driven visibly on the owner's screen.
  The **first real text** is part 1's Hubtel test (Integrations → Hubtel → Test), which also
  proves the Sender ID. The **first real e-mail** is the first flow that sends one: the system
  has no test-email button.

## 9. Goals, non-goals, anti-goals

**Goals**

- Every in-scope flow walked and given a verdict.
- Every *change* and *remove* done in its part's fix round (or split off as its own project, §6),
  and every fixed flow re-checked.
- One approved chapter per in-scope role, in the repo and as a draft module in the HR app.
- The owner understands each flow.

**Non-goals**

- The out-of-scope roles and the Team app (§3), except as a source of input (§3).
- Turning the guide modules into staff training: no quiz, assignment or publishing of a guide
  module (part 4 walks those screens on a throwaway test module instead).
- Deploying anything.
- Re-auditing code for its own sake (the 2026-10-25 audit and its steps did that), or polishing
  screens beyond what a verdict asks for.

**Anti-goals — failure even if everything "works"**

- The guide promises something the system cannot do, or describes a removed flow.
- Code is changed during a walk instead of in a fix round.
- The owner's servers are restarted, or production or another project is touched.
- A real patient's details end up in the database or a screenshot.
- A text or e-mail reaches someone who did not agree to receive it.
- A guide module is published (it would go to every staff member).
- A fix silently breaks a flow that was already kept.

## 10. Decided by the owner

- No written SOPs exist; the system's way becomes the official way, and the SOPs are written from
  the walk.
- Verdicts are made on the spot while watching; nothing is described up front.
- Claude drives a visible browser, the owner watches and decides; the first session is a trial.
- Problems are noted and the walk continues; fixes happen together at the end of each part, then
  the fixed flows are re-checked, then the chapter is written.
- The guide lives as draft training modules in the HR app, admin-only for now; it will later be
  used to build the Team-app training.
- The working copy of the guide and the register live in `project-docs/`.
- Order: admin setup, receptionist, doctor, HR admin, admin back office.
- Out of this walkthrough: lab technician, staff (Team app), external trainer, patient app.
- The doctor's walk stays in the portal.
- Answers to the review (2026-10-27, the owner approved Claude's suggestion on each):
  - reception and doctor are walked together as one patient visit, with one fix round and a
    chapter each; non-visit work is walked role by role after the visit;
  - part 1 uses sample figures; the walk is a rehearsal, and the live system is set up at go-live
    by following the admin-setup chapter;
  - a big change is decided case by case in the fix round (build it now, or split it off); a
    split-off flow is described as it works today, or left out if it does not work.
- No go-live date was given.
- E-mails and texts are sent for real, to real numbers and addresses, as in production; the owner
  pays the credits (2026-10-27).
- The rest of the document was approved on 2026-10-27.

## 11. Calls made by Claude (the owner may override any of them)

- The walk runs against the local database, and part 1 creates the people through the real
  screens.
- Real texts locally come from a new, explicit switch set only in the owner's Doppler `dev`, built
  as the plan's first step; the redirect stays the default everywhere else.
- Every number and address typed in belongs to someone who agreed to receive messages; names and
  clinical details stay invented.
- "Undecided" is allowed as a verdict and is settled in the fix round.
- A blocking problem is worked around through another real screen, or that one fix is brought
  forward with the owner's agreement.
- The SOP is a short statement at the head of each flow's guide section, not a separate document.
- File names and layout of the register and the guide under `project-docs/`.
- Hand-offs to out-of-scope roles are checked on our side only.
- Input that only an out-of-scope app can produce is made with that app and a test person, without
  judging it; the Team app runs for the sessions that need it.
- Part 4 walks the HR side of training in full on a throwaway test module assigned to one test
  person; guide modules are never published.
- The local database is never wiped during the walkthrough without the owner's say-so.
- The `project-docs/` working copy is the guide's master; production gets the chapters from it
  after go-live.

## 12. Left to whoever plans and runs it

- The flow list of each part, shown to the owner before that part is walked.
- The exact columns and wording of the register, and the chapter's layout (the first chapter sets
  it, with the owner's approval).
- How screenshots are named, cropped and stored.
- How a session is opened and closed (what is re-read, what is saved).

## 13. When it is done

All five parts walked; every in-scope flow has a verdict; every change and removal is made and
re-checked, or split off as its own project and recorded in the register; five chapters (admin setup, receptionist, doctor, HR admin, admin back office) are
approved by the owner and sit in the HR app as unpublished draft modules, with their working copies
in `project-docs/`.
