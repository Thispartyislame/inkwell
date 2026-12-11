/**
 * Saved products (decision 102): non-garment things the shop sells often, priced by the piece
 * with optional quantity price breaks. Quotes and invoices copy a product into an item line.
 * All money is integer cents; margins are basis points.
 */
import { z } from 'zod'
import { BP_PER_UNIT, divRound, formatMoney, roundToStep, type Cents } from './money'
import { marginBp } from './pricing/garment'
import { ITEM_CATEGORIES } from './quote'
import type { Settings } from './schemas'

const cents = z.number().int('Must be whole cents').min(0, 'Can’t be negative')

export const PriceBreakSchema = z.object({
  min_qty: z.number().int('Quantities are whole numbers').min(1, 'Quantity breaks start at 1').max(1_000_000),
  unit_price_cents: cents
})
export type PriceBreak = z.infer<typeof PriceBreakSchema>

export const MAX_PRICE_BREAKS = 20

/** Sorted by quantity; the first break must start at 1 and no quantity may repeat. */
export const PriceBreaksSchema = z
  .array(PriceBreakSchema)
  .min(1, 'Add a price')
  .max(MAX_PRICE_BREAKS, `At most ${MAX_PRICE_BREAKS} price breaks`)
  .transform((b) => [...b].sort((x, y) => x.min_qty - y.min_qty))
  .superRefine((b, ctx) => {
    if (b[0].min_qty !== 1) ctx.addIssue({ code: 'custom', message: 'The first price break must start at 1', path: [0, 'min_qty'] })
    for (let i = 1; i < b.length; i++)
      if (b[i].min_qty === b[i - 1].min_qty) ctx.addIssue({ code: 'custom', message: `Two price breaks start at ${b[i].min_qty}`, path: [i, 'min_qty'] })
  })

const text = (max: number) => z.string().max(max)

export const ProductSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1, 'Name is required').max(200),
  category: z.enum(ITEM_CATEGORIES),
  description: text(1000),
  decoration: text(200),
  supplier: z.string().trim().max(100),
  sku: z.string().trim().max(60),
  unit_cost_cents: cents.nullable(),
  price_breaks: PriceBreaksSchema,
  taxable: z.boolean(),
  notes: text(5000)
})
export type ProductInput = z.input<typeof ProductSchema>
export type ProductData = z.output<typeof ProductSchema>
export interface Product extends Omit<ProductData, 'id'> {
  id: number
  archived_at: string | null
  created_at: string
  updated_at: string
}

export interface ProductFilter {
  search?: string
  category?: string
  includeArchived?: boolean
  /** only archived products */
  archivedOnly?: boolean
}

/** What `products.remove` did: deleted a never-used product, or archived one that is on documents. */
export interface ProductRemoveResult {
  action: 'deleted' | 'archived'
  /** quote and invoice item lines that came from the product */
  uses: number
}

export const EMPTY_PRODUCT: ProductInput = {
  name: '',
  category: 'drinkware',
  description: '',
  decoration: '',
  supplier: '',
  sku: '',
  unit_cost_cents: null,
  price_breaks: [{ min_qty: 1, unit_price_cents: 0 }],
  taxable: true,
  notes: ''
}

/** The break that applies to a quantity: the last one whose minimum is at or below it (the first for qty < 1). */
export function breakForQty(breaks: readonly PriceBreak[], qty: number): PriceBreak {
  if (!breaks.length) throw new RangeError('No price breaks')
  const sorted = [...breaks].sort((a, b) => a.min_qty - b.min_qty)
  let hit = sorted[0]
  for (const b of sorted) if (b.min_qty <= qty) hit = b
  return hit
}

/** Unit price for a quantity from the price breaks. */
export const priceForQty = (breaks: readonly PriceBreak[], qty: number): Cents => breakForQty(breaks, qty).unit_price_cents

const STEP: Record<Settings['rounding_mode'], number> = { cent: 1, nickel: 5, quarter: 25 }
export const MAX_TARGET_MARGIN_BP = 9500

/**
 * Sell price that makes `targetMarginBp` of the price profit: cost ÷ (1 − margin), rounded
 * half up to the cent and then to the shop's rounding mode (nearest nickel / quarter), but
 * never below the cost. Margins must be 0 to under 95%.
 */
export function priceFromMargin(costCents: Cents, targetMarginBp: number, rounding: Settings['rounding_mode'] = 'cent'): Cents {
  if (!Number.isSafeInteger(costCents) || costCents < 0) throw new RangeError('Cost must be whole cents')
  if (!Number.isSafeInteger(targetMarginBp) || targetMarginBp < 0 || targetMarginBp >= MAX_TARGET_MARGIN_BP) throw new RangeError('Target margin must be 0% to under 95%')
  if (costCents === 0) return 0
  const step = STEP[rounding]
  const price = roundToStep(divRound(costCents * BP_PER_UNIT, BP_PER_UNIT - targetMarginBp), step)
  // Rounding to the nearest nickel/quarter may go a little under the target, but never under
  // the cost (a 3¢ cost must not become a $0.00 price): then take the next step up.
  return price >= costCents ? price : Math.ceil(costCents / step) * step
}

/**
 * Fill every break's price from the cost: the first break gets `targetMarginBp`, each later
 * break `stepDownBp` less (never below 0), so larger quantities get a lower price.
 */
export function fillBreaksFromMargin(breaks: readonly PriceBreak[], costCents: Cents, targetMarginBp: number, stepDownBp: number, rounding: Settings['rounding_mode']): PriceBreak[] {
  return [...breaks]
    .sort((a, b) => a.min_qty - b.min_qty)
    .map((b, i) => ({ ...b, unit_price_cents: priceFromMargin(costCents, Math.max(0, targetMarginBp - i * Math.max(0, stepDownBp)), rounding) }))
}

/** Lowest and highest unit price over the breaks. */
export function priceRange(breaks: readonly PriceBreak[]): { min: Cents; max: Cents } {
  const p = breaks.map((b) => b.unit_price_cents)
  return { min: Math.min(...p), max: Math.max(...p) }
}

/** "$4.50" for one price, "from $3.25" when breaks lower it. */
export function priceLabel(breaks: readonly PriceBreak[]): string {
  if (!breaks.length) return '–'
  const { min, max } = priceRange(breaks)
  return min === max ? formatMoney(min) : `from ${formatMoney(min)}`
}

/** Margin range (bp) over the breaks; null without a cost or a price. */
export function marginRange(costCents: Cents | null, breaks: readonly PriceBreak[]): { min: number; max: number } | null {
  if (costCents == null || !breaks.length) return null
  const m = breaks.map((b) => marginBp(costCents, b.unit_price_cents)).filter((x): x is number => x != null)
  if (!m.length) return null
  return { min: Math.min(...m), max: Math.max(...m) }
}
