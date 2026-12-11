/** Phase 6: product / item lines on quotes and invoices, and hat lines (decisions 87–92). */
import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { migrate, MIGRATIONS } from '../../src/main/db/migrate'
import { seedIfEmpty } from '../../src/main/db/seed'
import { saveCustomer } from '../../src/main/db/repos/customers'
import { listGarments } from '../../src/main/db/repos/garments'
import { assertInvoiceSendable, convertQuote, createInvoice, getInvoiceDetail, loadInvoice, markInvoiceSent, saveInvoice } from '../../src/main/db/repos/invoices'
import { garmentOrder } from '../../src/main/db/repos/production'
import { dashboard, salesByPeriod, salesTax } from '../../src/main/db/repos/reports'
import { approveQuote, assertSendable, createQuote, duplicateQuote, getQuoteDetail, loadQuote, markSent, reviseQuote, saveQuote } from '../../src/main/db/repos/quotes'
import { editableSettings, getSettings, saveSettings } from '../../src/main/db/repos/settings'
import { buildDocument } from '../../src/main/documents'
import { InvoiceEditSchema, type InvoiceEdit, type InvoiceRecord } from '../../src/shared/invoice'
import { newImprint, newItem, newLine, QuoteEditSchema, type QuoteEdit, type QuoteItem, type QuoteRecord } from '../../src/shared/quote'
import type { CustomerInput } from '../../src/shared/schemas'

const TODAY = '2026-11-21'
let db: Database.Database
let customerId: number

const customer: CustomerInput = {
  company_name: 'Frankly CR', first_name: 'Frank', last_name: 'Lee', email: 'frank@example.com', phone: '',
  billing_line1: '', billing_line2: '', billing_city: '', billing_state: '', billing_postal_code: '',
  shipping_same_as_billing: true, shipping_line1: '', shipping_line2: '', shipping_city: '', shipping_state: '', shipping_postal_code: '',
  tax_exempt: false, exempt_cert_number: '', exempt_cert_attachment_id: null, exempt_cert_expires_on: null, pricing_matrix_id: null, notes: '', tags: []
}

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  migrate(db)
  seedIfEmpty(db)
  customerId = saveCustomer(db, customer).id
  saveSettings(db, { ...editableSettings(getSettings(db)), default_tax_bp: 800 })
})

const pick = <T extends object>(schema: { shape: object }, r: object): T => Object.fromEntries(Object.keys(schema.shape).map((k) => [k, (r as Record<string, unknown>)[k]])) as T
const qEdit = (q: QuoteRecord) => pick<QuoteEdit>(QuoteEditSchema, q)
const iEdit = (i: InvoiceRecord) => pick<InvoiceEdit>(InvoiceEditSchema, i)

const pedalArt = (): QuoteItem => newItem({ category: 'art', name: 'Custom Pedal Art', description: 'Hand-drawn art for one pedal', qty: 1, unit_price_cents: 15000 })
const pints = (): QuoteItem => newItem({ category: 'drinkware', name: '16 oz pint glass', decoration: '1-color print, 1 side', qty: 48, unit_price_cents: 650, unit_cost_cents: 225 })

function itemQuote(items: QuoteItem[], lines: QuoteEdit['lines'] = []): QuoteRecord {
  const q = createQuote(db, { customer_id: customerId }, TODAY)
  saveQuote(db, { ...qEdit(q), job_name: 'Pedal art', items, lines }, TODAY)
  return loadQuote(db, q.id)
}

