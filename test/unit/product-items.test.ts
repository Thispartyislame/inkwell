/** Phase 7: saved products on quotes and invoices, and global search (decisions 111–113). */
import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { migrate, MIGRATIONS } from '../../src/main/db/migrate'
import { seedIfEmpty } from '../../src/main/db/seed'
import { saveCustomer } from '../../src/main/db/repos/customers'
import { convertQuote, createInvoice, loadInvoice, saveInvoice, setInvoiceArchived } from '../../src/main/db/repos/invoices'
import { getProduct, productUses, removeProduct, saveProduct, setProductArchived } from '../../src/main/db/repos/products'
import { approveQuote, createQuote, duplicateQuote, loadQuote, markSent, reviseQuote, saveQuote, setQuoteArchived } from '../../src/main/db/repos/quotes'
import { globalSearch } from '../../src/main/db/repos/search'
import { InvoiceEditSchema, type InvoiceEdit, type InvoiceRecord } from '../../src/shared/invoice'
import {
  breakPrice,
  followsBreaks,
  isPriceManual,
  itemFromProduct,
  linkItem,
  productFromItem,
  productMatches,
  productUpdateFromItem,
  resetItemPrice,
  setItemPrice,
  setItemQty
} from '../../src/shared/product-items'
import { EMPTY_PRODUCT, ProductSchema, type Product, type ProductInput } from '../../src/shared/products'
import { newItem, QuoteEditSchema, QuoteItemSchema, type QuoteEdit, type QuoteItem, type QuoteRecord } from '../../src/shared/quote'
import type { CustomerInput } from '../../src/shared/schemas'

const TODAY = '2026-12-11'
let db: Database.Database
let customerId: number

const customer: CustomerInput = {
  company_name: 'Riverside Brewing', first_name: 'Dana', last_name: 'Ortiz', email: 'dana@example.com', phone: '',
  billing_line1: '', billing_line2: '', billing_city: '', billing_state: '', billing_postal_code: '',
  shipping_same_as_billing: true, shipping_line1: '', shipping_line2: '', shipping_city: '', shipping_state: '', shipping_postal_code: '',
  tax_exempt: false, exempt_cert_number: '', exempt_cert_attachment_id: null, exempt_cert_expires_on: null, pricing_matrix_id: null, notes: '', tags: []
}

const pintInput: ProductInput = {
  ...EMPTY_PRODUCT,
  name: '16 oz pint glass',
  category: 'drinkware',
  description: 'Clear shaker pint',
  decoration: '1-color print, 1 side',
  supplier: 'Acme Promo',
  sku: 'PG-16',
  unit_cost_cents: 225,
  price_breaks: [
    { min_qty: 1, unit_price_cents: 800 },
    { min_qty: 24, unit_price_cents: 650 },
    { min_qty: 72, unit_price_cents: 575 }
  ],
  taxable: true,
  notes: 'internal'
}

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  migrate(db)
  seedIfEmpty(db)
  customerId = saveCustomer(db, customer).id
})

const pick = <T extends object>(schema: { shape: object }, r: object): T => Object.fromEntries(Object.keys(schema.shape).map((k) => [k, (r as Record<string, unknown>)[k]])) as T
const qEdit = (q: QuoteRecord) => pick<QuoteEdit>(QuoteEditSchema, q)
const iEdit = (i: InvoiceRecord) => pick<InvoiceEdit>(InvoiceEditSchema, i)

function quoteWith(items: QuoteItem[], job = 'Taproom glassware'): QuoteRecord {
  const q = createQuote(db, { customer_id: customerId }, TODAY)
  saveQuote(db, { ...qEdit(q), job_name: job, items }, TODAY)
  return loadQuote(db, q.id)
}

