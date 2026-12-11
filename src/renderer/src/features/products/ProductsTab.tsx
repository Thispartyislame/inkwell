import { Archive, ArchiveRestore, Copy, Package, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { bpToPercentString, formatMoney } from '@shared/money'
import { marginRange, priceLabel, type Product } from '@shared/products'
import { ITEM_CATEGORIES, ITEM_CATEGORY_LABELS } from '@shared/quote'
import { useAsync, useToast } from '../../components/toast'
import { Badge, Button, Checkbox, EmptyState, Input, Loading, Notice, Select, Table, Td, Th } from '../../components/ui'
import { api, errorMessage } from '../../lib/api'
import { useInvalidate, useProducts } from '../../lib/queries'
import { ProductEditorDialog } from './ProductEditor'

function marginCell(p: Product): string {
  const r = marginRange(p.unit_cost_cents, p.price_breaks)
  if (!r) return '–'
  return r.min === r.max ? `${bpToPercentString(r.min)}%` : `${bpToPercentString(r.min)}–${bpToPercentString(r.max)}%`
}

/** Catalog → Products: saved non-garment products and services (decision 102). */
export function ProductsTab() {
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [archived, setArchived] = useState(false)
  const [editing, setEditing] = useState<Product | null | undefined>(undefined)
  const run = useAsync()
  const invalidate = useInvalidate()
  const { data, isLoading, isError, error, refetch } = useProducts({ search, category: category || undefined, includeArchived: archived })
  const filtered = !!(search.trim() || category)
  const toast = useToast()

  // ?open=<id> (from global search) or ?open=new (command palette) opens the editor
  const [params, setParams] = useSearchParams()
  const openParam = params.get('open')
  useEffect(() => {
    if (!openParam) return
    setParams({}, { replace: true })
    if (openParam === 'new') return setEditing(null)
    const id = Number(openParam)
    if (Number.isInteger(id) && id > 0)
      api.products
        .get(id)
        .then(setEditing)
        .catch((e) => toast.error(e))
  }, [openParam])

  const act = (fn: () => Promise<unknown>, msg: string) =>
    run(async () => {
      await fn()
      await invalidate('products')
    }, msg)

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input className="max-w-xs" placeholder="Search name, SKU, supplier…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search products" />
        <Select className="w-44" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Product category">
          <option value="">All categories</option>
          {ITEM_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {ITEM_CATEGORY_LABELS[c]}
            </option>
          ))}
        </Select>
        <Checkbox checked={archived} onChange={setArchived} label="Show archived" />
        <div className="flex-1" />
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing(null)}>
          New product
        </Button>
      </div>
      {isLoading ? (
        <Loading />
      ) : isError ? (
        <Notice tone="red">
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <span>Couldn’t load saved products: {errorMessage(error)}</span>
            <Button size="sm" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        </Notice>
      ) : !data?.length ? (
        <EmptyState
          icon={<Package className="size-8" />}
          title={filtered ? 'No products match' : archived ? 'No saved products' : 'No saved products yet'}
          action={
            !filtered && (
              <Button variant="primary" onClick={() => setEditing(null)}>
                Add a product
              </Button>
            )
          }
        >
          {filtered ? 'Try another search or category.' : 'Save mugs, pint glasses, promo items and art services you sell often, with your cost and quantity price breaks, so quotes and invoices take a click.'}
        </EmptyState>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Category</Th>
              <Th>Supplier</Th>
              <Th className="text-right">Cost</Th>
              <Th className="text-right">Price</Th>
              <Th className="text-right">Margin</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {data.map((p) => (
              <tr
                key={p.id}
                tabIndex={0}
                className="cursor-pointer hover:bg-slate-50 focus:bg-slate-50 focus:outline-none dark:hover:bg-slate-800/50 dark:focus:bg-slate-800/50"
                onClick={() => setEditing(p)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.target !== e.currentTarget) return
                  // otherwise the same Enter reaches the dialog's autofocused Name field and submits it
                  e.preventDefault()
                  setEditing(p)
                }}
              >
                <Td>
                  <div className="font-medium">
                    {p.name}
                    {p.archived_at && <Badge className="ml-2">Archived</Badge>}
                  </div>
                  <div className="max-w-md truncate text-xs text-slate-500">{[p.sku, p.decoration || p.description].filter(Boolean).join(' · ')}</div>
                </Td>
                <Td>{ITEM_CATEGORY_LABELS[p.category]}</Td>
                <Td className="text-slate-600 dark:text-slate-400">{p.supplier || '–'}</Td>
                <Td className="text-right text-slate-600 tabular dark:text-slate-400">{p.unit_cost_cents == null ? '–' : formatMoney(p.unit_cost_cents)}</Td>
                <Td className="text-right font-medium whitespace-nowrap tabular">
                  <span title={p.price_breaks.length > 1 ? p.price_breaks.map((b) => `${b.min_qty}+: ${formatMoney(b.unit_price_cents)}`).join('\n') : undefined}>{priceLabel(p.price_breaks)}</span>
                </Td>
                <Td className="text-right whitespace-nowrap tabular">{marginCell(p)}</Td>
                <Td className="text-right whitespace-nowrap">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Duplicate ${p.name}`}
                    title="Duplicate"
                    onClick={(e) => {
                      e.stopPropagation()
                      void run(async () => {
                        const d = await api.products.duplicate(p.id)
                        await invalidate('products')
                        setEditing(d)
                      }, 'Product duplicated')
                    }}
                  >
                    <Copy className="size-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${p.archived_at ? 'Restore' : 'Archive'} ${p.name}`}
                    title={p.archived_at ? 'Restore' : 'Archive'}
                    onClick={(e) => {
                      e.stopPropagation()
                      void act(() => (p.archived_at ? api.products.restore(p.id) : api.products.archive(p.id)), p.archived_at ? 'Product restored' : 'Product archived')
                    }}
                  >
                    {p.archived_at ? <ArchiveRestore className="size-3.5" /> : <Archive className="size-3.5" />}
                  </Button>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <ProductEditorDialog open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)} product={editing ?? null} onOpenProduct={setEditing} />
    </>
  )
}
