import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyWarning, DEFAULT_COPY_KEEP } from '../../src/shared/backup-copy'
import { checkCopyFolder, copyBackupToFolder, pruneCopies } from '../../src/main/backup/backup'
import { runBackup } from '../../src/main/backup/run'
import { openDatabase } from '../../src/main/db/connection'
import { MIGRATIONS, migrate } from '../../src/main/db/migrate'
import { dismissBackupCopyHint, editableSettings, getSettings, recordBackupCopy, saveSettings, setBackupCopyDir, setBackupCopyKeep } from '../../src/main/db/repos/settings'

let dir: string
let db: Database.Database
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-copy-'))
  fs.mkdirSync(path.join(dir, 'data'))
  db = openDatabase(path.join(dir, 'data', 'inkwell.db'))
})
afterEach(() => {
  db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const usb = () => path.join(dir, 'usb')
const zipIn = (folder: string, name: string, bytes = 'zip bytes') => {
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, name), bytes)
  return path.join(folder, name)
}
const backup = (extra: Partial<Parameters<typeof runBackup>[0]> = {}) =>
  runBackup({ db, userData: path.join(dir, 'data'), dir: path.join(dir, 'data', 'backups'), appVersion: '9.9.9', ...extra })

describe('copying a backup to the second folder', () => {
  it('copies the zip under a temp name, renames it, and leaves no temp file', async () => {
    fs.mkdirSync(usb())
    const src = zipIn(path.join(dir, 'b'), 'Inkwell backup 2026-12-11 0930.zip', 'x'.repeat(5000))
    const seen: string[] = []
    const r = await copyBackupToFolder(src, usb(), 10, {
      copy: async (a, b) => {
        seen.push(path.basename(b))
        await fs.promises.copyFile(a, b)
      }
    })
    expect(r).toEqual({ ok: true, file: 'Inkwell backup 2026-12-11 0930.zip', pruned: [] })
    expect(seen[0]).toMatch(/^\.inkwell-tmp-/)
    expect(fs.readdirSync(usb())).toEqual(['Inkwell backup 2026-12-11 0930.zip'])
    expect(fs.readFileSync(path.join(usb(), 'Inkwell backup 2026-12-11 0930.zip'), 'utf8')).toBe('x'.repeat(5000))
  })

  it('keeps the newest N there and touches only files named like our full backups', async () => {
    const mine = Array.from({ length: 12 }, (_, i) => `Inkwell backup 2026-12-${String(i + 1).padStart(2, '0')} 0900.zip`)
    for (const f of mine) zipIn(usb(), f)
    const others = ['notes.txt', 'Inkwell backup final.zip', 'inkwell-2026-11-01_120000.db', 'Inkwell backup 2026-12-01 0900.zip.bak', 'Family photos.zip']
    for (const f of others) zipIn(usb(), f)
    fs.mkdirSync(path.join(usb(), 'Inkwell backup 2026-01-01 0900.zip')) // a folder with our name
    const src = zipIn(path.join(dir, 'b'), 'Inkwell backup 2026-12-13 0900 before restore.zip')
    const r = await copyBackupToFolder(src, usb(), 10)
    expect(r.ok && r.pruned.sort()).toEqual(mine.slice(0, 3).sort())
    const left = fs.readdirSync(usb()).sort()
    expect(left).toEqual([...mine.slice(3), 'Inkwell backup 2026-12-13 0900 before restore.zip', ...others, 'Inkwell backup 2026-01-01 0900.zip'].sort())
  })

  it('prunes our day-old temp files but not fresh ones', () => {
    zipIn(usb(), '.inkwell-tmp-old.zip')
    zipIn(usb(), '.inkwell-tmp-new.zip')
    const old = (Date.now() - 2 * 86_400_000) / 1000
    fs.utimesSync(path.join(usb(), '.inkwell-tmp-old.zip'), old, old)
    pruneCopies(usb(), 10)
    expect(fs.readdirSync(usb())).toEqual(['.inkwell-tmp-new.zip'])
  })

  it('reports a missing folder (USB unplugged) without creating it', async () => {
    const src = zipIn(path.join(dir, 'b'), 'Inkwell backup 2026-12-11 0930.zip')
    const r = await copyBackupToFolder(src, usb(), 10)
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/isn’t there.*plugged in/) })
    expect(fs.existsSync(usb())).toBe(false)
  })

  it('reports a path that is a file, not a folder', async () => {
    fs.writeFileSync(usb(), 'a file')
    const src = zipIn(path.join(dir, 'b'), 'Inkwell backup 2026-12-11 0930.zip')
    expect(await copyBackupToFolder(src, usb(), 10)).toEqual({ ok: false, error: 'that path is not a folder' })
  })

  it('cleans up the temp file when the copy fails midway', async () => {
    fs.mkdirSync(usb())
    zipIn(usb(), 'Inkwell backup 2026-12-01 0900.zip', 'an older copy')
    const src = zipIn(path.join(dir, 'b'), 'Inkwell backup 2026-12-11 0930.zip', 'y'.repeat(10_000))
    const r = await copyBackupToFolder(src, usb(), 10, {
      copy: async (_a, b) => {
        fs.writeFileSync(b, 'y'.repeat(4000)) // part of it, then the drive goes away
        throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' })
      }
    })
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/unplugged/) })
    expect(fs.readdirSync(usb())).toEqual(['Inkwell backup 2026-12-01 0900.zip'])
  })

  it('treats a short copy as a failure', async () => {
    fs.mkdirSync(usb())
    const src = zipIn(path.join(dir, 'b'), 'Inkwell backup 2026-12-11 0930.zip', 'z'.repeat(1000))
    const r = await copyBackupToFolder(src, usb(), 10, { copy: async (_a, b) => fs.writeFileSync(b, 'z'.repeat(10)) })
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/incomplete/) })
    expect(fs.readdirSync(usb())).toEqual([])
  })
})

