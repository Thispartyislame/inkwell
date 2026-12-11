/** Phase 7: second copy of backups and full restore from a .zip (decisions 109, 110). */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let app: ElectronApplication
let win: Page
let dataDir: string
let copyDir: string
const errors: string[] = []
const shots = process.env.INKWELL_SHOTS
const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('link', { name }).click()
const shot = async (name: string) => {
  if (shots) await win.screenshot({ path: path.join(shots, name) })
}
const zipsIn = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => /^Inkwell backup .*\.zip$/.test(f)).sort() : [])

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

/** The next native open dialog (folder or file) answers with `p`. */
const answerOpenDialog = (p: string) =>
  app.evaluate(({ dialog }, out) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [out] })) as typeof dialog.showOpenDialog
  }, p)

const launch = async () => {
  app = await electron.launch({
    args: [path.join(__dirname, '../..'), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, INKWELL_USER_DATA: dataDir }
  })
  win = await app.firstWindow()
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await win.setViewportSize({ width: 1440, height: 900 })
}

test.beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-e2e7b-'))
  copyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-usb-'))
  await launch()
  await call('settings', 'completeSetup', { shop_name: 'E2E Print Shop', address_line1: '', address_line2: '', city: '', state: '', postal_code: '', phone: '', email: '', website: '', default_tax_bp: 0, quote_prefix: 'Q-', quote_next_number: 1001, invoice_prefix: 'INV-', invoice_next_number: 1001, payment_terms: 'due_on_receipt', payment_terms_days: 0, default_deposit_bp: 0, quote_expiration_days: 30, terms_text: '' })
  await win.reload()
})

test.afterAll(async () => {
  await app?.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
  fs.rmSync(copyDir, { recursive: true, force: true })
})

