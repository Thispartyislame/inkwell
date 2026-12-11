/**
 * Phase 6: customer documents rendered through the real PDF path (hidden window → printToPDF).
 * Made-up shop and customer data. Set INKWELL_DOC_SAMPLES=<dir> to keep the PDFs for a look.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let app: ElectronApplication
let win: Page
let dataDir: string
let outDir: string
const errors: string[] = []

type R = { ok: boolean; data?: unknown; error?: { message: string } }
const call = <T = any>(d: string, m: string, ...a: unknown[]): Promise<T> =>
  win.evaluate(
    async ({ d, m, a }) => {
      const r: R = await (globalThis as unknown as { rawApi: Record<string, Record<string, (...x: unknown[]) => Promise<R>>> }).rawApi[d][m](...a)
      if (!r.ok) throw new Error(r.error?.message)
      return r.data
    },
    { d, m, a }
  ) as Promise<T>

const EDIT_KEYS = ['id', 'customer_id', 'contact_id', 'job_name', 'issued_on', 'in_hands_on', 'customer_notes', 'internal_notes', 'tax_bp_override', 'discount_mode', 'discount_value', 'deposit_bp', 'rush', 'charge_tax_anyway', 'is_reorder', 'disabled_auto_fees', 'due_on', 'payment_terms', 'po_number']
const pickEdit = (inv: Record<string, unknown>) => Object.fromEntries(EDIT_KEYS.map((k) => [k, inv[k]]))

let uidN = 0
const uid = () => `u${++uidN}`
const art = (name: string, description: string, dollars: number) => ({ uid: uid(), category: 'art', name, description, decoration: '', qty: 1, unit_price_cents: dollars * 100, unit_cost_cents: null, taxable: true })
const imprint = (location: string, colors: number) => ({ uid: uid(), location, location_custom: '', method: 'screen', colors, underbase: false, underbase_source: 'auto', specialty: [], print_size: 'standard', stitch_count: 0, new_digitizing: false, transfer_size: 1, is_reorder: false, matrix_id: null, notes: '' })
const garment = (brand: string, style: string, name: string, color: string, base: number, sizes: Record<string, number>, imprints: unknown[]) => ({
  uid: uid(),
  garment_id: null,
  garment: { brand, style_number: style, name, category: 'tee', supplier: 'other', supplier_other: '' },
  costs: { base, '2xl': base + 150, '3xl': base + 250, '4xl_plus': base + 350 },
  description: '',
  customer_supplied: false,
  color_name: color,
  color_hex: '#111111',
  is_dark: true,
  sizes: Object.entries(sizes).map(([size, qty]) => ({ size, qty })),
  imprints,
  overrides: {},
  override_reason: ''
})

async function pdfText(file: string) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)) }).promise
  const pages: { view: number[]; text: string }[] = []
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const tc = await page.getTextContent()
    pages.push({ view: page.view.map(Math.round), text: tc.items.map((i) => ('str' in i ? i.str : '')).join(' ').replace(/\s+/g, ' ') })
  }
  return pages
}

/** The footer's number as pdf.js reads it (Chromium's footer font can drop the hyphen). */
const footer = (page: number, of: number, label: string) => new RegExp(`Page ${page} of ${of} for ${label.replace(/-/g, '\\W*')}`)

async function savePdf(kind: 'quote' | 'invoice' | 'receipt', id: number): Promise<string> {
  const file = await call<string>('documents', 'savePdf', kind, id)
  expect(fs.readFileSync(file).subarray(0, 5).toString()).toBe('%PDF-')
  const keep = process.env.INKWELL_DOC_SAMPLES
  if (keep) {
    fs.mkdirSync(keep, { recursive: true })
    fs.copyFileSync(file, path.join(keep, path.basename(file)))
  }
  return file
}

