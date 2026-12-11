/** Phase 7: saved products (decisions 102–105). */
import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { migrate, MIGRATIONS } from '../../src/main/db/migrate'
import { seedIfEmpty } from '../../src/main/db/seed'
import { UserError } from '../../src/main/db/errors'
import { createInvoice } from '../../src/main/db/repos/invoices'
import { createQuote, loadQuote, saveQuote } from '../../src/main/db/repos/quotes'
import { newItem, QuoteEditSchema, type QuoteEdit } from '../../src/shared/quote'

const pick = <T extends object>(schema: { shape: object }, r: object): T => Object.fromEntries(Object.keys(schema.shape).map((k) => [k, (r as Record<string, unknown>)[k]])) as T
import { duplicateProduct, getProduct, listProducts, productUses, removeProduct, saveProduct, setProductArchived } from '../../src/main/db/repos/products'
import {
  breakForQty,
  EMPTY_PRODUCT,
  fillBreaksFromMargin,
  marginRange,
  priceForQty,
  priceFromMargin,
  priceLabel,
  ProductSchema,
  type ProductInput
} from '../../src/shared/products'

let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  migrate(db)
  seedIfEmpty(db)
})

const pint: ProductInput = {
  ...EMPTY_PRODUCT,
  name: '16 oz pint glass',
  category: 'drinkware',
  description: 'Clear shaker pint',
  decoration: '1-color print, 1 side',
  supplier: 'Acme Promo',
  sku: 'PG-16',
  unit_cost_cents: 185,
  // out of order on purpose: saved sorted
  price_breaks: [
    { min_qty: 48, unit_price_cents: 450 },
    { min_qty: 1, unit_price_cents: 650 },
    { min_qty: 12, unit_price_cents: 550 }
  ],
  notes: 'Case of 24'
}

describe('price breaks', () => {
  const breaks = [
    { min_qty: 1, unit_price_cents: 650 },
    { min_qty: 12, unit_price_cents: 550 },
    { min_qty: 48, unit_price_cents: 450 }
  ]
  it('picks the last break at or below the quantity', () => {
    expect(priceForQty(breaks, 1)).toBe(650)
    expect(priceForQty(breaks, 11)).toBe(650)
    expect(priceForQty(breaks, 12)).toBe(550)
    expect(priceForQty(breaks, 47)).toBe(550)
    expect(priceForQty(breaks, 48)).toBe(450)
    expect(priceForQty(breaks, 10_000)).toBe(450)
    expect(breakForQty([...breaks].reverse(), 20).min_qty).toBe(12)
  })
  it('uses the first break below 1 and needs at least one break', () => {
    expect(priceForQty(breaks, 0)).toBe(650)
    expect(() => priceForQty([], 5)).toThrow(RangeError)
  })
  it('labels a single price or "from" the lowest', () => {
    expect(priceLabel([{ min_qty: 1, unit_price_cents: 1200 }])).toBe('$12.00')
    expect(priceLabel(breaks)).toBe('from $4.50')
  })
  it('margin range over the breaks, none without a cost', () => {
    expect(marginRange(null, breaks)).toBeNull()
    // (650-185)/650 = 71.54%, (450-185)/450 = 58.89%
    expect(marginRange(185, breaks)).toEqual({ min: 5889, max: 7154 })
  })
})

describe('validation', () => {
  const parse = (b: { min_qty: number; unit_price_cents: number }[]) => ProductSchema.safeParse({ ...pint, price_breaks: b })
  it('sorts breaks and requires the first to start at 1', () => {
    const r = parse([{ min_qty: 24, unit_price_cents: 5 }, { min_qty: 1, unit_price_cents: 9 }])
    expect(r.success && r.data.price_breaks.map((b) => b.min_qty)).toEqual([1, 24])
    expect(parse([{ min_qty: 6, unit_price_cents: 9 }]).success).toBe(false)
    expect(parse([]).success).toBe(false)
  })
  it('rejects repeated quantities, fractional cents and negative prices', () => {
    expect(parse([{ min_qty: 1, unit_price_cents: 9 }, { min_qty: 1, unit_price_cents: 8 }]).success).toBe(false)
    expect(parse([{ min_qty: 1, unit_price_cents: 9.5 }]).success).toBe(false)
    expect(parse([{ min_qty: 1, unit_price_cents: -1 }]).success).toBe(false)
    expect(ProductSchema.safeParse({ ...pint, unit_cost_cents: 1.5 }).success).toBe(false)
    expect(ProductSchema.safeParse({ ...pint, name: '  ' }).success).toBe(false)
  })
})

