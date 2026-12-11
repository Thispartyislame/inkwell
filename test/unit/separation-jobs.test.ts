import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { migrate } from '../../src/main/db/migrate'
import { seedIfEmpty } from '../../src/main/db/seed'
import { saveCustomer } from '../../src/main/db/repos/customers'
import { createQuote, getQuoteDetail, loadQuote, markSent, saveQuote } from '../../src/main/db/repos/quotes'
import { addAttachment, deleteAttachmentRow, findAttachment } from '../../src/main/db/repos/attachments'
import { createSeparation, deleteSeparation, getSeparation, linkSeparation, listSeparations, saveSeparation, separationUsesFile, setSeparationOutput } from '../../src/main/db/repos/separations'
import { newImprint, newLine, QuoteEditSchema, type QuoteEdit } from '../../src/shared/quote'
import { DEFAULT_FILM, type SeparationSettings } from '../../src/shared/separations/types'

const TODAY = '2026-11-21'
let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  migrate(db)
  seedIfEmpty(db)
})

const settings: SeparationSettings = {
  art_width_pt: 720,
  garment_hex: '#111111',
  merge: {},
  dropped: [],
  inks: {},
  order: ['#ffffff', '#ff0000', '#000000'],
  overprint: [],
  trap_pt: 0,
  underbase: { enabled: true, choke_pt: 0.75, exclude: [], highlight_white: false },
  halftone: { lpi: 50, angle: 22.5, shape: 'round' },
  film: DEFAULT_FILM,
  label: { job: '', number: '', location: '' }
}

function quoteWithImprint(over: Parameters<typeof newImprint>[0] = {}) {
  const c = saveCustomer(db, { company_name: 'Riverside', first_name: '', last_name: '', email: '', phone: '', billing_line1: '', billing_line2: '', billing_city: '', billing_state: '', billing_postal_code: '', shipping_same_as_billing: true, shipping_line1: '', shipping_line2: '', shipping_city: '', shipping_state: '', shipping_postal_code: '', tax_exempt: false, exempt_cert_number: '', exempt_cert_attachment_id: null, exempt_cert_expires_on: null, pricing_matrix_id: null, notes: '', tags: [] })
  const q = createQuote(db, { customer_id: c.id }, TODAY)
  const imp = newImprint({ colors: 1, ...over })
  const e = Object.fromEntries(Object.keys(QuoteEditSchema.shape).map((k) => [k, q[k as keyof QuoteEdit]])) as QuoteEdit
  saveQuote(db, { ...e, lines: [newLine({ sizes: [{ size: 'M', qty: 24 }], costs: { base: 250, '2xl': 0, '3xl': 0, '4xl_plus': 0 }, imprints: [imp] })] }, TODAY)
  return { q: loadQuote(db, q.id), uid: imp.uid }
}

