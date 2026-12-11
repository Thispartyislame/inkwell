import { Archive, ArchiveRestore, Copy, Plus, Trash2, Wand2, X } from 'lucide-react'
import { useState } from 'react'
import { bpToPercentString } from '@shared/money'
import { marginBp } from '@shared/pricing/garment'
import { EMPTY_PRODUCT, fillBreaksFromMargin, MAX_PRICE_BREAKS, MAX_TARGET_MARGIN_BP, ProductSchema, type PriceBreak, type Product, type ProductInput } from '@shared/products'
import { ITEM_CATEGORIES, ITEM_CATEGORY_LABELS, type ItemCategory } from '@shared/quote'
import { useAsync, useToast } from '../../components/toast'
import { Badge, Button, ConfirmDialog, Dialog, Field, IntInput, MoneyInput, PercentInput, Select, Switch, Textarea, TextField, cx } from '../../components/ui'
import { api } from '../../lib/api'
import { useForm } from '../../lib/form'
import { useInvalidate, useSettings } from '../../lib/queries'

const ROUNDING_LABEL = { cent: 'the cent', nickel: 'the nearest 5¢', quarter: 'the nearest 25¢' } as const

const editable = (p: Product): ProductInput => Object.fromEntries(Object.keys(EMPTY_PRODUCT).map((k) => [k, p[k as keyof Product]])) as ProductInput

/** Quantity for a new price break: 12 after 1, then double the last. */
const nextMin = (breaks: PriceBreak[]) => {
  const last = Math.max(...breaks.map((b) => b.min_qty))
  return last < 12 ? 12 : last * 2
}

const marginText = (cost: number | null, price: number) => {
  if (cost == null) return '–'
  const m = marginBp(cost, price)
  return m == null ? '–' : `${bpToPercentString(m)}%`
}

/**
 * Create / edit a saved product in a dialog. `product` null = new. Duplicate switches the
 * dialog to the copy (`onOpenProduct`); archive, restore and delete close it.
 */
export function ProductEditorDialog({ open, onOpenChange, product, onOpenProduct }: { open: boolean; onOpenChange: (v: boolean) => void; product: Product | null; onOpenProduct: (p: Product) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} wide title={product ? <span className="flex items-center gap-2">Edit product {product.archived_at && <Badge>Archived</Badge>}</span> : 'New product'} description="Saved products are copied into quotes and invoices; editing one never changes documents already made.">
      {open && <EditorBody key={product?.id ?? 'new'} product={product} close={() => onOpenChange(false)} onOpenProduct={onOpenProduct} />}
    </Dialog>
  )
}