describe('storage', () => {
  it('migration 008 adds the item tables', () => {
    expect(MIGRATIONS.find((m) => m.version === 8)).toMatchObject({ version: 8, name: 'items' })
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%_items'`).all() as { name: string }[]).map((r) => r.name)
    expect(tables).toEqual(expect.arrayContaining(['quote_items', 'invoice_items']))
  })

  it('saves and loads items with the quote, in order, with their totals', () => {
    const items = [pedalArt(), pints(), newItem({ category: 'service', name: 'Design consult', qty: 2, unit_price_cents: 5000, taxable: false })]
    const q = itemQuote(items)
    expect(q.items).toEqual(items)
    const rows = db.prepare('SELECT name, sort_order, total_cents FROM quote_items WHERE quote_id = ? ORDER BY sort_order').all(q.id)
    expect(rows).toEqual([
      { name: 'Custom Pedal Art', sort_order: 0, total_cents: 15000 },
      { name: '16 oz pint glass', sort_order: 1, total_cents: 31200 },
      { name: 'Design consult', sort_order: 2, total_cents: 10000 }
    ])
    // reorder and remove
    saveQuote(db, { ...qEdit(q), items: [items[2], items[0]] }, TODAY)
    expect(loadQuote(db, q.id).items.map((x) => x.name)).toEqual(['Design consult', 'Custom Pedal Art'])
  })

  it('an edit without items (older renderer) saves as none', () => {
    const q = itemQuote([pedalArt()])
    const { items: _i, ...rest } = qEdit(q)
    saveQuote(db, rest as QuoteEdit, TODAY)
    expect(loadQuote(db, q.id).items).toEqual([])
  })

  it('validates items', () => {
    const q = createQuote(db, { customer_id: customerId }, TODAY)
    expect(() => saveQuote(db, { ...qEdit(q), items: [newItem({ name: '  ' })] }, TODAY)).toThrow(/Item needs a name/)
    expect(() => saveQuote(db, { ...qEdit(q), items: [newItem({ name: 'Mug', qty: 0 })] }, TODAY)).toThrow(/at least 1/)
    expect(() => saveQuote(db, { ...qEdit(q), items: [newItem({ name: 'Mug', unit_price_cents: 1.5 })] }, TODAY)).toThrow()
  })

  it('revising and duplicating carry items with the same content', () => {
    const q = itemQuote([pedalArt(), pints()])
    markSent(db, q.id, TODAY)
    const r2 = reviseQuote(db, q.id, TODAY)
    expect(r2.items).toEqual(q.items)
    const dup = duplicateQuote(db, r2.id, TODAY)
    expect(dup.items).toEqual(q.items)
    const re = duplicateQuote(db, r2.id, TODAY, true)
    expect(re.items).toEqual(q.items)
    expect(re.total_cents).toBe(q.total_cents)
  })
})

describe('item-only documents', () => {
  it('price, send and approve with no garment lines', () => {
    const q = itemQuote([pedalArt()])
    const d = getQuoteDetail(db, q.id, TODAY)
    expect(d.breakdown).toMatchObject({ total_pieces: 0, products_subtotal_cents: 15000, subtotal_cents: 15000, tax_cents: 1200, total_cents: 16200, deposit_cents: 8100 })
    expect(q.total_cents).toBe(16200)
    expect(() => assertSendable(db, q.id, TODAY)).not.toThrow()
    expect(markSent(db, q.id, TODAY).status).toBe('sent')
    expect(approveQuote(db, q.id, 'Frank', TODAY).status).toBe('approved')
  })

  it('an empty quote still can’t be sent', () => {
    const q = itemQuote([])
    expect(() => markSent(db, q.id, TODAY)).toThrow(/line item with quantities or a product item/)
  })

  it('a standalone invoice with only items can be sent; an empty one can’t', () => {
    const empty = createInvoice(db, { customer_id: customerId }, TODAY)
    expect(() => assertInvoiceSendable(db, empty.id, TODAY)).toThrow(/Add something to bill/)
    const inv = createInvoice(db, { customer_id: customerId }, TODAY)
    saveInvoice(db, { ...iEdit(inv), items: [pedalArt()] }, TODAY)
    expect(() => assertInvoiceSendable(db, inv.id, TODAY)).not.toThrow()
    const sent = markInvoiceSent(db, inv.id, TODAY)
    expect(sent).toMatchObject({ status: 'sent', total_cents: 16200, balance_cents: 16200 })
    expect(sent.items.map((x) => x.name)).toEqual(['Custom Pedal Art'])
  })
})

