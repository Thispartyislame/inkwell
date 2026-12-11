import { ArrowDown, ArrowUp, BookmarkPlus, Link2, Package, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { bpToPercentString, formatMoney } from '@shared/money'
import { breakPrice, isPriceManual, linkItem, productFromItem, productUpdateFromItem, resetItemPrice, setItemPrice, setItemQty } from '@shared/product-items'
import type { Product } from '@shared/products'
import type { ItemBreakdown } from '@shared/pricing/types'
import { ITEM_CATEGORIES, ITEM_CATEGORY_LABELS, type QuoteItem } from '@shared/quote'
import { useAsync, useToast } from '../../components/toast'
import { Button, Checkbox, ConfirmDialog, cx, Input, IntInput, MoneyInput, Select } from '../../components/ui'
import { api } from '../../lib/api'
import { useInvalidate } from '../../lib/queries'

const NAME_HINTS: Partial<Record<QuoteItem['category'], string>> = {
  drinkware: 'e.g. 16 oz pint glass',
  promo: 'e.g. Koozie, sticker, pen',
  hat: 'e.g. Richardson 112 trucker',
  art: 'e.g. Custom pedal art',
  design: 'e.g. Logo design',
  service: 'e.g. Art setup, fold & bag'
}

/** One product / item line: category, name, description, decoration, qty, price, optional cost. */
export function ItemCard({
  item,
  index,
  count,
  ib,
  onChange,
  onRemove,
  onMove,
  focusQty
}: {
  item: QuoteItem
  index: number
  count: number
  ib: ItemBreakdown | undefined
  onChange: (x: QuoteItem) => void
  onRemove: () => void
  onMove: (dir: -1 | 1) => void
  /** just added from a saved product: put the cursor in Qty */
  focusQty?: boolean
}) {
  const set = <K extends keyof QuoteItem>(k: K, v: QuoteItem[K]) => onChange({ ...item, [k]: v })
  const ref = useRef<HTMLElement>(null)
  const run = useAsync()
  const toast = useToast()
  const invalidate = useInvalidate()
  const [updating, setUpdating] = useState<Product | null>(null)
  const [saving, setSaving] = useState(false)
  const manual = isPriceManual(item)
  const linked = item.product_id != null

  useEffect(() => {
    if (!focusQty) return
    // after the picker dialog has handed focus back
    const t = setTimeout(() => ref.current?.querySelector<HTMLInputElement>('input[aria-label="Item quantity"]')?.focus(), 60)
    return () => clearTimeout(t)
  }, [focusQty])

  /** "Save as product": a new product from this line, or (linked) update that product after a confirm. */
  const saveAsProduct = async () => {
    if (!item.name.trim()) return toast.error(new Error('Give the item a name first'))
    setSaving(true)
    try {
      // a linked product that was deleted since: save a new one
      const existing = linked ? await api.products.get(item.product_id!).catch(() => null) : null
      if (existing) return setUpdating(existing)
      const p = await run(() => api.products.save(productFromItem(item)), `Saved “${item.name.trim()}” to your products`)
      if (p) {
        onChange(linkItem(item, p))
        await invalidate('products')
      }
    } finally {
      setSaving(false)
    }
  }
  const updateProduct = async (p: Product) => {
    const saved = await run(() => api.products.save(productUpdateFromItem(p, item)), `Updated “${item.name.trim()}” in your products`)
    if (saved) {
      onChange(linkItem(item, saved))
      await invalidate('products')
    }
  }
  const total = ib?.total_cents ?? item.qty * item.unit_price_cents
  const label = item.name.trim() || 'New item'
  return (
    <section ref={ref} className="rounded-lg border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900" aria-label={`Product item ${index + 1}`}>
      <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-2 dark:border-slate-800">
        <span className="flex size-6 items-center justify-center rounded-full bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          <Package className="size-3.5" />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">
          {label}
          <span className="font-normal text-slate-500"> · {ITEM_CATEGORY_LABELS[item.category]}</span>
        </span>
        <span className="text-sm font-semibold tabular">{formatMoney(total)}</span>
        <div className="ml-2 flex items-center">
          <Button size="sm" variant="ghost" busy={saving} icon={<BookmarkPlus className="size-3.5" />} title={linked ? 'Update the saved product from this item' : 'Save this item as a product for later quotes and invoices'} aria-label={`Save ${label} as product`} onClick={() => void saveAsProduct()}>
            Save as product
          </Button>
          <Button size="sm" variant="ghost" title="Move up" aria-label={`Move ${label} up`} disabled={index === 0} onClick={() => onMove(-1)}>
            <ArrowUp className="size-3.5" />
          </Button>
          <Button size="sm" variant="ghost" title="Move down" aria-label={`Move ${label} down`} disabled={index === count - 1} onClick={() => onMove(1)}>
            <ArrowDown className="size-3.5" />
          </Button>
          <Button size="sm" variant="ghost" title="Remove item" aria-label={`Remove ${label}`} onClick={onRemove}>
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </header>
      <div className="flex flex-col gap-2 p-4">
        <div className="grid grid-cols-[9.5rem_minmax(0,1fr)_5rem_7rem_7rem_auto] items-end gap-2">
          <label className="flex flex-col gap-0.5">
            <span className="text-[11px] font-medium text-slate-500">Category</span>
            <Select className="h-9 text-xs" value={item.category} aria-label="Item category" onChange={(e) => set('category', e.target.value as QuoteItem['category'])}>
              {ITEM_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {ITEM_CATEGORY_LABELS[c]}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="text-[11px] font-medium text-slate-500">Name</span>
            <Input value={item.name} autoFocus={!item.name} invalid={!item.name.trim()} placeholder={NAME_HINTS[item.category] ?? 'What is it?'} aria-label="Item name" onChange={(e) => set('name', e.target.value)} />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="text-[11px] font-medium text-slate-500">Qty</span>
            <IntInput value={item.qty} invalid={item.qty < 1} aria-label="Item quantity" onChange={(v) => onChange(setItemQty(item, v))} />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="text-[11px] font-medium text-slate-500">Price each</span>
            <MoneyInput value={item.unit_price_cents} aria-label="Item price each" onChange={(v) => onChange(setItemPrice(item, v))} />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="text-[11px] font-medium text-slate-500">Your cost each</span>
            <MoneyInput nullable value={item.unit_cost_cents} placeholder="optional" aria-label="Item cost each" onChange={(v) => set('unit_cost_cents', (v as number | null) ?? null)} />
          </label>
          <Checkbox className="pb-2 text-xs" checked={item.taxable} onChange={(v) => set('taxable', v)} label="Taxable" />
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,20rem)] gap-2">
          <Input value={item.description} placeholder="Description (shown on the quote)" aria-label="Item description" onChange={(e) => set('description', e.target.value)} />
          <Input value={item.decoration} placeholder="Decoration, e.g. 1-color print, 1 side" aria-label="Item decoration" onChange={(e) => set('decoration', e.target.value)} />
        </div>
        <div className="flex items-center justify-end gap-4 text-xs text-slate-500 tabular">
          {linked && (
            <span className="mr-auto inline-flex items-center gap-1 text-slate-400" title={item.price_breaks && item.price_breaks.length > 1 ? `Price breaks: ${item.price_breaks.map((b) => `${b.min_qty}+ ${formatMoney(b.unit_price_cents)}`).join(', ')}` : undefined}>
              <Link2 className="size-3" />
              From saved product
            </span>
          )}
          {manual && (
            <span className={cx('inline-flex items-center gap-1 text-amber-700 dark:text-amber-400', !linked && 'mr-auto')}>
              Price set by hand ·
              <button type="button" className="inline-flex items-center gap-0.5 underline decoration-dotted underline-offset-2 hover:text-amber-900 dark:hover:text-amber-200" title={`Product price for ${item.qty}: ${formatMoney(breakPrice(item) ?? 0)}`} onClick={() => onChange(resetItemPrice(item))}>
                <RotateCcw className="size-3" />
                reset to product price
              </button>
            </span>
          )}
          <span>
            {item.qty} × {formatMoney(item.unit_price_cents)} = <strong className="text-slate-800 dark:text-slate-200">{formatMoney(total)}</strong>
          </span>
          {ib?.cost_cents != null && (
            <>
              <span>Cost {formatMoney(ib.cost_cents)}</span>
              <span className={cx(ib.margin_bp != null && ib.margin_bp < 2500 && 'text-amber-600')}>Margin {ib.margin_bp == null ? '–' : `${bpToPercentString(ib.margin_bp)}%`}</span>
            </>
          )}
          {!item.taxable && <span>Not taxed</span>}
        </div>
      </div>
      <ConfirmDialog open={updating != null} onOpenChange={(o) => !o && setUpdating(null)} title="Update saved product?" confirmLabel="Update product" onConfirm={() => (updating ? updateProduct(updating) : undefined)}>
        {updating && (
          <>
            <p>
              “{updating.name}”{updating.archived_at ? ' (archived)' : ''} in Catalog → Products gets this item’s name, category, description, decoration, cost and taxable setting
              {updating.price_breaks.length > 1 ? `. Its ${updating.price_breaks.length} price breaks stay as they are.` : `, and its price becomes ${formatMoney(item.unit_price_cents)}.`}
            </p>
            <p className="mt-2">Quotes and invoices already made don’t change.</p>
          </>
        )}
      </ConfirmDialog>
    </section>
  )
}
