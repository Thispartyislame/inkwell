# Inkwell: build plan

Local-first desktop app for a screen printing shop: quotes, invoices, payments, PDFs, and
(Phase 5) spot-color separations. Source spec: `docs/BUILD_PROMPT.md`. Decisions not covered
by the spec go in `docs/DECISIONS.md`; out-of-scope ideas in `docs/FUTURE.md`.

Status legend: `[ ]` not started · `[~]` in progress · `[x]` done and tested.

---

## 1. Architecture

```
┌──────────────────────── Electron main process (Node) ────────────────────────┐
│ db/        better-sqlite3, migrations, repositories (one per aggregate)       │
│ ipc/       typed handlers: one module per domain, registered from a table     │
│ pdf/       hidden BrowserWindow → loads pdf.html → printToPDF                 │
│ backup/    daily + manual backup, restore (relaunch)                          │
│ email/     nodemailer over user SMTP (Phase 3)                                │
│ files/     attachments, logo, CSV import, save/open dialogs                   │
│ separations/  SVG/PDF import, color detect, boolean ops, film output (Ph. 5) │
└───────────────▲──────────────────────────────────────────────────────────────┘
                │ contextBridge: window.api.<domain>.<method>(...) → Promise
┌───────────────┴──────── preload (typed, no Node exposed) ────────────────────┐
└───────────────▲──────────────────────────────────────────────────────────────┘
┌───────────────┴──────── renderer (React + TS + Tailwind) ────────────────────┐
│ routes, screens, components (shadcn-style), TanStack Query for IPC data       │
│ live quote math runs here too, importing the same pure pricing module         │
└──────────────────────────────────────────────────────────────────────────────┘
             src/shared/  ← types, IPC contract, pricing engine, money, numbering
```

Principles:
- **Renderer never touches the DB.** Every read/write is a typed IPC call. The IPC contract
  (`src/shared/ipc.ts`) is one TypeScript map of `channel → (args) => result`; preload and main
  are both type-checked against it, so a mismatch fails the build.
- **Pricing is pure.** `src/shared/pricing/` has no imports from Electron, DB, or React. The
  renderer uses it for live totals; main uses the same code when saving, converting, and
  rendering PDFs, so the number on screen is the number on the PDF.
- **Money is integer cents** (`type Cents = number` branded, always an integer). Percentages
  are stored as basis points (`825` = 8.25%) so tax rates are integers too.
- **Writes are transactional.** Each repository mutation runs inside `db.transaction()`.
  Number allocation, quote→invoice conversion, and payment recording are single transactions.
- **Offline.** No network calls at all except user-initiated SMTP. Fonts, icons, and templates
  are bundled. No telemetry, no auto-update (an update check would be a cloud service: ask first).

### Stack (versions checked 2026-11-21, all MIT/Apache/MIT-0)

| Purpose | Package |
|---|---|
| Shell, build | `electron` 45, `electron-vite` 6, `vite`, `typescript` |
| UI | `react` 19, `react-router`, `tailwindcss` 4, Radix primitives + shadcn-style components (copied into repo, not a dependency), `lucide-react` icons, `@tanstack/react-query`, `react-hook-form` + `zod` |
| DB | `better-sqlite3` (rebuilt for Electron via `electron-builder install-app-deps`) |
| CSV | `papaparse` |
| Drag and drop ordering | `@dnd-kit/core` |
| Email (Ph. 3) | `nodemailer` |
| Separations (Ph. 5) | `paper` (paper.js), `pdfjs-dist` (Apache-2.0) for PDF/.AI import |
| Tests | `vitest`, `@playwright/test` (`_electron` mode) |
| Packaging | `electron-builder` → NSIS `.exe`, `.dmg` |
| Font | Inter (SIL OFL), bundled `.woff2` |

---

## 2. Folder structure