describe('quote → invoice', () => {
  it('conversion copies items and their prices', () => {
    const g = listGarments(db, { search: 'gildan 5000' })[0]
    const line = newLine({
      garment_id: g.id,
      garment: { brand: g.brand, style_number: g.style_number, name: g.name, category: g.category, supplier: g.supplier, supplier_other: '' },
      costs: { base: g.cost_base_cents, '2xl': g.cost_2xl_cents, '3xl': g.cost_3xl_cents, '4xl_plus': g.cost_4xl_plus_cents },
      color_name: 'White',
      sizes: [{ size: 'M', qty: 24 }],
      imprints: [newImprint({ colors: 1 })]
    })
    const q = itemQuote([pints(), pedalArt()], [line])
    markSent(db, q.id, TODAY)
    approveQuote(db, q.id, '', TODAY)
    const inv = convertQuote(db, q.id, TODAY)
    expect(inv.items).toEqual(q.items)
    expect(inv.total_cents).toBe(loadQuote(db, q.id).total_cents)
    const b = getInvoiceDetail(db, inv.id, TODAY).breakdown
    expect(b.products_subtotal_cents).toBe(31200 + 15000)
    expect(b.garments_subtotal_cents).toBe(24 * 825)
    // the blank-garment order ignores items
    const order = garmentOrder(db, [{ kind: 'invoice', id: inv.id }])
    expect(order.total).toBe(24)
    expect(order.groups.flatMap((x) => x.items.map((i) => i.name))).toEqual(['Heavy Cotton T-Shirt'])
  })
})

describe('reports and dashboard', () => {
  it('count item sales, taxable and non-taxable', () => {
    const inv = createInvoice(db, { customer_id: customerId }, TODAY)
    saveInvoice(db, { ...iEdit(inv), items: [pedalArt(), newItem({ category: 'service', name: 'Design consult', qty: 1, unit_price_cents: 5000, taxable: false })] }, TODAY)
    markInvoiceSent(db, inv.id, TODAY)
    expect(loadInvoice(db, inv.id).total_cents).toBe(20000 + 1200)
    const sales = salesByPeriod(db, '2026-11-01', '2026-11-30')
    expect(sales.reduce((t, r) => t + r.net_sales_cents, 0)).toBe(20000)
    const tax = salesTax(db, '2026-11-01', '2026-11-30')
    expect(tax.reduce((t, r) => t + r.taxable_sales_cents, 0)).toBe(15000)
    expect(tax.reduce((t, r) => t + r.nontaxable_sales_cents, 0)).toBe(5000)
    expect(dashboard(db, TODAY).sales.this_month_cents).toBe(20000)
  })
})

describe('documents', () => {
  it('render items as rows with name, description, decoration, qty, price and amount', () => {
    const q = itemQuote([pedalArt(), pints()])
    const { doc } = buildDocument(db, 'quote', q.id, TODAY)
    expect(doc.lines).toEqual([])
    expect(doc.items).toEqual([
      { name: 'Custom Pedal Art', description: 'Hand-drawn art for one pedal', decoration: '', qty: 1, unit_price: '$150.00', total: '$150.00' },
      { name: '16 oz pint glass', description: '', decoration: '1-color print, 1 side', qty: 48, unit_price: '$6.50', total: '$312.00' }
    ])
    expect(doc.meta.find((m) => m.label === 'Pieces')).toBeUndefined()
    expect(JSON.stringify(doc)).not.toMatch(/2\.25|225/) // item cost stays internal
  })

  it('invoices show their items too', () => {
    const inv = createInvoice(db, { customer_id: customerId }, TODAY)
    saveInvoice(db, { ...iEdit(inv), items: [pedalArt()] }, TODAY)
    const { doc } = buildDocument(db, 'invoice', inv.id, TODAY)
    expect(doc.items.map((x) => [x.name, x.qty, x.unit_price, x.total])).toEqual([['Custom Pedal Art', 1, '$150.00', '$150.00']])
    expect(doc.totals.at(-1)).toEqual({ label: 'Total', amount: '$162.00', strong: true })
  })
})

