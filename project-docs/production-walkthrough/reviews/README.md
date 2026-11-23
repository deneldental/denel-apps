# Reviews and audits of the part-1 fix round

Point-in-time reports written by independent reviewers (read-only) while part 1 of the production walkthrough was built. Code comments and tests cite their finding ids (`review M3`, `I2`, `sec-1`, `3-1`, `UX-9`, `L2-6`, `6-1`, `A4-5`); this folder is where those ids resolve. The reports are kept as they were written: a finding in them is **not** necessarily open. The register (`../register.md`, "Final adversarial audit and fix wave") says what became of each.

| File | When | Scope | Outcome |
|---|---|---|---|
| `4.4-review-report.md` | 2026-10-29 | Task 4.4 (new-system defaults, reminders, the SMS registry) — ids `I1`–`I5`, `M1`–`M12` | Approved with fixes; all fixed in the 4.4 fix rounds |
| `4.5-review-report.md` | 2026-10-29 | Task 4.5 (access screens, Sessions tab, matrix Save) — ids `I1`–`I3`, `M1`–`M14` | Approved with fixes; I1 (deploy order), I2 (who may act on a login) and I3 (closed Better Auth doors) fixed, M1–M14 built |
| `audit-1-security.md` | 2026-10-29 | Final audit, lens 1: security — ids `sec-1`…`sec-16` | 1 Critical, 2 Important, 13 Minor; fixed by batches S1, S2, B3 (details and what was left: register) |
| `audit-2-data-deploy.md` | 2026-10-29 | Lens 2: data, migrations, deploy — ids `L2-1`…`L2-13` | 0 / 2 / 11; fixed by batch B3 |
| `audit-3-texts-money.md` | 2026-10-29 | Lens 3: patient texts, money, commission — ids `3-1`…`3-27` | 1 / 12 / 14; fixed by batches B1, B2, F1 |
| `audit-4-sync-spec.md` | 2026-10-29 | Lens 4: code ↔ tests ↔ docs ↔ register — ids `A4-1`…`A4-16` | 0 / 3 / 13; fixed by the controller and batches S1, B2, T1 |
| `audit-5-ux-a11y.md` | 2026-10-29 | Lens 5: UX and accessibility — ids `UX-1`…`UX-36` | 0 / 16 / 20; fixed by batches F1, F2a, F2b, B2 (remaining items: register) |
| `audit-6-tests.md` | 2026-10-29 | Lens 6: test quality and the full-run prediction — ids `6-1`…`6-15` | 0 / 6 / 9; fixed by batch T1 and the controller |

The reports mention local paths and tool names of the machine they were written on; they contain no secrets.
