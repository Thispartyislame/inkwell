/** Phase 7: saved products on quotes and invoices, and finding them in search (decisions 111–113). */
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
const item = (n: number) => win.getByRole('region', { name: `Product item ${n}` })
const saved = () => expect(win.getByText('Saved', { exact: true })).toBeVisible({ timeout: 5000 })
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

interface Item {
  name: string
  qty: number
  unit_price_cents: number
  product_id: number | null
  price_manual: boolean
}
const quoteItems = async (id: number) => (await call<{ quote: { items: Item[] } }>('quotes', 'get', id)).quote.items
const quoteId = () => Number(/#\/quotes\/(\d+)/.exec(win.url())![1])

test.beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-e2e7i-'))
  app = await electron.launch({
    args: [path.join(__dirname, '../..'), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, INKWELL_USER_DATA: dataDir }
  })
  win = await app.firstWindow()
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await win.setViewportSize({ width: 1440, height: 900 })
  await call('settings', 'completeSetup', { shop_name: 'E2E Print Shop', address_line1: '', address_line2: '', city: '', state: '', postal_code: '', phone: '', email: '', website: '', default_tax_bp: 800, quote_prefix: 'Q-', quote_next_number: 1001, invoice_prefix: 'INV-', invoice_next_number: 1001, payment_terms: 'due_on_receipt', payment_terms_days: 0, default_deposit_bp: 5000, quote_expiration_days: 30, terms_text: '' })
  await call('customers', 'save', { company_name: 'Riverside Brewing', first_name: 'Dana', last_name: 'Ortiz', email: 'dana@example.com', phone: '', billing_line1: '', billing_line2: '', billing_city: '', billing_state: '', billing_postal_code: '', shipping_same_as_billing: true, shipping_line1: '', shipping_line2: '', shipping_city: '', shipping_state: '', shipping_postal_code: '', tax_exempt: false, exempt_cert_number: '', exempt_cert_attachment_id: null, exempt_cert_expires_on: null, pricing_matrix_id: null, notes: '', tags: [] })
  // an archived product must never be offered in the picker
  const old = await call<{ id: number }>('products', 'save', { name: 'Pint glass (discontinued)', category: 'drinkware', description: '', decoration: '', supplier: '', sku: '', unit_cost_cents: null, price_breaks: [{ min_qty: 1, unit_price_cents: 500 }], taxable: true, notes: '' })
  await call('products', 'archive', old.id)
  await win.reload()
})

