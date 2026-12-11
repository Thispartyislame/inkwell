import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'
import yazl from 'yazl'
import type { BackupInfo } from '@shared/ipc'
import { UserError } from '../db/errors'
import { resolveInside } from '../files/files'

/** Full backups (.zip: database + attachments + logo) kept in the backups folder. */
export const KEEP_FULL_BACKUPS = 14
/** Database-only backups from before full backups (decision 100); no new ones are made. */
export const KEEP_LEGACY_BACKUPS = 30
export const BACKUP_FORMAT = 'inkwell-backup'
export const BACKUP_FORMAT_VERSION = 1

const LEGACY_NAME = /^inkwell-(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})(?:-[a-z0-9-]+?)?(?:-(\d+))?\.db$/
/** "Inkwell backup 2026-12-11 0930.zip", "... 0930 before restore.zip", "... 0930 (2).zip" */
const FULL_NAME = /^Inkwell backup (\d{4})-(\d{2})-(\d{2}) (\d{2})(\d{2})(?: ([a-z]+(?: [a-z]+)*))?(?: \((\d+)\))?\.zip$/
const TEMP_PREFIX = '.inkwell-tmp-'
/** Already-compressed formats are stored as-is; deflating them only costs time. */
const STORED_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.zip', '.gz', '.7z', '.mp4', '.mov', '.heic'])

export interface BackupManifest {
  format: typeof BACKUP_FORMAT
  format_version: number
  app_version: string
  schema_version: number
  created_at: string
  database: string
  database_bytes: number
  attachment_count: number
  attachment_bytes: number
}

const pad = (n: number) => String(n).padStart(2, '0')

function legacyStamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

/** File name for a full backup made at `d` (local time). `label` is lowercase words. */
export function fullBackupName(d: Date, label = '', n = 1): string {
  const words = label.toLowerCase().replace(/[^a-z]+/g, ' ').trim()
  return `Inkwell backup ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}${words ? ' ' + words : ''}${n > 1 ? ` (${n})` : ''}.zip`
}

/** Sort key (newest sorts last) and kind for a backup file name, or null for any other file. */
function parseName(file: string): { kind: BackupInfo['kind']; key: string } | null {
  let m = FULL_NAME.exec(file)
  if (m) return { kind: 'full', key: `${m[1]}${m[2]}${m[3]}${m[4]}${m[5]}00-${(m[7] ?? '1').padStart(4, '0')}` }
  m = LEGACY_NAME.exec(file)
  if (m) return { kind: 'database', key: `${m[1]}${m[2]}${m[3]}${m[4]}${m[5]}${m[6]}-${(m[7] ?? '1').padStart(4, '0')}` }
  return null
}

export const isBackupFileName = (file: string) => parseName(file) !== null

type Listed = BackupInfo & { key: string }

function listWithKeys(dir: string): Listed[] {
  if (!fs.existsSync(dir)) return []
  const out: Listed[] = []
  for (const file of fs.readdirSync(dir)) {
    const parsed = parseName(file)
    if (!parsed) continue
    const p = path.join(dir, file)
    const st = fs.lstatSync(p)
    if (!st.isFile()) continue
    out.push({ file, path: p, size_bytes: st.size, created_at: st.mtime.toISOString(), kind: parsed.kind, key: parsed.key })
  }
  return out.sort((a, b) => (a.key === b.key ? b.file.localeCompare(a.file) : b.key.localeCompare(a.key)))
}

/** Backups in `dir`, newest first: full (.zip) and older database-only (.db) ones. */
export function listBackups(dir: string): BackupInfo[] {
  return listWithKeys(dir).map(({ key: _k, ...b }) => b)
}

/**
 * Keep the newest `keepFull` full backups. Old database-only backups stay (up to
 * `keepLegacy`) until there are `keepFull` full backups newer than them. Only files named
 * like our backups are touched. Returns deleted file names.
 */