describe('separation jobs', () => {
  it('saves settings and results', () => {
    const j = createSeparation(db, { rel_path: 'attachments/separations/x.svg', name: 'logo.svg', kind: 'svg', attachment_id: null, owner: null })
    expect(j).toMatchObject({ name: 'logo', source_kind: 'svg', plate_count: 0, settings: null })
    const s = saveSeparation(db, j.id, { name: 'Brewery logo', settings, detected_colors: [], plate_count: 4, ink_count: 3, has_underbase: true })
    expect(s).toMatchObject({ name: 'Brewery logo', plate_count: 4, ink_count: 3, has_underbase: true })
    expect(s.settings?.order).toEqual(['#ffffff', '#ff0000', '#000000'])
    expect(listSeparations(db)).toHaveLength(1)
  })

  it('linking fills in the imprint’s colors and underbase, and screens follow', () => {
    const { q, uid } = quoteWithImprint()
    const j = createSeparation(db, { rel_path: 'a.svg', name: 'a.svg', kind: 'svg', attachment_id: null, owner: null })
    expect(() => linkSeparation(db, j.id, { kind: 'quote', id: q.id, imprint_uid: uid }, TODAY)).toThrow(/first/)
    saveSeparation(db, j.id, { name: 'a', settings, detected_colors: [], plate_count: 4, ink_count: 3, has_underbase: true })
    const linked = linkSeparation(db, j.id, { kind: 'quote', id: q.id, imprint_uid: uid }, TODAY)
    expect(linked).toMatchObject({ owner_type: 'quote', owner_id: q.id, owner_number: 'Q-1001', imprint_uid: uid })
    const imp = loadQuote(db, q.id).lines[0].imprints[0]
    expect(imp).toMatchObject({ colors: 3, underbase: true, separation_job_id: j.id, method: 'screen' })
    expect(getQuoteDetail(db, q.id, TODAY).breakdown.screens).toBe(4)
    expect(listSeparations(db, { type: 'quote', id: q.id })).toHaveLength(1)

    // a sent quote can't be changed
    markSent(db, q.id, TODAY)
    expect(() => linkSeparation(db, j.id, { kind: 'quote', id: q.id, imprint_uid: uid }, TODAY)).toThrow(/revise/)
  })

  it('deleting a job unlinks imprints and returns its own file for cleanup', () => {
    const { q, uid } = quoteWithImprint()
    const j = createSeparation(db, { rel_path: 'attachments/separations/own.svg', name: 'own.svg', kind: 'svg', attachment_id: null, owner: null })
    saveSeparation(db, j.id, { name: 'own', settings, detected_colors: [], plate_count: 2, ink_count: 2, has_underbase: false })
    linkSeparation(db, j.id, { kind: 'quote', id: q.id, imprint_uid: uid }, TODAY)
    expect(deleteSeparation(db, j.id).files).toEqual(['attachments/separations/own.svg'])
    expect(loadQuote(db, q.id).lines[0].imprints[0].separation_job_id).toBeNull()
    expect(() => getSeparation(db, j.id)).toThrow(/not found/)
  })

  it('linking a non-screen imprint drops its old method’s matrix and screen-only leftovers', () => {
    const emb = db.prepare("SELECT id FROM pricing_matrices WHERE method = 'embroidery' LIMIT 1").get() as { id: number }
    const { q, uid } = quoteWithImprint({ method: 'embroidery', matrix_id: emb.id })
    const j = createSeparation(db, { rel_path: 'a.svg', name: 'a.svg', kind: 'svg', attachment_id: null, owner: null })
    saveSeparation(db, j.id, { name: 'a', settings, detected_colors: [], plate_count: 4, ink_count: 3, has_underbase: true })
    linkSeparation(db, j.id, { kind: 'quote', id: q.id, imprint_uid: uid }, TODAY)
    expect(loadQuote(db, q.id).lines[0].imprints[0]).toMatchObject({ method: 'screen', matrix_id: null, colors: 3 })
  })

  it('re-linking clears the badge on the imprint it was linked to before', () => {
    const a = quoteWithImprint()
    const b = quoteWithImprint()
    const j = createSeparation(db, { rel_path: 'a.svg', name: 'a.svg', kind: 'svg', attachment_id: null, owner: null })
    saveSeparation(db, j.id, { name: 'a', settings, detected_colors: [], plate_count: 4, ink_count: 3, has_underbase: true })
    linkSeparation(db, j.id, { kind: 'quote', id: a.q.id, imprint_uid: a.uid }, TODAY)
    linkSeparation(db, j.id, { kind: 'quote', id: b.q.id, imprint_uid: b.uid }, TODAY)
    expect(loadQuote(db, a.q.id).lines[0].imprints[0].separation_job_id).toBeNull()
    expect(loadQuote(db, b.q.id).lines[0].imprints[0].separation_job_id).toBe(j.id)
    // a failed re-link (sent document) leaves the current link alone
    markSent(db, a.q.id, TODAY)
    expect(() => linkSeparation(db, j.id, { kind: 'quote', id: a.q.id, imprint_uid: a.uid }, TODAY)).toThrow(/revise/)
    expect(loadQuote(db, b.q.id).lines[0].imprints[0].separation_job_id).toBe(j.id)
  })

  it('the art stays while a job uses it, even after its attachment is removed', () => {
    const { q } = quoteWithImprint()
    const att = addAttachment(db, { owner_type: 'quote', owner_id: q.id, rel_path: 'attachments/quotes/1/art.svg', original_name: 'art.svg', mime: 'image/svg+xml', size_bytes: 10, kind: 'artwork' })
    const j = createSeparation(db, { rel_path: att.rel_path, name: 'art.svg', kind: 'svg', attachment_id: att.id, owner: { type: 'quote', id: q.id } })
    expect(separationUsesFile(db, att.rel_path)).toBe(true)
    // while the attachment exists, deleting the job keeps the file (it is the attachment's)
    const j2 = createSeparation(db, { rel_path: att.rel_path, name: 'art.svg', kind: 'svg', attachment_id: att.id, owner: { type: 'quote', id: q.id } })
    expect(deleteSeparation(db, j2.id).files).toEqual([])
    deleteAttachmentRow(db, att.id)
    expect(getSeparation(db, j.id).source_attachment_id).toBeNull()
    expect(separationUsesFile(db, att.rel_path)).toBe(true)
    // the last user of the file cleans it up
    expect(deleteSeparation(db, j.id).files).toEqual([att.rel_path])
    expect(separationUsesFile(db, att.rel_path)).toBe(false)
  })

  it('a new export replaces the previous films and preview; deleting the job removes its own', () => {
    const j = createSeparation(db, { rel_path: 'attachments/separations/own.svg', name: 'own.svg', kind: 'svg', attachment_id: null, owner: null })
    const add = (rel: string, kind: 'film' | 'other') => addAttachment(db, { owner_type: 'separation', owner_id: j.id, rel_path: rel, original_name: rel, mime: 'application/pdf', size_bytes: 1, kind }).id
    const f1 = add('attachments/separations/f1.pdf', 'film')
    const t1 = add('attachments/separations/t1.png', 'other')
    expect(setSeparationOutput(db, j.id, { pdf_path: '/x/f.pdf', attachment_id: f1, thumbnail_id: t1 }).files).toEqual([])
    const f2 = add('attachments/separations/f2.pdf', 'film')
    const t2 = add('attachments/separations/t2.png', 'other')
    const r = setSeparationOutput(db, j.id, { pdf_path: '/x/f.pdf', attachment_id: f2, thumbnail_id: t2 })
    expect(r.files.sort()).toEqual(['attachments/separations/f1.pdf', 'attachments/separations/t1.png'])
    expect(findAttachment(db, f1)).toBeNull()
    expect(findAttachment(db, t1)).toBeNull()
    expect(r.job).toMatchObject({ output_attachment_id: f2, thumbnail_attachment_id: t2 })
    // PNG export: no new PDF, only a new preview; the films PDF stays
    const t3 = add('attachments/separations/t3.png', 'other')
    expect(setSeparationOutput(db, j.id, { pdf_path: '/x/folder', attachment_id: null, thumbnail_id: t3 }).files).toEqual(['attachments/separations/t2.png'])
    expect(findAttachment(db, f2)).not.toBeNull()
    expect(deleteSeparation(db, j.id).files.sort()).toEqual(['attachments/separations/f2.pdf', 'attachments/separations/own.svg', 'attachments/separations/t3.png'])
    expect(db.prepare("SELECT COUNT(*) AS n FROM attachments WHERE owner_type = 'separation'").get()).toEqual({ n: 0 })
  })
})

describe('link targets', () => {
  it('offers only documents the link will accept', async () => {
    const { linkTargets } = await import('../../src/shared/separations/job')
    const row = (id: number, number: string, status: string, archived_at: string | null = null) => ({ id, number, customer_name: '', job_name: 'Tees', status, archived_at })
    const quotes = [row(1, 'Q-1', 'draft'), row(2, 'Q-2', 'draft', '2026-11-01'), row(3, 'Q-3', 'sent')]
    const invoices = [row(4, 'INV-1', 'draft'), row(5, 'INV-2', 'sent'), row(6, 'INV-3', 'partially_paid'), row(7, 'INV-4', 'paid'), row(8, 'INV-5', 'void'), row(9, 'INV-6', 'draft', '2026-11-01')]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(linkTargets(quotes as any, invoices as any)).toEqual([
      { value: 'quote:1', label: 'Q-1 · No customer · Tees' },
      { value: 'invoice:4', label: 'INV-1 · No customer · Tees' }
    ])
  })
})
