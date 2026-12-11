/** Phase 6: customer documents follow the shop's reference invoice layout (decisions 93–97). */
import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { migrate, MIGRATIONS } from '../../src/main/db/migrate'
import { seedIfEmpty } from '../../src/main/db/seed'
import { saveCustomer } from '../../src/main/db/repos/customers'
import { listGarments } from '../../src/main/db/repos/garments'
import { createInvoice, markInvoiceSent, saveInvoice, voidInvoice } from '../../src/main/db/repos/invoices'
import { recordPayment } from '../../src/main/db/repos/payments'
import { createQuote, saveQuote } from '../../src/main/db/repos/quotes'
import { editableSettings, getSettings, saveSettings } from '../../src/main/db/repos/settings'
import { buildDocument } from '../../src/main/documents'
import { footerTemplate, PDF_MARGINS } from '../../src/main/pdf/layout'
import { longDate } from '../../src/shared/documents'
import { InvoiceEditSchema, type InvoiceEdit, type InvoiceRecord, type PaymentInput } from '../../src/shared/invoice'
import { newImprint, newItem, newLine, QuoteEditSchema, type QuoteEdit, type QuoteRecord } from '../../src/shared/quote'
import type { CustomerInput } from '../../src/shared/schemas'

const TODAY = '2026-11-21'
let db: Database.Database
let customerId: number

const customer: CustomerInput = {
  company_name: 'Northside Audio Works', first_name: 'Dana', last_name: 'Reyes', email: 'dana@example.com', phone: '(555) 010-2299',
  billing_line1: '12 Example St', billing_line2: '', billing_city: 'Springfield', billing_state: 'IL', billing_postal_code: '62701',
  shipping_same_as_billing: true, shipping_line1: '', shipping_line2: '', shipping_city: '', shipping_state: '', shipping_postal_code: '',
  tax_exempt: false, exempt_cert_number: '', exempt_cert_attachment_id: null, exempt_cert_expires_on: null, pricing_matrix_id: null, notes: '', tags: []
}

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  migrate(db)
  seedIfEmpty(db)
  customerId = saveCustomer(db, customer).id
  saveSettings(db, {
    ...editableSettings(getSettings(db)),
    shop_name: 'Maple Street Print Co.', address_line1: '418 Example Avenue', city: 'Springfield', state: 'IL', postal_code: '62701', country: 'US',
    phone: '(555) 010-4477', email: 'hello@maplestreet.example', website: 'www.maplestreet.example', default_tax_bp: 0, payment_terms: 'net_15'
  })
})

const pick = <T extends object>(schema: { shape: object }, r: object): T => Object.fromEntries(Object.keys(schema.shape).map((k) => [k, (r as Record<string, unknown>)[k]])) as T
const qEdit = (q: QuoteRecord) => pick<QuoteEdit>(QuoteEditSchema, q)
const iEdit = (i: InvoiceRecord) => pick<InvoiceEdit>(InvoiceEditSchema, i)
const art = (name: string, description: string, cents: number) => newItem({ category: 'art', name, description, qty: 1, unit_price_cents: cents })
const pay = (over: Partial<PaymentInput>): PaymentInput => ({ invoice_id: null, quote_id: null, received_on: TODAY, amount_cents: 0, method: 'check', check_number: '', reference: '', note: '', is_deposit: false, ...over })

function artInvoice(): InvoiceRecord {
  const inv = createInvoice(db, { customer_id: customerId }, TODAY)
  return saveInvoice(db, { ...iEdit(inv), items: [art('Custom Pedal Art', 'Frankly CR', 15000), art('Graphic Design', 'Shirt layout', 5000)] }, TODAY).invoice
}

describe('masthead and customer block', () => {
  it('splits the business block into address and contact, and labels the document for the footer', () => {
    const { doc } = buildDocument(db, 'invoice', artInvoice().id, TODAY)
    expect(doc.shop).toEqual({ name: 'Maple Street Print Co.', logo_url: '', address: ['418 Example Avenue', 'Springfield, IL 62701', 'United States'], contact: ['(555) 010-4477', 'hello@maplestreet.example', 'www.maplestreet.example'] })
    expect(doc.label).toBe('Invoice #INV-1001')
    expect(doc.bill_to_label).toBe('Bill to')
    expect(doc.bill_to).toEqual({ name: 'Northside Audio Works', lines: ['Dana Reyes', '12 Example St', 'Springfield, IL 62701'], contact: ['dana@example.com', '(555) 010-2299'] })
    expect(doc.ship_to).toBeNull()
  })

  it('leaves the country off a shop with no address', () => {
    saveSettings(db, { ...editableSettings(getSettings(db)), address_line1: '', city: '', state: '', postal_code: '' })
    expect(buildDocument(db, 'invoice', artInvoice().id, TODAY).doc.shop.address).toEqual([])
  })
})