export function pruneBackups(dir: string, keepFull = KEEP_FULL_BACKUPS, keepLegacy = KEEP_LEGACY_BACKUPS): string[] {
  const all = listWithKeys(dir)
  const full = all.filter((b) => b.kind === 'full')
  const legacy = all.filter((b) => b.kind === 'database')
  const cutoff = full.length >= keepFull ? full[keepFull - 1].key : null
  const doomed = [...full.slice(keepFull), ...legacy.filter((b, i) => i >= keepLegacy || (cutoff !== null && b.key < cutoff))]
  for (const b of doomed) fs.rmSync(b.path, { force: true })
  // leftovers from a backup that was interrupted (app killed mid-way) more than a day ago
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!f.startsWith(TEMP_PREFIX)) continue
    const p = path.join(dir, f)
    try {
      if (Date.now() - fs.lstatSync(p).mtimeMs > 24 * 60 * 60 * 1000) fs.rmSync(p, { force: true })
    } catch {
      // gone already
    }
  }
  return doomed.map((b) => b.file)
}

/** Regular files under `root/sub`, as posix paths relative to `root`. Symlinks are skipped. */
function walkFiles(root: string, sub: string): { rel: string; abs: string; size: number }[] {
  const out: { rel: string; abs: string; size: number }[] = []
  const visit = (relDir: string) => {
    const absDir = path.join(root, relDir)
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = path.posix.join(relDir, e.name)
      if (e.isDirectory()) visit(rel)
      else if (e.isFile()) out.push({ rel, abs: path.join(root, rel), size: fs.statSync(path.join(root, rel)).size })
    }
  }
  visit(sub)
  return out
}

export interface FullBackupOptions {
  db: Database.Database
  /** data folder; its `attachments/` (which holds the logo) goes into the zip */
  userData: string
  dir: string
  appVersion: string
  /** lowercase words added to the file name, e.g. "before restore" */
  label?: string
  now?: Date
}

/** Backups in progress per folder: they run one at a time (see createFullBackup). */
const running = new Map<string, Promise<unknown>>()

/**
 * Full backup: one .zip holding manifest.json, a consistent online snapshot of the database
 * (SQLite backup API, safe while the app is using it) and the attachments folder. Files are
 * streamed into the zip, written under a temporary name and renamed when complete.
 *
 * Backups into the same folder run one after another: the startup backup and "Back up now"
 * in the same minute would otherwise pick the same file name and one would replace the other.
 */
export function createFullBackup(opts: FullBackupOptions): Promise<BackupInfo> {
  const key = path.resolve(opts.dir)
  const next = (running.get(key) ?? Promise.resolve()).catch(() => {}).then(() => writeFullBackup(opts))
  running.set(key, next)
  next.then(
    () => running.get(key) === next && running.delete(key),
    () => running.get(key) === next && running.delete(key)
  )
  return next
}

async function writeFullBackup(opts: FullBackupOptions): Promise<BackupInfo> {
  const { db, userData, dir, appVersion, label = '' } = opts
  const now = opts.now ?? new Date()
  fs.mkdirSync(dir, { recursive: true })
  let file = fullBackupName(now, label)
  for (let n = 2; fs.existsSync(path.join(dir, file)); n++) file = fullBackupName(now, label, n)
  const id = randomUUID().slice(0, 8)
  const snapshot = path.join(dir, `${TEMP_PREFIX}${id}.db`)
  const partial = path.join(dir, `${TEMP_PREFIX}${id}.zip`)
  try {
    await db.backup(snapshot)
    // The snapshot inherits WAL mode; make it one self-contained file before zipping.
    const snap = new Database(snapshot, { fileMustExist: true })
    let schemaVersion: number
    try {
      snap.pragma('journal_mode = DELETE')
      schemaVersion = (snap.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v
    } finally {
      snap.close()
    }
    const files = walkFiles(userData, 'attachments')
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      format_version: BACKUP_FORMAT_VERSION,
      app_version: appVersion,
      schema_version: schemaVersion,
      created_at: now.toISOString(),
      database: 'inkwell.db',
      database_bytes: fs.statSync(snapshot).size,
      attachment_count: files.length,
      attachment_bytes: files.reduce((s, f) => s + f.size, 0)
    }

    const zip = new yazl.ZipFile()
    const failed = new Promise<never>((_, reject) => zip.on('error', reject))
    const mtime = now
    zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2) + '\n'), 'manifest.json', { mtime })
    zip.addFile(snapshot, 'inkwell.db', { mtime })
    for (const f of files) zip.addFile(f.abs, f.rel, { compress: !STORED_EXT.has(path.extname(f.rel).toLowerCase()) })
    zip.end()
    const writing = pipeline(zip.outputStream, fs.createWriteStream(partial))
    try {
      await Promise.race([writing, failed])
    } catch (err) {
      // e.g. an attachment deleted mid-backup: stop writing and close the file before it is
      // removed below (Windows can't delete a file that is still open)
      ;(zip.outputStream as unknown as NodeJS.ReadableStream & { destroy(e?: Error): void }).destroy(err as Error)
      await writing.catch(() => {})
      throw err
    }
    fs.renameSync(partial, path.join(dir, file))
  } finally {
    for (const f of [snapshot, snapshot + '-wal', snapshot + '-shm', partial]) {
      try {
        fs.rmSync(f, { force: true })
      } catch {
        // left for pruneBackups to remove once it is a day old; don't hide the real error
      }
    }
  }
  pruneBackups(dir)
  return listBackups(dir).find((b) => b.file === file)!
}