describe('picking a product (snapshot)', () => {
  it('copies the product into the line, priced for the quantity, and links it', () => {
    const p = saveProduct(db, pintInput)
    const x = itemFromProduct(p, 12, 'u1')
    expect(x).toEqual({
      uid: 'u1',
      category: 'drinkware',
      name: '16 oz pint glass',
      description: 'Clear shaker pint',
      decoration: '1-color print, 1 side',
      qty: 12,
      unit_price_cents: 800,
      unit_cost_cents: 225,
      taxable: true,
      product_id: p.id,
      price_breaks: p.price_breaks,
      price_manual: false
    })
    expect(itemFromProduct(p, 24).unit_price_cents).toBe(650)
    expect(itemFromProduct(p).qty).toBe(1)
    // the copy of the breaks is not the product's array
    expect(x.price_breaks).not.toBe(p.price_breaks)
    expect(QuoteItemSchema.parse(x)).toEqual(x)
  })

  it('editing, archiving or deleting the product never changes a saved quote or invoice', () => {
    const p = saveProduct(db, pintInput)
    const q = quoteWith([itemFromProduct(p, 24)])
    const inv = createInvoice(db, { customer_id: customerId }, TODAY)
    saveInvoice(db, { ...iEdit(inv), items: [itemFromProduct(p, 30)] }, TODAY)
    const qBefore = loadQuote(db, q.id)
    const iBefore = loadInvoice(db, inv.id)

    saveProduct(db, { ...pintInput, id: p.id, name: 'Renamed pint', unit_cost_cents: 300, price_breaks: [{ min_qty: 1, unit_price_cents: 1200 }], taxable: false })
    expect(loadQuote(db, q.id)).toEqual(qBefore)
    expect(loadInvoice(db, inv.id)).toEqual(iBefore)
    setProductArchived(db, p.id, true)
    expect(loadQuote(db, q.id)).toEqual(qBefore)
    expect(loadInvoice(db, inv.id).items).toEqual(iBefore.items)
    expect(qBefore.items[0]).toMatchObject({ name: '16 oz pint glass', unit_price_cents: 650, unit_cost_cents: 225, taxable: true })

    // re-saving the quote (e.g. a qty change in the builder) re-applies the line's own copy of
    // the breaks, not the edited product's
    const moved = setItemQty(qBefore.items[0], 72)
    saveQuote(db, { ...qEdit(qBefore), items: [moved] }, TODAY)
    expect(loadQuote(db, q.id).items[0]).toMatchObject({ qty: 72, unit_price_cents: 575, name: '16 oz pint glass' })
  })
})

