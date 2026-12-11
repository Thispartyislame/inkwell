import * as Menu from '@radix-ui/react-dropdown-menu'
import { ChevronDown, FilePlus2, Package, PackageSearch, Plus } from 'lucide-react'
import { useState } from 'react'
import { itemFromProduct } from '@shared/product-items'
import type { QuoteBreakdown } from '@shared/pricing/types'
import { newItem, newLine, type FrozenPricing, type PricedDoc } from '@shared/quote'
import { useToast } from '../../components/toast'
import { Button, ConfirmDialog } from '../../components/ui'
import { ItemCard } from './ItemCard'
import { ProductPickerDialog } from './ProductPicker'
import { cloneLine, LineItemCard } from './LineItemCard'

/** Garment line items and product items on a quote or invoice, with add / duplicate / move / remove. */
export function LineItemsEditor<E extends PricedDoc>({ edit, update, breakdown, pricing }: { edit: E; update: (fn: (e: E) => E) => void; breakdown: QuoteBreakdown; pricing: FrozenPricing }) {
  const toast = useToast()
  const [removing, setRemoving] = useState<number | null>(null)
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const setLines = (fn: (lines: E['lines']) => E['lines']) => update((e) => ({ ...e, lines: fn(e.lines) }))
  const setItems = (fn: (items: E['items']) => E['items']) => update((e) => ({ ...e, items: fn(e.items ?? []) }))
  const items = edit.items ?? []
  const lineWarnings = (uid: string) => breakdown.warnings.filter((w) => w.line_uid === uid && w.code !== 'unit_override' && w.code !== 'no_quantity')
  return (
    <>
      {edit.lines.map((l, i) => (
        <LineItemCard
          key={l.uid}
          line={l}
          index={i}
          count={edit.lines.length}
          lb={breakdown.lines[i]}
          warnings={lineWarnings(l.uid)}
          base={pricing.base}
          customerMatrixId={pricing.customer?.pricing_matrix_id ?? null}
          onChange={(x) => setLines((ls) => ls.map((y, j) => (j === i ? x : y)))}
          onDuplicate={() => setLines((ls) => [...ls.slice(0, i + 1), cloneLine(l), ...ls.slice(i + 1)])}
          onRemove={() => (l.sizes.some((s) => s.qty > 0) ? setRemoving(i) : setLines((ls) => ls.filter((_, j) => j !== i)))}
          onMove={(dir) =>
            setLines((ls) => {
              const next = [...ls]
              ;[next[i], next[i + dir]] = [next[i + dir], next[i]]
              return next
            })
          }
          onApplyImprintsToAll={() => {
            setLines((ls) =>
              ls.map((y, j) =>
                j === i
                  ? y
                  : { ...y, imprints: l.imprints.map((imp) => ({ ...cloneLine({ ...l, imprints: [imp] }).imprints[0], underbase: imp.method === 'screen' && imp.underbase_source === 'auto' ? y.is_dark : imp.underbase })) }
              )
            )
            toast.success(`Imprints copied to ${edit.lines.length - 1} other line${edit.lines.length > 2 ? 's' : ''}`)
          }}
        />
      ))}
      {items.map((x, i) => (
        <ItemCard
          key={x.uid}
          item={x}
          index={i}
          count={items.length}
          ib={breakdown.items?.[i]}
          focusQty={x.uid === picked}
          onChange={(y) => setItems((xs) => xs.map((z, j) => (j === i ? y : z)))}
          onRemove={() => setItems((xs) => xs.filter((_, j) => j !== i))}
          onMove={(dir) =>
            setItems((xs) => {
              const next = [...xs]
              ;[next[i], next[i + dir]] = [next[i + dir], next[i]]
              return next
            })
          }
        />
      ))}
      <div className="flex flex-wrap gap-2 self-start">
        <Button icon={<Plus className="size-4" />} onClick={() => setLines((ls) => [...ls, newLine()])}>
          Add line item
        </Button>
        <Menu.Root>
          <Menu.Trigger asChild>
            <Button icon={<Package className="size-4" />} title="Mugs, pint glasses, promo products, hats sold by the piece, art and design work">
              Add item
              <ChevronDown className="-mr-1 size-3.5 text-slate-400" />
            </Button>
          </Menu.Trigger>
          <Menu.Portal>
            {/* no focus return to the trigger, and both actions run once the menu has closed, so the
                new item's name field or the picker's search keeps the focus */}
            <Menu.Content align="start" sideOffset={4} onCloseAutoFocus={(e) => e.preventDefault()} className="z-50 min-w-56 rounded-lg border border-slate-200 bg-white p-1 shadow-xl dark:border-slate-700 dark:bg-slate-900">
              <Menu.Item onSelect={() => setTimeout(() => setPicking(true))} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-slate-100 dark:data-[highlighted]:bg-slate-800">
                <PackageSearch className="size-4" />
                From saved products…
              </Menu.Item>
              <Menu.Item onSelect={() => setTimeout(() => setItems((xs) => [...xs, newItem()]))} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-slate-100 dark:data-[highlighted]:bg-slate-800">
                <FilePlus2 className="size-4" />
                Blank item
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </div>
      <ProductPickerDialog open={picking} onOpenChange={setPicking} onPick={(p) => {
          const x = itemFromProduct(p)
          setPicked(x.uid)
          setItems((xs) => [...xs, x])
        }}
      />
      <ConfirmDialog open={removing != null} onOpenChange={(o) => !o && setRemoving(null)} title="Remove line item?" danger confirmLabel="Remove" onConfirm={() => setLines((ls) => ls.filter((_, j) => j !== removing))}>
        This line has quantities entered. It will be removed.
      </ConfirmDialog>
    </>
  )
}