export function backupIsDue(lastBackupAt: string | null, nowMs = Date.now()): boolean {
  if (!lastBackupAt) return true
  return nowMs - Date.parse(lastBackupAt) >= 24 * 60 * 60 * 1000
}

/**
 * Check a file is an Inkwell database this version can open. Throws a user-readable error.
 */
export function validateBackup(file: string, maxSchemaVersion: number): { schemaVersion: number } {
  let db: Database.Database | null = null
  try {
    db = new Database(file, { readonly: true, fileMustExist: true })
    const ok = db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('schema_migrations', 'settings', 'customers')`).get() as { n: number }
    if (ok.n !== 3) throw new Error('not an Inkwell database')
    const integrity = db.pragma('quick_check', { simple: true })
    if (integrity !== 'ok') throw new Error(`the file is damaged (${integrity})`)
    const v = (db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v
    if (v > maxSchemaVersion) throw new Error('it was made by a newer version of Inkwell; update the app first')
    return { schemaVersion: v }
  } catch (e) {
    const msg = (e as Error).message
    throw new UserError(`Can’t restore this file: ${/file is not a database|SQLITE_NOTADB/i.test(msg) ? 'not an Inkwell database' : msg}`)
  } finally {
    db?.close()
  }
}

/**
 * Validate a backup and copy it to `stagingFile`. Restore swaps in the staged copy, so the
 * safety backup taken just before (which prunes the oldest backups) can't delete the file
 * being restored. Returns the staged path.
 */
export function stageRestore(file: string, stagingFile: string, maxSchemaVersion: number): string {
  validateBackup(file, maxSchemaVersion)
  fs.copyFileSync(file, stagingFile)
  return stagingFile
}

const notABackup = () => new UserError('Can’t restore this file: not an Inkwell backup')
const unsafeZip = (why: string) => new UserError(`Can’t restore this file: ${why}. Inkwell backups never contain that, so it was not restored.`)

/** What restore swaps in: a validated database and, from a full backup, an attachments folder. */
export interface StagedRestore {
  /** staging folder (inside the data folder); removed after the swap or on failure */
  dir: string
  /** staged database file */
  db: string
  /** staged attachments folder, or null for a database-only (.db) backup */
  attachments: string | null
  attachment_count: number
}

const S_IFMT = 0o170000
const S_IFREG = 0o100000
const S_IFDIR = 0o040000

/**
 * Where a zip entry may be written, or null to skip it. Throws for names that could escape the
 * staging folder or mean something else on another OS (absolute, drive letters, `..`, `.`,
 * backslashes, colons, control characters), whatever yauzl already rejected.
 */
function entryTarget(name: string): 'manifest' | 'db' | 'attachment' | 'dir' | null {
  // eslint-disable-next-line no-control-regex
  if (/[\\:\x00-\x1f]/.test(name) || name.startsWith('/')) throw unsafeZip('it has a file name that points outside its folder')
  const parts = name.replace(/\/$/, '').split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) throw unsafeZip('it has a file name that points outside its folder')
  if (name === 'manifest.json') return 'manifest'
  if (name === 'inkwell.db') return 'db'
  if (parts[0] !== 'attachments') return null
  if (parts.length === 1 && !name.endsWith('/')) throw notABackup()
  return name.endsWith('/') ? 'dir' : 'attachment'
}

/**
 * Extract a full backup (.zip) into `stagingDir`: `inkwell.db` and `attachments/**` only.
 * Every destination is resolved inside the staging folder (which this function creates, so
 * no link can already be there), files are created with `wx` (never overwriting or following
 * anything), and link entries are refused. Checks the manifest's format, version and
 * attachment count.
 */
function extractFullBackup(zipFile: string, stagingDir: string): Promise<{ attachmentCount: number }> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipFile, { lazyEntries: true, autoClose: true, decodeStrings: true, validateEntrySizes: true }, (openErr, zip) => {
      if (openErr || !zip) return reject(notABackup())
      let manifest: Partial<BackupManifest> | null = null
      let gotDb = false
      let count = 0
      let settled = false
      const fail = (e: unknown) => {
        if (settled) return
        settled = true
        zip.close()
        reject(e instanceof UserError ? e : notABackup())
      }
      const write = (entry: yauzl.Entry, dest: string, then: () => void) =>
        zip.openReadStream(entry, (err, stream) => {
          if (err || !stream) return fail(err)
          fs.mkdirSync(path.dirname(dest), { recursive: true })
          pipeline(stream, fs.createWriteStream(dest, { flags: 'wx' })).then(then, fail)
        })
      zip.on('error', fail)
      zip.on('entry', (entry: yauzl.Entry) => {
        if (settled) return
        try {
          const target = entryTarget(entry.fileName)
          const type = (entry.externalFileAttributes >>> 16) & S_IFMT
          if (type !== 0 && type !== S_IFREG && type !== S_IFDIR) throw unsafeZip('it contains a link or special file')
          if (target === null) return zip.readEntry()
          if (target === 'dir') {
            fs.mkdirSync(resolveInside(stagingDir, entry.fileName), { recursive: true })
            return zip.readEntry()
          }
          if (target === 'manifest') {
            if (entry.uncompressedSize > 1024 * 1024) throw notABackup()
            return zip.openReadStream(entry, (err, stream) => {
              if (err || !stream) return fail(err)
              const chunks: Buffer[] = []
              stream.on('data', (c: Buffer) => chunks.push(c))
              stream.on('error', fail)
              stream.on('end', () => {
                try {
                  manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'))
                } catch {
                  manifest = null
                }
                zip.readEntry()
              })
            })
          }
          if (target === 'db') {
            if (gotDb) throw notABackup()
            return write(entry, path.join(stagingDir, 'inkwell.db'), () => {
              gotDb = true
              zip.readEntry()
            })
          }
          const dest = resolveInside(path.join(stagingDir, 'attachments'), entry.fileName.slice('attachments/'.length))
          return write(entry, dest, () => {
            count++
            zip.readEntry()
          })
        } catch (e) {
          fail(e)
        }
      })
      zip.on('end', () => {
        if (settled) return
        settled = true
        const m = manifest as Partial<BackupManifest> | null
        if (!m || m.format !== BACKUP_FORMAT || !gotDb) return reject(notABackup())
        if (typeof m.format_version !== 'number' || m.format_version > BACKUP_FORMAT_VERSION)
          return reject(new UserError('Can’t restore this file: it was made by a newer version of Inkwell; update the app first'))
        if (typeof m.attachment_count === 'number' && m.attachment_count !== count)
          return reject(new UserError(`Can’t restore this file: it should hold ${m.attachment_count} attachment files but has ${count}; the backup is incomplete`))
        resolve({ attachmentCount: count })
      })
      zip.readEntry()
    })
  })
}