describe('margin helper', () => {
  it('price = cost ÷ (1 − margin), half up to the cent', () => {
    expect(priceFromMargin(185, 5000)).toBe(370)
    // 400 / 0.6 = 666.67 → 667
    expect(priceFromMargin(400, 4000)).toBe(667)
    // 333 / 0.7 = 475.71 → 476
    expect(priceFromMargin(333, 3000, 'cent')).toBe(476)
    expect(priceFromMargin(250, 0)).toBe(250)
    expect(priceFromMargin(0, 4000)).toBe(0)
  })
  it('rounds to the shop rounding mode', () => {
    expect(priceFromMargin(400, 4000, 'nickel')).toBe(665)
    expect(priceFromMargin(400, 4000, 'quarter')).toBe(675)
    // 333 / 0.7 = 475.71 → 476 → nearest quarter 475
    expect(priceFromMargin(333, 3000, 'quarter')).toBe(475)
    expect(Number.isInteger(priceFromMargin(123, 3333, 'nickel'))).toBe(true)
  })
  it('never rounds a price below the cost (or to $0 for a positive cost)', () => {
    // 3 / 0.9 = 3.33 → 3 → nearest quarter would be 0: rounds up to 25 instead
    expect(priceFromMargin(3, 1000, 'quarter')).toBe(25)
    // 110 at 0% margin → nearest quarter 100 would lose money: 125
    expect(priceFromMargin(110, 0, 'quarter')).toBe(125)
    expect(priceFromMargin(112, 0, 'nickel')).toBe(115)
    // rounding down is still fine while it stays at or above cost (decision 103)
    expect(priceFromMargin(110, 4000, 'quarter')).toBe(175)
    expect(priceFromMargin(100, 0, 'quarter')).toBe(100)
    const filled = fillBreaksFromMargin([{ min_qty: 1, unit_price_cents: 0 }, { min_qty: 12, unit_price_cents: 0 }], 3, 1000, 1000, 'quarter')
    expect(filled.map((b) => b.unit_price_cents)).toEqual([25, 25])
  })
  it('rejects margins of 95% and up, negative margins and fractional costs', () => {
    expect(() => priceFromMargin(100, 9500)).toThrow(RangeError)
    expect(() => priceFromMargin(100, -1)).toThrow(RangeError)
    expect(() => priceFromMargin(10.5, 4000)).toThrow(RangeError)
  })
  it('fills breaks with a margin that steps down per break', () => {
    const b = fillBreaksFromMargin(
      [
        { min_qty: 48, unit_price_cents: 0 },
        { min_qty: 1, unit_price_cents: 0 },
        { min_qty: 12, unit_price_cents: 0 }
      ],
      200,
      5000,
      1000,
      'nickel'
    )
    // 50% → 400, 40% → 333.33 → 333 → 335, 30% → 285.71 → 286 → 285
    expect(b).toEqual([
      { min_qty: 1, unit_price_cents: 400 },
      { min_qty: 12, unit_price_cents: 335 },
      { min_qty: 48, unit_price_cents: 285 }
    ])
    // never below 0% margin
    expect(fillBreaksFromMargin(b, 200, 1000, 2000, 'cent').map((x) => x.unit_price_cents)).toEqual([222, 200, 200])
  })
})