describe('hats', () => {
  it('a one-size embroidered hat line prices in the base group and shows hat locations', () => {
    const hat = newLine({
      garment: { brand: 'Richardson', style_number: '112', name: 'Trucker Cap', category: 'hat', supplier: 'other', supplier_other: '' },
      costs: { base: 450, '2xl': 0, '3xl': 0, '4xl_plus': 0 },
      color_name: 'Black / White',
      sizes: [{ size: 'OSFA', qty: 24 }],
      imprints: [newImprint({ location: 'hat_front', method: 'embroidery', stitch_count: 6000 }), newImprint({ location: 'hat_left', method: 'embroidery', stitch_count: 2000 })]
    })
    const q = itemQuote([], [hat])
    const d = getQuoteDetail(db, q.id, TODAY)
    expect(d.breakdown.lines[0].groups.map((g) => [g.group, g.qty])).toEqual([['base', 24]])
    expect(d.breakdown.warnings.filter((w) => w.severity === 'warn')).toEqual([])
    expect(loadQuote(db, q.id).lines[0].imprints.map((i) => i.location)).toEqual(['hat_front', 'hat_left'])
    const { doc } = buildDocument(db, 'quote', q.id, TODAY)
    expect(doc.lines[0].sizes).toBe('OSFA:24')
    expect(doc.lines[0].imprints[0]).toMatch(/^Hat front – embroidery, 6,000 stitches/)
    expect(doc.lines[0].imprints[1]).toMatch(/^Hat left side – embroidery/)
  })
})

describe('migrations 008 and 009 on a database that already has data', () => {
  it('a real v7 database: existing quotes load with no items and can take items afterwards', () => {
    const old = new Database(':memory:')
    old.pragma('foreign_keys = ON')
    migrate(old, MIGRATIONS.filter((m) => m.version <= 7))
    seedIfEmpty(old)
    const c = saveCustomer(old, customer)
    const ts = new Date().toISOString()
    // Written as v7 stored it (today's repo code expects the latest schema).
    const qid = Number(old.prepare(`INSERT INTO quotes (number, root_number, customer_id, issued_on, created_at, updated_at, total_cents) VALUES ('Q-1001', 'Q-1001', ?, ?, ?, ?, 4321)`).run(c.id, TODAY, ts, ts).lastInsertRowid)
    old.prepare(`INSERT INTO quote_fees (quote_id, uid, sort_order, name, kind, basis, quantity, amount_cents, taxable) VALUES (?, 'f1', 0, 'Art setup', 'art', 'per_job', NULL, 3500, 1)`).run(qid)
    old.prepare(`UPDATE settings SET setup_completed_at = ?, accent_color = '#2563eb' WHERE id = 1`).run(ts)
    expect(migrate(old)).toEqual(MIGRATIONS.filter((m) => m.version > 7).map((m) => m.version))
    const q = loadQuote(old, qid)
    expect(q.items).toEqual([])
    expect(q.fees.map((f) => f.name)).toEqual(['Art setup'])
    expect(q.total_cents).toBe(4321)
    // finished setup: the accent is the shop's own choice and stays
    expect(getSettings(old).accent_color).toBe('#2563eb')
    saveQuote(old, { ...pick<QuoteEdit>(QuoteEditSchema, q), items: [pedalArt()] }, TODAY)
    expect(loadQuote(old, qid).items.map((x) => x.name)).toEqual(['Custom Pedal Art'])
  })

  it('a populated database (quotes, invoices, payments) keeps every total through 008 and 009', () => {
    const g = listGarments(db, { search: 'gildan 5000' })[0]
    const line = newLine({
      garment_id: g.id,
      garment: { brand: g.brand, style_number: g.style_number, name: g.name, category: g.category, supplier: g.supplier, supplier_other: '' },
      costs: { base: g.cost_base_cents, '2xl': g.cost_2xl_cents, '3xl': g.cost_3xl_cents, '4xl_plus': g.cost_4xl_plus_cents },
      color_name: 'White',
      sizes: [{ size: 'M', qty: 24 }, { size: '2XL', qty: 6 }],
      imprints: [newImprint({ colors: 2 })]
    })
    const q = itemQuote([], [line])
    markSent(db, q.id, TODAY)
    approveQuote(db, q.id, '', TODAY)
    const inv = convertQuote(db, q.id, TODAY)
    markInvoiceSent(db, inv.id, TODAY)
    const before = { quote: loadQuote(db, q.id), invoice: loadInvoice(db, inv.id), qd: getQuoteDetail(db, q.id, TODAY).breakdown, id: getInvoiceDetail(db, inv.id, TODAY).breakdown }
    // Roll the schema back to v7: 008 only adds tables, 009 only changes one setting, 010 adds products
    // (011 only adds settings columns and stays applied).
    db.exec(`DROP TABLE quote_items; DROP TABLE invoice_items; DROP TABLE products; DELETE FROM schema_migrations WHERE version BETWEEN 8 AND 10;`)
    db.prepare(`UPDATE settings SET setup_completed_at = NULL, accent_color = '#2563EB' WHERE id = 1`).run()
    migrate(db)
    expect(db.pragma('foreign_key_check')).toEqual([])
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(loadQuote(db, q.id)).toEqual(before.quote)
    expect(loadInvoice(db, inv.id)).toEqual(before.invoice)
    expect(getQuoteDetail(db, q.id, TODAY).breakdown).toEqual(before.qd)
    expect(getInvoiceDetail(db, inv.id, TODAY).breakdown).toEqual(before.id)
    // setup not finished and still the old blue (any case): documents start black
    expect(getSettings(db).accent_color).toBe('#000000')
  })
})

