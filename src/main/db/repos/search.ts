import type Database from 'better-sqlite3'
import type { SearchResult } from '@shared/ipc'
import { priceLabel } from '@shared/products'
import { ITEM_CATEGORY_LABELS } from '@shared/quote'
import { customerDisplayName } from '@shared/schemas'
import { likePattern } from '../rows'
import { listCustomers } from './customers'
import { listGarments } from './garments'
import { listProducts } from './products'
import { listQuotes } from './quotes'
import { listInvoices } from './invoices'

interface ItemHit {
  id: number
  number: string
  job_name: string
  status: string
  item_name: string
  company_name: string | null
  first_name: string | null
  last_name: string | null
}

/**
 * Quotes or invoices with an item line whose name, description or decoration has every word of
 * the query (decision 113). Same visibility as the lists: not archived, latest quote revisions.
 */
function itemHits(db: Database.Database, kind: 'quote' | 'invoice', q: string, limit: number): ItemHit[] {
  const words = q.split(/\s+/).filter(Boolean).slice(0, 8)
  if (!words.length) return []
  const params: Record<string, unknown> = { limit }
  const conds = words.map((w, i) => {
    params[`w${i}`] = likePattern(w)
    return `(${['x.name', 'x.description', 'x.decoration'].map((c) => `${c} LIKE @w${i} ESCAPE '\\'`).join(' OR ')})`
  })
  const t = kind === 'quote' ? 'quotes' : 'invoices'
  const visible = kind === 'quote' ? `d.archived_at IS NULL AND d.status <> 'superseded'` : 'd.archived_at IS NULL'
  // one row per document: the first matching line names the hit
  return db
    .prepare(
      `SELECT d.id, d.number, d.job_name, d.status, c.company_name, c.first_name, c.last_name,
         (SELECT x.name FROM ${kind}_items x WHERE x.${kind}_id = d.id AND ${conds.join(' AND ')} ORDER BY x.sort_order LIMIT 1) AS item_name
       FROM ${t} d LEFT JOIN customers c ON c.id = d.customer_id
       WHERE ${visible} AND EXISTS (SELECT 1 FROM ${kind}_items x WHERE x.${kind}_id = d.id AND ${conds.join(' AND ')})
       ORDER BY d.issued_on DESC, d.id DESC LIMIT @limit`
    )
    .all(params) as ItemHit[]
}

const hitName = (h: ItemHit) => (h.company_name != null || h.first_name != null ? customerDisplayName({ company_name: h.company_name ?? '', first_name: h.first_name ?? '', last_name: h.last_name ?? '' }) : '')

/** Merge direct matches with item-line matches (deduplicated, direct first), up to `limit`. */
function withItemHits(direct: SearchResult[], hits: ItemHit[], kind: 'quote' | 'invoice', limit: number): SearchResult[] {
  const seen = new Set(direct.map((r) => r.id))
  const extra = hits
    .filter((h) => !seen.has(h.id))
    .map<SearchResult>((h) => ({
      kind,
      id: h.id,
      title: `${h.number}${h.job_name ? ` · ${h.job_name}` : ''}`,
      subtitle: [`Item: ${h.item_name}`, hitName(h), h.status.replace('_', ' ')].filter(Boolean).join(' · ')
    }))
  return [...direct, ...extra].slice(0, limit)
}

/** Global search over invoices, quotes (incl. their item lines), customers, saved products and garments. */
export function globalSearch(db: Database.Database, query: string, limit = 8): SearchResult[] {
  const q = query.trim()
  if (!q) return []
  const customers = listCustomers(db, { search: q })
    .slice(0, limit)
    .map<SearchResult>((c) => ({
      kind: 'customer',
      id: c.id,
      title: customerDisplayName(c),
      subtitle: [c.company_name && `${c.first_name} ${c.last_name}`.trim(), c.email, c.phone].filter(Boolean).join(' · ')
    }))
  const garments = listGarments(db, { search: q })
    .slice(0, limit)
    .map<SearchResult>((g) => ({ kind: 'garment', id: g.id, title: `${g.brand} ${g.style_number}`.trim() || g.name, subtitle: g.name }))
  // archived products are found too (to restore them), after the active ones
  const products = listProducts(db, { search: q, includeArchived: true })
    .sort((a, b) => Number(!!a.archived_at) - Number(!!b.archived_at))
    .slice(0, limit)
    .map<SearchResult>((p) => ({
      kind: 'product',
      id: p.id,
      title: p.name,
      subtitle: ['Saved product', ITEM_CATEGORY_LABELS[p.category], priceLabel(p.price_breaks), p.archived_at && 'archived'].filter(Boolean).join(' · ')
    }))
  const quotes = listQuotes(db, { search: q })
    .slice(0, limit)
    .map<SearchResult>((x) => ({ kind: 'quote', id: x.id, title: `${x.number}${x.job_name ? ` · ${x.job_name}` : ''}`, subtitle: [x.customer_name, x.status].filter(Boolean).join(' · ') }))
  const invoices = listInvoices(db, { search: q })
    .slice(0, limit)
    .map<SearchResult>((x) => ({ kind: 'invoice', id: x.id, title: `${x.number}${x.job_name ? ` · ${x.job_name}` : ''}`, subtitle: [x.customer_name, x.status.replace('_', ' ')].filter(Boolean).join(' · ') }))
  return [
    ...withItemHits(invoices, itemHits(db, 'invoice', q, limit), 'invoice', limit),
    ...withItemHits(quotes, itemHits(db, 'quote', q, limit), 'quote', limit),
    ...customers,
    ...products,
    ...garments
  ]
}
