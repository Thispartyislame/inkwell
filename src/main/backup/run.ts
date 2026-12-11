import type Database from 'better-sqlite3'
import type { BackupInfo } from '@shared/ipc'
import { getSettings, recordBackupCopy, setLastBackupAt } from '../db/repos/settings'
import { copyBackupToFolder, createFullBackup, type SecondCopyOptions } from './backup'

export interface RunBackupOptions extends SecondCopyOptions {
  db: Database.Database
  userData: string
  dir: string
  appVersion: string
  label?: string
}

/**
 * Copy a finished backup to the second-copy folder, if one is set, and record the outcome
 * (decision 109). Never throws: the backup itself already succeeded.
 */
export async function secondCopy(db: Database.Database, backup: BackupInfo, opts: SecondCopyOptions = {}): Promise<BackupInfo['second_copy']> {
  const s = getSettings(db)
  if (!s.backup_copy_dir) return undefined
  const r = await copyBackupToFolder(backup.path, s.backup_copy_dir, s.backup_copy_keep, opts)
  try {
    recordBackupCopy(db, new Date().toISOString(), r.ok ? null : r.error)
  } catch (err) {
    console.error('[backup] could not record the second copy', err)
  }
  if (!r.ok) console.warn('[backup] second copy failed:', r.error)
  return r.ok ? { ok: true } : { ok: false, error: r.error }
}

/** Every backup (daily, Back up now, before restore): full zip, last-backup time, second copy. */
export async function runBackup(o: RunBackupOptions): Promise<BackupInfo> {
  const b = await createFullBackup({ db: o.db, userData: o.userData, dir: o.dir, appVersion: o.appVersion, label: o.label })
  setLastBackupAt(o.db, new Date().toISOString())
  const second_copy = await secondCopy(o.db, b, o)
  return second_copy ? { ...b, second_copy } : b
}
