-- Phase 6: product / item lines on quotes and invoices (decision 87). Anything sold by the
-- piece at a set price that isn't a garment with sizes: drinkware, promo products, blank hats,
-- art and design work, services. Saved whole with the document, like fees.

CREATE TABLE quote_items (
  id INTEGER PRIMARY KEY,
  quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  category TEXT NOT NULL DEFAULT 'product',
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  decoration TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_price_cents >= 0),
  unit_cost_cents INTEGER CHECK (unit_cost_cents IS NULL OR unit_cost_cents >= 0),
  taxable INTEGER NOT NULL DEFAULT 1,
  -- qty × unit price at the last save
  total_cents INTEGER NOT NULL DEFAULT 0,
  UNIQUE (quote_id, uid)
);
CREATE INDEX quote_items_quote ON quote_items (quote_id);

CREATE TABLE invoice_items (
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  category TEXT NOT NULL DEFAULT 'product',
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  decoration TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_price_cents >= 0),
  unit_cost_cents INTEGER CHECK (unit_cost_cents IS NULL OR unit_cost_cents >= 0),
  taxable INTEGER NOT NULL DEFAULT 1,
  total_cents INTEGER NOT NULL DEFAULT 0,
  UNIQUE (invoice_id, uid)
);
CREATE INDEX invoice_items_invoice ON invoice_items (invoice_id);