describe('item money edge cases', () => {
  const inv = (items: QuoteItem[], patch: Partial<InvoiceEdit> = {}, cid = customerId) => {
    const i = createInvoice(db, { customer_id: cid }, TODAY)
    return saveInvoice(db, { ...iEdit(i), items, ...patch }, TODAY).breakdown
  }
  it('a flat discount spread over taxable and non-taxable items taxes only the taxable share', () => {
    // 100.00 taxable + 50.00 non-taxable, $30 off: taxable 100 − 30×100/150 = 80.00 → 8% = 6.40
    const b = inv([newItem({ name: 'Mug', qty: 10, unit_price_cents: 1000 }), newItem({ name: 'Design', qty: 1, unit_price_cents: 5000, taxable: false })], { discount_mode: 'flat', discount_value: 3000 })
    expect(b).toMatchObject({ subtotal_cents: 15000, discount_cents: 3000, taxable_cents: 8000, tax_cents: 640, total_cents: 12640 })
  })
  it('an exempt customer pays no tax on taxable items', () => {
    const exempt = saveCustomer(db, { ...customer, company_name: 'School', email: 's@example.com', tax_exempt: true, exempt_cert_number: 'X1' }).id
    const b = inv([newItem({ name: 'Mug', qty: 3, unit_price_cents: 999 })], {}, exempt)
    expect(b).toMatchObject({ subtotal_cents: 2997, tax_cents: 0, total_cents: 2997, tax_exempt_applied: true })
  })
  it('all non-taxable items: no tax, and a percent discount and rush keep integer cents', () => {
    const b = inv([newItem({ name: 'Design', qty: 3, unit_price_cents: 3333, taxable: false })], { discount_mode: 'percent', discount_value: 1000, rush: true })
    expect(Number.isInteger(b.total_cents) && Number.isInteger(b.discount_cents) && Number.isInteger(b.rush_cents)).toBe(true)
    expect(b.tax_cents).toBe(0)
    expect(b.discount_cents).toBe(1000)
  })
})