test.beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-e2e-docs-'))
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-docs-out-'))
  const logo = path.join(outDir, 'logo.svg')
  fs.writeFileSync(logo, `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="96" viewBox="0 0 240 96"><rect width="96" height="96" rx="18" fill="#111"/><circle cx="48" cy="48" r="26" fill="#fff"/><text x="110" y="44" font-family="Arial" font-weight="700" font-size="26" fill="#111">MAPLE</text><text x="110" y="74" font-family="Arial" font-size="20" fill="#555">PRINT CO.</text></svg>`)
  app = await electron.launch({ args: [path.join(__dirname, '../..'), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, INKWELL_USER_DATA: dataDir } })
  win = await app.firstWindow()
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(
    ({ dialog }, { out, logo }) => {
      dialog.showSaveDialog = (async (...a: unknown[]) => {
        const opts = (a.length > 1 ? a[1] : a[0]) as { defaultPath?: string }
        return { canceled: false, filePath: `${out}/${opts.defaultPath ?? 'out.pdf'}` }
      }) as typeof dialog.showSaveDialog
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [logo] })) as typeof dialog.showOpenDialog
    },
    { out: outDir, logo }
  )
  await call('settings', 'completeSetup', { shop_name: 'Maple Street Print Co.', address_line1: '418 Example Avenue', address_line2: '', city: 'Springfield', state: 'IL', postal_code: '62701', phone: '(555) 010-4477', email: 'hello@maplestreet.example', website: 'www.maplestreet.example', default_tax_bp: 0, quote_prefix: 'Q-', quote_next_number: 1001, invoice_prefix: 'INV-', invoice_next_number: 1001, payment_terms: 'due_on_receipt', payment_terms_days: 0, default_deposit_bp: 5000, quote_expiration_days: 30, terms_text: 'Quotes are valid for 30 days. Art proofs must be approved before production.' })
})

test.afterAll(async () => {
  await app?.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
  fs.rmSync(outDir, { recursive: true, force: true })
})

test('new shops default to a black document accent', async () => {
  // completeSetup doesn't touch the accent: migration 009 set it for this fresh database.
  expect((await call<{ accent_color: string }>('settings', 'get')).accent_color).toBe('#000000')
})

test('an invoice of 13 art items spills onto page 2 with the header and footer on every page', async () => {
  const c = await call<{ id: number }>('customers', 'save', { company_name: 'Northside Audio Works', first_name: 'Dana', last_name: 'Reyes', email: 'dana@northside-audio.example', phone: '', billing_line1: '', billing_line2: '', billing_city: '', billing_state: '', billing_postal_code: '', shipping_same_as_billing: true, shipping_line1: '', shipping_line2: '', shipping_city: '', shipping_state: '', shipping_postal_code: '', tax_exempt: false, exempt_cert_number: '', exempt_cert_attachment_id: null, exempt_cert_expires_on: null, pricing_matrix_id: null, notes: '', tags: [] })
  const inv = await call<Record<string, unknown> & { id: number }>('invoices', 'create', { customer_id: c.id })
  const items = [
    art('Custom Pedal', 'Little Rascal', 65),
    art('Custom Pedal Art', 'Frankly CR', 150),
    art('Custom Pedal Art', 'Basement Spring Reverb', 65),
    art('Custom Pedal Art', 'Late Night Tape Echo', 65),
    art('Pedal Art', 'Fuzz Primer', 300),
    art('Graphic Design', 'Graphic design for the Fuzz Primer shirt', 50),
    art('Pedal Art', 'Northern Raccoon', 150),
    art('Pedal Art', 'Double Shift', 300),
    art('Custom Pedal Art', 'Top of the Class', 225),
    art('Pedal Art', 'Spring Thaw', 250),
    art('Custom Pedal Art', 'Biscuit', 65),
    art('Custom Pedal Art', 'Harbor Lights', 80),
    art('Pedal Art', 'Tour Shirt Overdrive', 200)
  ]
  await call('invoices', 'save', { ...pickEdit(inv), items, lines: [], fees: [] })
  await call('invoices', 'markSent', inv.id)
  const pages = await pdfText(await savePdf('invoice', inv.id))
  expect(pages).toHaveLength(2)
  for (const p of pages) expect(p.view).toEqual([0, 0, 612, 792])
  expect(pages[0].text).toMatch(footer(1, 2, 'Invoice #INV-1001'))
  expect(pages[1].text).toMatch(footer(2, 2, 'Invoice #INV-1001'))
  for (const p of pages) {
    expect(p.text).toMatch(/Items Quantity Price Amount/)
    expect(p.text).toContain('Maple Street Print Co.')
  }
  expect(pages[0].text).toMatch(/BILL TO Northside Audio Works Dana Reyes dana@northside-audio\.example/)
  expect(pages[0].text).toContain('Invoice Number: INV-1001')
  expect(pages[0].text).toContain('Amount Due (USD): $1,965.00')
  expect(pages[0].text).toContain('Custom Pedal Art Frankly CR 1 $150.00 $150.00')
  expect(pages[1].text).toMatch(/Total: \$1,965\.00 Amount Due \(USD\): \$1,965\.00/)
  expect(pages[0].text).not.toContain('Total:')
})

