-- Task 8.3 of the production walk's fix round (P2-16): which services pay the doctor commission.
--
-- The visit's doctor now goes on every line the server prices (an estimate, a walk-in, an invoice
-- reception makes) and is paid commission as the patient pays. Some services must not pay it: the
-- consultation (the visit's fee, not a procedure) and whatever is billed from the X-ray or lab
-- catalogue. Nothing in the data said which, and a new service starts as one that pays, so every
-- Consultation raised at check-in would have accrued the doctor's default rate until someone
-- remembered to turn it off.
--
--   services."earnsCommission"   true = a line for this service pays the doctor's commission (every
--                                service today); false = the line keeps its doctor, for the revenue
--                                by provider figures, at rate 0. An administrator sets it in
--                                Services ("Pays doctor commission").
--
-- The column is added switched ON, so adding it changes no service, and the old image, which does
-- not read it, behaves as before (a service it inserts is ON). Then, once, the services that must
-- not pay are switched OFF:
--   * every service in the X-ray ('xray') or lab ('lab') category;
--   * the service named exactly "Consultation" (any capitals, spaces around it ignored). A
--     differently named one ("Initial consultation") is not caught: an administrator switches it
--     off by hand, as they can switch any service back on.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS, and the UPDATE touches only services that still pay, so a
-- second run straight after the first changes nothing.
--
-- Deploy. This runs BEFORE the new container starts, while the old one serves. Adding a column with
-- a constant default rewrites no rows; the UPDATE writes the few services it switches off. The
-- runner's own lock timeout applies (services is not a table Better Auth reads).
ALTER TABLE "services" ADD COLUMN IF NOT EXISTS "earnsCommission" boolean NOT NULL DEFAULT true;
--> statement-breakpoint
UPDATE "services" SET "earnsCommission" = false
WHERE ("category" IN ('xray', 'lab') OR lower(btrim("name")) = 'consultation')
  AND "earnsCommission";
