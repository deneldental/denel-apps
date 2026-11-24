-- Task 8.21-D1 of the production walk's fix round (P2-175): the Store counts its stock in single items.
--
-- Add Product kept a retail product's stock in PACKS ("Number of Packs"), its price per ITEM and its cost
-- per PACK. A sale of 3 floss from a pack of 12 took 3 packs off the stock (5 -> 2: 36 items gone), stored a
-- profit of (1000 - 7000) * 3 = -18000, and Store -> Sales Reports showed a loss for a sale that earned
-- GHS 4.17 an item. From this task on every retail quantity is a number of ITEMS, `costPrice` is the cost of
-- ONE item, and nothing reads the pack column (`quantityPerPack` stays as a column; a new product stores 1).
--
-- What it REWRITES. Only products that were made with a pack: sellable AND quantityPerPack > 1.
--   1. The stored SALES of those items. A sale's stored costPrice is a per-pack SNAPSHOT of the cost at its
--      own time (the old submit wrote the item's cost per pack into it), so it is DIVIDED BY THE PACK:
--      costPrice = ROUND(the sale's own costPrice / the item's pack), and profit = (unitPrice - that cost) *
--      quantity. The item's current cost is never read for a sale, so a cost edited or cleared after the
--      sale does not re-value it (sales.costPrice is NOT NULL: no sale is skipped for want of a cost).
--      totalAmount is a price times a quantity and is right as it is.
--   2. The ITEMS: stockQuantity = stock * pack, costPrice = ROUND(cost per pack / pack) (no cost stays no
--      cost), quantityPerPack = 1.
-- The sales come FIRST: they read the pack the items still hold. Rounding is to the pesewa, half up
-- (7000 / 12 = 583.33 -> 583). A consumable, a product with a pack of 1, an item that is not retail any
-- more, and every sale of such an item are not touched.
--
-- Idempotent: the second run finds no sellable item with a pack above 1, so both statements match nothing.
--
-- UNDO. SQL has no inverse (the pack is gone once it is 1, and the rounding loses the pesewa), so keep a copy
-- of the rows BEFORE applying it and restore from that copy to undo:
--   SELECT id, name, "stockQuantity", "costPrice", "quantityPerPack" FROM items WHERE sellable AND "quantityPerPack" > 1;
--   SELECT s.* FROM sales s JOIN items i ON i.id = s."itemId" WHERE i.sellable AND i."quantityPerPack" > 1;
-- (the controller keeps that copy of the walk database as rows-0247-before.keep.json).
--
-- Deploy. This runs BEFORE the new container starts, so for those seconds the OLD image serves the converted
-- rows: its report submit takes the items sold off the stock (now items: right) and its legacy draft branch
-- divides by the pack (now 1: right), but its Add Product form still asks for packs, so reload every open
-- portal tab afterwards. The UPDATEs lock the rows they change: one that waits behind a daily-report submit
-- holding the same items stops after 15 s (lock_timeout) and rolls back whole; run it again. Never roll the
-- image back below this release once a retail sale has been recorded.
UPDATE "sales" AS s
SET "costPrice" = ROUND(s."costPrice"::numeric / i."quantityPerPack")::integer,
    "profit" = (s."unitPrice" - ROUND(s."costPrice"::numeric / i."quantityPerPack")::integer) * s."quantity"
FROM "items" AS i
WHERE s."itemId" = i."id"
  AND i."sellable" = true
  AND i."quantityPerPack" > 1;
--> statement-breakpoint
UPDATE "items"
SET "stockQuantity" = "stockQuantity" * "quantityPerPack",
    "costPrice" = CASE WHEN "costPrice" IS NULL THEN NULL ELSE ROUND("costPrice"::numeric / "quantityPerPack")::integer END,
    "quantityPerPack" = 1
WHERE "sellable" = true AND "quantityPerPack" > 1;