describe('every backup makes the second copy and records it', () => {
  it('without a folder set, just backs up', async () => {
    const b = await backup()
    expect(b.second_copy).toBeUndefined()
    expect(getSettings(db).last_backup_at).not.toBeNull()
  })

  it('copies the new backup and records the time', async () => {
    fs.mkdirSync(usb())
    setBackupCopyDir(db, usb())
    const b = await backup({ label: 'before restore' })
    expect(b.second_copy).toEqual({ ok: true })
    expect(fs.readdirSync(usb())).toEqual([b.file])
    const s = getSettings(db)
    expect(s.backup_copy_last_ok_at).not.toBeNull()
    expect(s.backup_copy_last_error_at).toBeNull()
    expect(copyWarning(s)).toBeNull()
  })

  it('a missing folder fails the copy, not the backup, and is recorded', async () => {
    setBackupCopyDir(db, usb())
    const b = await backup()
    expect(fs.existsSync(b.path)).toBe(true)
    expect(b.second_copy).toEqual({ ok: false, error: expect.stringMatching(/plugged in/) })
    const s = getSettings(db)
    expect(s.backup_copy_last_error).toMatch(/plugged in/)
    expect(s.backup_copy_last_error_at).not.toBeNull()
    expect(copyWarning(s)?.kind).toBe('failed')
    expect(s.last_backup_at).not.toBeNull()
  })

  it('a copy failing midway leaves the backup, cleans the temp file, records the reason', async () => {
    fs.mkdirSync(usb())
    setBackupCopyDir(db, usb())
    const b = await backup({
      copy: async (_a, dest) => {
        fs.writeFileSync(dest, 'partial')
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
      }
    })
    expect(fs.existsSync(b.path)).toBe(true)
    expect(fs.readdirSync(usb())).toEqual([])
    expect(getSettings(db).backup_copy_last_error).toBe('the drive is full')
  })
})

describe('second-copy settings', () => {
  it('migration 011 adds the columns with defaults (keep 10, no folder, hint not dismissed)', () => {
    const s = getSettings(db)
    expect([s.backup_copy_dir, s.backup_copy_keep, s.backup_copy_last_ok_at, s.backup_copy_last_error_at, s.backup_copy_hint_dismissed]).toEqual([null, DEFAULT_COPY_KEEP, null, null, false])
    // and applies to a v10 database
    const v10 = new Database(':memory:')
    migrate(v10, MIGRATIONS.filter((m) => m.version <= 10))
    expect(migrate(v10)).toContain(11)
    expect(v10.prepare('SELECT backup_copy_keep, backup_copy_dir FROM settings').get()).toEqual({ backup_copy_keep: 10, backup_copy_dir: null })
    v10.close()
  })

  it('the general settings save never changes the folder or its status', () => {
    setBackupCopyDir(db, '/media/usb/Backups')
    recordBackupCopy(db, '2026-12-10T10:00:00.000Z', null)
    const input = { ...editableSettings(getSettings(db)), shop_name: 'Renamed', backup_copy_dir: '/somewhere/else', backup_copy_keep: 99, backup_copy_last_ok_at: null } as never
    saveSettings(db, input)
    const s = getSettings(db)
    expect(s.shop_name).toBe('Renamed')
    expect([s.backup_copy_dir, s.backup_copy_keep, s.backup_copy_last_ok_at]).toEqual(['/media/usb/Backups', 10, '2026-12-10T10:00:00.000Z'])
  })

  it('a new folder starts with a clean status; stop copying clears it', () => {
    setBackupCopyDir(db, '/a')
    recordBackupCopy(db, '2026-12-10T10:00:00.000Z', 'the drive is full')
    expect(getSettings(db).backup_copy_last_error).toBe('the drive is full')
    setBackupCopyDir(db, '/b')
    expect(getSettings(db).backup_copy_last_error).toBeNull()
    setBackupCopyDir(db, null)
    expect(getSettings(db).backup_copy_dir).toBeNull()
  })

  it('keep is 1 to 100', () => {
    expect(setBackupCopyKeep(db, 3).backup_copy_keep).toBe(3)
    expect(() => setBackupCopyKeep(db, 0)).toThrow(/between 1 and 100/)
    expect(() => setBackupCopyKeep(db, 101)).toThrow(/between 1 and 100/)
    expect(() => setBackupCopyKeep(db, 2.5)).toThrow(/between 1 and 100/)
  })

  it('the dashboard hint is dismissed once, for good', () => {
    expect(dismissBackupCopyHint(db).backup_copy_hint_dismissed).toBe(true)
    expect(getSettings(db).backup_copy_hint_dismissed).toBe(true)
  })
})

