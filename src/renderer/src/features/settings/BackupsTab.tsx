import { useQueryClient } from '@tanstack/react-query'
import { DatabaseBackup, FolderOpen, FolderSync, History, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import { copyWarning, MAX_COPY_KEEP } from '@shared/backup-copy'
import type { BackupInfo } from '@shared/ipc'
import type { Settings } from '@shared/schemas'
import { useAsync, useToast } from '../../components/toast'
import { Button, Card, ConfirmDialog, EmptyState, IntInput, Loading, Notice, Table, Td, Th } from '../../components/ui'
import { api } from '../../lib/api'
import { useBackups, useInvalidate, useSettings } from '../../lib/queries'

const KEEP_FULL = 14

const size = (b: number) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'never')

/** "Also copy backups to…": a second folder (USB drive or synced cloud folder). Decision 109. */
function SecondCopy({ settings }: { settings: Settings }) {
  const run = useAsync()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [keep, setKeep] = useState(settings.backup_copy_keep)
  useEffect(() => setKeep(settings.backup_copy_keep), [settings.backup_copy_keep])
  const put = (s: Settings | null | undefined) => s && qc.setQueryData(['settings'], s)
  const dir = settings.backup_copy_dir
  const warning = copyWarning(settings)
  const failedLast = warning?.kind === 'failed'

  const pick = async () => {
    setBusy(true)
    const s = await run(() => api.backup.pickCopyFolder())
    setBusy(false)
    // the newest backup is copied right away; the card shows how that went
    put(s)
  }

  return (
    <Card title="Second copy" bodyClassName="flex flex-col gap-3 text-sm">
      {!dir ? (
        <div className="flex items-start justify-between gap-6">
          <p className="text-slate-600 dark:text-slate-300">
            Also copy every backup to a second place, like a USB drive or a folder that OneDrive, Dropbox or Google Drive keeps in sync. If this computer dies or is stolen,
            your data and files are still safe there. Inkwell only saves files into the folder; it doesn’t sign in to anything.
          </p>
          <Button className="shrink-0" icon={<FolderSync className="size-4" />} busy={busy} onClick={pick}>
            Also copy backups to…
          </Button>
        </div>
      ) : (
        <>
          <div className="flex items-start justify-between gap-6">
            <div className="min-w-0">
              <p>Every backup is also copied to:</p>
              <p className="mt-1 font-mono text-xs break-all" data-testid="copy-folder">
                {dir}
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button icon={<FolderOpen className="size-4" />} onClick={() => run(() => api.backup.revealCopyFolder())}>
                Open
              </Button>
              <Button busy={busy} onClick={pick}>
                Change folder…
              </Button>
              <Button variant="ghost" onClick={() => setStopping(true)}>
                Stop copying
              </Button>
            </div>
          </div>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
            <dt className="text-slate-500">Last backup</dt>
            <dd>{when(settings.last_backup_at)}</dd>
            <dt className="text-slate-500">Last copied there</dt>
            <dd data-testid="copy-last-ok">{when(settings.backup_copy_last_ok_at)}</dd>
            {failedLast && (
              <>
                <dt className="text-slate-500">Last attempt</dt>
                <dd className="text-red-700 dark:text-red-300">
                  failed {when(settings.backup_copy_last_error_at)}: {settings.backup_copy_last_error}
                </dd>
              </>
            )}
          </dl>
          {warning && (
            <Notice tone={warning.kind === 'failed' ? 'red' : 'amber'}>
              {warning.kind === 'failed' ? (
                <>
                  <strong>The last copy to your backup folder failed:</strong> {warning.reason}. Your backups on this computer are fine. Plug the drive back in or choose another
                  folder, then click Back up now.
                </>
              ) : warning.kind === 'stale' ? (
                <>
                  <strong>{warning.message}</strong> Plug the drive in or check the folder, then click Back up now.
                </>
              ) : (
                <>Nothing has been copied there yet. Click Back up now to make the first copy.</>
              )}
            </Notice>
          )}
          <div className="flex items-center gap-2">
            <label htmlFor="copy-keep">Keep the newest</label>
            <IntInput id="copy-keep" className="w-16" value={keep} onChange={setKeep} min={1} />
            <span>backups there</span>
            {keep !== settings.backup_copy_keep && (
              <Button size="sm" variant="primary" onClick={async () => put(await run(() => api.backup.setCopyKeep(keep), 'Saved'))}>
                Save
              </Button>
            )}
            <span className="text-xs text-slate-500">(1–{MAX_COPY_KEEP}; older Inkwell backups there are removed, nothing else is touched)</span>
          </div>
        </>
      )}
      <ConfirmDialog
        open={stopping}
        onOpenChange={setStopping}
        title="Stop copying backups?"
        confirmLabel="Stop copying"
        onConfirm={async () => {
          put(await run(() => api.backup.stopCopying(), 'Backups are no longer copied'))
        }}
      >
        Backups will stay on this computer only. The copies already in <span className="font-mono text-xs break-all">{dir}</span> are left there.
      </ConfirmDialog>
    </Card>
  )
}