/**
 * Validate a backup and stage what restore will swap in, in `stagingDir` (emptied first).
 * A full backup (.zip) gives its database and its attachments folder (an empty one if it had
 * none, so files on this computer that the backup doesn't know about go too); an older .db
 * backup gives a database only and attachments stay as they are. Staging is a copy, so the
 * safety backup taken next (which prunes old backups) can't delete the file being restored.
 * Nothing outside `stagingDir` is touched; on failure it is removed.
 */
export async function stageBackup(file: string, stagingDir: string, maxSchemaVersion: number): Promise<StagedRestore> {
  fs.rmSync(stagingDir, { recursive: true, force: true })
  fs.mkdirSync(stagingDir, { recursive: true })
  const db = path.join(stagingDir, 'inkwell.db')
  try {
    if (!/\.zip$/i.test(file)) {
      stageRestore(file, db, maxSchemaVersion)
      return { dir: stagingDir, db, attachments: null, attachment_count: 0 }
    }
    const { attachmentCount } = await extractFullBackup(file, stagingDir)
    validateBackup(db, maxSchemaVersion)
    const attachments = path.join(stagingDir, 'attachments')
    fs.mkdirSync(attachments, { recursive: true })
    return { dir: stagingDir, db, attachments, attachment_count: attachmentCount }
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true })
    throw err
  }
}

