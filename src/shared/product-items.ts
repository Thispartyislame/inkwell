/**
 * Item lines and saved products (decisions 111–112): picking a product copies it into a line
 * (a snapshot, including its price breaks), quantity changes re-apply the matching break until
 * the price is typed by hand, and an item line can be saved as a product.
 */
import { EMPTY_PRODUCT, priceForQty, type PriceBreak, type Product, type ProductInput } from './products'
import { newUid, type QuoteItem } from './quote'

/** A new item line copied from a saved product, priced for `qty` from its price breaks. */
export function itemFromProduct(p: Product, qty = 1, uid: string = newUid()): QuoteItem {
  const breaks = p.price_breaks.map((b) => ({ ...b }))
  return {
    uid,
    category: p.category,
    name: p.name,
    description: p.description,
    decoration: p.decoration,
    qty,
    unit_price_cents: priceForQty(breaks, qty),
    unit_cost_cents: p.unit_cost_cents,
    taxable: p.taxable,
    product_id: p.id,
    price_breaks: breaks,
    price_manual: false
  }
}

/** Whether quantity changes re-apply the line's price breaks (it has them and the price wasn't typed by hand). */
export const followsBreaks = (x: Pick<QuoteItem, 'price_breaks' | 'price_manual'>): x is typeof x & { price_breaks: PriceBreak[] } => !!x.price_breaks?.length && !x.price_manual

/** The price was typed by hand on a line that has price breaks (shows "reset to product price"). */
export const isPriceManual = (x: Pick<QuoteItem, 'price_breaks' | 'price_manual'>) => !!x.price_breaks?.length && !!x.price_manual

/** Change the quantity; the price follows the breaks unless it was set by hand. */
export function setItemQty(x: QuoteItem, qty: number): QuoteItem {
  if (!followsBreaks(x) || qty < 1) return { ...x, qty }
  return { ...x, qty, unit_price_cents: priceForQty(x.price_breaks, qty) }
}

/** Type a price by hand: on a line with price breaks this stops quantity changes from moving it. */
export function setItemPrice(x: QuoteItem, cents: number): QuoteItem {
  if (cents === x.unit_price_cents) return x
  return { ...x, unit_price_cents: cents, price_manual: !!x.price_breaks?.length }
}

/** Back to the price break for the current quantity. */
export function resetItemPrice(x: QuoteItem): QuoteItem {
  if (!x.price_breaks?.length) return { ...x, price_manual: false }
  return { ...x, price_manual: false, unit_price_cents: priceForQty(x.price_breaks, Math.max(1, x.qty)) }
}

/** The price the product's breaks give for this line's quantity (null without breaks). */
export const breakPrice = (x: Pick<QuoteItem, 'price_breaks' | 'qty'>): number | null => (x.price_breaks?.length ? priceForQty(x.price_breaks, Math.max(1, x.qty)) : null)

/** A new saved product from an item line: one unit price, the line's price. */
export function productFromItem(x: QuoteItem): ProductInput {
  return {
    ...EMPTY_PRODUCT,
    name: x.name.trim(),
    category: x.category,
    description: x.description,
    decoration: x.decoration,
    unit_cost_cents: x.unit_cost_cents,
    price_breaks: [{ min_qty: 1, unit_price_cents: x.unit_price_cents }],
    taxable: x.taxable
  }
}

/**
 * Update a saved product from an item line: name, category, description, decoration, cost and
 * taxable come from the line; a product with one unit price takes the line's price, one with
 * price breaks keeps its breaks. Supplier, SKU and notes stay.
 */
export function productUpdateFromItem(p: Product, x: QuoteItem): ProductInput {
  return {
    id: p.id,
    name: x.name.trim(),
    category: x.category,
    description: x.description,
    decoration: x.decoration,
    supplier: p.supplier,
    sku: p.sku,
    unit_cost_cents: x.unit_cost_cents,
    price_breaks: p.price_breaks.length > 1 ? p.price_breaks : [{ min_qty: 1, unit_price_cents: x.unit_price_cents }],
    taxable: x.taxable,
    notes: p.notes
  }
}

/** Link a line to a (just saved) product: copy its breaks; the price counts as set by hand if it differs from the break. */
export function linkItem(x: QuoteItem, p: Product): QuoteItem {
  const breaks = p.price_breaks.map((b) => ({ ...b }))
  return { ...x, product_id: p.id, price_breaks: breaks, price_manual: x.unit_price_cents !== priceForQty(breaks, Math.max(1, x.qty)) }
}

/** Case-insensitive "every word somewhere" match for the saved-product picker. */
export function productMatches(p: Pick<Product, 'name' | 'sku' | 'supplier' | 'description' | 'decoration' | 'category'>, query: string, categoryLabel = ''): boolean {
  const hay = [p.name, p.sku, p.supplier, p.description, p.decoration, p.category, categoryLabel].join(' ').toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w))
}