function EditorBody({ product, close, onOpenProduct }: { product: Product | null; close: () => void; onOpenProduct: (p: Product) => void }) {
  const f = useForm<ProductInput>(product ? editable(product) : EMPTY_PRODUCT)
  const v = f.values
  const e = f.errors
  const run = useAsync()
  const toast = useToast()
  const invalidate = useInvalidate()
  const settings = useSettings()
  const rounding = settings.data?.rounding_mode ?? 'cent'
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<'single' | 'breaks'>(v.price_breaks.length > 1 ? 'breaks' : 'single')
  const [target, setTarget] = useState(5000)
  const [stepDown, setStepDown] = useState(0)
  const [deleting, setDeleting] = useState(false)
  const breaks = v.price_breaks
  const breakError = Object.entries(e).find(([k]) => k.startsWith('price_breaks'))?.[1]

  const setBreaks = (b: PriceBreak[]) => f.set('price_breaks', b)
  const setBreak = (i: number, patch: Partial<PriceBreak>) => setBreaks(breaks.map((b, j) => (j === i ? { ...b, ...patch } : b)))
  const switchMode = (m: 'single' | 'breaks') => {
    setMode(m)
    if (m === 'single') setBreaks([{ min_qty: 1, unit_price_cents: breaks.find((b) => b.min_qty === 1)?.unit_price_cents ?? breaks[0].unit_price_cents }])
    else if (breaks.length < 2) setBreaks([...breaks, { min_qty: nextMin(breaks), unit_price_cents: breaks[breaks.length - 1].unit_price_cents }])
  }
  const fill = () => {
    if (v.unit_cost_cents == null) return
    setBreaks(fillBreaksFromMargin(breaks, v.unit_cost_cents, target, mode === 'breaks' ? stepDown : 0, rounding))
  }

  const save = async () => {
    const data = f.validate(ProductSchema, { ...v, id: product?.id })
    if (!data) return
    setBusy(true)
    const saved = await run(() => api.products.save(data).catch((err) => (f.fail(err), Promise.reject(err))), product ? 'Product saved' : 'Product added')
    setBusy(false)
    if (saved) {
      await invalidate('products')
      close()
    }
  }
  const action = (fn: () => Promise<unknown>, msg?: string) =>
    run(async () => {
      await fn()
      await invalidate('products')
    }, msg)

  /** Unsaved edits are saved first (and must be valid), so the copy has them and nothing is dropped. */
  const duplicate = async () => {
    if (!product) return
    let data: ProductInput | null = null
    if (f.dirty) {
      data = f.validate(ProductSchema, { ...v, id: product.id })
      if (!data) return toast.error(new Error('Fix the highlighted fields first: your changes are saved before duplicating'))
    }
    setBusy(true)
    await action(
      async () => {
        if (data) await api.products.save(data).catch((err) => (f.fail(err), Promise.reject(err)))
        onOpenProduct(await api.products.duplicate(product.id))
      },
      data ? 'Changes saved and product duplicated' : 'Product duplicated'
    )
    setBusy(false)
  }

  const targetTooHigh = target >= MAX_TARGET_MARGIN_BP

  return (
    <form
      id="product-form"
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault()
        void save()
      }}
      className="flex flex-col gap-4"
    >
      <div className="grid grid-cols-3 gap-3">
        <TextField className="col-span-2" label="Name" value={v.name} onChange={(x) => f.set('name', x)} error={e.name} autoFocus placeholder="e.g. 16 oz pint glass" />
        <Field label="Category">
          <Select value={v.category} onChange={(ev) => f.set('category', ev.target.value as ItemCategory)}>
            {ITEM_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {ITEM_CATEGORY_LABELS[c]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Description" className="col-span-3" error={e.description}>
          <Textarea rows={2} value={v.description} onChange={(ev) => f.set('description', ev.target.value)} placeholder="Shown on quotes and invoices under the name" />
        </Field>
        <TextField className="col-span-3" label="Default decoration" value={v.decoration} onChange={(x) => f.set('decoration', x)} error={e.decoration} placeholder="e.g. 1-color print, 1 side · laser engraved" />
        <TextField label="Supplier" value={v.supplier} onChange={(x) => f.set('supplier', x)} error={e.supplier} />
        <TextField label="SKU / item number" value={v.sku} onChange={(x) => f.set('sku', x)} error={e.sku} />
        <Field label="Your cost each" hint="Optional; internal only" error={e.unit_cost_cents}>
          <MoneyInput nullable value={v.unit_cost_cents} onChange={(x) => f.set('unit_cost_cents', x)} aria-label="Your cost each" placeholder="–" />
        </Field>
      </div>

      <section aria-label="Pricing" className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
        <div className="mb-3 flex items-center gap-4">
          <h3 className="text-sm font-semibold">Price</h3>
          <div role="radiogroup" aria-label="Pricing" className="flex gap-3 text-sm">
            {(['single', 'breaks'] as const).map((m) => (
              <label key={m} className="inline-flex items-center gap-1.5">
                <input type="radio" name="pricing-mode" checked={mode === m} onChange={() => switchMode(m)} className="accent-[var(--accent,#2563eb)]" />
                {m === 'single' ? 'One unit price' : 'Quantity price breaks'}
              </label>
            ))}
          </div>
        </div>

        {mode === 'single' ? (
          <div className="flex items-end gap-4">
            <Field label="Unit price" error={breakError}>
              <MoneyInput className="w-32" value={breaks[0].unit_price_cents} onChange={(x) => setBreak(0, { unit_price_cents: x })} aria-label="Unit price" />
            </Field>
            <div className="pb-2 text-sm text-slate-500">Margin {marginText(v.unit_cost_cents, breaks[0].unit_price_cents)}</div>
          </div>
        ) : (
          <>
            <table className="text-sm tabular" aria-label="Price breaks">
              <thead>
                <tr className="text-left text-xs text-slate-500">
                  <th className="pr-3 pb-1 font-medium">From qty</th>
                  <th className="pr-3 pb-1 font-medium">Unit price</th>
                  <th className="pr-3 pb-1 text-right font-medium">Margin</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {breaks.map((b, i) => (
                  <tr key={i}>
                    <td className="py-1 pr-3">
                      <IntInput className="w-24" value={b.min_qty} onChange={(x) => setBreak(i, { min_qty: x })} disabled={i === 0} invalid={!!e[`price_breaks.${i}.min_qty`]} aria-label={`Break ${i + 1} from qty`} />
                    </td>
                    <td className="py-1 pr-3">
                      <MoneyInput className="w-28" value={b.unit_price_cents} onChange={(x) => setBreak(i, { unit_price_cents: x })} invalid={!!e[`price_breaks.${i}.unit_price_cents`]} aria-label={`Break ${i + 1} unit price`} />
                    </td>
                    <td className="py-1 pr-3 text-right text-slate-600 dark:text-slate-400">{marginText(v.unit_cost_cents, b.unit_price_cents)}</td>
                    <td className="py-1">
                      {i > 0 && (
                        <Button size="sm" variant="ghost" aria-label={`Remove break ${i + 1}`} title="Remove break" onClick={() => setBreaks(breaks.filter((_, j) => j !== i))}>
                          <X className="size-3.5" />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {breakError && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{breakError}</p>}
            <Button
              size="sm"
              className="mt-2"
              icon={<Plus className="size-3.5" />}
              disabled={breaks.length >= MAX_PRICE_BREAKS}
              onClick={() => setBreaks([...breaks, { min_qty: nextMin(breaks), unit_price_cents: breaks[breaks.length - 1].unit_price_cents }])}
            >
              Add break
            </Button>
            <p className="mt-2 text-xs text-slate-500">Each price applies from its quantity up to the next break. The first break starts at 1.</p>
          </>
        )}

        <div className={cx('mt-3 flex flex-wrap items-end gap-3 border-t border-slate-100 pt-3 dark:border-slate-800', v.unit_cost_cents == null && 'opacity-60')}>
          <Field label="Target margin">
            <PercentInput className="w-24" value={target} onChange={setTarget} invalid={targetTooHigh} disabled={v.unit_cost_cents == null} aria-label="Target margin" />
          </Field>
          {mode === 'breaks' && (
            <Field label="Lower per break">
              <PercentInput className="w-24" value={stepDown} onChange={setStepDown} disabled={v.unit_cost_cents == null} aria-label="Lower margin per break" />
            </Field>
          )}
          <Button icon={<Wand2 className="size-4" />} onClick={fill} disabled={v.unit_cost_cents == null || targetTooHigh}>
            Fill prices from cost
          </Button>
          <p className="basis-full text-xs text-slate-500">
            {v.unit_cost_cents == null
              ? 'Enter your cost to fill prices from a target margin.'
              : targetTooHigh
                ? 'Target margin must be under 95%.'
                : `Price = cost ÷ (1 − margin), rounded to ${ROUNDING_LABEL[rounding]} (your rounding setting).`}
          </p>
        </div>
      </section>

      <div className="grid grid-cols-3 gap-3">
        <div className="pt-1">
          <Switch checked={v.taxable} onChange={(x) => f.set('taxable', x)} label="Taxable" hint="Default for new items" />
        </div>
        <Field label="Notes (internal)" className="col-span-2" error={e.notes}>
          <Textarea rows={2} value={v.notes} onChange={(ev) => f.set('notes', ev.target.value)} />
        </Field>
      </div>

      {/* sticky: the dialog is taller than a laptop screen, and Save must stay reachable */}
      <div className="sticky -bottom-4 z-10 -mx-5 -mb-4 flex items-center gap-2 border-t border-slate-200 bg-white px-5 py-3 dark:border-slate-800 dark:bg-slate-900">
        {product && (
          <>
            <Button icon={<Copy className="size-4" />} title={f.dirty ? 'Saves your changes, then makes a copy' : 'Make a copy'} onClick={() => void duplicate()}>
              Duplicate
            </Button>
            {product.archived_at ? (
              <Button icon={<ArchiveRestore className="size-4" />} onClick={() => void action(async () => (await api.products.restore(product.id), close()), 'Product restored')}>
                Restore
              </Button>
            ) : (
              <Button icon={<Archive className="size-4" />} onClick={() => void action(async () => (await api.products.archive(product.id), close()), 'Product archived')}>
                Archive
              </Button>
            )}
            <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setDeleting(true)}>
              Delete
            </Button>
          </>
        )}
        <div className="flex-1" />
        <Button onClick={close}>Cancel</Button>
        <Button variant="primary" type="submit" busy={busy}>
          {product ? 'Save' : 'Add product'}
        </Button>
      </div>

      {product && (
        <ConfirmDialog
          open={deleting}
          onOpenChange={setDeleting}
          title="Delete product?"
          danger
          confirmLabel="Delete"
          onConfirm={async () => {
            const r = await run(() => api.products.remove(product.id))
            await invalidate('products')
            if (r) {
              close()
              toast.success(r.action === 'deleted' ? 'Product deleted' : `Product archived instead: it is on ${r.uses} quote/invoice line${r.uses === 1 ? '' : 's'}`)
            }
          }}
        >
          {product.name} will be deleted. If it is on any quote or invoice it is archived instead, so you can still find it; those documents keep their own copy either way.
        </ConfirmDialog>
      )}
    </form>
  )
}