test('garment lines, an item, fees, tax and a partial payment', async () => {
  await call('settings', 'pickLogo')
  const c = await call<{ id: number }>('customers', 'save', { company_name: 'Riverbend Soccer Club', first_name: 'Sam', last_name: 'Ortiz', email: 'sam@riverbend.example', phone: '(555) 010-2299', billing_line1: '77 Field Road', billing_line2: '', billing_city: 'Springfield', billing_state: 'IL', billing_postal_code: '62704', shipping_same_as_billing: true, shipping_line1: '', shipping_line2: '', shipping_city: '', shipping_state: '', shipping_postal_code: '', tax_exempt: false, exempt_cert_number: '', exempt_cert_attachment_id: null, exempt_cert_expires_on: null, pricing_matrix_id: null, notes: '', tags: [] })
  const inv = await call<Record<string, unknown> & { id: number; issued_on: string }>('invoices', 'create', { customer_id: c.id })
  const lines = [
    garment('Gildan', '5000', 'Heavy Cotton T-Shirt', 'Black', 300, { S: 6, M: 12, L: 12, XL: 8, '2XL': 4 }, [imprint('front', 2), imprint('back', 1)]),
    garment('Richardson', '112', 'Trucker Cap', 'Navy / White', 450, { OSFA: 24 }, [imprint('front', 1)])
  ]
  const items = [{ uid: uid(), category: 'drinkware', name: '16 oz pint glass', description: 'Clear shaker pint', decoration: '1-color print, 1 side', qty: 48, unit_price_cents: 650, unit_cost_cents: 225, taxable: true }]
  const fees = [{ uid: uid(), fee_preset_id: null, name: 'Art setup', kind: 'art', basis: 'per_job', quantity: 1, amount_cents: 3500, taxable: false }]
  await call('invoices', 'save', { ...pickEdit(inv), job_name: 'Spring season merch', po_number: 'RB-2207', tax_bp_override: 800, customer_notes: 'Thanks for supporting local print!', lines, items, fees })
  await call('invoices', 'markSent', inv.id)
  const pay = await call<{ id: number }>('payments', 'record', { invoice_id: inv.id, quote_id: null, received_on: inv.issued_on, amount_cents: 20000, method: 'check', check_number: '1042', reference: '', note: '', is_deposit: false })
  const detail = await call<{ invoice: { total_cents: number; balance_cents: number } }>('invoices', 'get', inv.id)
  const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
  const pages = await pdfText(await savePdf('invoice', inv.id))
  for (const p of pages) expect(p.view).toEqual([0, 0, 612, 792])
  const all = pages.map((p) => p.text).join(' ')
  expect(all).toMatch(footer(1, pages.length, 'Invoice #INV-1002'))
  expect(all).toContain('Gildan 5000 – Heavy Cotton T-Shirt · Black')
  expect(all).toContain('16 oz pint glass Clear shaker pint 1-color print, 1 side 48 $6.50 $312.00')
  expect(all).toContain('Art setup 1 $35.00 $35.00')
  expect(all).toContain('P.O. Number: RB-2207')
  expect(all).toContain(`Amount Due (USD): ${usd(detail.invoice.balance_cents)}`)
  expect(all).toMatch(/Payment on .* using Check #1042: −\$200\.00/)
  expect(all).toContain(`Total: ${usd(detail.invoice.total_cents)}`)

  const receipt = await pdfText(await savePdf('receipt', pay.id))
  expect(receipt).toHaveLength(1)
  expect(receipt[0].text).toContain('Amount Paid (USD): $200.00')
  expect(receipt[0].text).toMatch(/Page 1 of 1 for Receipt #R\W*\d+/)
})

test('a quote uses the same layout', async () => {
  const q = await call<Record<string, unknown> & { id: number }>('quotes', 'create', {})
  const keys = ['id', 'customer_id', 'contact_id', 'job_name', 'issued_on', 'expires_on', 'in_hands_on', 'customer_notes', 'internal_notes', 'tax_bp_override', 'discount_mode', 'discount_value', 'deposit_bp', 'rush', 'charge_tax_anyway', 'is_reorder', 'disabled_auto_fees']
  await call('quotes', 'save', { ...Object.fromEntries(keys.map((k) => [k, q[k]])), job_name: 'Pedal art', items: [art('Custom Pedal Art', 'Frankly CR', 150)], lines: [], fees: [] })
  const pages = await pdfText(await savePdf('quote', q.id))
  expect(pages).toHaveLength(1)
  expect(pages[0].text).toContain('Quote Number: Q-1001')
  expect(pages[0].text).toContain('Total (USD): $150.00')
  expect(pages[0].text).toContain('50% Deposit Due (USD): $75.00')
  expect(pages[0].text).toMatch(footer(1, 1, 'Quote #Q-1001'))
})

test('the in-app preview matches: full-width header bar, same blocks', async () => {
  await win.evaluate(() => (location.hash = '#/invoices/2'))
  await expect(win.getByRole('heading', { name: /INV-1002/ })).toBeVisible()
  await win.getByRole('button', { name: 'Preview' }).click()
  const doc = win.getByRole('dialog').locator('.inkdoc')
  await expect(doc).toContainText('Amount Due (USD):')
  await expect(doc).toContainText('Spring season merch')
  const page = await doc.boundingBox()
  const bar = await doc.locator('.inkdoc-items thead tr').boundingBox()
  expect(Math.round(bar!.x)).toBe(Math.round(page!.x))
  expect(Math.round(bar!.width)).toBe(Math.round(page!.width))
  expect(await doc.locator('.inkdoc-items th').first().evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(0, 0, 0)')
  const keep = process.env.INKWELL_DOC_SAMPLES
  if (keep) await win.getByRole('dialog').locator('.inkdoc-preview').screenshot({ path: path.join(keep, 'preview-INV-1002.png') })
  await win.keyboard.press('Escape')
})

test('the internal garment order uses the new header and table style', async () => {
  const file = await call<string>('production', 'garmentOrderPdf', [{ kind: 'invoice', id: 2 }], 'save')
  const keep = process.env.INKWELL_DOC_SAMPLES
  if (keep) fs.copyFileSync(file, path.join(keep, path.basename(file)))
  const pages = await pdfText(file)
  for (const p of pages) expect(p.view).toEqual([0, 0, 612, 792])
  expect(pages[0].text).toContain('GARMENT ORDER')
  expect(pages[0].text).toMatch(/Page 1 of \d+ for Garment order/)
  expect(errors).toEqual([])
})