describe('product_id round-trip and carry-through', () => {
  it('saves and loads product_id, price breaks and the manual flag; blank items stay unlinked', () => {
    const p = saveProduct(db, pintInput)
    const linked = setItemPrice(itemFromProduct(p, 24), 600)
    const blank = newItem({ name: 'Design consult', qty: 2, unit_price_cents: 5000 })
    const q = quoteWith([linked, blank])
    expect(q.items).toEqual([linked, blank])
    expect(q.items[0]).toMatchObject({ product_id: p.id, price_manual: true, unit_price_cents: 600 })
    expect(q.items[1]).toMatchObject({ product_id: null, price_breaks: null, price_manual: false })
    expect(db.prepare('SELECT product_id, price_manual, price_breaks FROM quote_items WHERE quote_id = ? ORDER BY sort_order').all(q.id)).toEqual([
      { product_id: p.id, price_manual: 1, price_breaks: JSON.stringify(p.price_breaks) },
      { product_id: null, price_manual: 0, price_breaks: null }
    ])
  })

  it('an edit from an older renderer (no product fields) saves the line as unlinked', () => {
    const q = createQuote(db, { customer_id: customerId }, TODAY)
    const old = { uid: 'x', category: 'product', name: 'Mug', description: '', decoration: '', qty: 2, unit_price_cents: 900, unit_cost_cents: null, taxable: true }
    saveQuote(db, { ...qEdit(q), items: [old as QuoteItem] }, TODAY)
    expect(loadQuote(db, q.id).items[0]).toEqual({ ...old, product_id: null, price_breaks: null, price_manual: false })
  })

  it('invoices round-trip product_id too', () => {
    const p = saveProduct(db, pintInput)
    const inv = createInvoice(db, { customer_id: customerId }, TODAY)
    const x = itemFromProduct(p, 48)
    saveInvoice(db, { ...iEdit(inv), items: [x] }, TODAY)
    expect(loadInvoice(db, inv.id).items).toEqual([x])
  })

  it('revise, duplicate, reorder and convert carry product_id, breaks and the manual flag', () => {
    const p = saveProduct(db, pintInput)
    const items = [itemFromProduct(p, 24), setItemPrice(itemFromProduct(p, 12), 700)]
    const q = quoteWith(items)
    const strip = (xs: QuoteItem[]) => xs.map(({ uid: _u, ...x }) => x)
    markSent(db, q.id, TODAY)
    const r2 = reviseQuote(db, q.id, TODAY)
    expect(strip(r2.items)).toEqual(strip(items))
    expect(strip(duplicateQuote(db, r2.id, TODAY).items)).toEqual(strip(items))
    expect(strip(duplicateQuote(db, r2.id, TODAY, true).items)).toEqual(strip(items))
    markSent(db, r2.id, TODAY)
    approveQuote(db, r2.id, 'Dana', TODAY)
    const inv = convertQuote(db, r2.id, TODAY)
    expect(strip(inv.items)).toEqual(strip(items))
    expect(db.prepare('SELECT product_id, price_manual FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order').all(inv.id)).toEqual([
      { product_id: p.id, price_manual: 0 },
      { product_id: p.id, price_manual: 1 }
    ])
    // every copy counts as a use
    expect(productUses(db, p.id)).toBe(2 * 5)
  })

  it('a product deleted while a document was open just unlinks the line on save', () => {
    const p = saveProduct(db, pintInput)
    const q = createQuote(db, { customer_id: customerId }, TODAY)
    const x = itemFromProduct(p, 24)
    expect(removeProduct(db, p.id).action).toBe('deleted')
    saveQuote(db, { ...qEdit(q), items: [x] }, TODAY)
    expect(loadQuote(db, q.id).items[0]).toEqual({ ...x, product_id: null })
  })

  it('a product created after that delete never takes the deleted one’s id (the open line stays unlinked)', () => {
    saveProduct(db, { ...pintInput, name: 'Older mug' })
    const p = saveProduct(db, pintInput)
    const x = itemFromProduct(p, 24) // on a draft that is still open
    expect(removeProduct(db, p.id).action).toBe('deleted')
    const other = saveProduct(db, { ...pintInput, name: 'Koozie', price_breaks: [{ min_qty: 1, unit_price_cents: 150 }] })
    expect(other.id).not.toBe(p.id)
    const q = createQuote(db, { customer_id: customerId }, TODAY)
    saveQuote(db, { ...qEdit(q), items: [x] }, TODAY)
    expect(loadQuote(db, q.id).items[0].product_id).toBeNull()
    expect(productUses(db, other.id)).toBe(0)
  })

  it('migration 013 keeps products and the lines that link them on a database with data', () => {
    expect(MIGRATIONS.some((m) => m.version === 13)).toBe(true)
    const old = new Database(':memory:')
    old.pragma('foreign_keys = ON')
    migrate(old, MIGRATIONS.filter((m) => m.version <= 12))
    seedIfEmpty(old)
    const a = saveProduct(old, pintInput)
    const b = saveProduct(old, { ...pintInput, name: 'Mug' })
    setProductArchived(old, b.id, true)
    old.prepare('INSERT INTO quotes (number, root_number, revision, status, issued_on, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?)').run('Q-1', 'Q-1', 'draft', TODAY, TODAY, TODAY)
    old.prepare(`INSERT INTO quote_items (quote_id, uid, sort_order, name, qty, product_id, price_manual) VALUES (1, 'u', 0, 'Pint', 3, ?, 1)`).run(b.id)
    expect(migrate(old)).toContain(13)
    expect(old.pragma('foreign_key_check')).toEqual([])
    expect(getProduct(old, a.id)).toEqual(a)
    expect(getProduct(old, b.id).archived_at).not.toBeNull()
    expect(productUses(old, b.id)).toBe(1)
    // the link is still enforced: deleting the product unlinks the line
    old.prepare('DELETE FROM products WHERE id = ?').run(b.id)
    expect(old.prepare('SELECT product_id, price_manual FROM quote_items').get()).toEqual({ product_id: null, price_manual: 1 })
    // and ids are never reused
    expect(saveProduct(old, { ...pintInput, name: 'New' }).id).toBe(b.id + 1)
    old.close()
  })

  it('rejects bad price-break copies', () => {
    const q = createQuote(db, { customer_id: customerId }, TODAY)
    const x = newItem({ name: 'Mug', price_breaks: [] })
    expect(() => saveQuote(db, { ...qEdit(q), items: [x] }, TODAY)).toThrow()
    expect(() => saveQuote(db, { ...qEdit(q), items: [{ ...x, price_breaks: [{ min_qty: 0, unit_price_cents: 5 }] }] }, TODAY)).toThrow()
    expect(() => saveQuote(db, { ...qEdit(q), items: [{ ...x, price_breaks: null, product_id: -1 }] }, TODAY)).toThrow()
  })

  it('migration 012 adds the columns to a v11 database with items, unlinked and automatic', () => {
    expect(MIGRATIONS.some((m) => m.version === 12 && m.name === 'item_price_breaks')).toBe(true)
    const old = new Database(':memory:')
    old.pragma('foreign_keys = ON')
    migrate(old, MIGRATIONS.filter((m) => m.version <= 11))
    seedIfEmpty(old)
    old.prepare('INSERT INTO quotes (number, root_number, revision, status, issued_on, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?)').run('Q-1', 'Q-1', 'draft', TODAY, TODAY, TODAY)
    old.prepare(`INSERT INTO quote_items (quote_id, uid, sort_order, name, qty) VALUES (1, 'u', 0, 'Mug', 3)`).run()
    expect(migrate(old)).toContain(12)
    expect(old.pragma('foreign_key_check')).toEqual([])
    expect(old.prepare('SELECT product_id, price_breaks, price_manual FROM quote_items').get()).toEqual({ product_id: null, price_breaks: null, price_manual: 0 })
    expect(loadQuote(old, 1).items[0]).toMatchObject({ name: 'Mug', product_id: null, price_breaks: null, price_manual: false })
    old.close()
  })
})