describe('products repo', () => {
  it('migration 010 creates products and product_id on item lines', () => {
    expect(MIGRATIONS.some((m) => m.version === 10 && m.name === 'products')).toBe(true)
    const cols = (t: string) => (db.pragma(`table_info(${t})`) as { name: string }[]).map((c) => c.name)
    expect(cols('products')).toEqual(expect.arrayContaining(['name', 'category', 'supplier', 'sku', 'unit_cost_cents', 'price_breaks', 'taxable', 'archived_at']))
    expect(cols('quote_items')).toContain('product_id')
    expect(cols('invoice_items')).toContain('product_id')
  })

  it('migration 010 on a v9 database with items keeps them, unlinked', () => {
    const old = new Database(':memory:')
    old.pragma('foreign_keys = ON')
    migrate(old, MIGRATIONS.filter((m) => m.version <= 9))
    seedIfEmpty(old)
    const q = createQuote(old, {}, '2026-12-01')
    saveQuote(old, { ...pick<QuoteEdit>(QuoteEditSchema, q), items: [newItem({ name: 'Mug', qty: 12, unit_price_cents: 900 })] }, '2026-12-01')
    const before = loadQuote(old, q.id)
    expect(migrate(old)).toContain(10)
    expect(old.pragma('foreign_key_check')).toEqual([])
    expect(loadQuote(old, q.id)).toEqual(before)
    expect(old.prepare('SELECT product_id FROM quote_items').all()).toEqual([{ product_id: null }])
  })

  it('saves, reads back with sorted breaks, and updates', () => {
    const p = saveProduct(db, pint)
    expect(p.id).toBeGreaterThan(0)
    expect(p.price_breaks.map((b) => b.min_qty)).toEqual([1, 12, 48])
    expect(p.taxable).toBe(true)
    expect(p.unit_cost_cents).toBe(185)
    expect(p.archived_at).toBeNull()
    expect(getProduct(db, p.id)).toEqual(p)
    const u = saveProduct(db, { ...pint, id: p.id, name: '  16 oz Pint  ', unit_cost_cents: null, taxable: false })
    expect(u.name).toBe('16 oz Pint')
    expect(u.unit_cost_cents).toBeNull()
    expect(u.taxable).toBe(false)
    expect(listProducts(db)).toHaveLength(1)
  })

  it('rejects bad input with a user error and unknown ids', () => {
    expect(() => saveProduct(db, { ...pint, price_breaks: [{ min_qty: 5, unit_price_cents: 100 }] })).toThrow(UserError)
    expect(() => saveProduct(db, { ...pint, id: 999 })).toThrow(/not found/i)
    expect(() => getProduct(db, 999)).toThrow()
  })

  it('lists with search (every word), category and archived filters', () => {
    const a = saveProduct(db, pint)
    saveProduct(db, { ...EMPTY_PRODUCT, name: '11 oz mug', category: 'drinkware', supplier: 'Mugs R Us', price_breaks: [{ min_qty: 1, unit_price_cents: 900 }] })
    const logo = saveProduct(db, { ...EMPTY_PRODUCT, name: 'Logo design', category: 'design', price_breaks: [{ min_qty: 1, unit_price_cents: 15000 }], taxable: false })
    expect(listProducts(db).map((p) => p.name)).toEqual(['11 oz mug', '16 oz pint glass', 'Logo design'])
    expect(listProducts(db, { search: 'pg-16' }).map((p) => p.id)).toEqual([a.id])
    expect(listProducts(db, { search: 'acme 16' }).map((p) => p.id)).toEqual([a.id])
    expect(listProducts(db, { search: 'acme mug' })).toEqual([])
    expect(listProducts(db, { search: '1-color' }).map((p) => p.id)).toEqual([a.id])
    expect(listProducts(db, { search: '100%' })).toEqual([])
    expect(listProducts(db, { category: 'design' }).map((p) => p.id)).toEqual([logo.id])
    setProductArchived(db, logo.id, true)
    expect(listProducts(db).map((p) => p.id)).not.toContain(logo.id)
    expect(listProducts(db, { includeArchived: true })).toHaveLength(3)
    expect(listProducts(db, { archivedOnly: true }).map((p) => p.id)).toEqual([logo.id])
    expect(setProductArchived(db, logo.id, false).archived_at).toBeNull()
  })

  it('duplicates as an active copy', () => {
    const a = saveProduct(db, pint)
    setProductArchived(db, a.id, true)
    const d = duplicateProduct(db, a.id)
    expect(d.id).not.toBe(a.id)
    expect(d.name).toBe('16 oz pint glass (copy)')
    expect(d.archived_at).toBeNull()
    expect(d.price_breaks).toEqual(getProduct(db, a.id).price_breaks)
    expect(d.sku).toBe('PG-16')
  })

  it('deletes a product that was never used', () => {
    const a = saveProduct(db, pint)
    expect(removeProduct(db, a.id)).toEqual({ action: 'deleted', uses: 0 })
    expect(() => getProduct(db, a.id)).toThrow()
  })

  it('archives instead of deleting a product that is on a quote or invoice', () => {
    const a = saveProduct(db, pint)
    expect(productUses(db, a.id)).toBe(0)
    insertItemUsing('quote', a.id)
    insertItemUsing('invoice', a.id)
    expect(productUses(db, a.id)).toBe(2)
    const r = removeProduct(db, a.id)
    expect(r).toEqual({ action: 'archived', uses: 2 })
    expect(getProduct(db, a.id).archived_at).not.toBeNull()
  })
})

/** A quote / invoice with one item line from a product, inserted directly (see product-items.test.ts for the real save path). */
function insertItemUsing(kind: 'quote' | 'invoice', productId: number) {
  const doc = kind === 'quote' ? createQuote(db, {}, '2026-12-01') : createInvoice(db, {}, '2026-12-01')
  db.prepare(`INSERT INTO ${kind}_items (${kind}_id, uid, sort_order, name, qty, product_id) VALUES (?, 'u1', 0, 'Pint', 12, ?)`).run(doc.id, productId)
}