test.afterAll(async () => {
  await app?.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

test('create a product with price breaks in Catalog', async () => {
  await nav('Catalog')
  await win.getByRole('tab', { name: 'Products' }).click()
  await win.getByRole('button', { name: 'New product' }).click()
  await dialog().getByLabel('Name').fill('16 oz pint glass')
  await dialog().getByLabel('Category').selectOption('drinkware')
  await dialog().getByLabel('Default decoration').fill('1-color print, 1 side')
  await dialog().getByLabel('Your cost each').fill('2.25')
  await dialog().getByRole('radio', { name: 'Quantity price breaks' }).check()
  await dialog().getByLabel('Break 1 unit price').fill('8.00')
  await dialog().getByLabel('Break 2 from qty').fill('24')
  await dialog().getByLabel('Break 2 unit price').fill('6.50')
  await dialog().getByRole('button', { name: 'Add product' }).click()
  await expect(win.getByRole('row', { name: /16 oz pint glass/ })).toContainText('from $6.50')
})

test('add it to a quote from the picker; qty re-applies the break until the price is typed by hand', async () => {
  await nav('Quotes')
  await win.getByRole('button', { name: 'New quote' }).click()
  await expect(win.getByRole('heading', { name: /Q-1001/ })).toBeVisible()
  await win.getByRole('combobox', { name: 'Customer' }).click()
  await win.keyboard.type('river')
  await win.keyboard.press('Enter')
  await win.getByLabel('Job name').fill('Taproom glassware')

  // keyboard only: open the menu, pick "From saved products…", type, Enter
  await win.getByRole('button', { name: 'Add item', exact: true }).focus()
  await win.keyboard.press('Enter')
  await expect(win.getByRole('menuitem', { name: 'From saved products…' })).toBeVisible()
  await expect(win.getByRole('menuitem', { name: 'Blank item' })).toBeVisible()
  await win.keyboard.press('Enter')
  const search = dialog().getByRole('combobox', { name: 'Search saved products' })
  await expect(search).toBeFocused()
  await expect(dialog().getByRole('option')).toHaveCount(1)
  await expect(dialog().getByText('Pint glass (discontinued)')).toHaveCount(0)
  await shot('product-picker.png')
  await win.keyboard.type('mug')
  await expect(dialog().getByText('No products match “mug”')).toBeVisible()
  await search.fill('pint 1-color')
  await expect(dialog().getByRole('option', { name: /16 oz pint glass/ })).toHaveAttribute('aria-selected', 'true')
  await win.keyboard.press('Enter')
  await expect(dialog()).toHaveCount(0)

  await expect(item(1).getByLabel('Item name')).toHaveValue('16 oz pint glass')
  await expect(item(1).getByLabel('Item category')).toHaveValue('drinkware')
  await expect(item(1).getByLabel('Item decoration')).toHaveValue('1-color print, 1 side')
  await expect(item(1).getByLabel('Item cost each')).toHaveValue('2.25')
  await expect(item(1).getByLabel('Item price each')).toHaveValue('8.00')
  await expect(item(1).getByText('From saved product')).toBeVisible()
  await expect(item(1).getByLabel('Item quantity')).toBeFocused()

  await item(1).getByLabel('Item quantity').fill('12')
  await expect(item(1).getByLabel('Item price each')).toHaveValue('8.00')
  await expect(item(1)).toContainText('12 × $8.00 = $96.00')
  await item(1).getByLabel('Item quantity').fill('24')
  await item(1).getByLabel('Item quantity').blur()
  await expect(item(1).getByLabel('Item price each')).toHaveValue('6.50')
  await expect(item(1)).toContainText('24 × $6.50 = $156.00')
  await expect(item(1).getByText('Price set by hand')).toHaveCount(0)
  await saved()
  const id = quoteId()
  expect((await quoteItems(id))[0]).toMatchObject({ qty: 24, unit_price_cents: 650, price_manual: false, product_id: expect.any(Number) })

  // a hand edit: qty changes no longer move the price
  await item(1).getByLabel('Item price each').fill('7')
  await item(1).getByLabel('Item price each').blur()
  await expect(item(1).getByText('Price set by hand')).toBeVisible()
  await item(1).getByLabel('Item quantity').fill('12')
  await item(1).getByLabel('Item quantity').blur()
  await expect(item(1).getByLabel('Item price each')).toHaveValue('7.00')
  await expect(item(1)).toContainText('12 × $7.00 = $84.00')
  await item(1).getByLabel('Item quantity').fill('30')
  await item(1).getByLabel('Item quantity').blur()
  await expect(item(1).getByLabel('Item price each')).toHaveValue('7.00')
  await saved()
  expect((await quoteItems(id))[0]).toMatchObject({ qty: 30, unit_price_cents: 700, price_manual: true })
  await shot('item-price-by-hand.png')

  // reset: back to the 24+ break for 30, and following the breaks again
  await item(1).getByRole('button', { name: 'reset to product price' }).click()
  await expect(item(1).getByLabel('Item price each')).toHaveValue('6.50')
  await expect(item(1).getByText('Price set by hand')).toHaveCount(0)
  await item(1).getByLabel('Item quantity').fill('6')
  await item(1).getByLabel('Item quantity').blur()
  await expect(item(1).getByLabel('Item price each')).toHaveValue('8.00')
  await saved()
  expect((await quoteItems(id))[0]).toMatchObject({ qty: 6, unit_price_cents: 800, price_manual: false })
})

test('"Save as product" from a blank item, then update it after a confirm', async () => {
  await win.getByRole('button', { name: 'Add item', exact: true }).click()
  await win.getByRole('menuitem', { name: 'Blank item' }).click()
  await expect(item(2).getByLabel('Item name')).toBeFocused()
  await item(2).getByLabel('Item category').selectOption('art')
  await item(2).getByLabel('Item name').fill('Tap handle art')
  await item(2).getByLabel('Item description').fill('Custom tap handle illustration')
  await item(2).getByLabel('Item price each').fill('120')
  await item(2).getByLabel('Item price each').blur()
  await expect(item(2).getByText('From saved product')).toHaveCount(0)
  await item(2).getByRole('button', { name: 'Save Tap handle art as product' }).click()
  await expect(win.getByText('Saved “Tap handle art” to your products')).toBeVisible()
  await expect(item(2).getByText('From saved product')).toBeVisible()
  await saved()
  const products = await call<{ id: number; name: string; category: string; price_breaks: unknown }[]>('products', 'list', { search: 'tap handle' })
  expect(products).toEqual([expect.objectContaining({ name: 'Tap handle art', category: 'art', price_breaks: [{ min_qty: 1, unit_price_cents: 12000 }] })])
  expect((await quoteItems(quoteId()))[1]).toMatchObject({ product_id: products[0].id, price_manual: false })

  // already linked: offers to update that product, after a confirm
  await item(2).getByLabel('Item price each').fill('135')
  await item(2).getByLabel('Item price each').blur()
  await item(2).getByRole('button', { name: 'Save Tap handle art as product' }).click()
  await expect(item(2).getByText('Price set by hand')).toBeVisible()
  await expect(dialog().getByRole('heading', { name: 'Update saved product?' })).toBeVisible()
  await expect(dialog()).toContainText('its price becomes $135.00')
  await shot('item-update-product.png')
  await dialog().getByRole('button', { name: 'Update product' }).click()
  await expect(win.getByText('Updated “Tap handle art” in your products')).toBeVisible()
  await expect(item(2).getByText('Price set by hand')).toHaveCount(0)
  const [after] = await call<{ price_breaks: unknown }[]>('products', 'list', { search: 'tap handle' })
  expect(after.price_breaks).toEqual([{ min_qty: 1, unit_price_cents: 13500 }])
  expect(await call<unknown[]>('products', 'list', { search: 'tap handle' })).toHaveLength(1)
  await saved()
  await shot('quote-items-from-products.png')
})

test('editing or deleting a used product leaves the quote alone (delete archives it)', async () => {
  const id = quoteId()
  const before = await quoteItems(id)
  const [pint] = await call<{ id: number; price_breaks: unknown }[]>('products', 'list', { search: '16 oz pint' })
  await call('products', 'save', { name: 'Pint glass v2', category: 'drinkware', description: '', decoration: '', supplier: '', sku: '', unit_cost_cents: 300, price_breaks: [{ min_qty: 1, unit_price_cents: 999 }], taxable: false, notes: '', id: pint.id })
  expect(await quoteItems(id)).toEqual(before)
  expect(await call('products', 'remove', pint.id)).toEqual({ action: 'archived', uses: 1 })
  await win.reload()
  await expect(item(1).getByLabel('Item name')).toHaveValue('16 oz pint glass')
  await expect(item(1).getByLabel('Item price each')).toHaveValue('8.00')
  // the line keeps its own price breaks
  await item(1).getByLabel('Item quantity').fill('24')
  await item(1).getByLabel('Item quantity').blur()
  await expect(item(1).getByLabel('Item price each')).toHaveValue('6.50')
  await saved()
  // and the archived product isn't offered any more
  await win.getByRole('button', { name: 'Add item', exact: true }).click()
  await win.getByRole('menuitem', { name: 'From saved products…' }).click()
  await expect(dialog().getByRole('option')).toHaveCount(1)
  await expect(dialog().getByRole('option')).toContainText('Tap handle art')
  await win.keyboard.press('Escape')
  await expect(dialog()).toHaveCount(0)
})

test('the invoice editor offers saved products too', async () => {
  await nav('Invoices')
  await win.getByRole('button', { name: 'New invoice' }).click()
  await expect(win.getByRole('heading', { name: /INV-1001/ })).toBeVisible()
  await win.getByRole('button', { name: 'Add item', exact: true }).click()
  await win.getByRole('menuitem', { name: 'From saved products…' }).click()
  // wait for the picker to open, focus its search box and load, so slow machines don't type into nothing
  const search = dialog().getByRole('combobox', { name: 'Search saved products' })
  await expect(search).toBeFocused()
  await search.fill('tap')
  await expect(dialog().getByRole('option')).toHaveCount(1)
  await expect(dialog().getByRole('option')).toContainText('Tap handle art')
  await win.keyboard.press('Enter')
  await expect(dialog()).toHaveCount(0)
  await expect(item(1).getByLabel('Item name')).toHaveValue('Tap handle art')
  await expect(item(1).getByLabel('Item price each')).toHaveValue('135.00')
  await expect(item(1).getByText('From saved product')).toBeVisible()
  await saved()
  const invId = Number(/#\/invoices\/(\d+)/.exec(win.url())![1])
  const inv = await call<{ invoice: { items: Item[] } }>('invoices', 'get', invId)
  expect(inv.invoice.items[0]).toMatchObject({ name: 'Tap handle art', unit_price_cents: 13500, product_id: expect.any(Number) })
})

test('global search finds the product and the quote by an item name', async () => {
  await win.getByLabel('Search', { exact: true }).fill('tap handle')
  const list = win.getByRole('listbox')
  await expect(list.getByRole('option', { name: /Q-1001 · Taproom glassware/ })).toBeVisible()
  await expect(list.getByRole('option', { name: /Tap handle art.*Saved product/ })).toBeVisible()
  await shot('search-products.png')
  await list.getByRole('option', { name: /Tap handle art.*Saved product/ }).click()
  await expect(win).toHaveURL(/#\/catalog\/products$/)
  await expect(dialog().getByLabel('Name')).toHaveValue('Tap handle art')
  await dialog().getByRole('button', { name: 'Cancel' }).click()

  // by an item name only (not the job name): the command palette opens the quote
  await win.keyboard.press('Control+k')
  await win.getByRole('textbox', { name: 'Command' }).fill('pint glass')
  const hit = win.getByRole('option', { name: /Q-1001 · Taproom glassware.*Item: 16 oz pint glass/ })
  await expect(hit).toBeVisible()
  await shot('palette-item-search.png')
  await hit.click()
  await expect(win.getByRole('heading', { name: /Q-1001/ })).toBeVisible()
})

test('products tab: duplicate keeps unsaved edits; a failed load shows an error, not the empty state', async () => {
  await nav('Catalog')
  await win.getByRole('tab', { name: 'Products' }).click()
  await win.getByRole('row', { name: /Tap handle art/ }).click()
  await dialog().getByLabel('Supplier').fill('In house')
  await dialog().getByRole('button', { name: 'Duplicate' }).click()
  await expect(win.getByText('Changes saved and product duplicated')).toBeVisible()
  await expect(dialog().getByLabel('Name')).toHaveValue('Tap handle art (copy)')
  await expect(dialog().getByLabel('Supplier')).toHaveValue('In house')
  await dialog().getByRole('button', { name: 'Cancel' }).click()
  const all = await call<{ name: string; supplier: string }[]>('products', 'list', { search: 'tap handle' })
  expect(all.map((p) => [p.name, p.supplier])).toEqual([
    ['Tap handle art', 'In house'],
    ['Tap handle art (copy)', 'In house']
  ])

  // invalid unsaved edits: nothing is duplicated, the error shows
  await win.getByRole('row', { name: /Tap handle art \(copy\)/ }).click()
  await dialog().getByLabel('Name').fill('')
  await dialog().getByRole('button', { name: 'Duplicate' }).click()
  await expect(dialog().getByText('Name is required')).toBeVisible()
  await dialog().getByRole('button', { name: 'Cancel' }).click()
  expect(await call<unknown[]>('products', 'list', { search: 'tap handle' })).toHaveLength(2)

  // make products.list fail in the main process
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('api:products.list')
    ipcMain.handle('api:products.list', () => ({ ok: false, error: { message: 'Something went wrong: disk I/O error' } }))
  })
  await win.getByLabel('Search products').fill('x')
  await expect(win.getByRole('alert').filter({ hasText: 'Couldn’t load saved products' })).toContainText('disk I/O error')
  await expect(win.getByText('No products match')).toHaveCount(0)
  await expect(win.getByText('No saved products')).toHaveCount(0)
  await shot('products-load-error.png')
  expect(errors).toEqual([])
})
