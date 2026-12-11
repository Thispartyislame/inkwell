/**
 * Customer-facing documents (quote, invoice, receipt) and the internal garment order. Built from
 * the record and settings into plain display strings, so the PDF template can only ever show what
 * is put here: no costs, markup, margin or internal notes.
 */
import { luminance } from './colors'
import { bpToPercentString, formatMoney } from './money'
import { imprintSummary } from './pricing/engine'
import type { QuoteBreakdown } from './pricing/types'
import { garmentTitle, sizeBreakdown, toImprintInput, type QuoteCustomerSummary, type QuoteRecord } from './quote'
import type { Settings } from './schemas'
import { PAYMENT_METHOD_LABELS, type InvoiceRecord, type Payment } from './invoice'
import { SIZE_GROUP_LABELS } from './sizes'

export interface DocLine {
  title: string
  color: string
  description: string
  sizes: string
  imprints: string[]
  /** "$9.00" or ["S–XL $9.00", "2XL $11.00"] */
  unit_prices: string[]
  qty: number
  total: string
}

/** A product / item line: bold name, description and decoration underneath. */
export interface DocItem {
  name: string
  description: string
  decoration: string
  qty: number
  unit_price: string
  total: string
}

/** A fee as a row of the items table. */
export interface DocFee {
  name: string
  qty: string
  unit_price: string
  amount: string
}

export interface DocAmount {
  label: string
  amount: string
  strong?: boolean
  muted?: boolean
}

export interface DocImage {
  url: string
  caption: string
}

/** A customer block: bold name, contact person and address, a gap, then email / phone. */
export interface DocParty {
  name: string
  lines: string[]
  contact: string[]
}

export interface CustomerDocument {
  type: 'quote' | 'invoice' | 'receipt' | 'garment_order'
  title: string
  number: string
  /** "Invoice #INV-1001": used in the page footer ("Page 1 of 2 for Invoice #INV-1001") */
  label: string
  /** items header bar color, and the heading text color that reads on it */
  accent: string
  accent_fg: string
  /** business block: bold name, address lines, a gap, then phone / email / website */
  shop: { name: string; logo_url: string; address: string[]; contact: string[] }
  /** right-aligned label: value rows next to the customer */
  meta: { label: string; value: string }[]
  /** the shaded row under the meta ("Amount Due (USD)") */
  meta_total: { label: string; value: string } | null
  /** "Bill to", "Prepared for", "Received from" */
  bill_to_label: string
  bill_to: DocParty | null
  ship_to: DocParty | null
  job_name: string
  lines: DocLine[]
  /** product / item lines, after the garment lines */
  items: DocItem[]
  fees: DocFee[]
  /** rows above the rule: subtotal, discount, tax, total, payments */
  totals: DocAmount[]
  /** the bold row under the rule ("Amount Due (USD)") */
  due: { label: string; amount: string } | null
  notes: string
  images: DocImage[]
  /** how to pay (invoices with a balance) */
  how_to_pay: string
  /** receipts: a short statement above the payment row */
  receipt: { heading: string } | null
  /** garment order: one table per supplier */
  order?: { size_columns: string[]; groups: { supplier: string; rows: { style: string; color: string; sizes: string[]; total: string; cost: string }[]; total: string; cost: string }[]; show_cost: boolean; jobs: string[] }
  terms: string
  footer: string
  signature: boolean
  /** shown diagonally when the document is not a live offer */
  stamp: string
}

const COUNTRY_NAMES: Record<string, string> = { US: 'United States', CA: 'Canada', MX: 'Mexico', GB: 'United Kingdom', AU: 'Australia' }

/** "July 18, 2026" */
export function longDate(iso: string | null | undefined): string {
  if (!iso) return ''
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}

