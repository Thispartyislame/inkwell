import type Database from 'better-sqlite3'
import { ProductSchema, type Product, type ProductFilter, type ProductInput, type ProductRemoveResult } from '@shared/products'
import { NotFoundError, parseOrThrow } from '../errors'
import { fromRow, insert, likePattern, now, toRow, update } from '../rows'

const SPEC = { bool: ['taxable'], json: ['price_breaks'] } as const

export function getProduct(db: Database.Database, id: number): Product {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as Record<string, unknown> | undefined
  if (!row) throw new NotFoundError('Product', id)
  return fromRow<Product>(row, SPEC)
}

export function listProducts(db: Database.Database, f: ProductFilter = {}): Product[] {
  const where: string[] = []
  const params: Record<string, unknown> = {}
  if (f.archivedOnly) where.push('archived_at IS NOT NULL')
  else if (!f.includeArchived) where.push('archived_at IS NULL')
  if (f.category) {
    where.push('category = @cat')
    params.cat = f.category
  }
  const q = f.search?.trim()
  if (q) {
    // every word must match somewhere: "pint 16oz"
    q.split(/\s+/).forEach((w, i) => {
      params[`w${i}`] = likePattern(w)
      where.push(`(${['name', 'sku', 'supplier', 'description', 'decoration'].map((c) => `${c} LIKE @w${i} ESCAPE '\\'`).join(' OR ')})`)
    })
  }
  return (
    db.prepare(`SELECT * FROM products ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY name COLLATE NOCASE, id`).all(params) as Record<string, unknown>[]
  ).map((r) => fromRow<Product>(r, SPEC))
}

export function saveProduct(db: Database.Database, input: ProductInput): Product {
  const p = parseOrThrow(ProductSchema, input)
  return db.transaction(() => {
    if (p.id) {
      getProduct(db, p.id)
      update(db, 'products', p.id, toRow(p, SPEC))
      return getProduct(db, p.id)
    }
    return getProduct(db, insert(db, 'products', toRow(p, SPEC)))
  })()
}

export function duplicateProduct(db: Database.Database, id: number): Product {
  const { id: _id, created_at: _c, updated_at: _u, archived_at: _a, ...rest } = getProduct(db, id)
  return getProduct(db, insert(db, 'products', toRow({ ...rest, name: `${rest.name} (copy)`.slice(0, 200) }, SPEC)))
}

export function setProductArchived(db: Database.Database, id: number, archived: boolean): Product {
  getProduct(db, id)
  db.prepare('UPDATE products SET archived_at = ?, updated_at = ? WHERE id = ?').run(archived ? now() : null, now(), id)
  return getProduct(db, id)
}

/** Quote and invoice item lines that came from this product (any status, incl. archived documents). */
export function productUses(db: Database.Database, id: number): number {
  const r = db
    .prepare('SELECT (SELECT COUNT(*) FROM quote_items WHERE product_id = @id) + (SELECT COUNT(*) FROM invoice_items WHERE product_id = @id) AS n')
    .get({ id }) as { n: number }
  return r.n
}

/** Delete a product nobody used; a product that is on any quote or invoice is archived instead. */
export function removeProduct(db: Database.Database, id: number): ProductRemoveResult {
  return db.transaction((): ProductRemoveResult => {
    getProduct(db, id)
    const uses = productUses(db, id)
    if (uses > 0) {
      setProductArchived(db, id, true)
      return { action: 'archived', uses }
    }
    db.prepare('DELETE FROM products WHERE id = ?').run(id)
    return { action: 'deleted', uses: 0 }
  })()
}
