import type Database from 'better-sqlite3'
import { app, BrowserWindow, dialog, safeStorage, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { ApiImpl } from '@shared/ipc'
import { checkCopyFolder, listBackups, RESTORE_STAGING, stageBackup, type StagedRestore } from '../backup/backup'
import { runBackup, secondCopy } from '../backup/run'
import { UserError } from '../db/errors'
import { MIGRATIONS, schemaVersion } from '../db/migrate'
import { addAttachment, deleteAttachmentRow, findAttachment, getAttachment } from '../db/repos/attachments'
import {
  deleteContact,
  getCustomer,
  getCustomerDetail,
  listCustomers,
  listTags,
  saveContact,
  saveCustomer,
  setCustomerArchived,
  setCustomerCert
} from '../db/repos/customers'
import { duplicateProduct, getProduct, listProducts, removeProduct, saveProduct, setProductArchived } from '../db/repos/products'
import { duplicateGarment, getGarment, importGarments, listGarments, saveGarment, setGarmentArchived } from '../db/repos/garments'
import * as pricing from '../db/repos/pricing'
import { globalSearch } from '../db/repos/search'
import {
  completeSetup,
  dismissBackupCopyHint,
  getSettings,
  saveSettings,
  setBackupCopyDir,
  setBackupCopyKeep,
  setLogoPath,
  setSmtpPasswordEnc
} from '../db/repos/settings'
import { removeStoredFile, resolveInside, storeFile } from '../files/files'
import { createDocumentHandlers } from './quotes'
import { createReportHandlers } from './reports'
import { createSeparationHandlers } from './separations'

export interface MainContext {
  db: Database.Database
  userData: string
  dbPath: string
  backupsDir: string
  window(): BrowserWindow | null
  /** close the DB, swap in a staged restore (database and attachments) and relaunch */
  restartWithRestore(staged: StagedRestore): void
}

async function pickFile(ctx: MainContext, title: string, filters: Electron.FileFilter[], defaultPath?: string): Promise<string | null> {
  const win = ctx.window()
  const opts: Electron.OpenDialogOptions = { title, properties: ['openFile'], filters, ...(defaultPath ? { defaultPath } : {}) }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
}

export function createHandlers(ctx: MainContext): ApiImpl {
  const db = () => ctx.db

  const doBackup = (label = '') => runBackup({ db: db(), userData: ctx.userData, dir: ctx.backupsDir, appVersion: app.getVersion(), label })

  const restoreFrom = async (file: string) => {
    // Stage a validated copy first (database, and attachments from a .zip): the safety backup
    // below prunes old backups, which can include the very file being restored (the oldest
    // one), and nothing live is touched until everything checked out (decision 110).
    const staged = await stageBackup(file, path.join(ctx.userData, RESTORE_STAGING), MIGRATIONS[MIGRATIONS.length - 1].version)
    try {
      // Safety net: keep the current data and files before replacing them.
      await doBackup('before restore')
      ctx.restartWithRestore(staged)
    } catch (err) {
      fs.rmSync(staged.dir, { recursive: true, force: true })
      throw err
    }
    return { restarting: true }
  }

  return {
    app: {
      info: () => ({
        version: app.getVersion(),
        electron: process.versions.electron,
        userDataPath: ctx.userData,
        dbPath: ctx.dbPath,
        schemaVersion: schemaVersion(db()),
        platform: process.platform
      }),
      openDataFolder: () => void shell.openPath(ctx.userData),
      openAttachment: async (id) => {
        const err = await shell.openPath(resolveInside(ctx.userData, getAttachment(db(), id).rel_path))
        if (err) throw new UserError(`Couldn’t open the file: ${err}`)
      },
      revealAttachment: (id) => shell.showItemInFolder(resolveInside(ctx.userData, getAttachment(db(), id).rel_path))
    },

    settings: {
      get: () => getSettings(db()),
      save: (input) => saveSettings(db(), input),
      completeSetup: (input) => completeSetup(db(), input),
      pickLogo: async () => {
        const src = await pickFile(ctx, 'Choose your logo', [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'svg', 'webp'] }])
        if (!src) return null
        if (fs.statSync(src).size > 10 * 1024 * 1024) throw new UserError('That image is over 10 MB. Use a smaller logo file.')
        const old = getSettings(db()).logo_path
        const stored = storeFile(ctx.userData, src, 'logo')
        const s = setLogoPath(db(), stored.rel_path)
        removeStoredFile(ctx.userData, old)
        return s
      },
      clearLogo: () => {
        const old = getSettings(db()).logo_path
        const s = setLogoPath(db(), null)
        removeStoredFile(ctx.userData, old)
        return s
      },
      setSmtpPassword: async (password) => {
        if (!password) return setSmtpPasswordEnc(db(), null)
        if (!(await safeStorage.isAsyncEncryptionAvailable()))
          throw new UserError('This computer has no secure password storage available, so the SMTP password can’t be saved safely.')
        return setSmtpPasswordEnc(db(), await safeStorage.encryptStringAsync(password))
      },
      encryptionAvailable: () => safeStorage.isAsyncEncryptionAvailable()
    },

    customers: {
      list: (f) => listCustomers(db(), f ?? {}),
      get: (id) => getCustomerDetail(db(), id),
      save: (input) => saveCustomer(db(), input),
      archive: (id) => setCustomerArchived(db(), id, true),
      restore: (id) => setCustomerArchived(db(), id, false),
      tags: () => listTags(db()),
      saveContact: (input) => saveContact(db(), input),
      deleteContact: (id) => deleteContact(db(), id),
      attachCert: async (customerId) => {
        getCustomer(db(), customerId)
        const src = await pickFile(ctx, 'Choose the exemption certificate', [
          { name: 'Documents and images', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp'] }
        ])
        if (!src) return null
        const stored = storeFile(ctx.userData, src, `customers/${customerId}`)
        return db().transaction(() => {
          const old = findAttachment(db(), getCustomer(db(), customerId).exempt_cert_attachment_id)
          const att = addAttachment(db(), { owner_type: 'customer', owner_id: customerId, kind: 'tax_cert', ...stored })
          const c = setCustomerCert(db(), customerId, att.id)
          if (old) {
            deleteAttachmentRow(db(), old.id)
            removeStoredFile(ctx.userData, old.rel_path)
          }
          return c
        })()
      },
      removeCert: (customerId) =>
        db().transaction(() => {
          const old = findAttachment(db(), getCustomer(db(), customerId).exempt_cert_attachment_id)
          const c = setCustomerCert(db(), customerId, null)
          if (old) {
            deleteAttachmentRow(db(), old.id)
            removeStoredFile(ctx.userData, old.rel_path)
          }
          return c
        })()
    },

    garments: {
      list: (f) => listGarments(db(), f ?? {}),
      get: (id) => getGarment(db(), id),
      save: (input) => saveGarment(db(), input),
      duplicate: (id) => duplicateGarment(db(), id),
      archive: (id) => setGarmentArchived(db(), id, true),
      restore: (id) => setGarmentArchived(db(), id, false),
      pickCsv: async () => {
        const src = await pickFile(ctx, 'Import garments from CSV', [{ name: 'CSV', extensions: ['csv', 'txt'] }])
        if (!src) return null
        if (fs.statSync(src).size > 50 * 1024 * 1024) throw new UserError('That file is over 50 MB.')
        return { fileName: path.basename(src), text: fs.readFileSync(src, 'utf8').replace(/^﻿/, '') }
      },
      importRows: (rows, mode) => importGarments(db(), rows, mode)
    },

    products: {
      list: (f) => listProducts(db(), f ?? {}),
      get: (id) => getProduct(db(), id),
      save: (input) => saveProduct(db(), input),
      duplicate: (id) => duplicateProduct(db(), id),
      archive: (id) => setProductArchived(db(), id, true),
      restore: (id) => setProductArchived(db(), id, false),
      remove: (id) => removeProduct(db(), id)
    },

    pricing: {
      listMatrices: (all) => pricing.listMatrices(db(), all),
      getMatrix: (id) => pricing.getMatrix(db(), id),
      saveMatrix: (m) => pricing.saveMatrix(db(), m),
      duplicateMatrix: (id) => pricing.duplicateMatrix(db(), id),
      archiveMatrix: (id) => pricing.setMatrixArchived(db(), id, true),
      restoreMatrix: (id) => pricing.setMatrixArchived(db(), id, false),
      getRules: () => pricing.getRules(db()),
      saveRules: (r) => pricing.saveRules(db(), r),
      listFees: (all) => pricing.listFees(db(), all),
      saveFee: (f) => pricing.saveFee(db(), f),
      archiveFee: (id) => pricing.setFeeArchived(db(), id, true),
      restoreFee: (id) => pricing.setFeeArchived(db(), id, false),
      listInks: (all) => pricing.listInks(db(), all),
      saveInk: (k) => pricing.saveInk(db(), k),
      archiveInk: (id) => pricing.setInkArchived(db(), id, true),
      restoreInk: (id) => pricing.setInkArchived(db(), id, false)
    },

    backup: {
      list: () => listBackups(ctx.backupsDir),
      now: () => doBackup(),
      pickAndRestore: async () => {
        // a .zip or .db from anywhere: e.g. the USB drive or cloud folder on a new computer
        const copyDir = getSettings(db()).backup_copy_dir
        const file = await pickFile(ctx, 'Restore from backup', [{ name: 'Inkwell backup', extensions: ['zip', 'db', 'sqlite'] }], copyDir && fs.existsSync(copyDir) ? copyDir : undefined)
        return file ? restoreFrom(file) : null
      },
      restore: (file) => {
        // Only files from the backups folder can be restored by path.
        return restoreFrom(resolveInside(ctx.backupsDir, path.basename(file)))
      },
      reveal: () => {
        fs.mkdirSync(ctx.backupsDir, { recursive: true })
        void shell.openPath(ctx.backupsDir)
      },
      pickCopyFolder: async () => {
        const win = ctx.window()
        const cur = getSettings(db()).backup_copy_dir
        const opts: Electron.OpenDialogOptions = {
          title: 'Also copy backups to…',
          buttonLabel: 'Copy backups here',
          properties: ['openDirectory', 'createDirectory'],
          ...(cur && fs.existsSync(cur) ? { defaultPath: cur } : {})
        }
        const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
        if (r.canceled || !r.filePaths[0]) return null
        const dir = checkCopyFolder(r.filePaths[0], ctx.userData)
        setBackupCopyDir(db(), dir)
        // copy the newest full backup now, so the folder isn't empty until tomorrow
        const newest = listBackups(ctx.backupsDir).find((b) => b.kind === 'full')
        if (newest) await secondCopy(db(), newest)
        return getSettings(db())
      },
      stopCopying: () => setBackupCopyDir(db(), null),
      setCopyKeep: (keep) => setBackupCopyKeep(db(), keep),
      revealCopyFolder: () => {
        const dir = getSettings(db()).backup_copy_dir
        if (!dir) return
        if (!fs.existsSync(dir)) throw new UserError('That folder isn’t there right now. Is the drive plugged in?')
        void shell.openPath(dir)
      },
      dismissCopyHint: () => dismissBackupCopyHint(db())
    },

    search: {
      global: (q) => globalSearch(db(), q)
    },

    ...createDocumentHandlers(ctx),
    ...createReportHandlers(ctx),
    ...createSeparationHandlers(ctx)
  }
}