export interface SwapOptions {
  staged: StagedRestore
  dbFile: string
  /** the live attachments folder (userData/attachments) */
  attachmentsDir: string
  /** close the live database connection */
  closeDb(): void
  /** reopen it after a failed swap, so the app stays usable on the current data */
  reopenDb(): void
}

/** Prefix of the current attachments folder while it is moved aside during a restore. */
export const ATTACHMENTS_ASIDE = 'attachments-before-restore-'
/**
 * Written next to the attachments folder before a swap starts and removed once it finished
 * (decision 115). While it exists, the folder set aside holds the user's current files and must
 * never be deleted: the next start finishes or undoes the swap from it.
 */
export const RESTORE_JOURNAL = 'restore-journal.json'

interface RestoreJournal {
  v: 1
  dbFile: string
  attachmentsDir: string
  aside: string
  /** staged database: if the live database equals it, the swap got that far */
  stagedDb: string
  stagedAttachments: string | null
  stagingDir: string
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/**
 * fs.renameSync, retried for a few seconds when Windows briefly refuses it (an antivirus or
 * the search indexer holding a file open: EPERM / EBUSY / EACCES).
 */
export function renameWithRetry(from: string, to: string, tries = process.platform === 'win32' ? 20 : 4): void {
  for (let i = 1; ; i++) {
    try {
      return fs.renameSync(from, to)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (i >= tries || !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '')) throw err
      sleepSync(Math.min(50 * i, 250))
    }
  }
}

/** Write a small file so a crash leaves either the old contents or the new, never half. */
function writeFileAtomic(file: string, data: string): void {
  const tmp = `${file}.tmp`
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
}

/** Same bytes? Read in chunks, so a large database doesn't have to fit in memory. */
function sameFile(a: string, b: string): boolean {
  let fa: number | null = null
  let fb: number | null = null
  try {
    if (fs.statSync(a).size !== fs.statSync(b).size) return false
    fa = fs.openSync(a, 'r')
    fb = fs.openSync(b, 'r')
    const ba = Buffer.alloc(1 << 20)
    const bb = Buffer.alloc(1 << 20)
    for (;;) {
      const na = fs.readSync(fa, ba, 0, ba.length, null)
      const nb = fs.readSync(fb, bb, 0, bb.length, null)
      if (na !== nb || !ba.subarray(0, na).equals(bb.subarray(0, nb))) return false
      if (na === 0) return true
    }
  } catch {
    return false
  } finally {
    if (fa !== null) fs.closeSync(fa)
    if (fb !== null) fs.closeSync(fb)
  }
}

/**
 * Swap a staged restore in. A journal is written first; then the database is closed, the
 * current attachments folder renamed aside and the staged one moved in, and the database file
 * replaced. If anything fails, each step is undone and the database reopened, so the current
 * data stays as it was; if undoing fails too, the journal stays and the next start finishes
 * undoing it (cleanupRestoreLeftovers). The old attachments are removed only after the
 * journal is gone, i.e. after everything succeeded.
 */
export function swapInRestore(o: SwapOptions): void {
  const { staged, dbFile, attachmentsDir } = o
  if (!fs.existsSync(staged.db)) throw new Error('The backup file to restore is missing.')
  const journalFile = path.join(path.dirname(attachmentsDir), RESTORE_JOURNAL)
  const aside = path.join(path.dirname(attachmentsDir), `${ATTACHMENTS_ASIDE}${randomUUID().slice(0, 8)}`)
  const journal: RestoreJournal = { v: 1, dbFile, attachmentsDir, aside, stagedDb: staged.db, stagedAttachments: staged.attachments, stagingDir: staged.dir }
  writeFileAtomic(journalFile, JSON.stringify(journal))
  let movedAside = false
  let movedIn = false
  try {
    o.closeDb()
    if (staged.attachments) {
      if (fs.existsSync(attachmentsDir)) {
        renameWithRetry(attachmentsDir, aside)
        movedAside = true
      }
      renameWithRetry(staged.attachments, attachmentsDir)
      movedIn = true
    }
    replaceDatabaseFile(staged.db, dbFile)
  } catch (err) {
    let undone = true
    try {
      if (movedIn) renameWithRetry(attachmentsDir, staged.attachments!)
      if (movedAside) renameWithRetry(aside, attachmentsDir)
    } catch (undoErr) {
      undone = false
      console.error('[restore] could not undo the attachments swap; it is finished at the next start', undoErr)
    }
    if (undone) {
      try {
        fs.rmSync(journalFile, { force: true })
      } catch {
        // harmless: the next start sees the database wasn't replaced and undoes nothing more
      }
    }
    o.reopenDb()
    throw err
  }
  // Done. The journal goes first: without it the folder set aside is only the old files.
  try {
    fs.rmSync(journalFile, { force: true })
  } catch {
    return // the next start sees the database was replaced and finishes the clean-up
  }
  for (const p of [aside, staged.dir]) {
    try {
      fs.rmSync(p, { recursive: true, force: true })
    } catch {
      // removed at the next start (cleanupRestoreLeftovers)
    }
  }
}

