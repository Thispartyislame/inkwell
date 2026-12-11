-- Phase 7: second copy of each full backup in a folder the user picks (a USB drive or a
-- folder synced by OneDrive / Dropbox / Google Drive). The app only writes files there.
-- The folder is set only by the folder picker (backup.pickCopyFolder), never by the general
-- settings save. Status is recorded after every backup so Settings and the dashboard can warn.

ALTER TABLE settings ADD COLUMN backup_copy_dir TEXT;
ALTER TABLE settings ADD COLUMN backup_copy_keep INTEGER NOT NULL DEFAULT 10 CHECK (backup_copy_keep BETWEEN 1 AND 100);
ALTER TABLE settings ADD COLUMN backup_copy_last_ok_at TEXT;
ALTER TABLE settings ADD COLUMN backup_copy_last_error_at TEXT;
ALTER TABLE settings ADD COLUMN backup_copy_last_error TEXT;
-- the dashboard's one-time "keep a copy on a USB drive or cloud folder" hint
ALTER TABLE settings ADD COLUMN backup_copy_hint_dismissed INTEGER NOT NULL DEFAULT 0;