```
inkwell/
├─ docs/  BUILD_PROMPT.md  PLAN.md  DECISIONS.md  FUTURE.md
├─ resources/            app icons, bundled font
├─ src/
│  ├─ shared/            (no Electron/Node/DOM imports)
│  │  ├─ money.ts        cents helpers, round-half-up, formatting
│  │  ├─ types.ts        domain types (Quote, LineItem, Imprint, ...)
│  │  ├─ ipc.ts          IPC contract
│  │  ├─ sizes.ts        size list, size → size-group mapping
│  │  ├─ numbering.ts    format Q-1001, revisions Q-1001-R2, file names
│  │  ├─ merge-fields.ts email template merge
│  │  └─ pricing/
│  │     ├─ index.ts     priceQuote(input, config) → QuoteBreakdown
│  │     ├─ garment.ts   markup
│  │     ├─ decoration.ts matrix lookup, underbase, adders
│  │     ├─ grouping.ts  combined-quantity keys across line items
│  │     ├─ fees.ts      per-job / per-piece, screens, minimums, rush
│  │     ├─ totals.ts    discount → rush → tax → shipping → deposit
│  │     └─ *.test.ts
│  ├─ main/
│  │  ├─ index.ts        app lifecycle, windows, menu, shortcuts
│  │  ├─ db/  connection.ts  migrate.ts  migrations/001_init.sql ...  repos/*.ts  seed.ts
│  │  ├─ ipc/            one file per domain + register.ts
│  │  ├─ pdf/            render.ts (hidden window → printToPDF)
│  │  ├─ backup/         backup.ts (scheduler, keep 30, restore)
│  │  ├─ email/          send.ts
│  │  ├─ files/          attachments.ts csv-import.ts dialogs.ts
│  │  └─ separations/    import/ detect.ts merge.ts geometry.ts underbase.ts halftone.ts film.ts
│  ├─ preload/index.ts
│  └─ renderer/
│     ├─ index.html  pdf.html          (pdf.html = print template entry)
│     ├─ app/        App.tsx router.tsx layout (sidebar + search bar) command-palette
│     ├─ components/ ui/ (button, input, dialog, table, ...) money-input size-grid ...
│     ├─ features/   dashboard quotes invoices customers catalog pricing settings
│     │              reports production garment-orders separations setup-wizard
│     ├─ pdf-templates/  Document.tsx (quote | invoice | receipt | garment-order | film)
│     └─ lib/        api.ts (typed window.api wrapper) hooks
├─ test/  fixtures/ (SVGs, CSV, sample DB)  e2e/*.spec.ts
├─ electron.vite.config.ts  electron-builder.yml  vitest.config.ts  playwright.config.ts
└─ README.md
```

---

## 3. Data model (SQLite)

Conventions: `id INTEGER PRIMARY KEY`; `created_at`, `updated_at` (ISO text, set by repos);
`archived_at` nullable for soft delete on customers, garments, quotes, invoices, fee presets,
matrices, inks. Money columns end in `_cents` (INTEGER). Rates end in `_bp` (basis points).
JSON columns are TEXT validated by zod on read. Foreign keys ON. Migrations are
`NNN_name.sql`, run in order inside a transaction at startup, tracked in `schema_migrations`.

**settings** (single row, `id = 1`)
shop_name, logo_path, address_line1/2, city, state, postal_code, country, phone, email, website,
tax_id, default_tax_bp, default_deposit_bp, quote_expiration_days, default_payment_terms
(e.g. `net_15`, `due_on_receipt`), payment_terms_days, quote_prefix, quote_next_number,
invoice_prefix, invoice_next_number, receipt_prefix, receipt_next_number, currency (`USD`),
accent_color, pdf_footer_text, terms_text, how_to_pay_text, rounding_mode (`cent` | `nickel` |
`quarter`), combine_quantities (bool, default 1), ink_labor_cost_per_piece_cents,
smtp_host, smtp_port, smtp_secure, smtp_user, smtp_password_enc (BLOB, `safeStorage`),
smtp_from_name, email_quote_subject/body, email_invoice_subject/body, email_receipt_subject/body,
film_* defaults (page size, mirror, reg marks, PNG DPI, max print area), theme,
setup_completed_at, last_backup_at.

**customers**: company_name, first_name, last_name, email, phone, billing_* address, shipping_*
address, shipping_same_as_billing, tax_exempt, exempt_cert_number, exempt_cert_attachment_id,
exempt_cert_expires_on, pricing_tier_id → pricing_matrices (nullable: default matrix set),
notes, tags (JSON array), archived_at. Index on lower(company_name), lower(last_name), email.

**customer_contacts**: customer_id, name, email, phone, role.

**garments**: brand, style_number, name, category (enum), supplier (enum + `supplier_other`),
colors (JSON `[{name, hex, is_dark}]`), sizes (JSON `["S","M",...]`),
cost_base_cents (S–XL), cost_2xl_cents, cost_3xl_cents, cost_4xl_plus_cents, notes, active.
Unique (brand, style_number) among non-archived rows.

**pricing_matrices**: name, method (`screen` | `embroidery` | `dtf` | `transfer` | `other`),
column_kind (`colors` | `stitches` | `size`), breaks (JSON, ascending min quantities),
columns (JSON `[{value, label}]`), prices (JSON `[row][col]` cents), above_max_rule
(`use_last` | `per_extra_color` | `not_allowed`), above_max_adder_cents, is_default (one per
method), is_sample, notes. (Stored as JSON because the grid is always edited and read whole;
see DECISIONS 14.)

