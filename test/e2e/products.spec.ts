/** Phase 7: saved products in Catalog → Products (decisions 102–105). */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let app: ElectronApplication
let win: Page
let dataDir: string
const errors: string[] = []
const shots = process.env.INKWELL_SHOTS
const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('link', { name }).click()
const dialog = () => win.getByRole('dialog')
const shot = async (name: string) => {
  if (shots) await win.screenshot({ path: path.join(shots, name) })
}

type Raw = Record<string, Record<string, (...x: unknown[]) => Promise<{ ok: boolean; data?: unknown; error?: { message: string } }>>>
const call = <T,>(domain: string, method: string, ...args: unknown[]) =>
  win.evaluate(
    async ([d, m, a]) => {
      const r = await (globalThis as unknown as { rawApi: Raw }).rawApi[d as string][m as string](...(a as unknown[]))
      if (!r.ok) throw new Error(r.error?.message)
      return r.data
    },
    [domain, method, args] as const
  ) as Promise<T>

test.beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-e2e7p-'))
  app = await electron.launch({
    args: [path.join(__dirname, '../..'), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, INKWELL_USER_DATA: dataDir }
  })
  win = await app.firstWindow()
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await win.setViewportSize({ width: 1440, height: 900 })
  await call('settings', 'completeSetup', { shop_name: 'E2E Print Shop', address_line1: '', address_line2: '', city: '', state: '', postal_code: '', phone: '', email: '', website: '', default_tax_bp: 800, quote_prefix: 'Q-', quote_next_number: 1001, invoice_prefix: 'INV-', invoice_next_number: 1001, payment_terms: 'due_on_receipt', payment_terms_days: 0, default_deposit_bp: 5000, quote_expiration_days: 30, terms_text: '' })
  // Round prices to the nearest quarter so the margin helper's rounding shows.
  const s = await call<Record<string, unknown>>('settings', 'get')
  await call('settings', 'save', { ...s, rounding_mode: 'quarter' })
  await win.reload()
})

