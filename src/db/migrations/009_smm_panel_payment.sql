-- Pembayaran saldo user untuk order Jasa sosmed (Pusat Panel).
ALTER TABLE smm_panel_orders ADD COLUMN service_name TEXT;
ALTER TABLE smm_panel_orders ADD COLUMN total_paid INTEGER NOT NULL DEFAULT 0;
ALTER TABLE smm_panel_orders ADD COLUMN payment_status TEXT;

UPDATE smm_panel_orders SET payment_status = 'free' WHERE payment_status IS NULL;
