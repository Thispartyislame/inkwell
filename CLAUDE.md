# Inkwell — working notes for agents

Local-first Electron app for a screen printing shop: quotes, invoices, payments, production,
reports and spot-color separations. All five build phases are done (`docs/PLAN.md`). The spec is
`docs/BUILD_PROMPT.md`; decisions are numbered in `docs/DECISIONS.md`; ideas in `docs/FUTURE.md`.

## How work is organised (orchestrator + section agents)

The orchestrator (the main session) plans, splits work by section, hands each section to its
specialist in `.claude/agents/`, then merges, runs the full suite and commits. Specialists
work only inside their section's files unless the orchestrator says otherwise; a change to a
shared file (`src/shared/ipc.ts`, `src/shared/schemas.ts`, `src/main/ipc/handlers.ts`,
migrations) must be called out in the specialist's report. Two agents must not edit files or run
`electron-vite build` / e2e at the same time in the same checkout: serialize them or use worktrees.

| Section | Agent | Main files |
|---|---|---|
| Platform: setup, settings, customers, catalog/CSV, backup, search, IPC, files, security | `platform` | `src/main/{index,files,backup}`, `src/main/ipc/`, `src/main/db/{migrate,seed}.ts`, repos `customers garments settings search attachments docstore`, `src/shared/{csv*,files,schemas,ipc}.ts`, features `setup settings customers catalog` |
| Pricing and quotes | `quotes` | `src/shared/pricing/`, `src/shared/quote.ts`, repos `pricing quotes`, `src/main/ipc/quotes.ts`, features `pricing quotes`, quote documents |
| Invoices, payments, documents, email | `billing` | `src/shared/{invoice,documents,merge-fields}.ts`, repos `invoices payments`, `src/main/{documents.ts,pdf,email}`, features `invoices documents` |
| Dashboard, reports, production, installers | `operations` | `src/shared/{reports,production}.ts`, repos `reports production activity`, `src/main/ipc/reports.ts`, features `dashboard reports production`, `electron-builder.yml`, `.github/workflows/`, `resources/` |
| Separations | `separations` | `src/shared/separations/`, repo + ipc `separations`, `src/renderer/src/features/separations/` |

## Rules (from the spec; don't re-decide)

- Money is integer cents; percentages are basis points (`_bp`). Never floats for money.
- Works fully offline. Ask the user before adding any cloud service, account, paid
  dependency, telemetry, or copyleft (GPL/AGPL) dependency.
- Migrations in `src/main/db/migrations/` are append-only and numbered.
- IPC is typed: add a method to `API_METHODS`/`Api` in `src/shared/ipc.ts`; handlers return
  `IpcResult`; user-facing errors are `UserError`.
- The renderer aliases `paper` to the core build (the CSP blocks `eval`).
- Every fix gets a test. Record decisions in `docs/DECISIONS.md`; keep `docs/PLAN.md` current.

## Checks

```bash
npm run typecheck && npx vitest run
```

E2E (needs a build and a keyring for the SMTP test):

```bash
npx electron-vite build && dbus-run-session -- bash -c 'echo -n pw | gnome-keyring-daemon --unlock --components=secrets >/dev/null; XDG_CURRENT_DESKTOP=GNOME xvfb-run -a npx playwright test --trace off'
```

Run one file with `... playwright test test/e2e/phase3.spec.ts --trace off`.