describe('invoice', () => {
  it('meta: number, dates, then the shaded amount due; payment terms only without a due date', () => {
    const inv = artInvoice()
    const { doc } = buildDocument(db, 'invoice', inv.id, TODAY)
    expect(doc.meta).toEqual([
      { label: 'Invoice Number', value: 'INV-1001' },
      { label: 'Invoice Date', value: 'November 21, 2026' },
      { label: 'Payment Due', value: 'December 6, 2026' }
    ])
    expect(doc.meta_total).toEqual({ label: 'Amount Due (USD)', value: '$200.00' })
    saveInvoice(db, { ...iEdit(inv), due_on: null, po_number: 'PO-7' }, TODAY)
    expect(buildDocument(db, 'invoice', inv.id, TODAY).doc.meta.slice(2)).toEqual([
      { label: 'Payment Terms', value: 'Net 15' },
      { label: 'P.O. Number', value: 'PO-7' }
    ])
  })

  it('items are rows; with no adjustments the totals are just Total, then Amount Due', () => {
    const { doc } = buildDocument(db, 'invoice', artInvoice().id, TODAY)
    expect(doc.items.map((x) => [x.name, x.description, x.qty, x.unit_price, x.total])).toEqual([
      ['Custom Pedal Art', 'Frankly CR', 1, '$150.00', '$150.00'],
      ['Graphic Design', 'Shirt layout', 1, '$50.00', '$50.00']
    ])
    expect(doc.totals).toEqual([{ label: 'Total', amount: '$200.00', strong: true }])
    expect(doc.due).toEqual({ label: 'Amount Due (USD)', amount: '$200.00' })
  })

  it('garment lines, fees, tax and a partial payment', () => {
    const g = listGarments(db, { search: 'gildan 5000' })[0]
    const inv = createInvoice(db, { customer_id: customerId }, TODAY)
    const line = newLine({ garment_id: g.id, garment: { brand: g.brand, style_number: g.style_number, name: g.name, category: g.category, supplier: g.supplier, supplier_other: '' }, costs: { base: g.cost_base_cents, '2xl': g.cost_2xl_cents, '3xl': g.cost_3xl_cents, '4xl_plus': g.cost_4xl_plus_cents }, color_name: 'Black', sizes: [{ size: 'M', qty: 12 }, { size: 'L', qty: 12 }], imprints: [newImprint({ colors: 1 })] })
    const saved = saveInvoice(db, { ...iEdit(inv), tax_bp_override: 800, lines: [line], items: [art('Logo cleanup', '', 3500)], fees: [{ uid: 'f1', fee_preset_id: null, name: 'Rush shipping box', kind: 'other', basis: 'per_job', quantity: 2, amount_cents: 1000, taxable: false }] }, TODAY).invoice
    markInvoiceSent(db, inv.id, TODAY)
    recordPayment(db, pay({ invoice_id: inv.id, amount_cents: 10000, check_number: '77' }))
    const { doc } = buildDocument(db, 'invoice', inv.id, TODAY)
    expect(doc.lines[0]).toMatchObject({ color: 'Black', sizes: 'M:12  L:12', imprints: ['Front – 1 color'], qty: 24 })
    expect(doc.fees.find((f) => f.name === 'Rush shipping box')).toEqual({ name: 'Rush shipping box', qty: '2', unit_price: '$10.00', amount: '$20.00' })
    expect(doc.totals.map((t) => t.label)).toEqual(['Subtotal', 'Sales tax (8%)', 'Total', 'Payment on November 21, 2026 using Check #77'])
    const balance = `$${((saved.total_cents - 10000) / 100).toFixed(2)}`
    expect(doc.due).toEqual({ label: 'Amount Due (USD)', amount: balance })
    expect(doc.meta_total).toEqual({ label: 'Amount Due (USD)', value: balance })
  })

  it('a fee whose amount is not qty × unit shows as one of its amount', () => {
    const inv = createInvoice(db, { customer_id: customerId }, TODAY)
    saveInvoice(db, { ...iEdit(inv), fees: [{ uid: 'f1', fee_preset_id: null, name: 'Art', kind: 'art', basis: 'per_hour', quantity: 0, amount_cents: 4500, taxable: false }] }, TODAY)
    const fee = buildDocument(db, 'invoice', inv.id, TODAY).doc.fees[0]
    expect([fee.qty, fee.unit_price, fee.amount]).toEqual(['1', fee.amount, fee.amount])
  })

  it('an overpaid invoice shows a credit; a void one has no amount due', () => {
    const inv = artInvoice()
    markInvoiceSent(db, inv.id, TODAY)
    recordPayment(db, pay({ invoice_id: inv.id, amount_cents: 25000 }))
    expect(buildDocument(db, 'invoice', inv.id, TODAY).doc.due).toEqual({ label: 'Credit (USD)', amount: '$50.00' })
    const other = artInvoice()
    markInvoiceSent(db, other.id, TODAY)
    voidInvoice(db, other.id, 'mistake')
    const v = buildDocument(db, 'invoice', other.id, TODAY).doc
    expect([v.stamp, v.due, v.meta_total]).toEqual(['VOID', null, null])
  })
})