test.afterAll(async () => {
  await app?.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

test('products tab: empty state, create with price breaks from a target margin', async () => {
  await nav('Catalog')
  await expect(win.getByRole('button', { name: 'New garment' })).toBeVisible()
  await win.getByRole('tab', { name: 'Products' }).click()
  await expect(win.getByText('Save mugs, pint glasses, promo items and art services you sell often', { exact: false })).toBeVisible()
  await shot('products-empty.png')

  // Validation: a name is required
  await win.getByRole('button', { name: 'Add a product' }).click()
  await dialog().getByRole('button', { name: 'Add product' }).click()
  await expect(dialog().getByText('Name is required')).toBeVisible()

  await dialog().getByLabel('Name').fill('16 oz pint glass')
  await dialog().getByLabel('Description').fill('Clear shaker pint')
  await dialog().getByLabel('Default decoration').fill('1-color print, 1 side')
  await dialog().getByLabel('Supplier').fill('Acme Promo')
  await dialog().getByLabel('SKU / item number').fill('PG-16')
  await dialog().getByLabel('Your cost each').fill('1.85')
  await dialog().getByRole('radio', { name: 'Quantity price breaks' }).check()
  await expect(dialog().getByLabel('Break 2 from qty')).toHaveValue('12')
  await dialog().getByRole('button', { name: 'Add break' }).click()
  await dialog().getByLabel('Break 3 from qty').fill('48')
  await dialog().getByLabel('Target margin', { exact: true }).fill('60')
  await dialog().getByLabel('Lower margin per break').fill('5')
  await dialog().getByRole('button', { name: 'Fill prices from cost' }).click()
  // 60% → 4.625 → $4.75 (nearest quarter); 55% → 4.11 → $4.00; 50% → 3.70 → $3.75
  await expect(dialog().getByLabel('Break 1 unit price')).toHaveValue('4.75')
  await expect(dialog().getByLabel('Break 2 unit price')).toHaveValue('4.00')
  await expect(dialog().getByLabel('Break 3 unit price')).toHaveValue('3.75')
  await expect(dialog().getByText('61.05%')).toBeVisible()
  await expect(dialog().getByText('rounded to the nearest 25¢')).toBeVisible()
  // the dialog scrolls on a 900px screen, but its Save row stays in view
  await expect(dialog().getByRole('button', { name: 'Add product' })).toBeInViewport()
  await expect(dialog().getByRole('button', { name: 'Cancel' })).toBeInViewport()
  await shot('product-editor.png')
  await dialog().getByRole('button', { name: 'Add product' }).click()
  await expect(win.getByText('Product added')).toBeVisible()
  await expect(dialog()).toHaveCount(0)

  const row = win.getByRole('row', { name: /16 oz pint glass/ })
  await expect(row).toContainText('Drinkware')
  await expect(row).toContainText('Acme Promo')
  await expect(row).toContainText('$1.85')
  await expect(row).toContainText('from $3.75')
  await expect(row).toContainText('50.67–61.05%')
  const [p] = await call<{ price_breaks: unknown; taxable: boolean; unit_cost_cents: number }[]>('products', 'list', {})
  expect(p.price_breaks).toEqual([
    { min_qty: 1, unit_price_cents: 475 },
    { min_qty: 12, unit_price_cents: 400 },
    { min_qty: 48, unit_price_cents: 375 }
  ])
  expect(p.unit_cost_cents).toBe(185)
  expect(p.taxable).toBe(true)
  await expect(win).toHaveURL(/#\/catalog\/products$/)
})

test('single price, search, duplicate, delete, archive and restore', async () => {
  await win.getByRole('button', { name: 'New product' }).click()
  await dialog().getByLabel('Name').fill('Logo design')
  await dialog().getByLabel('Category').selectOption('design')
  await dialog().getByLabel('Unit price', { exact: true }).fill('150')
  await dialog().getByRole('switch', { name: /Taxable/ }).click()
  await dialog().getByRole('button', { name: 'Add product' }).click()
  await expect(win.getByRole('row', { name: /Logo design/ })).toContainText('$150.00')
  await shot('products-list.png')

  await win.getByLabel('Search products').fill('pg-16')
  await expect(win.getByRole('row', { name: /Logo design/ })).toHaveCount(0)
  await expect(win.getByRole('row', { name: /16 oz pint glass/ })).toBeVisible()
  await win.getByLabel('Search products').fill('zzz')
  await expect(win.getByText('No products match')).toBeVisible()
  await win.getByLabel('Search products').fill('')
  await win.getByLabel('Product category').selectOption('design')
  await expect(win.getByRole('row', { name: /16 oz pint glass/ })).toHaveCount(0)
  await win.getByLabel('Product category').selectOption('')

  // Duplicate opens the copy; a never-used copy is deleted for real
  await win.getByRole('button', { name: 'Duplicate 16 oz pint glass' }).click()
  await expect(dialog().getByLabel('Name')).toHaveValue('16 oz pint glass (copy)')
  await dialog().getByRole('button', { name: 'Delete' }).click()
  await win.getByRole('dialog', { name: 'Delete product?' }).getByRole('button', { name: 'Delete' }).click()
  await expect(win.getByText('Product deleted')).toBeVisible()
  await expect(win.getByRole('row', { name: /\(copy\)/ })).toHaveCount(0)

  // Archive hides it; "Show archived" brings it back with a badge; restore
  await win.getByRole('button', { name: 'Archive Logo design' }).click()
  await expect(win.getByRole('row', { name: /Logo design/ })).toHaveCount(0)
  await win.getByLabel('Show archived').check()
  await expect(win.getByRole('row', { name: /Logo design/ })).toContainText('Archived')
  await win.getByRole('button', { name: 'Restore Logo design' }).click()
  await expect(win.getByText('Product restored')).toBeVisible()
  await win.getByLabel('Show archived').uncheck()
  await expect(win.getByRole('row', { name: /Logo design/ })).toBeVisible()

  // Edit from the row (keyboard): Enter opens it, Escape closes without saving
  await win.getByRole('row', { name: /Logo design/ }).focus()
  await win.keyboard.press('Enter')
  await expect(dialog().getByLabel('Name')).toHaveValue('Logo design')
  await expect(dialog().getByRole('switch', { name: /Taxable/ })).not.toBeChecked()
  await win.keyboard.press('Escape')
  await expect(dialog()).toHaveCount(0)

  // Garments tab is still there
  await win.getByRole('tab', { name: 'Garments' }).click()
  await expect(win.getByRole('button', { name: 'New garment' })).toBeVisible()
  expect(errors).toEqual([])
})
