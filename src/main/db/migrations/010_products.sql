-- Phase 7: saved products (decision 102). Non-garment things the shop sells often (mugs, pint
-- glasses, promo items, art and design services). Quotes and invoices copy a product into an
-- item line (a snapshot), so editing a product never changes a saved document.

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'product',
  description TEXT NOT NULL DEFAULT '',
  -- default decoration, e.g. "1-color print, 1 side" or "laser engraved"
  decoration TEXT NOT NULL DEFAULT '',
  -- free text: promo suppliers vary (4imprint, a local wholesaler, a craft store…)
  supplier TEXT NOT NULL DEFAULT '',
  sku TEXT NOT NULL DEFAULT '',
  unit_cost_cents INTEGER CHECK (unit_cost_cents IS NULL OR unit_cost_cents >= 0),
  -- JSON [{min_qty, unit_price_cents}], sorted by min_qty, first min_qty = 1.
  -- A single unit price is one break at 1.
  price_breaks TEXT NOT NULL DEFAULT '[{"min_qty":1,"unit_price_cents":0}]',
  taxable INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX products_name ON products (name COLLATE NOCASE);

-- Which saved product an item line came from (null for blank items). Only used to tell whether
-- a product was ever used (delete vs archive) and to re-apply price breaks; the line keeps its
-- own copy of every field.
ALTER TABLE quote_items ADD COLUMN product_id INTEGER REFERENCES products(id) ON DELETE SET NULL;
ALTER TABLE invoice_items ADD COLUMN product_id INTEGER REFERENCES products(id) ON DELETE SET NULL;
CREATE INDEX quote_items_product ON quote_items (product_id);
CREATE INDEX invoice_items_product ON invoice_items (product_id);