**pricing_rules** (one row per rule set; `id = 1` is active; room for tiers later):
markup_mode (`percent` | `multiplier`), markup_tiers (JSON `[{up_to_cost_cents, value}]`),
underbase_mode (`plus_one_color` | `flat_adder`), underbase_adder_cents,
specialty_adders (JSON `{puff, glow, metallic, discharge, water_based, high_density}` → cents
per piece per imprint), oversize_adders (JSON `{oversized, jumbo}`),
size_upcharges (JSON `{"2XL":200,"3XL":300,"4XL+":400}`), min_order_qty,
below_min_fee_cents, rush_mode (`percent` | `flat`), rush_value, screen_fee_cents,
screen_fee_basis (`per_color` | `per_screen`), reorder_screen_discount_bp, digitizing_fee_cents.

**fee_presets**: name, amount_cents, basis (`per_job` | `per_piece` | `per_hour`), taxable,
kind (`screen` | `film` | `digitizing` | `art` | `shipping` | `rush` | `other`), sort_order.

**quotes**: number (text, unique, e.g. `Q-1001` or `Q-1001-R2`), base_number (int),
revision (int, 1 = original), previous_revision_id, customer_id, contact_id, status (`draft` |
`sent` | `approved` | `declined` | `expired` | `superseded`), job_name, issued_on,
expires_on, in_hands_on, customer_notes, internal_notes, tax_bp_override, discount_mode
(`percent` | `flat`), discount_value, deposit_bp, rush (bool), is_reorder (bool),
approved_at, approved_by_name, sent_at, converted_invoice_id, production_status,
totals_snapshot (JSON, cached for list views and reports), archived_at.

