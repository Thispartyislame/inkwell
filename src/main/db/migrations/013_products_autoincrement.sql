-- Phase 7 review (decision 116): product ids are never reused. Without AUTOINCREMENT, SQLite
-- gives a new row the id of the newest row if that one was deleted, so a quote or invoice draft
-- still holding a just-deleted product's id would link to the next product created. Rebuilt
-- with AUTOINCREMENT (same columns, data and index); quote_items / invoice_items keep their
-- REFERENCES products(id) ON DELETE SET NULL, which now points at the rebuilt table.

CREATE TABLE products_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'product',
  description TEXT NOT NULL DEFAULT '',
  decoration TEXT NOT NULL DEFAULT '',
  supplier TEXT NOT NULL DEFAULT '',
  sku TEXT NOT NULL DEFAULT '',
  unit_cost_cents INTEGER CHECK (unit_cost_cents IS NULL OR unit_cost_cents >= 0),
  -- JSON [{min_qty, unit_price_cents}], sorted by min_qty, first min_qty = 1
  price_breaks TEXT NOT NULL DEFAULT '[{"min_qty":1,"unit_price_cents":0}]',
  taxable INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO products_new (id, name, category, description, decoration, supplier, sku, unit_cost_cents, price_breaks, taxable, notes, archived_at, created_at, updated_at)
  SELECT id, name, category, description, decoration, supplier, sku, unit_cost_cents, price_breaks, taxable, notes, archived_at, created_at, updated_at FROM products;
DROP TABLE products;
ALTER TABLE products_new RENAME TO products;
CREATE INDEX products_name ON products (name COLLATE NOCASE);
