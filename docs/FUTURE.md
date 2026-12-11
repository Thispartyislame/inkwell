# Future ideas (out of scope for now)

- Online customer portal / online approval links (needs hosting)
- Accepting card payments in-app (Stripe/Square)
- Live supplier catalog/inventory APIs (S&S Activewear, SanMar)
- QuickBooks sync
- Multi-user / network sync
- Simulated process, index, and CMYK separations from raster/photographic art
- Driving a film printer directly / RIP features (ink density control, dot gain curves)
- Per-imprint quantity combining (same front, different backs)
- Multiple pricing tiers per customer (schema leaves room via `pricing_rules` rows)
- Auto-update and code signing (both need accounts/services)
- Code signing / notarization for Windows and macOS (needs paid certificates and an Apple developer account)
- Charts on the dashboard and reports
- Separations: true halftones that clip dots to shape edges; per-color halftone angles; outline text through bundled fonts
- Separations: importing EPS without Inkscape/Ghostscript (would need a PostScript interpreter)
- Linux .deb/.rpm packages (AppImage only for now)

## Recommendations from the section review (December 2026)

- ~~Back up attachments with the database (one zip), with a second copy to a USB or synced folder~~ (done in Phase 7, decisions 100, 109, 110)
- Saved product catalog for promo items and drinkware (supplier, cost, default price), like garments
- A/R aging report (current / 30 / 60 / 90+), customer statements and reminder emails
- Refunds and customer credits instead of void-and-reissue; snapshot the PDF at send time
- Screens on file per customer, so reorders skip screen and digitizing fees automatically
- Production calendar: print date / press per job, week view, "late" filter; items count as pieces on the board
- Garment receiving: PO per supplier, received quantities per size, shortages flagged
- Approval form with recorded sign-off, and quote expiry reminders
- Customer import/export and duplicate merge; saved CSV mappings per supplier with a cost-change preview
- IPC argument validation at one central layer
- Separations: keep linked imprints in sync, per-plate halftone controls, trap only into adjacent colors
- Hat lines: hide the 2XL+ cost boxes; global search over item names; CSV import keeps "S/M" whole
- Separate document accent color from the app's button color
- Code signing / notarization (needs paid certificates — ask first)
