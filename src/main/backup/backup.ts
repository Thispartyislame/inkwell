import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'
import yazl from 'yazl'
import type { BackupInfo } from '@shared/ipc'
import { UserError } from '../db/errors'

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

/**
 * Copy the database out of a full backup (.zip) to `dest`. Only the `inkwell.db` entry is
 * written, and only to `dest`, so names inside the zip never decide where anything goes
 * (yauzl also rejects absolute and `..` names). Checks the manifest's format and version.
 */
function extractDatabase(zipFile: string, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipFile, { lazyEntries: true, autoClose: true }, (openErr, zip) => {
      if (openErr || !zip) return reject(notABackup())
      let manifest: Partial<BackupManifest> | null = null
      let gotDb = false
      let settled = false
      const fail = (e: unknown) => {
        if (settled) return
        settled = true
        zip.close()
        reject(e instanceof UserError ? e : notABackup())
      }
      zip.on('error', fail)
      zip.on('entry', (entry: yauzl.Entry) => {
        const wanted = entry.fileName === 'manifest.json' ? 'manifest' : entry.fileName === 'inkwell.db' ? 'db' : null
        if (!wanted || (wanted === 'manifest' && entry.uncompressedSize > 1024 * 1024)) return zip.readEntry()
        zip.openReadStream(entry, (err, stream) => {
          if (err || !stream) return fail(err)
          if (wanted === 'db') {
            pipeline(stream, fs.createWriteStream(dest)).then(() => {
              gotDb = true
              zip.readEntry()
            }, fail)
            return
          }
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
      })
      zip.on('end', () => {
        if (settled) return
        settled = true
        const m = manifest as Partial<BackupManifest> | null
        if (!m || m.format !== BACKUP_FORMAT || !gotDb) return reject(notABackup())
        if (typeof m.format_version !== 'number' || m.format_version > BACKUP_FORMAT_VERSION)
          return reject(new UserError('Can’t restore this file: it was made by a newer version of Inkwell; update the app first'))
        resolve()
      })
      zip.readEntry()
    })
  })
}

/**
 * Validate a backup and copy its database to `stagingFile` (see stageRestore). A full
 * backup (.zip) gives its database only: attachment files on this computer are left as they
 * are until restoring them is built (decision 106).
 */
export async function stageBackup(file: string, stagingFile: string, maxSchemaVersion: number): Promise<string> {
  if (!/\.zip$/i.test(file)) return stageRestore(file, stagingFile, maxSchemaVersion)
  const part = stagingFile + '.part'
  try {
    await extractDatabase(file, part)
    validateBackup(part, maxSchemaVersion)
    fs.renameSync(part, stagingFile)
    return stagingFile
  } finally {
    fs.rmSync(part, { force: true })
  }
}

/** Replace the live DB file with a backup. The caller must have closed the live connection. */
export function replaceDatabaseFile(backupFile: string, dbFile: string): void {
  const tmp = dbFile + '.restoring'
  fs.copyFileSync(backupFile, tmp)
  for (const ext of ['-wal', '-shm']) fs.rmSync(dbFile + ext, { force: true })
  fs.renameSync(tmp, dbFile)
}
