/** Phase 6: product / item lines and hat lines in the quote builder, preview, PDF and invoice. */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let app: ElectronApplication
let win: Page
let dataDir: string
const errors: string[] = []
const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('link', { name }).click()
const line = (n: number) => win.getByRole('region', { name: `Line item ${n}` })
const item = (n: number) => win.getByRole('region', { name: `Product item ${n}` })
const saved = () => expect(win.getByText('Saved', { exact: true })).toBeVisible({ timeout: 5000 })

test.beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-e2e6-'))
  app = await electron.launch({
    args: [path.join(__dirname, '../..'), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, INKWELL_USER_DATA: dataDir }
  })
  win = await app.firstWindow()
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await win.setViewportSize({ width: 1440, height: 900 })
  await win.evaluate(async () => {
    const call = async (d: string, m: string, ...a: unknown[]) => {
      const r = await (globalThis as unknown as { rawApi: Record<string, Record<string, (...x: unknown[]) => Promise<{ ok: boolean; data?: unknown; error?: { message: string } }>>> }).rawApi[d][m](...a)
      if (!r.ok) throw new Error(r.error?.message)
      return r.data
    }
    await call('settings', 'completeSetup', { shop_name: 'E2E Print Shop', address_line1: '', address_line2: '', city: '', state: '', postal_code: '', phone: '', email: '', website: '', default_tax_bp: 800, quote_prefix: 'Q-', quote_next_number: 1001, invoice_prefix: 'INV-', invoice_next_number: 1001, payment_terms: 'due_on_receipt', payment_terms_days: 0, default_deposit_bp: 5000, quote_expiration_days: 30, terms_text: 'Terms here.' })
    await call('customers', 'save', { company_name: 'Frankly CR', first_name: 'Frank', last_name: 'Lee', email: 'frank@example.com', phone: '', billing_line1: '', billing_line2: '', billing_city: '', billing_state: '', billing_postal_code: '', shipping_same_as_billing: true, shipping_line1: '', shipping_line2: '', shipping_city: '', shipping_state: '', shipping_postal_code: '', tax_exempt: false, exempt_cert_number: '', exempt_cert_attachment_id: null, exempt_cert_expires_on: null, pricing_matrix_id: null, notes: '', tags: [] })
  })
  await win.reload()
})