describe('second-copy warning', () => {
  const now = Date.parse('2026-12-11T12:00:00Z')
  const base = { backup_copy_dir: '/usb', backup_copy_last_ok_at: null, backup_copy_last_error_at: null, backup_copy_last_error: null }
  it('no folder: no warning', () => {
    expect(copyWarning({ ...base, backup_copy_dir: null, backup_copy_last_error_at: '2026-12-11T00:00:00Z' }, now)).toBeNull()
  })
  it('never copied', () => {
    expect(copyWarning(base, now)?.kind).toBe('never')
  })
  it('recent success: no warning', () => {
    expect(copyWarning({ ...base, backup_copy_last_ok_at: '2026-12-05T13:00:00Z' }, now)).toBeNull()
  })
  it('stale after 7 days', () => {
    const w = copyWarning({ ...base, backup_copy_last_ok_at: '2026-12-03T11:00:00Z' }, now)
    expect(w).toMatchObject({ kind: 'stale', message: expect.stringMatching(/8 days/) })
  })
  it('last attempt failed, even right after an older success', () => {
    const w = copyWarning({ ...base, backup_copy_last_ok_at: '2026-12-11T09:00:00Z', backup_copy_last_error_at: '2026-12-11T10:00:00Z', backup_copy_last_error: 'the drive is full' }, now)
    expect(w).toMatchObject({ kind: 'failed', reason: 'the drive is full' })
  })
  it('a later success clears an earlier failure', () => {
    expect(copyWarning({ ...base, backup_copy_last_ok_at: '2026-12-11T11:00:00Z', backup_copy_last_error_at: '2026-12-11T10:00:00Z', backup_copy_last_error: 'x' }, now)).toBeNull()
  })
})

describe('second-copy changes keep the settings form', () => {
  it('do not touch updated_at (the settings form is keyed by it)', () => {
    const before = getSettings(db).updated_at
    setBackupCopyDir(db, '/usb')
    setBackupCopyKeep(db, 5)
    recordBackupCopy(db, '2026-12-10T10:00:00.000Z', 'x')
    dismissBackupCopyHint(db)
    expect(getSettings(db).updated_at).toBe(before)
  })
})

describe('choosing the second-copy folder', () => {
  it('must be outside the data folder (pruning must never reach the backups folder)', () => {
    const data = path.join(dir, 'data')
    expect(() => checkCopyFolder(data, data)).toThrow(/outside Inkwell’s data folder/)
    expect(() => checkCopyFolder(path.join(data, 'backups'), data)).toThrow(/outside/)
    expect(() => checkCopyFolder(path.join(data, 'attachments', 'x'), data + path.sep)).toThrow(/outside/)
    expect(checkCopyFolder(usb(), data)).toBe(path.resolve(usb()))
    expect(checkCopyFolder(dir, data)).toBe(path.resolve(dir)) // a parent (e.g. the home folder) is fine
    expect(checkCopyFolder(data + '-usb', data)).toBe(path.resolve(data + '-usb'))
  })

  it('sees through links: a shortcut to the data or backups folder is refused too', () => {
    const data = path.join(dir, 'data')
    fs.mkdirSync(path.join(data, 'backups'), { recursive: true })
    fs.symlinkSync(data, path.join(dir, 'link-to-data'), 'dir')
    fs.symlinkSync(path.join(data, 'backups'), path.join(dir, 'link-to-backups'), 'dir')
    expect(() => checkCopyFolder(path.join(dir, 'link-to-data'), data)).toThrow(/outside/)
    expect(() => checkCopyFolder(path.join(dir, 'link-to-backups'), data)).toThrow(/outside/)
    // and the data folder reached through a link
    fs.symlinkSync(dir, path.join(dir, 'link-to-root'), 'dir')
    expect(() => checkCopyFolder(path.join(data, 'backups'), path.join(dir, 'link-to-root', 'data'))).toThrow(/outside/)
  })
})