describe('price breaks on the line vs a price set by hand', () => {
  let p: Product
  beforeEach(() => {
    p = saveProduct(db, pintInput)
  })

  it('quantity changes re-apply the matching break', () => {
    let x = itemFromProduct(p, 12)
    expect(followsBreaks(x)).toBe(true)
    expect(x.unit_price_cents).toBe(800)
    x = setItemQty(x, 24)
    expect(x.unit_price_cents).toBe(650)
    x = setItemQty(x, 100)
    expect(x.unit_price_cents).toBe(575)
    x = setItemQty(x, 23)
    expect(x.unit_price_cents).toBe(800)
    // an in-between 0 while typing keeps the price
    expect(setItemQty(x, 0)).toMatchObject({ qty: 0, unit_price_cents: 800 })
  })

  it('a hand edit stops that; reset goes back to the break for the current quantity', () => {
    let x = setItemPrice(itemFromProduct(p, 12), 725)
    expect(isPriceManual(x)).toBe(true)
    expect(followsBreaks(x)).toBe(false)
    x = setItemQty(x, 24)
    expect(x).toMatchObject({ qty: 24, unit_price_cents: 725 })
    expect(breakPrice(x)).toBe(650)
    x = resetItemPrice(x)
    expect(x).toMatchObject({ unit_price_cents: 650, price_manual: false })
    x = setItemQty(x, 72)
    expect(x.unit_price_cents).toBe(575)
  })

  it('setting the same price is not a hand edit', () => {
    const x = itemFromProduct(p, 24)
    expect(setItemPrice(x, 650)).toBe(x)
  })

  it('blank items: quantity never touches the price and there is nothing to reset', () => {
    const x = newItem({ name: 'Mug', unit_price_cents: 900 })
    const y = setItemPrice(setItemQty(x, 50), 950)
    expect(y).toMatchObject({ qty: 50, unit_price_cents: 950, price_manual: false })
    expect(isPriceManual(y)).toBe(false)
    expect(breakPrice(y)).toBeNull()
    expect(resetItemPrice(y)).toMatchObject({ unit_price_cents: 950 })
  })
})

