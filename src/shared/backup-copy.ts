/** Second copy of backups in a user-picked folder (USB drive or synced cloud folder). */

export const DEFAULT_COPY_KEEP = 10
export const MAX_COPY_KEEP = 100
/** Warn when the last good copy is older than this. */
export const COPY_STALE_DAYS = 7

export interface CopyStatusFields {
  backup_copy_dir: string | null
  backup_copy_last_ok_at: string | null
  backup_copy_last_error_at: string | null
  backup_copy_last_error: string | null
}

export type CopyWarning =
  | { kind: 'failed'; at: string; reason: string; message: string }
  | { kind: 'stale'; at: string; message: string }
  | { kind: 'never'; message: string }

/**
 * Whether the second copy needs the user's attention, or null when all is well (or no folder
 * is set). The last attempt failing wins over staleness; a folder that has never had a good
 * copy is "never".
 */
export function copyWarning(s: CopyStatusFields, nowMs = Date.now()): CopyWarning | null {
  if (!s.backup_copy_dir) return null
  const ok = s.backup_copy_last_ok_at ? Date.parse(s.backup_copy_last_ok_at) : null
  const err = s.backup_copy_last_error_at ? Date.parse(s.backup_copy_last_error_at) : null
  if (err !== null && (ok === null || err >= ok))
    return {
      kind: 'failed',
      at: s.backup_copy_last_error_at!,
      reason: s.backup_copy_last_error ?? 'unknown error',
      message: `The last copy to your backup folder failed: ${s.backup_copy_last_error ?? 'unknown error'}`
    }
  if (ok === null) return { kind: 'never', message: 'No backup has been copied to your backup folder yet.' }
  const days = (nowMs - ok) / 86_400_000
  if (days > COPY_STALE_DAYS)
    return { kind: 'stale', at: s.backup_copy_last_ok_at!, message: `No backup has been copied to your backup folder for ${Math.floor(days)} days.` }
  return null
}