test.afterAll(async () => {
  await app?.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

const quoteTotal = (id: number) =>
  win.evaluate(async (qid) => {
    const r = await (globalThis as unknown as { rawApi: { quotes: { get: (id: number) => Promise<{ ok: boolean; data: { breakdown: { total_cents: number; garments_subtotal_cents: number; products_subtotal_cents: number } } }> } } }).rawApi.quotes.get(qid)
    return r.data.breakdown
  }, id)

const money = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

test('a hat line and product items in the builder', async () => {
  await nav('Quotes')
  await win.getByRole('button', { name: 'New quote' }).click()
  await expect(win.getByRole('heading', { name: /Q-1001/ })).toBeVisible()
  await win.getByRole('combobox', { name: 'Customer' }).click()
  await win.keyboard.type('frank')
  await win.keyboard.press('Enter')
  await win.getByLabel('Job name').fill('Shop merch')

  // Hat: a custom "trucker cap" line starts as a hat with one-size sizing.
  await win.getByRole('button', { name: 'Add line item' }).click()
  await line(1).getByRole('combobox', { name: 'Garment' }).fill('Richardson 112 trucker cap')
  await win.keyboard.press('Enter')
  await expect(line(1).getByLabel('Garment type')).toHaveValue('hat')
  await expect(line(1).getByLabel(/^Quantity /)).toHaveCount(1)
  await line(1).getByLabel('Quantity OSFA').fill('24')
  await line(1).getByLabel('Cost S–XL').fill('4.50')
  // a fitted size can be added too
  await line(1).getByLabel('Add size').fill('7-1/4')
  await line(1).getByLabel('Add size').press('Enter')
  await expect(line(1).getByLabel('Quantity 7 1/4')).toBeVisible()
  await line(1).getByRole('button', { name: 'Add imprint' }).click()
  await expect(line(1).getByLabel('Location')).toHaveValue('hat_front')
  await expect(line(1).getByLabel('Method')).toHaveValue('embroidery')
  await expect(line(1).getByLabel('Location').locator('option').first()).toHaveText('Hat front')

  // Product items
  await win.getByRole('button', { name: 'Add item', exact: true }).click()
  await win.getByRole('menuitem', { name: 'Blank item' }).click()
  await expect(item(1).getByLabel('Item name')).toBeFocused()
  await item(1).getByLabel('Item category').selectOption('drinkware')
  await item(1).getByLabel('Item name').fill('16 oz pint glass')
  await item(1).getByLabel('Item decoration').fill('1-color print, 1 side')
  await item(1).getByLabel('Item quantity').fill('48')
  await item(1).getByLabel('Item price each').fill('6.50')
  await item(1).getByLabel('Item cost each').fill('2.25')
  await item(1).getByLabel('Item cost each').blur()
  await expect(item(1)).toContainText('$312.00')
  await expect(item(1)).toContainText('Margin 65.38%')

  await win.getByRole('button', { name: 'Add item', exact: true }).click()
  await win.getByRole('menuitem', { name: 'Blank item' }).click()
  await item(2).getByLabel('Item category').selectOption('art')
  await item(2).getByLabel('Item name').fill('Custom Pedal Art')
  await item(2).getByLabel('Item description').fill('Frankly CR pedal, full color')
  await item(2).getByLabel('Item price each').fill('150')
  await item(2).getByLabel('Item price each').blur()
  await expect(item(2)).toContainText('$150.00')

  // reorder: art first
  await item(2).getByRole('button', { name: 'Move Custom Pedal Art up' }).click()
  await expect(item(1).getByLabel('Item name')).toHaveValue('Custom Pedal Art')

  await expect(win.getByText('Products (49)')).toBeVisible()
  await saved()
  const b = await quoteTotal(1)
  expect(b.products_subtotal_cents).toBe(46200)
  expect(b.garments_subtotal_cents).toBeGreaterThan(0)
  await expect(win.getByRole('heading', { level: 1 }).locator('..')).toContainText(money(b.total_cents))
})

test('preview and PDF show the items and the hat', async () => {
  const b = await quoteTotal(1)
  await win.getByRole('button', { name: 'Preview' }).click()
  const doc = win.getByRole('dialog').locator('.inkdoc')
  await expect(doc).toContainText('Custom Pedal Art')
  await expect(doc).toContainText('Frankly CR pedal, full color')
  await expect(doc).toContainText('16 oz pint glass')
  await expect(doc).toContainText('1-color print, 1 side')
  await expect(doc).toContainText('$312.00')
  await expect(doc).toContainText('$6.50')
  await expect(doc).toContainText('OSFA:24')
  await expect(doc).toContainText('Hat front – embroidery')
  await expect(doc).toContainText(money(b.total_cents))
  await expect(doc).not.toContainText(/margin|profit|cost|2\.25/i)
  await win.keyboard.press('Escape')

  await win.getByRole('button', { name: 'Open PDF' }).click()
  const file = path.join(dataDir, 'pdfs', 'Q-1001_Frankly_CR_Shop_merch.pdf')
  await expect.poll(() => fs.existsSync(file), { timeout: 20000 }).toBe(true)
  expect(fs.readFileSync(file).subarray(0, 5).toString()).toBe('%PDF-')
})

test('an item-only quote can be sent, approved and invoiced', async () => {
  await nav('Quotes')
  await win.getByRole('button', { name: 'New quote' }).click()
  await expect(win.getByRole('heading', { name: /Q-1002/ })).toBeVisible()
  await win.getByRole('combobox', { name: 'Customer' }).click()
  await win.keyboard.type('frank')
  await win.keyboard.press('Enter')
  await win.getByRole('button', { name: 'Add item', exact: true }).click()
  await win.getByRole('menuitem', { name: 'Blank item' }).click()
  await item(1).getByLabel('Item category').selectOption('art')
  await item(1).getByLabel('Item name').fill('Custom Pedal Art')
  await item(1).getByLabel('Item price each').fill('150')
  await item(1).getByLabel('Item price each').blur()
  // $150 + 8% tax
  await expect(win.getByText('$162.00').first()).toBeVisible()
  await saved()
  await win.getByRole('button', { name: 'Mark as sent' }).click()
  await expect(win.getByRole('heading', { name: 'Q-1002 Sent' })).toBeVisible()
  await win.getByRole('button', { name: 'Approve' }).first().click()
  await win.getByRole('dialog').getByRole('button', { name: 'Approve' }).click()
  await expect(win.getByRole('heading', { name: 'Q-1002 Approved' })).toBeVisible()
  await win.getByRole('button', { name: 'Convert to invoice' }).click()
  await expect(win.getByRole('heading', { name: /INV-1001/ })).toBeVisible()
  await expect(item(1).getByLabel('Item name')).toHaveValue('Custom Pedal Art')
  await expect(win.getByText('$162.00').first()).toBeVisible()
  await win.getByRole('button', { name: 'Mark as sent' }).click()
  await expect(win.getByRole('heading', { name: /INV-1001/ })).toContainText('Sent')
  expect(errors).toEqual([])
})