test('dashboard hint, then a second copy folder chosen with the folder picker', async () => {
  await nav('Dashboard')
  const hint = win.getByText('Keep a copy of your backups on a USB drive or cloud folder.')
  await expect(hint).toBeVisible()
  await shot('backups-dashboard-hint.png')
  await win.getByRole('link', { name: 'Set it up' }).click()
  await expect(win.getByRole('tab', { name: 'Backups', selected: true })).toBeVisible()
  await shot('backups-second-copy-unset.png')

  // the startup backup exists; picking the folder copies it there right away
  await expect.poll(() => zipsIn(path.join(dataDir, 'backups')).length).toBeGreaterThanOrEqual(1)
  fs.writeFileSync(path.join(copyDir, 'notes.txt'), 'the user’s own file')
  await answerOpenDialog(copyDir)
  await win.getByRole('button', { name: 'Also copy backups to…' }).click()
  await expect(win.getByTestId('copy-folder')).toHaveText(copyDir)
  await expect.poll(() => zipsIn(copyDir).length).toBe(1)
  await expect(win.getByTestId('copy-last-ok')).not.toHaveText('never')

  await win.getByRole('button', { name: 'Back up now' }).click()
  await expect(win.getByText('Backup saved and copied').first()).toBeVisible()
  await expect.poll(() => zipsIn(copyDir).length).toBe(2)
  expect(fs.readdirSync(copyDir).filter((f) => f.startsWith('.inkwell-tmp-'))).toEqual([])
  // the zip in the folder is the same as the one in the backups folder
  const newest = zipsIn(copyDir).at(-1)!
  expect(fs.statSync(path.join(copyDir, newest)).size).toBe(fs.statSync(path.join(dataDir, 'backups', newest)).size)
  await shot('backups-second-copy-ok.png')

  // keep the newest 1 there: older copies go, the user's own file stays
  await win.getByLabel('Keep the newest').fill('1')
  await win.getByLabel('Keep the newest').blur()
  await win.getByRole('button', { name: 'Save', exact: true }).click()
  // the Save button shows only while the value differs from the saved one
  await expect(win.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
  expect((await call<Record<string, unknown>>('settings', 'get')).backup_copy_keep).toBe(1)
  await win.getByRole('button', { name: 'Back up now' }).click()
  await expect(win.getByText('Backup saved and copied').first()).toBeVisible()
  await expect.poll(() => zipsIn(copyDir).length).toBe(1)
  expect(fs.existsSync(path.join(copyDir, 'notes.txt'))).toBe(true)

  // the general settings save can't move the folder
  const s = await call<Record<string, unknown>>('settings', 'get')
  await call('settings', 'save', { ...s, backup_copy_dir: '/tmp/somewhere-else' })
  expect((await call<Record<string, unknown>>('settings', 'get')).backup_copy_dir).toBe(copyDir)

  await nav('Dashboard')
  await expect(win.getByRole('heading', { name: 'E2E Print Shop' })).toBeVisible()
  await expect(hint).toHaveCount(0)
  await expect(win.getByTestId('backup-copy-warning')).toHaveCount(0)
})

test('a missing folder (USB unplugged) warns in Settings and on the dashboard', async () => {
  const usb = path.join(os.tmpdir(), `inkwell-unplugged-${Date.now()}`)
  fs.mkdirSync(usb)
  await nav('Settings')
  await win.getByRole('tab', { name: 'Backups' }).click()
  // the backups folder itself is refused: pruning there would delete the backups
  await answerOpenDialog(path.join(dataDir, 'backups'))
  await win.getByRole('button', { name: 'Change folder…' }).click()
  await expect(win.getByText(/Choose a folder outside Inkwell’s data folder/)).toBeVisible()
  await expect(win.getByTestId('copy-folder')).toHaveText(copyDir)
  await answerOpenDialog(usb)
  await win.getByRole('button', { name: 'Change folder…' }).click()
  await expect(win.getByTestId('copy-folder')).toHaveText(usb)
  fs.rmSync(usb, { recursive: true, force: true }) // the drive is unplugged

  await win.getByRole('button', { name: 'Back up now' }).click()
  await expect(win.getByText(/Backup saved on this computer, but copying it to your backup folder failed/)).toBeVisible()
  await expect(win.getByText('The last copy to your backup folder failed')).toBeVisible()
  await expect(win.getByText(/isn’t there \(is the drive plugged in\?\)/).first()).toBeVisible()
  expect(fs.existsSync(usb)).toBe(false) // never created on the system disk
  await shot('backups-second-copy-failed.png')

  await nav('Dashboard')
  const warning = win.getByTestId('backup-copy-warning')
  await expect(warning).toContainText('could not be copied to your backup folder')
  await shot('backups-dashboard-warning.png')
  await warning.getByRole('link', { name: 'Check Settings → Backups' }).click()
  await expect(win.getByRole('tab', { name: 'Backups', selected: true })).toBeVisible()
})

test('stop copying; the dashboard hint can be dismissed for good', async () => {
  await win.getByRole('button', { name: 'Stop copying' }).click()
  await win.getByRole('dialog', { name: 'Stop copying backups?' }).getByRole('button', { name: 'Stop copying' }).click()
  await expect(win.getByRole('button', { name: 'Also copy backups to…' })).toBeVisible()
  await nav('Dashboard')
  await expect(win.getByTestId('backup-copy-warning')).toHaveCount(0)
  await win.getByRole('button', { name: 'Dismiss backup tip' }).click()
  await expect(win.getByText('Keep a copy of your backups on a USB drive or cloud folder.')).toHaveCount(0)
  await win.reload()
  await expect(win.getByRole('heading', { name: 'E2E Print Shop' })).toBeVisible()
  await expect(win.getByText('Keep a copy of your backups on a USB drive or cloud folder.')).toHaveCount(0)
})

test('restore from file: a .zip from anywhere restores data and files', async () => {
  const att = path.join(dataDir, 'attachments', 'e2e')
  fs.mkdirSync(att, { recursive: true })
  fs.writeFileSync(path.join(att, 'in-backup.txt'), 'from the backup')
  await nav('Settings')
  await win.getByRole('tab', { name: 'Backups' }).click()
  await win.getByRole('button', { name: 'Back up now' }).click()
  await expect(win.getByText('Backup saved', { exact: true }).first()).toBeVisible()
  const zip = zipsIn(path.join(dataDir, 'backups'))
    .map((f) => path.join(dataDir, 'backups', f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
  // "somewhere else", like a USB drive on a new computer
  const elsewhere = path.join(copyDir, 'from usb.zip')
  fs.copyFileSync(zip, elsewhere)

  // changes after the backup
  fs.rmSync(path.join(att, 'in-backup.txt'))
  fs.writeFileSync(path.join(att, 'added-later.txt'), 'should go')
  await call('customers', 'save', {
    company_name: 'Added after the backup', first_name: '', last_name: '', email: '', phone: '',
    billing_line1: '', billing_line2: '', billing_city: '', billing_state: '', billing_postal_code: '',
    shipping_same_as_billing: true, shipping_line1: '', shipping_line2: '', shipping_city: '', shipping_state: '', shipping_postal_code: '',
    tax_exempt: false, exempt_cert_number: '', exempt_cert_attachment_id: null, exempt_cert_expires_on: null, pricing_matrix_id: null, notes: '', tags: []
  })

  await expect(win.getByRole('table').getByRole('button', { name: 'Restore', exact: true }).first()).toBeVisible()
  await win.getByRole('button', { name: 'Restore from file…' }).click()
  const confirm = win.getByRole('dialog', { name: 'Restore from backup?' })
  await expect(confirm).toContainText('your files (attachments, mockups, artwork, logo)')
  await expect(confirm).toContainText('enter the email password again')
  await expect(confirm).not.toContainText('kept as they are')
  await shot('backups-restore-from-file.png')

  // don't let the test's app start a second, untracked copy of itself
  await app.evaluate(({ app: a }) => {
    a.relaunch = () => {}
  })
  await answerOpenDialog(elsewhere)
  const closed = app.waitForEvent('close')
  await confirm.getByRole('button', { name: 'Choose file and restore' }).click()
  await closed

  expect(fs.existsSync(path.join(att, 'in-backup.txt'))).toBe(true)
  expect(fs.existsSync(path.join(att, 'added-later.txt'))).toBe(false)
  expect(fs.readdirSync(dataDir).filter((f) => f.startsWith('restore-pending') || f.startsWith('attachments-before-restore'))).toEqual([])
  expect(zipsIn(path.join(dataDir, 'backups')).some((f) => f.includes('before restore'))).toBe(true)

  await launch()
  await nav('Customers')
  await expect(win.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible()
  // the customer added after the backup is gone with the restored database
  await expect(win.getByRole('heading', { name: 'No customers yet' })).toBeVisible()
  await expect(win.getByText('Added after the backup')).toHaveCount(0)
  expect(errors).toEqual([])
})