export function BackupsTab() {
  const { data, isLoading } = useBackups()
  const { data: settings } = useSettings()
  const run = useAsync()
  const toast = useToast()
  const invalidate = useInvalidate()
  const [busy, setBusy] = useState(false)
  const [restoring, setRestoring] = useState<BackupInfo | 'pick' | null>(null)

  const backupNow = async () => {
    setBusy(true)
    const b = await run(() => api.backup.now())
    await invalidate('backups', 'settings')
    setBusy(false)
    if (!b) return
    if (b.second_copy && !b.second_copy.ok) toast.error(new Error(`Backup saved on this computer, but copying it to your backup folder failed: ${b.second_copy.error}`))
    else toast.success(b.second_copy ? 'Backup saved and copied' : 'Backup saved')
  }

  const target = restoring === 'pick' ? null : restoring
  const dataOnly = target?.kind === 'database'

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <div className="flex items-start justify-between gap-6">
          <div className="text-sm">
            <p>
              Inkwell makes a full backup once a day (your data plus attachments, mockups and logo, in one .zip file) and keeps the newest {KEEP_FULL} full backups. Last backup:{' '}
              <strong>{when(settings?.last_backup_at ?? null)}</strong>.
            </p>
            <p className="mt-1 text-slate-500">To move to a new computer, install Inkwell there and use Restore from file… with your newest .zip.</p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button icon={<FolderOpen className="size-4" />} onClick={() => run(() => api.backup.reveal())}>
              Open folder
            </Button>
            <Button icon={<Upload className="size-4" />} onClick={() => setRestoring('pick')}>
              Restore from file…
            </Button>
            <Button variant="primary" icon={<DatabaseBackup className="size-4" />} busy={busy} onClick={backupNow}>
              Back up now
            </Button>
          </div>
        </div>
      </Card>
      {settings && <SecondCopy settings={settings} />}
      {isLoading ? (
        <Loading />
      ) : !data?.length ? (
        <EmptyState icon={<History className="size-8" />} title="No backups yet" />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Backup</Th>
              <Th>Contains</Th>
              <Th>Saved</Th>
              <Th className="text-right">Size</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {data.map((b) => (
              <tr key={b.file}>
                <Td className="font-mono text-xs">{b.file}</Td>
                <Td>{b.kind === 'full' ? 'Data + files' : 'Data only (older backup)'}</Td>
                <Td>{new Date(b.created_at).toLocaleString()}</Td>
                <Td className="text-right tabular">{size(b.size_bytes)}</Td>
                <Td className="text-right">
                  <Button size="sm" onClick={() => setRestoring(b)}>
                    Restore
                  </Button>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <ConfirmDialog
        open={!!restoring}
        onOpenChange={(o) => !o && setRestoring(null)}
        title="Restore from backup?"
        danger
        confirmLabel={restoring === 'pick' ? 'Choose file and restore' : 'Restore and restart'}
        onConfirm={async () => {
          await run(() => (restoring === 'pick' ? api.backup.pickAndRestore() : api.backup.restore(target!.path)))
        }}
      >
        {restoring === 'pick' ? (
          <>
            Choose an Inkwell backup (.zip, or an older .db) from anywhere, for example your USB drive or cloud folder. Everything in Inkwell is replaced with what’s in it: your
            data (customers, quotes, invoices, settings…) and, from a .zip, your files (attachments, mockups, artwork, logo).
          </>
        ) : dataOnly ? (
          <>
            Your data (customers, quotes, invoices, settings…) will be replaced with the data in <strong>{target?.file}</strong>. This older backup holds data only, so attachment files
            on this computer are kept as they are.
          </>
        ) : (
          <>
            Your data (customers, quotes, invoices, settings…) and files (attachments, mockups, artwork, logo) will be replaced with the ones in <strong>{target?.file}</strong>.
            Files added since then are removed.
          </>
        )}{' '}
        Inkwell first saves a full backup of your current data and files (named “before restore”), so you can undo this by restoring that one. The app restarts when it’s done.
        <span className="mt-2 block">On a different computer, enter the email password again afterwards in Settings → Email (it is stored securely for one computer only).</span>
      </ConfirmDialog>
    </div>
  )
}
