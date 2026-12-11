-- Phase 6: documents follow the shop's reference invoice, with a black items header bar.
-- New shops (setup not finished, accent still the old blue default) start with black.
-- Shops that finished setup keep whatever accent they have; the setting still works.
UPDATE settings SET accent_color = '#000000'
WHERE id = 1 AND setup_completed_at IS NULL AND lower(accent_color) = '#2563eb';