describe('save as product', () => {
  it('a blank item becomes a product with one unit price and is linked to it', () => {
    const x = newItem({ category: 'art', name: '  Custom Pedal Art ', description: 'Hand-drawn', decoration: 'digital', qty: 3, unit_price_cents: 15000, unit_cost_cents: 4000, taxable: false })
    const input = productFromItem(x)
    expect(ProductSchema.safeParse(input).success).toBe(true)
    const p = saveProduct(db, input)
    expect(p).toMatchObject({ name: 'Custom Pedal Art', category: 'art', description: 'Hand-drawn', decoration: 'digital', unit_cost_cents: 4000, taxable: false, price_breaks: [{ min_qty: 1, unit_price_cents: 15000 }] })
    const linked = linkItem(x, p)
    expect(linked).toMatchObject({ product_id: p.id, price_manual: false, unit_price_cents: 15000, qty: 3 })
    // and the link is stored: the product is now "used"
    quoteWith([linked])
    expect(removeProduct(db, p.id)).toEqual({ action: 'archived', uses: 1 })
  })

  it('updating a linked product: details from the line; one price takes the line price, breaks stay', () => {
    const single = saveProduct(db, { ...pintInput, price_breaks: [{ min_qty: 1, unit_price_cents: 800 }] })
    const x = { ...itemFromProduct(single, 10), name: 'Pint glass (frosted)', unit_price_cents: 850, unit_cost_cents: 250 }
    const u = saveProduct(db, productUpdateFromItem(single, x))
    expect(u).toMatchObject({ id: single.id, name: 'Pint glass (frosted)', unit_cost_cents: 250, price_breaks: [{ min_qty: 1, unit_price_cents: 850 }], supplier: 'Acme Promo', sku: 'PG-16', notes: 'internal' })
    expect(linkItem(x, u).price_manual).toBe(false)

    const withBreaks = saveProduct(db, pintInput)
    const y = setItemPrice(itemFromProduct(withBreaks, 30), 600)
    const u2 = saveProduct(db, productUpdateFromItem(withBreaks, y))
    expect(u2.price_breaks).toEqual(withBreaks.price_breaks)
    // the line's price differs from the 24+ break, so it stays "set by hand"
    expect(linkItem(y, u2)).toMatchObject({ price_manual: true, unit_price_cents: 600, price_breaks: withBreaks.price_breaks })
  })
})

describe('delete vs archive now that lines link products', () => {
  it('a product on a saved quote or invoice is archived, not deleted; an unused one is deleted', () => {
    const used = saveProduct(db, pintInput)
    const unused = saveProduct(db, { ...pintInput, name: 'Mug' })
    quoteWith([itemFromProduct(used, 24)])
    expect(productUses(db, used.id)).toBe(1)
    expect(removeProduct(db, used.id)).toEqual({ action: 'archived', uses: 1 })
    expect(getProduct(db, used.id).archived_at).not.toBeNull()
    expect(removeProduct(db, unused.id)).toEqual({ action: 'deleted', uses: 0 })
  })

  it('a product only on an invoice, or on an archived quote, still counts as used', () => {
    const a = saveProduct(db, pintInput)
    const inv = createInvoice(db, { customer_id: customerId }, TODAY)
    saveInvoice(db, { ...iEdit(inv), items: [itemFromProduct(a)] }, TODAY)
    expect(removeProduct(db, a.id).action).toBe('archived')
    const b = saveProduct(db, { ...pintInput, name: 'Koozie' })
    const q = quoteWith([itemFromProduct(b)])
    setQuoteArchived(db, q.id, true)
    expect(removeProduct(db, b.id).action).toBe('archived')
  })

  it('removing the line from the draft frees the product again', () => {
    const a = saveProduct(db, pintInput)
    const q = quoteWith([itemFromProduct(a)])
    saveQuote(db, { ...qEdit(q), items: [] }, TODAY)
    expect(removeProduct(db, a.id).action).toBe('deleted')
  })
})

