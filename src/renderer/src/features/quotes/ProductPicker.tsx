import { Package } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router'
import { formatMoney } from '@shared/money'
import { productMatches } from '@shared/product-items'
import { priceLabel, type Product } from '@shared/products'
import { ITEM_CATEGORY_LABELS } from '@shared/quote'
import { cx, Dialog, Input, Loading, Notice } from '../../components/ui'
import { errorMessage } from '../../lib/api'
import { useProducts } from '../../lib/queries'

/**
 * "From saved products…": type to filter, arrows to move, Enter (or click) to add. Archived
 * products are never offered (decision 111).
 */
export function ProductPickerDialog({ open, onOpenChange, onPick }: { open: boolean; onOpenChange: (v: boolean) => void; onPick: (p: Product) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Add from saved products" description="The item gets a copy of the product; edit it freely on this document.">
      {open && <PickerBody onPick={(p) => (onPick(p), onOpenChange(false))} />}
    </Dialog>
  )
}

function PickerBody({ onPick }: { onPick: (p: Product) => void }) {
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const { data, isLoading, isError, error } = useProducts({})
  const listId = useId()
  const listRef = useRef<HTMLUListElement>(null)
  const shown = (data ?? []).filter((p) => !p.archived_at && productMatches(p, q, ITEM_CATEGORY_LABELS[p.category]))

  const inputRef = useRef<HTMLInputElement>(null)
  // the menu that opened the picker may hand focus back late; take it once mounted
  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 30)
    return () => clearTimeout(t)
  }, [])
  useEffect(() => setActive(0), [q])
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  return (
    <div className="flex flex-col gap-3">
      <Input
        ref={inputRef}
        autoFocus
        role="combobox"
        aria-expanded
        aria-controls={listId}
        aria-activedescendant={shown[active] ? `${listId}-${shown[active].id}` : undefined}
        aria-label="Search saved products"
        placeholder="Type to search name, SKU, supplier…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setActive((a) => Math.min(a + 1, shown.length - 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActive((a) => Math.max(a - 1, 0))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            if (shown[active]) onPick(shown[active])
          }
        }}
      />
      {isLoading ? (
        <Loading />
      ) : isError ? (
        <Notice tone="red">Couldn’t load saved products: {errorMessage(error)}</Notice>
      ) : !data?.length ? (
        <p className="py-6 text-center text-sm text-slate-500">
          No saved products yet. Add mugs, pint glasses, promo items and services in{' '}
          <Link to="/catalog/products" className="text-accent underline">
            Catalog → Products
          </Link>
          , or use “Save as product” on an item.
        </p>
      ) : (
        <ul id={listId} ref={listRef} role="listbox" aria-label="Saved products" className="-mx-1 max-h-80 overflow-y-auto">
          {shown.length === 0 && <li className="px-3 py-6 text-center text-sm text-slate-500">No products match “{q.trim()}”</li>}
          {shown.map((p, i) => (
            <li
              key={p.id}
              id={`${listId}-${p.id}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault()
                onPick(p)
              }}
              className={cx('flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm', i === active && 'bg-slate-100 dark:bg-slate-800')}
            >
              <Package className="size-4 shrink-0 text-slate-400" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{p.name}</span>
                <span className="block truncate text-xs text-slate-500">{[ITEM_CATEGORY_LABELS[p.category], p.sku, p.decoration || p.description].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="shrink-0 text-right tabular">
                <span className="block font-medium">{priceLabel(p.price_breaks)}</span>
                {p.price_breaks.length > 1 && <span className="block text-xs text-slate-500">{p.price_breaks.map((b) => `${b.min_qty}+ ${formatMoney(b.unit_price_cents)}`).join(' · ')}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-slate-500">↑ ↓ to move · Enter to add · Esc to close</p>
    </div>
  )
}
