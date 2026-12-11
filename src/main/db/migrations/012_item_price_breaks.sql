-- Phase 7: item lines from saved products (decisions 111-112). A line picked from a product keeps
-- a copy of the product's price breaks (JSON [{min_qty, unit_price_cents}], null for blank
-- items), so changing its quantity re-applies the matching break without reading the product
-- again: editing or archiving a product never changes a quote or invoice. price_manual = 1 once
-- the price was typed by hand; then quantity changes leave it alone until "reset".

ALTER TABLE quote_items ADD COLUMN price_breaks TEXT;
ALTER TABLE quote_items ADD COLUMN price_manual INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoice_items ADD COLUMN price_breaks TEXT;
ALTER TABLE invoice_items ADD COLUMN price_manual INTEGER NOT NULL DEFAULT 0;
