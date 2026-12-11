import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import yauzl from 'yauzl'
import yazl from 'yazl'
import { backupIsDue, createFullBackup, stageBackup, listBackups, pruneBackups, replaceDatabaseFile, stageRestore, validateBackup } from '../../src/main/backup/backup'
import { openDatabase } from '../../src/main/db/connection'
import { schemaVersion } from '../../src/main/db/migrate'
import { saveCustomer } from '../../src/main/db/repos/customers'
import { listCustomers } from '../../src/main/db/repos/customers'
import { resolveAttachmentUrl, resolveInside } from '../../src/main/files/files'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-backup-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const addCustomer = (db: Database.Database, name: string) =>
  saveCustomer(db, {
    company_name: name, first_name: '', last_name: '', email: '', phone: '',
    billing_line1: '', billing_line2: '', billing_city: '', billing_state: '', billing_postal_code: '',
    shipping_same_as_billing: true, shipping_line1: '', shipping_line2: '', shipping_city: '', shipping_state: '', shipping_postal_code: '',
    tax_exempt: false, exempt_cert_number: '', exempt_cert_attachment_id: null, exempt_cert_expires_on: null, pricing_matrix_id: null, notes: '', tags: []
  })

/** Entries of a zip: name -> contents. */
function readZip(file: string): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err)
      const out = new Map<string, Buffer>()
      zip.on('error', reject)
      zip.on('end', () => resolve(out))
      zip.on('entry', (entry: yauzl.Entry) => {
        zip.openReadStream(entry, (e, stream) => {
          if (e) return reject(e)
          const chunks: Buffer[] = []
          stream.on('data', (c: Buffer) => chunks.push(c))
          stream.on('end', () => {
            out.set(entry.fileName, Buffer.concat(chunks))
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

/** A legacy (Phase 1–6) database-only backup, as backupDatabase used to make them. */
async function legacyBackup(db: Database.Database, bdir: string, name: string): Promise<string> {
  fs.mkdirSync(bdir, { recursive: true })
  const p = path.join(bdir, name)
  await db.backup(p)
  return p
}

const full = (db: Database.Database, userData: string, extra: Partial<Parameters<typeof createFullBackup>[0]> = {}) =>
  createFullBackup({ db, userData, dir: path.join(userData, 'backups'), appVersion: '9.9.9', ...extra })

describe('full backups', () => {
  it('zips a consistent DB snapshot, the attachments and logo, and a manifest', async () => {
    const db = openDatabase(path.join(dir, 'inkwell.db'))
    addCustomer(db, 'In the zip')
    fs.mkdirSync(path.join(dir, 'attachments', 'logo'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'attachments', 'quotes', '12'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'attachments', 'logo', 'a1-logo.png'), Buffer.alloc(300, 1))
    fs.writeFileSync(path.join(dir, 'attachments', 'quotes', '12', 'mockup.pdf'), 'pdf bytes')
    fs.writeFileSync(path.join(dir, 'outside.txt'), 'not in attachments')
    fs.symlinkSync(path.join(dir, 'outside.txt'), path.join(dir, 'attachments', 'link.txt'))

    const at = new Date(2026, 11, 11, 9, 30, 15)
    const b = await full(db, dir, { now: at })
    addCustomer(db, 'After the backup')
    expect(b.file).toBe('Inkwell backup 2026-12-11 0930.zip')
    expect(b.kind).toBe('full')

    const entries = await readZip(b.path)
    expect([...entries.keys()].sort()).toEqual(['attachments/logo/a1-logo.png', 'attachments/quotes/12/mockup.pdf', 'inkwell.db', 'manifest.json'])
    expect(entries.get('attachments/quotes/12/mockup.pdf')!.toString()).toBe('pdf bytes')
    const manifest = JSON.parse(entries.get('manifest.json')!.toString())
    expect(manifest).toEqual({
      format: 'inkwell-backup',
      format_version: 1,
      app_version: '9.9.9',
      schema_version: schemaVersion(db),
      created_at: at.toISOString(),
      database: 'inkwell.db',
      database_bytes: entries.get('inkwell.db')!.length,
      attachment_count: 2,
      attachment_bytes: 309
    })

    // the database inside is a valid snapshot from the moment of the backup
    // a self-contained rollback-journal file (header bytes 18/19 are 2 for WAL)
    expect([entries.get('inkwell.db')![18], entries.get('inkwell.db')![19]]).toEqual([1, 1])
    const extracted = path.join(dir, 'extracted.db')
    fs.writeFileSync(extracted, entries.get('inkwell.db')!)
    expect(validateBackup(extracted, 999).schemaVersion).toBe(schemaVersion(db))
    const snap = new Database(extracted, { readonly: true })
    expect((snap.prepare('SELECT company_name FROM customers').all() as { company_name: string }[]).map((r) => r.company_name)).toEqual(['In the zip'])
    snap.close()
    db.close()

    // no temporary files left behind
    expect(fs.readdirSync(path.join(dir, 'backups'))).toEqual([b.file])
  })

  it('works with no attachments folder and numbers backups made in the same minute', async () => {
    const db = openDatabase(path.join(dir, 'inkwell.db'))
    const at = new Date(2026, 11, 11, 9, 30)
    const a = await full(db, dir, { now: at })
    const b = await full(db, dir, { now: at })
    const c = await full(db, dir, { now: at, label: 'before restore' })
    db.close()
    expect([a.file, b.file, c.file]).toEqual(['Inkwell backup 2026-12-11 0930.zip', 'Inkwell backup 2026-12-11 0930 (2).zip', 'Inkwell backup 2026-12-11 0930 before restore.zip'])
    const m = JSON.parse((await readZip(a.path)).get('manifest.json')!.toString())
    expect([m.attachment_count, m.attachment_bytes]).toEqual([0, 0])
  })

  it('leaves no partial zip when the backup fails', async () => {
    const db = openDatabase(path.join(dir, 'inkwell.db'))
    db.close() // backing up a closed connection fails
    await expect(full(db, dir)).rejects.toThrow()
    expect(fs.readdirSync(path.join(dir, 'backups'))).toEqual([])
  })

  it('keeps both backups when two start in the same minute at once (startup + Back up now)', async () => {
    const db = openDatabase(path.join(dir, 'inkwell.db'))
    fs.mkdirSync(path.join(dir, 'attachments'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'attachments', 'big.bin'), Buffer.alloc(2 * 1024 * 1024, 7))
    const at = new Date(2026, 11, 11, 9, 30)
    const [a, b] = await Promise.all([full(db, dir, { now: at }), full(db, dir, { now: at })])
    db.close()
    expect(new Set([a.file, b.file]).size).toBe(2)
    expect(fs.readdirSync(path.join(dir, 'backups')).sort()).toEqual(['Inkwell backup 2026-12-11 0930 (2).zip', 'Inkwell backup 2026-12-11 0930.zip'])
  })

  it('fails cleanly, with the real error, when an attachment disappears mid-backup', async () => {
    const db = openDatabase(path.join(dir, 'inkwell.db'))
    const gone = path.join(dir, 'attachments', 'quotes', 'deleted.png')
    fs.mkdirSync(path.dirname(gone), { recursive: true })
    fs.writeFileSync(gone, 'x')
    const orig = yazl.ZipFile.prototype.addFile
    const spy = vi.spyOn(yazl.ZipFile.prototype, 'addFile').mockImplementation(function (this: yazl.ZipFile, real: string, meta: string, opts?: Partial<yazl.Options>) {
      if (real === gone) fs.rmSync(gone) // the user deletes it while the backup runs
      return orig.call(this, real, meta, opts)
    })
    try {
      await expect(full(db, dir)).rejects.toThrow(/ENOENT/)
    } finally {
      spy.mockRestore()
    }
    expect(fs.readdirSync(path.join(dir, 'backups'))).toEqual([])
    // and the next one works
    await full(db, dir)
    db.close()
    expect(fs.readdirSync(path.join(dir, 'backups'))).toHaveLength(1)
  })

  it('lists full and older database-only backups together, newest first', () => {
    const bdir = path.join(dir, 'backups')
    fs.mkdirSync(bdir)
    for (const f of ['inkwell-2026-12-01_120000.db', 'Inkwell backup 2026-12-11 0930.zip', 'Inkwell backup 2026-12-11 0930 (2).zip', 'Inkwell backup 2026-12-02 0800.zip', 'notes.zip', 'Inkwell backup 2026-12-03.zip'])
      fs.writeFileSync(path.join(bdir, f), 'x')
    expect(listBackups(bdir).map((b) => [b.file, b.kind])).toEqual([
      ['Inkwell backup 2026-12-11 0930 (2).zip', 'full'],
      ['Inkwell backup 2026-12-11 0930.zip', 'full'],
      ['Inkwell backup 2026-12-02 0800.zip', 'full'],
      ['inkwell-2026-12-01_120000.db', 'database']
    ])
  })
})

describe('pruning', () => {
  const touch = (bdir: string, files: string[]) => {
    fs.mkdirSync(bdir, { recursive: true })
    for (const f of files) fs.writeFileSync(path.join(bdir, f), 'x')
  }
  const fullOn = (d: number) => `Inkwell backup 2026-12-${String(d).padStart(2, '0')} 0900.zip`
  const legacyOn = (d: number) => `inkwell-2026-11-${String(d).padStart(2, '0')}_120000.db`

  it('keeps the newest 14 full backups and only touches our files', () => {
    const bdir = path.join(dir, 'backups')
    touch(bdir, [...Array.from({ length: 20 }, (_, i) => fullOn(i + 1)), 'unrelated.txt', 'Inkwell backup copy.zip', 'my-photos.zip'])
    const deleted = pruneBackups(bdir)
    expect(deleted.sort()).toEqual([1, 2, 3, 4, 5, 6].map(fullOn).sort())
    expect(listBackups(bdir).map((b) => b.file)).toEqual(Array.from({ length: 14 }, (_, i) => fullOn(20 - i)))
    for (const f of ['unrelated.txt', 'Inkwell backup copy.zip', 'my-photos.zip']) expect(fs.existsSync(path.join(bdir, f))).toBe(true)
  })

  it('keeps old .db backups until there are 14 newer full backups', () => {
    const bdir = path.join(dir, 'backups')
    touch(bdir, [...Array.from({ length: 30 }, (_, i) => legacyOn(i + 1)), ...Array.from({ length: 5 }, (_, i) => fullOn(i + 1))])
    expect(pruneBackups(bdir)).toEqual([])
    expect(listBackups(bdir)).toHaveLength(35)

    touch(bdir, Array.from({ length: 9 }, (_, i) => fullOn(i + 6))) // now 14 full backups
    expect(pruneBackups(bdir)).toHaveLength(30)
    expect(listBackups(bdir).every((b) => b.kind === 'full')).toBe(true)
  })

  it('still caps old .db backups at 30', () => {
    const bdir = path.join(dir, 'backups')
    touch(bdir, Array.from({ length: 30 }, (_, i) => legacyOn(i + 1)).concat(['inkwell-2026-10-31_120000.db']))
    expect(pruneBackups(bdir)).toEqual(['inkwell-2026-10-31_120000.db'])
  })

  it('removes temp files from an interrupted backup only once they are a day old', () => {
    const bdir = path.join(dir, 'backups')
    touch(bdir, ['.inkwell-tmp-old.zip', '.inkwell-tmp-new.db', '.other-hidden'])
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    fs.utimesSync(path.join(bdir, '.inkwell-tmp-old.zip'), old, old)
    fs.utimesSync(path.join(bdir, '.other-hidden'), old, old)
    pruneBackups(bdir)
    expect(fs.readdirSync(bdir).sort()).toEqual(['.inkwell-tmp-new.db', '.other-hidden'])
  })

  it('a full backup prunes the folder', async () => {
    const bdir = path.join(dir, 'backups')
    touch(bdir, Array.from({ length: 14 }, (_, i) => fullOn(i + 1)))
    const db = openDatabase(path.join(dir, 'inkwell.db'))
    const b = await full(db, dir, { now: new Date(2026, 11, 20, 9, 0) })
    db.close()
    const files = listBackups(bdir).map((x) => x.file)
    expect(files).toHaveLength(14)
    expect(files[0]).toBe(b.file)
    expect(files).not.toContain(fullOn(1))
  })
})

describe('restoring the data from a full backup (.zip)', () => {
  /** zip with the given entries, written with yazl */
  const makeZip = (file: string, entries: Record<string, Buffer | string>) =>
    new Promise<void>((resolve, reject) => {
      const z = new yazl.ZipFile()
      for (const [name, data] of Object.entries(entries)) z.addBuffer(Buffer.from(data), name)
      z.end()
      z.outputStream.pipe(fs.createWriteStream(file)).on('close', resolve).on('error', reject)
    })
  const manifest = (extra: object = {}) => JSON.stringify({ format: 'inkwell-backup', format_version: 1, database: 'inkwell.db', ...extra })

  it('stages the database from a full backup and leaves attachments alone', async () => {
    const dbFile = path.join(dir, 'inkwell.db')
    const db = openDatabase(dbFile)
    addCustomer(db, 'In the zip')
    const b = await full(db, dir)
    addCustomer(db, 'Added later')
    const staging = path.join(dir, 'restore-pending.db')
    expect(await stageBackup(b.path, staging, 999)).toBe(staging)
    db.close()
    replaceDatabaseFile(staging, dbFile)
    const restored = openDatabase(dbFile)
    expect(listCustomers(restored).map((c) => c.company_name)).toEqual(['In the zip'])
    restored.close()
    expect(fs.readdirSync(dir).filter((f) => f.includes('restore-pending'))).toEqual(['restore-pending.db'])
  })

  it('undoes a restore with the "before restore" backup', async () => {
    const dbFile = path.join(dir, 'inkwell.db')
    const bdir = path.join(dir, 'backups')
    let db = openDatabase(dbFile)
    addCustomer(db, 'Old')
    const old = await legacyBackup(db, bdir, 'inkwell-2026-11-01_120000.db')
    addCustomer(db, 'Current')
    // restore the old .db: stage, safety backup, swap
    const staged = await stageBackup(old, path.join(dir, 'restore-pending.db'), 999)
    const safety = await full(db, dir, { label: 'before restore' })
    db.close()
    replaceDatabaseFile(staged, dbFile)
    // oops, wrong one: restore the safety copy
    db = openDatabase(dbFile)
    const staged2 = await stageBackup(safety.path, path.join(dir, 'restore-pending.db'), 999)
    db.close()
    replaceDatabaseFile(staged2, dbFile)
    db = openDatabase(dbFile)
    expect(listCustomers(db).map((c) => c.company_name).sort()).toEqual(['Current', 'Old'])
    db.close()
  })

  it('rejects zips that are not Inkwell backups, are too new, or hold a bad database', async () => {
    const staging = path.join(dir, 'restore-pending.db')
    const z = (n: string) => path.join(dir, n)
    fs.writeFileSync(z('junk.zip'), 'not a zip at all')
    await expect(stageBackup(z('junk.zip'), staging, 999)).rejects.toThrow(/not an Inkwell backup/)
    await makeZip(z('other.zip'), { 'readme.txt': 'hi' })
    await expect(stageBackup(z('other.zip'), staging, 999)).rejects.toThrow(/not an Inkwell backup/)
    await makeZip(z('nodb.zip'), { 'manifest.json': manifest() })
    await expect(stageBackup(z('nodb.zip'), staging, 999)).rejects.toThrow(/not an Inkwell backup/)
    await makeZip(z('future.zip'), { 'manifest.json': manifest({ format_version: 2 }), 'inkwell.db': 'x' })
    await expect(stageBackup(z('future.zip'), staging, 999)).rejects.toThrow(/newer version/)
    await makeZip(z('baddb.zip'), { 'manifest.json': manifest(), 'inkwell.db': 'definitely not sqlite, just some text that is long enough' })
    await expect(stageBackup(z('baddb.zip'), staging, 999)).rejects.toThrow(/not an Inkwell database/)
    const newer = path.join(dir, 'newer.db')
    const ndb = openDatabase(newer)
    ndb.prepare("INSERT INTO schema_migrations VALUES (999, 'future', 'x')").run()
    ndb.exec("PRAGMA journal_mode = DELETE")
    ndb.close()
    await makeZip(z('newschema.zip'), { 'manifest.json': manifest(), 'inkwell.db': fs.readFileSync(newer) })
    await expect(stageBackup(z('newschema.zip'), staging, 5)).rejects.toThrow(/newer version/)
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('restore-pending'))).toEqual([])
  })

  it('refuses a zip with a path-escaping (zip-slip) name and writes nothing', async () => {
    const db = openDatabase(path.join(dir, 'inkwell.db'))
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const snap = path.join(dir, 'snap.db')
    await db.backup(snap)
    db.close()
    const s = new Database(snap)
    s.pragma('journal_mode = DELETE')
    s.close()
    const evil = path.join(dir, 'evil.zip')
    // yazl refuses ".." names, so patch them in afterwards (same length)
    await makeZip(evil, { 'manifest.json': manifest(), 'inkwell.db': fs.readFileSync(snap), 'aa/evil.txt': 'pwned' })
    const buf = fs.readFileSync(evil)
    fs.writeFileSync(evil, Buffer.from(buf.toString('latin1').split('aa/evil.txt').join('../evil.txt'), 'latin1'))
    const staging = path.join(dir, 'restore', 'restore-pending.db')
    fs.mkdirSync(path.dirname(staging))
    // yauzl refuses the whole zip over a ".." name; either way nothing lands outside staging
    await expect(stageBackup(evil, staging, 999)).rejects.toThrow(/not an Inkwell backup/)
    expect(fs.existsSync(path.join(dir, 'evil.txt'))).toBe(false)
    expect(fs.readdirSync(path.dirname(staging))).toEqual([])
  })
})

describe('restoring older database-only backups', () => {
  it('restores a .db backup', async () => {
    const dbFile = path.join(dir, 'inkwell.db')
    const db = openDatabase(dbFile)
    addCustomer(db, 'Before backup')
    const b = await legacyBackup(db, path.join(dir, 'backups'), 'inkwell-2026-11-01_120000.db')
    addCustomer(db, 'After backup')
    expect(validateBackup(b, 999).schemaVersion).toBeGreaterThan(0)
    db.close()

    replaceDatabaseFile(b, dbFile)
    const restored = openDatabase(dbFile)
    expect(listCustomers(restored).map((c) => c.company_name)).toEqual(['Before backup'])
    restored.close()
  })

  it('rejects files that are not Inkwell databases or are too new', () => {
    const junk = path.join(dir, 'junk.db')
    fs.writeFileSync(junk, 'definitely not sqlite, just some text that is long enough to have a header')
    expect(() => validateBackup(junk, 99)).toThrow(/not an Inkwell database/)

    const other = path.join(dir, 'other.db')
    new Database(other).exec('CREATE TABLE foo (x)').close()
    expect(() => validateBackup(other, 99)).toThrow(/not an Inkwell database/)

    const newer = path.join(dir, 'newer.db')
    const db = openDatabase(newer)
    db.prepare("INSERT INTO schema_migrations VALUES (999, 'future', 'x')").run()
    db.close()
    expect(() => validateBackup(newer, 5)).toThrow(/newer version/)
  })

  it('restores the oldest .db backup even though the safety backup prunes it', async () => {
    const dbFile = path.join(dir, 'inkwell.db')
    const bdir = path.join(dir, 'backups')
    const db = openDatabase(dbFile)
    addCustomer(db, 'In the old backup')
    const oldest = await legacyBackup(db, bdir, 'inkwell-2026-11-01_120000.db')
    // 13 newer full backups, so the safety backup makes 14 and prunes the .db
    for (let d = 1; d <= 13; d++) fs.writeFileSync(path.join(bdir, `Inkwell backup 2026-12-${String(d).padStart(2, '0')} 0900.zip`), 'x')
    addCustomer(db, 'Added later')

    // the order restoreFrom uses: stage, safety backup (which prunes), then swap
    const staged = stageRestore(oldest, path.join(dir, 'restore-pending.db'), 999)
    await full(db, dir, { label: 'before restore', now: new Date(2026, 11, 14, 9, 0) })
    expect(fs.existsSync(oldest)).toBe(false) // pruned, but the staged copy survives
    db.close()
    replaceDatabaseFile(staged, dbFile)
    const restored = openDatabase(dbFile)
    expect(listCustomers(restored).map((c) => c.company_name)).toEqual(['In the old backup'])
    restored.close()
  })

  it('does not stage a file that fails validation', () => {
    const junk = path.join(dir, 'junk.db')
    fs.writeFileSync(junk, 'not a database at all, but long enough to have something like a header')
    const staging = path.join(dir, 'restore-pending.db')
    expect(() => stageRestore(junk, staging, 999)).toThrow(/not an Inkwell database/)
    expect(fs.existsSync(staging)).toBe(false)
  })

  it('is due once a day', () => {
    const now = Date.parse('2026-11-21T12:00:00Z')
    expect(backupIsDue(null, now)).toBe(true)
    expect(backupIsDue('2026-11-21T01:00:00Z', now)).toBe(false)
    expect(backupIsDue('2026-11-20T11:59:00Z', now)).toBe(true)
  })
})

describe('resolveInside', () => {
  it('refuses paths that escape the data folder', () => {
    expect(resolveInside('/data', 'attachments/a.png')).toBe(path.resolve('/data/attachments/a.png'))
    expect(() => resolveInside('/data', '../etc/passwd')).toThrow()
    expect(() => resolveInside('/data', 'attachments/../../x')).toThrow()
    expect(() => resolveInside('/data', '/etc/passwd')).toThrow()
  })
})

describe('resolveAttachmentUrl', () => {
  const root = path.resolve('/data')
  const pathOf = (url: string) => new URL(url).pathname
  it('serves files under attachments only', () => {
    expect(resolveAttachmentUrl(root, pathOf('inkwell-file://local/attachments/logo/a%20b.png'))).toBe(path.join(root, 'attachments', 'logo', 'a b.png'))
    expect(resolveAttachmentUrl(root, pathOf('inkwell-file://local/inkwell.db'))).toBeNull()
  })
  it('refuses an encoded .. that climbs out of attachments', () => {
    expect(pathOf('inkwell-file://local/attachments/..%2finkwell.db')).toBe('/attachments/..%2finkwell.db')
    expect(resolveAttachmentUrl(root, pathOf('inkwell-file://local/attachments/..%2finkwell.db'))).toBeNull()
    expect(resolveAttachmentUrl(root, pathOf('inkwell-file://local/attachments/..%2Fbackups%2Fx.db'))).toBeNull()
    expect(resolveAttachmentUrl(root, pathOf('inkwell-file://local/attachments/logo%2f..%2f..%2finkwell.db'))).toBeNull()
    expect(resolveAttachmentUrl(root, pathOf('inkwell-file://local/attachments/..%5cinkwell.db'))).toBeNull()
    expect(resolveAttachmentUrl(root, '/attachments/%E0%A4%A')).toBeNull() // malformed escape
  })
})