**quote_line_items**: quote_id, sort_order, garment_id (nullable), garment_snapshot (JSON:
brand, style, name, costs: frozen so catalog edits don't change old quotes), custom_description,
customer_supplied (bool), color_name, color_hex, is_dark, design_key (see §4),
matrix_id (nullable → default for method).
**quote_line_sizes**: line_item_id, size (text), size_group (`base` | `2xl` | `3xl` | `4xl_plus`),
qty, sort_order.
**quote_line_prices**: line_item_id, size_group, calculated_unit_cents, override_unit_cents
(nullable), override_reason. Override is flagged in UI and in the breakdown.
**quote_imprints**: line_item_id, location (enum + custom), method, colors, underbase,
underbase_source (`auto` | `manual` | `separations`), specialty (JSON flags), print_size
(`standard` | `oversized` | `jumbo`), stitch_count, new_digitizing, transfer_size,
transfer_w_in, transfer_h_in, is_reorder, separation_job_id, artwork_attachment_id.
**quote_fees**: quote_id, fee_preset_id (nullable), name, basis, quantity, amount_cents,
taxable, auto (bool: system-computed like screens/below-min; user can detach to edit).

**invoices**: number, source_quote_id, customer_id, contact_id, status (`draft` | `sent` |
`partially_paid` | `paid` | `void`; `overdue` is computed, not stored), issued_on, due_on,
payment_terms, job_name, customer_notes, internal_notes, tax_bp, discount_mode,
discount_value, rush, production_status, sent_at, voided_at, void_reason, totals_snapshot.
**invoice_line_items / invoice_line_sizes / invoice_line_prices / invoice_imprints /
invoice_fees**: same columns as the quote tables, with `invoice_id`. On conversion the final
unit prices are frozen into `invoice_line_prices.final_unit_cents`; invoice math never
re-reads the catalog or matrices unless the user explicitly hits "Reprice".

**payments**: invoice_id (nullable), quote_id (nullable: deposit taken before conversion;
`CHECK (invoice_id IS NOT NULL OR quote_id IS NOT NULL)`), received_on, amount_cents (> 0),
method (enum), check_number, reference, note, is_deposit, receipt_number.
On conversion, quote deposits get `invoice_id` set (carry over).

**attachments**: owner_type (`quote` | `invoice` | `customer` | `separation`), owner_id,
rel_path (under userData/attachments), original_name, mime, kind (`mockup` | `artwork` |
`proof` | `tax_cert` | `film` | `other`), caption, include_in_pdf, sort_order.

**separation_jobs**: source_attachment_id, quote_imprint_id, invoice_imprint_id,
detected_colors (JSON), color_mapping (JSON), ink_order (JSON), underbase (JSON),
trap (JSON), halftone (JSON), film_options (JSON), output_attachment_id, status.

**inks**: name, pms, hex, type (`plastisol` | `water_based` | `discharge` | `specialty`), notes.

**activity_log**: entity_type, entity_id, action, details (JSON), created_at. Index
(entity_type, entity_id).

**number_counters**: lives in `settings` (`*_next_number`). Allocation is
`UPDATE settings SET quote_next_number = quote_next_number + 1 RETURNING ...` inside the
create transaction. Numbers are never decremented, so deletes never free a number.
Users can raise the next number in Settings but never lower it below the highest issued.

---

## 4. Pricing engine design (`src/shared/pricing/`)

```ts
priceQuote(input: QuoteInput, cfg: PricingConfig, opts: { taxExempt, certExpired, today })
  → QuoteBreakdown {
      lines: [{ lineId, qty, groups: [{ group, qty, garmentCents, decorationCents,
                upchargeCents, unitCents, overridden, lineGroupTotalCents }],
                imprints: [{ matrixPriceCents, effectiveColors, adders[], breakQty }],
                lineTotalCents, garmentCostCents }],
      fees: [{ name, amountCents, taxable, auto }],
      itemsSubtotal, feesSubtotal, subtotal, discount, rush, taxableBase, tax,
      shipping, grandTotal, depositDue, balance, cost, profit, marginBp, warnings[] }
```

Steps (matching spec §4):
1. **Quantities.** Line qty = Σ sizes. **Break quantity** per imprint = Σ qty of all lines with
   the same `design_key` when `combine_quantities` is on, else the line's own qty.
   `design_key` = stable hash of the line's sorted imprint signatures
   (location, method, colors, underbase, specialty flags, print size / stitch count / transfer
   size). Lines in different shirt colors with identical imprints share a break. Per-imprint
   combining (a shared front but different backs) is a refinement noted in DECISIONS.
2. **Garment price** per size group = cost × markup (tier chosen by cost). Customer-supplied →
   0 garment price (use the contract matrix).
3. **Decoration** per piece = Σ imprints: matrix cell at (largest break ≤ qty, colors).
   Underbase: `plus_one_color` bumps the color column; `flat_adder` adds cents. Colors above
   max column → `above_max_rule`. Qty below the first break → first break price plus a
   below-minimum warning and fee. Specialty and oversize adders per imprint.
4. **Size upcharge** per group from rules.
5. **Unit price** = garment + decoration + upcharge, rounded half-up to the cent, then to
   nearest $0.05 / $0.25 if that mode is on. **Manual override** replaces the unit price
   for that size group, and the breakdown keeps both values.
6. **Line total** = Σ unit × qty per group.

Quote level:
- Auto fees: screens = Σ over screen-print imprints of (colors + underbase) per unique design
  (screens are burned once per design, not per shirt color) × screen fee; reorder imprints
  apply `reorder_screen_discount_bp`. Digitizing per new embroidery design. Below-minimum fee.
- `subtotal = items + fees (excluding shipping)`
- `discount` (percent of subtotal, or flat capped at subtotal)
- `rush` = percent of (subtotal − discount) or flat
- `taxableBase` = taxable share of (subtotal − discount + rush). The discount is allocated
  pro-rata between taxable and non-taxable amounts, so a discount lowers tax fairly.
- `tax` = round-half-up(taxableBase × rate). Zero if customer is tax-exempt with a cert that is
  not expired; if expired, tax is still skipped but a blocking warning appears ("exempt
  certificate expired on …") with a one-click "charge tax" toggle. See DECISIONS.
- `shipping` added after tax (taxable only if its fee is marked taxable; then it joins the base).
- `grandTotal`, `depositDue = round(grandTotal × deposit_bp)`, `balance = grandTotal − paid`.
- Profit = revenue (excl. tax and shipping) − garment cost − ink/labor per piece. Margin in bp.

Test plan (`*.test.ts`, written first):
break boundaries 23/24/47/48; colors above max for each rule; underbase both modes and dark
auto-suggest; size upcharges; combined vs separate quantities; customer-supplied; discounts
before tax (percent and flat, flat > subtotal); mixed taxable/non-taxable; tax-exempt valid and
expired; rounding (cent, nickel, quarter, half-up at .5 boundaries); overrides; zero-qty lines,
empty quote, no imprints; reorder screens; deposit and balance; numbering and revisions;
quote→invoice conversion freezes prices (repo-level test against an in-memory DB).

---

## 5. Cross-cutting pieces

- **PDF**: `pdf.html` is a separate renderer entry that renders `<Document type=… data=…/>`
  from a JSON payload. Main opens a hidden `BrowserWindow`, waits for a `ready` signal (fonts
  and images loaded), then calls `printToPDF({ pageSize: 'Letter', printBackground: true,
  displayHeaderFooter: true, footerTemplate: 'Page <span class=pageNumber> of
  <span class=totalPages>' })`. CSS: `thead { display: table-header-group }`,
  `tr, .line-item { break-inside: avoid }`. In-app Preview renders the same component in an
  iframe at Letter proportions. Images load as `file://` from userData via a custom
  `inkwell-file://` protocol (no web access).
- **Autosave**: quote builder form state debounced 500 ms → `quotes.save`. Saves are
  idempotent upserts of the whole quote aggregate in one transaction.
- **Expiry and overdue**: computed on read (`status = 'sent' AND expires_on < today` → shows
  Expired); a startup + hourly sweep persists `expired` and logs it.
- **Backup**: `db.backup(path)` (online, consistent). On startup if `last_backup_at` > 24 h, and
  every 24 h while running. Keep the newest 30 in `userData/backups`. Restore: pick file →
  validate (open read-only, check `schema_migrations`) → back up the current DB first → copy →
  `app.relaunch()`.
- **Validation**: zod schemas in `src/shared/schemas.ts`, shared by forms and IPC handlers
  (main re-validates everything it receives).
- **Activity log**: written by repos in the same transaction as the change.
- **Theme**: light/dark/system, Tailwind `dark:` class strategy, accent color from settings.

---

## 6. Feature checklist

### Phase 1: Foundation, customers, catalog, settings
- [x] Project scaffold (electron-vite, React, TS, Tailwind, Vitest, Playwright)
- [x] `src/shared/money.ts` + tests
- [x] Migration runner + `001_init.sql` (Phase 1 tables; later phases add their own migrations, see DECISIONS 15)
- [x] Typed IPC contract, preload bridge, main registration
- [x] App shell: sidebar (Dashboard, Quotes, Invoices, Customers, Catalog, Pricing, Settings), top search bar, light/dark mode
- [x] First-run setup wizard: shop info, logo upload, tax rate, numbering prefixes/start numbers, default terms
- [x] Seed sample matrices, rules, fee presets, inks, 3 garments (labeled "Sample: edit these to match your pricing")
- [x] Customers: list with search/filter/sort, create/edit/archive/restore, contacts, tax-exempt fields + cert upload + expiry
- [x] Customer detail: quotes, invoices, balance owed, exempt status (quote/invoice lists fill in with Ph. 2/3)
- [x] Garment catalog: CRUD, colors (with dark flag), sizes, size-group costs, supplier, duplicate, archive
- [x] CSV import with column mapping (brand, style, name, color, sizes, cost) + preview + merge/skip existing
- [x] Pricing: matrix list, grid editor (add/remove breaks and columns, inline cells, above-max rule)
- [x] Pricing rules form (markup by percent, multiplier or target margin); fee presets CRUD; ink library CRUD
- [x] Cost, sell price and margin per size group in the catalog list and garment editor
- [x] Settings page covering every `settings` field (SMTP password via safeStorage)
- [x] Daily auto-backup (keep 30), Backup now, Restore from backup (list or file)
- [x] Tests: money, migrations, numbering allocation, customers/garments/pricing repos, CSV mapping, backup rotation/validation/restore, garment markup
- [x] E2E smoke: launch, complete wizard, create customer + contact, search, create/duplicate garment, edit matrix, backup

### Phase 2: Quote builder and PDF
- [x] Pricing engine (§4) with the full test list (`src/shared/pricing/engine.ts`, 58 tests)
- [x] Migration 003: quotes, line items, sizes, imprints, fees (child rows keep stable `uid`s)
- [x] Quote builder: inline customer pick/create; line items from catalog or custom/customer-supplied; color pick; tab-through size grid with live total
- [x] Imprints per line: location, method, method-specific fields, underbase auto-suggested on dark garments, specialty flags, print size, matrix override, reorder flag
- [x] Duplicate line item; Apply same imprints to all lines; move lines up/down
- [x] Fees from presets or custom; automatic screens / digitizing / small-order / rush fees, each can be waived
- [x] Live totals sidebar incl. discount, rush, tax rate, exempt handling, deposit, internal cost/profit/margin
- [x] Per-line internal pricing breakdown panel; manual unit-price override per size group (flagged "Manual")
- [x] Mockup attachments (drag and drop or picker) with caption and include-on-PDF toggle
- [x] Notes (customer/internal), quote date, valid-until, in-hands date; autosave drafts
- [x] Statuses Draft → Sent → Approved/Declined/Expired; hourly auto-expire; Revise → `Q-1001-R2` with history; prices freeze when a quote leaves draft
- [x] Quote PDF (all spec items; never shows cost/markup/margin/internal notes) + in-app Preview
- [x] Shared PDF template, bundled font, page numbers, repeating headers, no split line items, file naming
- [x] Quotes list with status/customer/date filters and search; quotes on the customer page and in global search
- [x] Duplicate quote; Reorder (copies, marks screens reorder); archive/restore
- [x] Tests: engine, quote repo (round trip, freeze, statuses, expiry, revisions, duplicate/reorder, lists), customer document has no internal data
- [x] E2E: build a quote via UI (combined pricing, override, fees), autosave, preview, PDF, send, revise, reorder, Ctrl+N

### Phase 3: Invoices, payments, sending
- [x] Migration 004: invoices (+ lines, sizes, imprints, fees) and payments; quotes and invoices share one storage module
- [x] Convert approved quote → invoice (one click; copies lines, fees, files and the exact approved pricing; links both ways; logs activity)
- [x] Invoice from scratch (follows current pricing until sent)
- [x] Invoice statuses Draft → Sent → Partially paid → Paid, computed Overdue, Void (with reason; frees the quote to be invoiced again)
- [x] Invoices stay editable until sent, even with a deposit recorded (final counts often change); "Reprice with current pricing" for converted drafts
- [x] Record payments and deposits (method, check #, reference, note); void a payment; history and balance on invoice and customer
- [x] Deposit taken on a quote carries over to the invoice as a payment; deposits follow a revised quote
- [x] Invoice PDF: payment terms, PO and quote numbers, payments received, balance due callout, how-to-pay text, PAID / VOID stamp
- [x] Receipt PDF for a single payment (R-1001 numbering)
- [x] Save PDF / Open PDF for quotes, invoices and receipts
- [x] Email via SMTP (nodemailer) with editable subject/body from merge-field templates and the PDF attached; marks Sent and logs it
- [x] No-SMTP fallback: save the PDF, open its folder, copy the message to the clipboard (optionally mark sent)
- [x] SMTP "Send test" in Settings; password via the OS secure store (async safeStorage API)
- [x] Invoices list (status incl. overdue/unpaid, customer, dates, search; paid and balance columns), invoices in global search, invoices/payments/balance on the customer page
- [x] Tests: conversion, frozen pricing, deposits carry-over, statuses and overdue, void rules, scratch invoices, customer balances, invoice/receipt documents, merge fields, upgrade from Phase 2
- [x] E2E: approve → deposit → convert → email fallback → pay in full (PAID) → receipt → void payment → lists → real SMTP send to a local test server

### Phase 4: Dashboard, reports, polish
- [x] Dashboard: quotes awaiting response, quotes expiring this week, outstanding balance, overdue invoices, sales and collections this month vs last month, upcoming in-hands dates; getting-started card until the first quote
- [x] Reports with CSV export: sales by month/quarter, sales by customer, sales tax by period (taxable / exempt / non-taxable), payments by method, quote win rate; date presets and custom ranges
- [x] Global search over invoices, quotes, customers, garments; command palette (Ctrl/Cmd+K) with actions and search; Ctrl/Cmd+N new quote; Ctrl/Cmd+P opens the PDF of the open quote or invoice
- [x] Production status on approved quotes and invoices (Awaiting art → … → Picked up / shipped), carried from quote to invoice; drag-and-drop board
- [x] Garment order list: pick jobs, combined by supplier → style → color → size with estimated cost; CSV and PDF; "Mark as ordered"
- [x] Packaging: app icon, electron-builder config for Windows (NSIS) and macOS (dmg, Intel + Apple silicon), version in Settings → About; packaged build verified (Linux AppImage launched, migrated, rendered a PDF, backed up)
- [x] Windows installer and macOS dmg produced by GitHub Actions on Windows and macOS runners (Phase 5): the Windows job installs, checks Apps & features, uninstalls and checks it's gone; the macOS job mounts each dmg
- [x] README updated
- [x] Tests: reports, dashboard, production board, garment order, CSV; E2E for dashboard, board, garment order, reports, palette and Ctrl+P

### Phase 5: Separations (see `docs/BUILD_PROMPT.md` §6A)
- [x] Geometry: paper.js (MIT) core build in the renderer and under jsdom in tests; paperjs-offset (MIT) for spread/choke and stroke outlines
- [x] SVG import at physical size (width/height units → points; size override), groups, transforms, clip paths, `<use>`, CSS fills; strokes → outlines
- [x] PDF and PDF-compatible .ai import via pdf.js (Apache-2.0): paths, colors, strokes, transforms, clips, transparency; non-PDF-compatible .ai explained
- [x] EPS only through the user's own Inkscape or Ghostscript if installed (detected on PATH and in standard folders); otherwise a clear re-save message
- [x] Warnings: embedded raster (with positions), "mostly raster" refusal, live text / fonts, filters, masks, patterns, PDF shadings
- [x] Preview on a checkerboard or garment color; color detection with swatch, hex and % coverage of visible area
- [x] Merge by ΔE tolerance + manual merge-into; drop colors (still knock out); ink assignment from the ink library (auto-matched)
- [x] Print order by drag or arrows; default lightest to darkest, underbase first
- [x] Knockout by default, per-color overprint
- [x] Trap: spread colors printed after the first
- [x] Underbase = union of printed colors minus exclusions, choked; optional highlight white printed last; garment change re-applies drop/underbase defaults
- [x] Halftones for gradients and tints (beta): LPI, angle, round/elliptical dots
- [x] Preview: per-plate toggles, composite on garment, film view with marks
- [x] Film output: one page per screen at exactly 100% (verified by measurement), Letter/Tabloid/13×19/custom, page and max-print-area warnings, solid black, registration and center marks, label (job, number, ink/PMS, n of N, location, date), mirror, invert, fill bar; one multi-page PDF, one PDF per screen, or thresholded PNGs (720 dpi default, capped for huge pages)
- [x] Films and a preview thumbnail saved to the job's attachments; link to an imprint fills colors and underbase with a "From separations" badge; screen fee follows
- [x] Film thumbnails on the job's attachments and production board cards
- [x] Tests: detection, merge, knockout, overprint, drop, spread, underbase union + choke, highlight white, halftone, film 100% scale/page/mirror/invert, PDF import, garment change, jobs + linking; fixtures for 1-color text, 3-color overlap, thin strokes, gradient, dark garment; E2E open → merge → garment → export PDF/PNG → link
- [x] Installer builds on GitHub Actions (Windows/macOS/Linux), install + uninstall checked; uninstaller asks before deleting data

### Phase 6: Products & document refresh
- [x] Product / item lines on quotes and invoices (category, name, description, decoration, qty, price, optional cost, taxable); migration 008 (`quote_items`, `invoice_items`)
- [x] Pricing: qty × unit price in subtotal, discount, rush, tax (taxable + exemption), deposit, totals; item cost in cost/profit/margin; garments vs products in the totals card
- [x] Revisions, duplicate, reorder and quote → invoice conversion carry items; standalone invoices use them
- [x] Item-only quotes can be sent/approved and item-only invoices sent; reports and dashboard count item sales; garment order ignores items
- [x] Builder and invoice editor: "Add item" next to "Add line item", item card with category, name, description, decoration, qty, price, optional cost, taxable, line total and margin, reorder/remove
- [x] Documents: items render as rows (bold name, description and decoration, qty, each, amount) in the existing table
- [x] Hats: OSFA / stretch-fit / fitted sizes in the base group, hat sizes and hat imprint locations first on hat lines, embroidery by default; garment type select on custom lines
- [x] Any size: youth, toddler, infant, tall, 6XL+ and custom labels kept, ordered and grouped; more garment categories
- [x] Tests: item pricing (tax/exempt/discount/rush/deposit/margin), storage round-trip, revise/duplicate/convert, item-only documents, reports, documents, size grouping and ordering; E2E `phase6.spec.ts` (hat line + items → totals → preview/PDF; item-only quote → invoice)
- [x] Restyle customer documents to match the reference invoice: masthead (title + business block, repeated on every page), Bill to + right-aligned meta with shaded amount row, full-bleed accent header bar repeated per page, item/garment/fee rows, totals with rule and bold amount due, "Page X of Y for Invoice #N" footer; same layout for quotes, receipts and the garment order (decisions 93–96)
- [x] Black document accent for new shops (migration 009); header text stays readable on light accents (decision 97)
- [x] Tests: `test/unit/documents.test.ts` (labels, meta, due rows, fee/item/receipt rows, footer label, margins, migration 009); E2E `documents.spec.ts` (13-item invoice spills to page 2 with header and footer on both pages, garment + item + fees + partial payment, receipt, quote, preview full-width bar, garment order; Letter page sizes)
- [x] Review fixes: tall / long-X sizes keep their upsize group (decision 98); near-black accent readable in dark mode (decision 99); tests for migrations 008/009 on a populated v7 database and item money edge cases (discount over taxable + non-taxable items, exempt customer, rounding)

### Phase 7: Saved products & full backups
- [x] Full backups: one `.zip` per backup with a manifest, a consistent online DB snapshot and the attachments folder (logo included), streamed with yazl, written to a temp name then renamed, named "Inkwell backup YYYY-MM-DD HHMM.zip" (decision 100)
- [x] Daily automatic full backups into `userData/backups`, keep the newest 14; older `.db` backups stay listed and restorable until 14 newer full backups exist; "Back up now" makes a full backup; the restore safety copy is a full backup
- [x] Backups tab: "Contains" column (Data + files / Data only); "Restore data" on full backups (decision 106)
- [x] Tests: zip contents and manifest, snapshot consistency, same-minute naming, no partial files on failure, listing, pruning (14 full, legacy cutoff and cap, only our files, stale temp files), legacy `.db` restore incl. the oldest one; E2E phase1 checks the zip names and contents and the Backups tab
- [x] Saved products: `products` table and `product_id` on quote/invoice item lines (migration 010), repo + typed IPC (`products.list/get/save/duplicate/archive/restore/remove`; search, category and archived filters; delete only if never used, else archive) (decisions 102, 104)
- [x] Price breaks (sorted, first at 1) and the cost + target margin helper rounded to the shop's rounding mode (decision 103)
- [x] Catalog → Products tab: searchable table (name, category, supplier, cost, price / "from $x", margin), editor dialog with one price or a price-breaks grid, fill-from-margin, duplicate, archive/restore, delete; empty state (decision 105)
- [x] Tests: `test/unit/products.test.ts` (break selection, validation, margin helper in cents with nickel/quarter rounding, repo CRUD/search/filters/duplicate, delete vs archive, migration 010 on a v9 database with items); E2E `products.spec.ts` (create with breaks from a margin, single price, search, category, duplicate, delete, archive/restore, keyboard open)
- [x] Review fixes: a .zip restores its data (database) so the "before restore" copy can undo a restore, with manifest/version checks and zip-slip-safe extraction (decision 106); backups into one folder run one at a time and close the file on failure (decision 107); fill-from-margin never rounds below cost (decision 108); product dialog keeps Save/Cancel in view
- [x] Use saved products on quotes and invoices: "From saved products…" picker, snapshot + `product_id`, price breaks re-applied on qty change until a hand edit, "Save as product"
- [x] Global search finds products and item names on quotes and invoices
- [x] Item lines keep a copy of the product's price breaks and a "price set by hand" flag (migration 012); `product_id` saved, loaded and carried by revise / duplicate / reorder / convert; a product deleted while a document was open just unlinks the line (decisions 111–112)
- [x] Products UI review fixes: Duplicate in the editor saves unsaved edits first (or shows the errors and does nothing); the list shows an error with "Try again" when loading fails, not the empty state; `?open=<id>` / `?open=new` on Catalog → Products (search, command palette)
- [x] Tests: `test/unit/product-items.test.ts` (snapshot semantics, product_id round-trip and carry-through, price breaks vs a hand-set price, save/update as product, delete vs archive through real saves, migration 012, search results); E2E `product-items.spec.ts` (product with breaks in Catalog, keyboard picker on a quote, qty 12→24 → $6.50, hand edit and reset, Save as product and update, archived product not offered, invoice editor, search box and palette, duplicate with unsaved edits, load error state)
- [x] Second copy to a chosen folder (USB / synced cloud folder), status and warnings: migration 011, folder set only by the picker IPC, copy under a temp name then renamed after every backup, keep newest N there (default 10, only our files), failures recorded and never fail the backup, Settings status + warning (failed / older than 7 days / never), dashboard warning and one-time hint (decision 109)
- [x] Restore attachments from a `.zip` too: validate (manifest, format, attachment count, schema, quick_check), extract to `userData/restore-pending` with zip-slip / absolute / backslash / colon / symlink protection, safety full backup, then swap the attachments folder (renamed aside, removed only after success, rolled back on failure) and the database; dialog text updated, "Restore from file…" takes a .zip or .db from anywhere (decision 110)
- [x] Tests: `test/unit/backup-copy.test.ts` (copy, pruning only our files, missing folder, failure midway, short copy, settings save can't change the folder, warning logic, migration 011, folder check), `backup.test.ts` (zip restore with attachments, rollbacks, zip-slip/symlink/colon rejection, incomplete zips, leftovers); E2E `backups.spec.ts` (picker with a mocked dialog, Back up now copies, keep N, missing-folder warning in Settings and on the dashboard, stop copying, hint dismissal, restore from file with attachments across a restart)
- [x] Phase 7 review fixes: an interrupted or half-undone restore is finished or undone at the next start from a restore journal instead of deleting the set-aside attachments; Windows-style transient rename failures are retried; a link to the data folder can't be the second-copy folder (decision 115); product ids are never reused (migration 013, decision 116). Tests: crash after the move-aside, crash after the database swap, failed undo then restart, rename retry, linked copy folder, id reuse after delete, migration 013 on a database with products and linked lines

## 7. Open questions / risks

1. **PDF/.AI import (Ph. 5)**: plan is pdf.js (Apache-2.0), reading the operator list to
   rebuild vector paths. That avoids MuPDF/Ghostscript (AGPL). Risk: pdf.js has no SVG
   export anymore, so the path rebuild is custom code. If it turns out to be inadequate for
   real .AI files, I'll stop and present options before adding anything copyleft.
2. **Film PNG at 720 DPI (Ph. 5)**: plan is to render each plate SVG in a hidden window at
   the right zoom and `capturePage`, tiling if large. A 13×19" plate at 720 DPI is ~9360×13680 px,
   so tiling is required. No extra dependency.
3. **Code signing**: unsigned installers will trigger SmartScreen on Windows and Gatekeeper
   on macOS. Signing requires paid certificates/accounts, so I won't set it up without asking.
   README will document the right-click → Open workaround.
4. **Building installers from Linux**: the Windows build can be cross-compiled; the macOS `.dmg`
   has to be built on a Mac. Config and scripts will be ready, and README says how.