describe('picker filter', () => {
  it('matches every word across name, SKU, supplier, description, decoration and category', () => {
    const p = { ...pintInput } as Product
    expect(productMatches(p, '')).toBe(true)
    expect(productMatches(p, 'PINT acme')).toBe(true)
    expect(productMatches(p, 'pg-16 1-color')).toBe(true)
    expect(productMatches(p, 'drinkware')).toBe(true)
    expect(productMatches(p, 'pint mug')).toBe(false)
  })
})

describe('global search', () => {
  it('finds saved products (active first, archived marked)', () => {
    const a = saveProduct(db, pintInput)
    const b = saveProduct(db, { ...pintInput, name: 'Pint glass, old style' })
    setProductArchived(db, b.id, true)
    const r = globalSearch(db, 'pint').filter((x) => x.kind === 'product')
    expect(r.map((x) => x.id)).toEqual([a.id, b.id])
    expect(r[0]).toMatchObject({ title: '16 oz pint glass', subtitle: 'Saved product · Drinkware · from $5.75' })
    expect(r[1].subtitle).toMatch(/archived$/)
    expect(globalSearch(db, 'PG-16').map((x) => x.kind)).toContain('product')
  })

  it('finds quotes and invoices by item name, description or decoration, once each', () => {
    const q = quoteWith([newItem({ name: 'Custom Pedal Art', description: 'Fuzz pedal, full color', qty: 1, unit_price_cents: 15000 }), newItem({ name: 'Pedal sticker', qty: 10, unit_price_cents: 100 })], 'Spring order')
    const inv = createInvoice(db, { customer_id: customerId }, TODAY)
    saveInvoice(db, { ...iEdit(inv), job_name: 'Invoice job', items: [newItem({ name: 'Koozie', decoration: 'pedal logo', qty: 50, unit_price_cents: 150 })] }, TODAY)
    const r = globalSearch(db, 'pedal')
    expect(r.filter((x) => x.kind === 'quote')).toEqual([{ kind: 'quote', id: q.id, title: `${q.number} · Spring order`, subtitle: 'Item: Custom Pedal Art · Riverside Brewing · draft' }])
    expect(r.filter((x) => x.kind === 'invoice').map((x) => x.id)).toEqual([inv.id])
    // every word, across fields of the same line
    expect(globalSearch(db, 'fuzz custom').map((x) => x.id)).toEqual([q.id])
    expect(globalSearch(db, 'fuzz koozie')).toEqual([])
    // a quote matched by its job name isn't listed twice
    const both = globalSearch(db, 'spring').filter((x) => x.kind === 'quote')
    expect(both).toHaveLength(1)
    expect(both[0].subtitle).not.toMatch(/Item:/)
  })

  it('leaves out archived documents and replaced revisions, and treats wildcards literally', () => {
    const q = quoteWith([newItem({ name: 'Growler 64 oz', qty: 6, unit_price_cents: 1800 })])
    markSent(db, q.id, TODAY)
    const r2 = reviseQuote(db, q.id, TODAY)
    expect(globalSearch(db, 'growler').map((x) => x.id)).toEqual([r2.id])
    setQuoteArchived(db, r2.id, true)
    expect(globalSearch(db, 'growler')).toEqual([])
    const inv = createInvoice(db, { customer_id: customerId }, TODAY)
    saveInvoice(db, { ...iEdit(inv), items: [newItem({ name: '100% cotton tote', qty: 1, unit_price_cents: 500 })] }, TODAY)
    expect(globalSearch(db, '100%').map((x) => x.id)).toEqual([inv.id])
    expect(globalSearch(db, '0_c')).toEqual([])
    setInvoiceArchived(db, inv.id, true)
    expect(globalSearch(db, 'tote')).toEqual([])
  })
})