/**
 * Finish or undo a swap the app didn't get through (crash, power cut, or an undo that failed),
 * from the journal: if the live database is the staged one, the restore went through and only
 * clean-up is left; otherwise the user's attachments go back from the folder set aside. Returns
 * false when that couldn't be done yet (the journal stays, nothing is deleted).
 */
function recoverFromJournal(journalFile: string): boolean {
  let j: RestoreJournal
  try {
    j = JSON.parse(fs.readFileSync(journalFile, 'utf8')) as RestoreJournal
    if (j.v !== 1 || typeof j.aside !== 'string' || typeof j.attachmentsDir !== 'string' || typeof j.dbFile !== 'string') throw new Error('bad journal')
  } catch {
    // written atomically before anything moved, so an unreadable one means nothing moved
    fs.rmSync(journalFile, { force: true })
    return true
  }
  try {
    fs.rmSync(j.dbFile + '.restoring', { force: true })
    const dbReplaced = fs.existsSync(j.stagedDb) && sameFile(j.stagedDb, j.dbFile)
    if (dbReplaced) {
      // forward: make sure the restored files are in place
      if (j.stagedAttachments && !fs.existsSync(j.attachmentsDir) && fs.existsSync(j.stagedAttachments)) renameWithRetry(j.stagedAttachments, j.attachmentsDir)
    } else if (fs.existsSync(j.aside)) {
      // back: the folder set aside holds the user's files; what is in its place came from the backup
      if (fs.existsSync(j.attachmentsDir)) fs.rmSync(j.attachmentsDir, { recursive: true, force: true })
      renameWithRetry(j.aside, j.attachmentsDir)
    }
    fs.rmSync(journalFile, { force: true })
    return true
  } catch (err) {
    console.error('[restore] could not finish an interrupted restore; trying again at the next start', err)
    return false
  }
}

/**
 * At start-up, before the database is opened: finish or undo an interrupted restore (see
 * recoverFromJournal), then remove its leftovers. A folder set aside is deleted only when no
 * journal claims it.
 */
export function cleanupRestoreLeftovers(userData: string): void {
  if (!fs.existsSync(userData)) return
  const journal = path.join(userData, RESTORE_JOURNAL)
  if (fs.existsSync(journal) && !recoverFromJournal(journal)) return
  for (const f of fs.readdirSync(userData)) {
    if (f === RESTORE_STAGING || f.startsWith(ATTACHMENTS_ASIDE) || f === `${RESTORE_JOURNAL}.tmp`) {
      try {
        fs.rmSync(path.join(userData, f), { recursive: true, force: true })
      } catch {
        // try again next time
      }
    }
  }
}

/** Staging folder for a restore, inside the data folder (same drive, so renames are cheap). */
export const RESTORE_STAGING = 'restore-pending'

// ---------- second copy (decision 109) ----------

/**
 * A second-copy folder must not be the data folder or inside it: pruning there must never
 * reach the backups folder, and restore renames the attachments folder. Returns it resolved.
 */
export function checkCopyFolder(dir: string, userData: string): string {
  const d = path.resolve(dir)
  // compare real paths too, so a link / junction / alias to the data folder is caught
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(p)
    } catch {
      return p
    }
  }
  const same = process.platform === 'linux' ? (a: string, b: string) => a === b : (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const inside = (a: string, b: string) => same(a, b) || same(a.slice(0, b.length + 1), b.endsWith(path.sep) ? b : b + path.sep)
  const ds = [d, real(d)]
  const us = [path.resolve(userData), real(path.resolve(userData))]
  if (ds.some((a) => us.some((b) => inside(a, b))))
    throw new UserError('Choose a folder outside Inkwell’s data folder, for example on a USB drive or in your OneDrive, Dropbox or Google Drive folder.')
  return d
}