describe('quote', () => {
  function itemQuote(deposit_bp: number) {
    const q = createQuote(db, { customer_id: customerId }, TODAY)
    return saveQuote(db, { ...qEdit(q), deposit_bp, items: [art('Custom Pedal Art', 'Frankly CR', 15000)] }, TODAY).quote
  }

  it('shaded Total (USD); the deposit due is the bold row', () => {
    const { doc } = buildDocument(db, 'quote', itemQuote(5000).id, TODAY)
    expect(doc.label).toBe('Quote #Q-1001')
    expect(doc.meta.map((m) => m.label)).toEqual(['Quote Number', 'Date', 'Valid Until'])
    expect(doc.meta_total).toEqual({ label: 'Total (USD)', value: '$150.00' })
    expect(doc.totals).toEqual([{ label: 'Total', amount: '$150.00', strong: true }])
    expect(doc.due).toEqual({ label: '50% Deposit Due (USD)', amount: '$75.00' })
  })

  it('no deposit: the bold row is the total', () => {
    const { doc } = buildDocument(db, 'quote', itemQuote(0).id, TODAY)
    expect(doc.totals).toEqual([])
    expect(doc.due).toEqual({ label: 'Total (USD)', amount: '$150.00' })
  })

  it('a deposit received: payments listed, then the balance', () => {
    const q = itemQuote(5000)
    recordPayment(db, pay({ quote_id: q.id, amount_cents: 7500, method: 'zelle', is_deposit: true }))
    const { doc } = buildDocument(db, 'quote', q.id, TODAY)
    expect(doc.totals.at(-1)).toEqual({ label: 'Deposit on November 21, 2026 using Zelle', amount: '−$75.00', muted: true })
    expect(doc.due).toEqual({ label: 'Balance (USD)', amount: '$75.00' })
  })
})

describe('receipt', () => {
  it('number, payment date, method, shaded amount paid; the payment is the item row', () => {
    const inv = artInvoice()
    markInvoiceSent(db, inv.id, TODAY)
    const p = recordPayment(db, pay({ invoice_id: inv.id, amount_cents: 5000, method: 'card', reference: 'auth 4411' }))
    const { doc } = buildDocument(db, 'receipt', p.id, TODAY)
    expect(doc.label).toBe(`Receipt #${p.receipt_number}`)
    expect(doc.meta).toEqual([
      { label: 'Receipt Number', value: p.receipt_number },
      { label: 'Payment Date', value: 'November 21, 2026' },
      { label: 'Method', value: 'Card' },
      { label: 'Reference', value: 'auth 4411' }
    ])
    expect(doc.meta_total).toEqual({ label: 'Amount Paid (USD)', value: '$50.00' })
    expect(doc.items).toEqual([{ name: 'Payment for Invoice #INV-1001', description: '', decoration: '', qty: 1, unit_price: '$50.00', total: '$50.00' }])
    expect(doc.due).toEqual({ label: 'Balance Remaining (USD)', amount: '$150.00' })
  })
})

describe('print layout', () => {
  it('footer reads "Page X of Y for <label>" with the label escaped', () => {
    const f = footerTemplate('Invoice #INV-1001')
    expect(f).toContain('Page <span class="pageNumber"></span> of <span class="totalPages"></span> for Invoice #INV-1001')
    expect(footerTemplate('Quote #<b>&')).toContain('for Quote #&#60;b&#62;&#38;')
    expect(footerTemplate('')).not.toContain(' for ')
  })

  it('the header text reads on a light accent', () => {
    expect(buildDocument(db, 'invoice', artInvoice().id, TODAY).doc).toMatchObject({ accent: '#000000', accent_fg: '#ffffff' })
    saveSettings(db, { ...editableSettings(getSettings(db)), accent_color: '#facc15' })
    expect(buildDocument(db, 'invoice', artInvoice().id, TODAY).doc).toMatchObject({ accent: '#facc15', accent_fg: '#000000' })
  })

  it('no left/right page margins so the header bar can run edge to edge', () => {
    expect(PDF_MARGINS).toMatchObject({ left: 0, right: 0 })
  })

  it('long dates', () => {
    expect(longDate('2026-07-18')).toBe('July 18, 2026')
    expect(longDate(null)).toBe('')
  })
})

describe('migration 009: black document accent for new shops', () => {
  it('a fresh database starts black', () => {
    const fresh = new Database(':memory:')
    migrate(fresh)
    seedIfEmpty(fresh)
    expect(getSettings(fresh).accent_color).toBe('#000000')
  })

  it('a shop that finished setup keeps its accent', () => {
    const old = new Database(':memory:')
    migrate(old, MIGRATIONS.filter((m) => m.version <= 8))
    old.prepare(`UPDATE settings SET setup_completed_at = '2026-01-01T00:00:00Z'`).run()
    migrate(old)
    expect(getSettings(old).accent_color).toBe('#2563eb')
    const custom = new Database(':memory:')
    migrate(custom, MIGRATIONS.filter((m) => m.version <= 8))
    custom.prepare(`UPDATE settings SET accent_color = '#16a34a'`).run()
    migrate(custom)
    expect(getSettings(custom).accent_color).toBe('#16a34a')
  })
})