function shopBlock(s: Settings, logo_url: string): CustomerDocument['shop'] {
  const cityLine = [s.city, [s.state, s.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ')
  const hasAddress = !!(s.address_line1 || s.address_line2 || cityLine)
  const country = hasAddress && s.country ? COUNTRY_NAMES[s.country] ?? s.country : ''
  return {
    name: s.shop_name,
    logo_url,
    address: [s.address_line1, s.address_line2, cityLine, country].filter(Boolean),
    contact: [s.phone, s.email, s.website].filter(Boolean)
  }
}

function party(c: QuoteCustomerSummary | null, address: string[]): DocParty | null {
  if (!c) return null
  const person = [c.first_name, c.last_name].filter(Boolean).join(' ')
  return { name: c.company_name || person || c.display_name, lines: [c.company_name ? person : '', ...address].filter(Boolean), contact: [c.email, c.phone].filter(Boolean) }
}

/** "Invoice #INV-1001" */
const docLabel = (title: string, number: string) => `${title} #${number}`
const inCurrency = (label: string, s: Settings) => `${label} (${s.currency})`

export interface QuoteDocInput {
  quote: QuoteRecord
  customer: QuoteCustomerSummary | null
  breakdown: QuoteBreakdown
  settings: Settings
  logo_url: string
  images: DocImage[]
  /** matrix column labels for DTF/transfer imprints, by imprint uid */
  column_labels?: Record<string, string>
  /** deposits received on the quote */
  payments?: Payment[]
}

/** Line items, fees and the totals above the Total row, shared by quotes and invoices. */
function pricedBody(
  doc: { lines: QuoteRecord['lines']; items?: QuoteRecord['items']; discount_mode: QuoteRecord['discount_mode']; discount_value: number },
  b: QuoteBreakdown,
  customer: QuoteCustomerSummary | null,
  money: (c: number) => string,
  column_labels: Record<string, string>
): Pick<CustomerDocument, 'lines' | 'items' | 'fees' | 'totals'> {
  const lines: DocLine[] = doc.lines
    .map((l, i) => ({ l, lb: b.lines[i] }))
    .filter(({ lb }) => lb && lb.qty > 0)
    .map(({ l, lb }) => {
      const groups = lb.groups
      const sameUnit = groups.every((g) => g.unit_cents === groups[0].unit_cents)
      return {
        title: garmentTitle(l) + (l.customer_supplied ? ' (customer-supplied)' : ''),
        color: l.color_name,
        description: l.garment.name || l.garment.brand ? l.description : '',
        sizes: sizeBreakdown(l.sizes),
        imprints: l.imprints.map((imp) => imprintSummary(toImprintInput(imp), column_labels[imp.uid])),
        unit_prices: sameUnit && groups.length ? [money(groups[0].unit_cents)] : groups.map((g) => `${SIZE_GROUP_LABELS[g.group]} ${money(g.unit_cents)}`),
        qty: lb.qty,
        total: money(lb.total_cents)
      }
    })

  const items: DocItem[] = (doc.items ?? []).map((x, i) => {
    const ib = b.items[i]
    return {
      name: x.name,
      description: x.description.trim(),
      decoration: x.decoration.trim(),
      qty: x.qty,
      unit_price: money(x.unit_price_cents),
      total: money(ib?.total_cents ?? x.qty * x.unit_price_cents)
    }
  })

  const fees: DocFee[] = b.fees
    .filter((f) => f.kind !== 'shipping' && f.kind !== 'rush')
    .map((f) => {
      // A fee whose amount isn't qty × unit (rounded, percent-based) shows as one of its amount.
      const exact = f.quantity > 0 && f.quantity * f.unit_cents === f.amount_cents
      return { name: f.name, qty: exact ? String(f.quantity) : '1', unit_price: money(exact ? f.unit_cents : f.amount_cents), amount: money(f.amount_cents) }
    })

  const totals: DocAmount[] = []
  const adjusted = b.discount_cents || b.rush_cents || b.tax_exempt_applied || b.tax_bp || b.tax_cents || b.fees.some((f) => f.kind === 'shipping')
  if (adjusted) totals.push({ label: 'Subtotal', amount: money(b.subtotal_cents) })
  if (b.discount_cents) totals.push({ label: doc.discount_mode === 'percent' ? `Discount (${bpToPercentString(doc.discount_value)}%)` : 'Discount', amount: `−${money(b.discount_cents)}` })
  if (b.rush_cents) totals.push({ label: b.fees.find((f) => f.kind === 'rush')?.name ?? 'Rush', amount: money(b.rush_cents) })
  if (b.tax_exempt_applied) totals.push({ label: `Sales tax (exempt${customer?.exempt_cert_number ? `, cert. ${customer.exempt_cert_number}` : ''})`, amount: money(0), muted: true })
  else if (b.tax_bp || b.tax_cents) totals.push({ label: `Sales tax (${bpToPercentString(b.tax_bp)}%)`, amount: money(b.tax_cents) })
  for (const f of b.fees.filter((x) => x.kind === 'shipping')) totals.push({ label: f.name, amount: money(f.amount_cents) })
  return { lines, items, fees, totals }
}

function header(s: Settings, logo_url: string) {
  return { accent: s.accent_color, accent_fg: luminance(s.accent_color) > 0.45 ? '#000000' : '#ffffff', shop: shopBlock(s, logo_url), footer: s.pdf_footer_text }
}

function parties(customer: QuoteCustomerSummary | null) {
  return {
    bill_to: party(customer, customer?.billing ?? []),
    ship_to: customer && customer.shipping.join('|') !== customer.billing.join('|') ? party(customer, customer.shipping) : null
  }
}

const methodLabel = (p: Pick<Payment, 'method' | 'check_number'>) => PAYMENT_METHOD_LABELS[p.method] + (p.method === 'check' && p.check_number ? ` #${p.check_number}` : '')

/** "Payment on July 18, 2026 using Check #77" */
const paymentLabel = (p: Pick<Payment, 'received_on' | 'method' | 'check_number' | 'is_deposit'>) => `${p.is_deposit ? 'Deposit' : 'Payment'} on ${longDate(p.received_on)} using ${methodLabel(p)}`

export function quoteDocument({ quote: q, customer, breakdown: b, settings: s, logo_url, images, column_labels = {}, payments = [] }: QuoteDocInput): CustomerDocument {
  const money = (c: number) => formatMoney(c, s.currency)
  const body = pricedBody(q, b, customer, money, column_labels)
  const live = payments.filter((p) => !p.voided_at)
  let due: CustomerDocument['due']
  if (live.length) {
    body.totals.push({ label: 'Total', amount: money(b.total_cents), strong: true })
    for (const p of live) body.totals.push({ label: paymentLabel(p), amount: `−${money(p.amount_cents)}`, muted: true })
    due = { label: inCurrency('Balance', s), amount: money(b.balance_cents) }
  } else if (b.deposit_cents > 0) {
    body.totals.push({ label: 'Total', amount: money(b.total_cents), strong: true })
    due = { label: inCurrency(`${bpToPercentString(q.deposit_bp)}% Deposit Due`, s), amount: money(b.deposit_cents) }
  } else {
    due = { label: inCurrency('Total', s), amount: money(b.total_cents) }
  }

  const meta = [
    { label: 'Quote Number', value: q.number },
    { label: 'Date', value: longDate(q.issued_on) },
    { label: 'Valid Until', value: longDate(q.expires_on) },
    { label: 'In-Hands Date', value: longDate(q.in_hands_on) },
    // Garment pieces; left off a quote that is only product items.
    { label: 'Pieces', value: b.total_pieces ? String(b.total_pieces) : '' },
    { label: 'Revision', value: q.revision > 1 ? String(q.revision) : '' }
  ].filter((m) => m.value)

  const stamp = q.status === 'approved' ? 'APPROVED' : q.status === 'declined' ? 'DECLINED' : q.status === 'expired' ? 'EXPIRED' : q.status === 'superseded' ? 'REVISED' : ''

  return {
    type: 'quote',
    title: 'Quote',
    number: q.number,
    label: docLabel('Quote', q.number),
    ...header(s, logo_url),
    meta,
    meta_total: { label: inCurrency('Total', s), value: money(b.total_cents) },
    bill_to_label: customer && customer.shipping.join('|') !== customer.billing.join('|') ? 'Bill to' : 'Prepared for',
    ...parties(customer),
    job_name: q.job_name,
    ...body,
    due,
    notes: q.customer_notes,
    images,
    how_to_pay: '',
    receipt: null,
    terms: s.terms_text,
    signature: q.status !== 'approved',
    stamp
  }
}

export interface InvoiceDocInput {
  invoice: InvoiceRecord
  customer: QuoteCustomerSummary | null
  breakdown: QuoteBreakdown
  settings: Settings
  logo_url: string
  images: DocImage[]
  payments: Payment[]
  source_quote_number: string | null
  column_labels?: Record<string, string>
}

export function invoiceDocument({ invoice: inv, customer, breakdown: b, settings: s, logo_url, images, payments, source_quote_number, column_labels = {} }: InvoiceDocInput): CustomerDocument {
  const money = (c: number) => formatMoney(c, s.currency)
  const body = pricedBody(inv, b, customer, money, column_labels)
  body.totals.push({ label: 'Total', amount: money(inv.total_cents), strong: true })
  const live = payments.filter((p) => !p.voided_at)
  for (const p of live) body.totals.push({ label: paymentLabel(p), amount: `−${money(p.amount_cents)}`, muted: true })
  const balance = inv.total_cents - live.reduce((t, p) => t + p.amount_cents, 0)
  const void_ = inv.status === 'void'
  const dueRow = void_ ? null : balance < 0 ? { label: inCurrency('Credit', s), amount: money(-balance) } : { label: inCurrency('Amount Due', s), amount: money(balance) }

  const meta = [
    { label: 'Invoice Number', value: inv.number },
    { label: 'Invoice Date', value: longDate(inv.issued_on) },
    { label: 'Payment Due', value: longDate(inv.due_on) },
    // The due date says it; terms only show when there's no date to show.
    { label: 'Payment Terms', value: inv.due_on ? '' : inv.payment_terms },
    { label: 'P.O. Number', value: inv.po_number },
    { label: 'Quote Number', value: source_quote_number ?? '' },
    { label: 'In-Hands Date', value: longDate(inv.in_hands_on) }
  ].filter((m) => m.value)

  const paid = !void_ && balance <= 0 && (inv.total_cents > 0 || !!inv.sent_at)
  return {
    type: 'invoice',
    title: 'Invoice',
    number: inv.number,
    label: docLabel('Invoice', inv.number),
    ...header(s, logo_url),
    meta,
    meta_total: dueRow && { label: dueRow.label, value: dueRow.amount },
    bill_to_label: 'Bill to',
    ...parties(customer),
    job_name: inv.job_name,
    ...body,
    due: dueRow,
    notes: inv.customer_notes,
    images,
    how_to_pay: paid || void_ ? '' : s.how_to_pay_text,
    receipt: null,
    terms: '',
    signature: false,
    stamp: void_ ? 'VOID' : paid ? 'PAID' : ''
  }
}

export interface ReceiptDocInput {
  payment: Payment
  customer: QuoteCustomerSummary | null
  settings: Settings
  logo_url: string
  /** the invoice (or quote, for a deposit) it was applied to */
  applied: { kind: 'invoice' | 'quote'; number: string; job_name: string; total_cents: number; paid_cents: number }
}

export function receiptDocument({ payment: p, customer, settings: s, logo_url, applied }: ReceiptDocInput): CustomerDocument {
  const money = (c: number) => formatMoney(c, s.currency)
  const balance = applied.total_cents - applied.paid_cents
  const appliedTo = `${applied.kind === 'invoice' ? 'Invoice' : 'Quote'} #${applied.number}`
  return {
    type: 'receipt',
    title: 'Receipt',
    number: p.receipt_number,
    label: docLabel('Receipt', p.receipt_number),
    ...header(s, logo_url),
    meta: [
      { label: 'Receipt Number', value: p.receipt_number },
      { label: 'Payment Date', value: longDate(p.received_on) },
      { label: 'Method', value: methodLabel(p) },
      { label: 'Reference', value: p.reference }
    ].filter((m) => m.value),
    meta_total: { label: inCurrency('Amount Paid', s), value: money(p.amount_cents) },
    bill_to_label: 'Received from',
    bill_to: party(customer, customer?.billing ?? []),
    ship_to: null,
    job_name: applied.job_name,
    lines: [],
    items: [{ name: `${p.is_deposit ? 'Deposit' : 'Payment'} for ${appliedTo}`, description: applied.job_name, decoration: '', qty: 1, unit_price: money(p.amount_cents), total: money(p.amount_cents) }],
    fees: [],
    totals: [
      { label: `${appliedTo} total`, amount: money(applied.total_cents) },
      { label: 'Paid to date', amount: money(applied.paid_cents) }
    ],
    due: { label: inCurrency(balance < 0 ? 'Credit' : 'Balance Remaining', s), amount: money(Math.abs(balance)) },
    notes: p.note,
    images: [],
    how_to_pay: '',
    receipt: { heading: p.voided_at ? 'This payment was voided' : 'Thank you for your payment' },
    terms: '',
    signature: false,
    stamp: p.voided_at ? 'VOID' : ''
  }
}

/** Blank-garment order to place with distributors (internal; may show your cost). */
export function garmentOrderDocument(order: import('./production').GarmentOrder, s: Settings, logo_url: string, today: string, showCost = true): CustomerDocument {
  const money = (c: number) => formatMoney(c, s.currency)
  return {
    type: 'garment_order',
    title: 'Garment order',
    number: longDate(today),
    label: `Garment order ${longDate(today)}`,
    ...header(s, logo_url),
    footer: '',
    meta: [
      { label: 'Date', value: longDate(today) },
      { label: 'Jobs', value: String(order.jobs.length) },
      { label: 'Pieces', value: String(order.total) }
    ],
    meta_total: showCost ? { label: inCurrency('Est. Cost', s), value: money(order.est_cost_cents) } : null,
    bill_to_label: '',
    bill_to: null,
    ship_to: null,
    job_name: '',
    lines: [],
    items: [],
    fees: [],
    totals: [],
    due: null,
    notes: order.skipped_customer_supplied ? `${order.skipped_customer_supplied} customer-supplied line${order.skipped_customer_supplied === 1 ? '' : 's'} not included.` : '',
    images: [],
    how_to_pay: '',
    receipt: null,
    order: {
      size_columns: order.size_columns,
      show_cost: showCost,
      jobs: order.jobs.map((j) => [j.number, j.customer, j.job_name].filter(Boolean).join(' · ')),
      groups: order.groups.map((g) => ({
        supplier: g.supplier,
        total: String(g.total),
        cost: money(g.est_cost_cents),
        rows: g.items.map((i) => ({
          style: [[i.brand, i.style_number].filter(Boolean).join(' '), i.name].filter(Boolean).join(' – '),
          color: i.color,
          sizes: order.size_columns.map((c) => (i.sizes[c] ? String(i.sizes[c]) : '')),
          total: String(i.total),
          cost: money(i.est_cost_cents)
        }))
      }))
    },
    terms: '',
    signature: false,
    stamp: ''
  }
}
