-- Decision 75: an unsent invoice is a draft whatever has been paid on it, and a sent invoice
-- with nothing to pay is paid. Bring statuses saved by earlier versions into line.
UPDATE invoices SET status = 'draft', paid_at = NULL
  WHERE sent_at IS NULL AND status IN ('partially_paid', 'paid');
UPDATE invoices SET status = 'paid', paid_at = COALESCE(paid_at, sent_at)
  WHERE sent_at IS NOT NULL AND status = 'sent' AND paid_cents >= total_cents;
