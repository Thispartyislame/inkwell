import type { InvoiceListRow } from '../invoice'
import type { QuoteListRow } from '../quote'
import type { DetectedColor, SeparationSettings } from './types'

export type SourceKind = 'svg' | 'pdf' | 'ai' | 'eps'

export interface SeparationJob {
  id: number
  name: string
  source_attachment_id: number | null
  source_rel_path: string
  source_name: string
  source_kind: SourceKind
  owner_type: 'quote' | 'invoice' | null
  owner_id: number | null
  /** number of the linked quote / invoice, for display */
  owner_number: string | null
  imprint_uid: string | null
  settings: SeparationSettings | null
  detected_colors: DetectedColor[]
  plate_count: number
  ink_count: number
  has_underbase: boolean
  output_pdf_path: string | null
  output_attachment_id: number | null
  thumbnail_attachment_id: number | null
  thumbnail_url: string
  created_at: string
  updated_at: string
}

export interface SeparationSource {
  kind: SourceKind
  name: string
  /** SVG text (svg, or eps converted with Inkscape) */
  text?: string
  /** base64 PDF bytes (pdf, ai, or eps converted with Ghostscript) */
  base64?: string
  converted_with?: string
}

export interface SeparationSave {
  name: string
  settings: SeparationSettings
  detected_colors: DetectedColor[]
  plate_count: number
  ink_count: number
  has_underbase: boolean
}

export interface FilmExport {
  pages: { name: string; svg: string; width_in: number; height_in: number }[]
  /** one PDF with a page per screen, one PDF per screen, or PNGs (rendered in the window) */
  mode: 'pdf' | 'pdfs' | 'png'
  pngs?: { name: string; base64: string }[]
  /** small composite preview, PNG base64, kept as the job's thumbnail */
  thumbnail?: string
}

export interface ImprintTarget {
  kind: 'quote' | 'invoice'
  id: number
  imprint_uid: string
}

export const SOURCE_EXTENSIONS: Record<string, SourceKind> = { svg: 'svg', pdf: 'pdf', ai: 'ai', eps: 'eps' }

type TargetRow = { id: number; number: string; customer_name: string; job_name: string; archived_at: string | null }

/**
 * Documents a separation can be linked to: the ones linkSeparation accepts (isEditable /
 * isInvoiceEditable). List rows carry no sent_at, but an unsent, non-void invoice is always a
 * draft (decision 75), so "draft and not archived" is the same test for both.
 */
export function linkTargets(quotes: (TargetRow & Pick<QuoteListRow, 'status'>)[], invoices: (TargetRow & Pick<InvoiceListRow, 'status'>)[]): { value: string; label: string }[] {
  const label = (d: TargetRow) => `${d.number} · ${d.customer_name || 'No customer'}${d.job_name ? ` · ${d.job_name}` : ''}`
  return [
    ...quotes.filter((q) => q.status === 'draft' && !q.archived_at).map((q) => ({ value: `quote:${q.id}`, label: label(q) })),
    ...invoices.filter((i) => i.status === 'draft' && !i.archived_at).map((i) => ({ value: `invoice:${i.id}`, label: label(i) }))
  ]
}