export type SecondCopyResult = { ok: true; file: string; pruned: string[] } | { ok: false; error: string }

/** A short, readable reason for a failed copy. */
function copyReason(err: unknown): string {
  const e = err as NodeJS.ErrnoException
  switch (e?.code) {
    case 'ENOENT':
      return 'the folder isn’t there (is the drive plugged in?)'
    case 'EACCES':
    case 'EPERM':
      return 'Inkwell isn’t allowed to write to that folder'
    case 'ENOSPC':
      return 'the drive is full'
    case 'EROFS':
      return 'the drive is read-only'
    case 'EIO':
      return 'the drive could not be written (was it unplugged?)'
    default:
      return (e?.message || String(err)).split('\n')[0].slice(0, 160)
  }
}

export interface SecondCopyOptions {
  /** copy implementation; tests inject failures */
  copy?: (src: string, dest: string) => Promise<void>
}

/**
 * Copy a finished backup zip into `dir` (a USB drive or synced cloud folder), under a temp
 * name then renamed, and keep the newest `keep` of our full backups there. Never creates the
 * folder (an unplugged drive must not turn into a folder on the system disk) and never
 * throws: failures come back as a short reason, with the temp file removed.
 */
export async function copyBackupToFolder(src: string, dir: string, keep: number, opts: SecondCopyOptions = {}): Promise<SecondCopyResult> {
  const copy = opts.copy ?? ((a: string, b: string) => fs.promises.copyFile(a, b, fs.constants.COPYFILE_EXCL))
  let st: fs.Stats
  try {
    st = fs.statSync(dir)
  } catch (err) {
    return { ok: false, error: copyReason(err) }
  }
  if (!st.isDirectory()) return { ok: false, error: 'that path is not a folder' }
  const file = path.basename(src)
  const temp = path.join(dir, `${TEMP_PREFIX}${randomUUID().slice(0, 8)}.zip`)
  try {
    await copy(src, temp)
    const want = fs.statSync(src).size
    const got = fs.statSync(temp).size
    if (got !== want) throw new Error(`the copy is incomplete (${got} of ${want} bytes)`)
    // a sync client (OneDrive, Dropbox) may briefly hold a same-named older copy open
    renameWithRetry(temp, path.join(dir, file))
  } catch (err) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // left for pruning once a day old
    }
    return { ok: false, error: copyReason(err) }
  }
  let pruned: string[] = []
  try {
    pruned = pruneCopies(dir, keep)
  } catch (err) {
    console.error('[backup] pruning the second copy folder failed', err)
  }
  return { ok: true, file, pruned }
}

/**
 * Keep the newest `keep` full backups in a second-copy folder. Only files named exactly like
 * our full backups (and our own temp files once a day old) are touched; anything else the
 * user keeps there, including older .db backups, is left alone.
 */
export function pruneCopies(dir: string, keep: number): string[] {
  const doomed = listWithKeys(dir)
    .filter((b) => b.kind === 'full')
    .slice(Math.max(1, keep))
  for (const b of doomed) fs.rmSync(b.path, { force: true })
  for (const f of fs.readdirSync(dir)) {
    if (!f.startsWith(TEMP_PREFIX)) continue
    const p = path.join(dir, f)
    try {
      if (Date.now() - fs.lstatSync(p).mtimeMs > 24 * 60 * 60 * 1000) fs.rmSync(p, { force: true })
    } catch {
      // gone already
    }
  }
  return doomed.map((b) => b.file)
}

/** Replace the live DB file with a backup. The caller must have closed the live connection. */
export function replaceDatabaseFile(backupFile: string, dbFile: string): void {
  const tmp = dbFile + '.restoring'
  try {
    fs.copyFileSync(backupFile, tmp)
    for (const ext of ['-wal', '-shm']) fs.rmSync(dbFile + ext, { force: true })
    renameWithRetry(tmp, dbFile)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // removed at the next start (cleanupRestoreLeftovers)
    }
    throw err
  }
}
