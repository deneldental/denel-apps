-- Task 8.11 of the production walk's fix round (flow 2.19, owner answer 7): the clinic does not use
-- insurance at go-live, so it is hidden, and one switch brings it back.
--
-- The switch is the existing Module Visibility setting: `clinic_settings.module_visibility`, a jsonb object
-- of module id -> visible (Settings -> Module Visibility writes it; the sidebar and the mobile menu read it).
-- A module is hidden only when its flag is explicitly `false`; a missing key means visible, which is why
-- nothing is hidden today. This writes `{"insurance": false}` where the administrator has not chosen:
--
--   no `module_visibility` row            the row is inserted with insurance switched off;
--   a row that is an object, no key yet   the flag is merged in (`||` adds a key and keeps every other
--                                         one, labs, X-ray and the rest as the administrator set them);
--   `insurance` already true or false     untouched, so a choice the administrator made is never
--                                         overwritten (the merge runs only where the key is missing);
--   a value that is not a jsonb object    untouched (nothing to merge a key into).
--
-- Only `value` of that one row is written, and nothing else in any table. The portal then hides the
-- Insurance card in Accept Payment, the Insurance payment method and the menu entry, and closes /insurance
-- to everyone but an administrator; switching Insurance on again in Settings -> Module Visibility
-- brings all of it back with no deploy. Claims, price lists and /api/insurance/* are not touched.
--
-- Idempotent: a second run finds the key (the row it made, or the administrator's own) and the conflict
-- branch's WHERE is false, so it changes nothing.
--
-- Deploy. This runs BEFORE the new container starts, while the old one serves. It is additive data: the
-- old backend reads the row as it reads any other, hands the extra key back to the portal, and nothing
-- there looks at `insurance`. `clinic_settings` is not a table Better Auth reads, so no lock timeout of
-- its own is needed (the runner sets 15 s). The `?` is the jsonb "has this key" operator; migrate.mjs
-- sends each statement as a plain query (node-postgres uses `$1` for parameters, never `?`).
INSERT INTO clinic_settings (key, value)
VALUES ('module_visibility', '{"insurance": false}'::jsonb)
ON CONFLICT (key) DO UPDATE
  SET value = clinic_settings.value || '{"insurance": false}'::jsonb
  WHERE jsonb_typeof(clinic_settings.value) = 'object'
    AND NOT (clinic_settings.value ? 'insurance');
