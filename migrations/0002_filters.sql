-- Fields shoppers filter on (see src/enrich.js).
ALTER TABLE vehicles ADD COLUMN model_base TEXT;
ALTER TABLE vehicles ADD COLUMN body TEXT;
ALTER TABLE vehicles ADD COLUMN fuel TEXT;
ALTER TABLE vehicles ADD COLUMN third_row INTEGER;
ALTER TABLE vehicles ADD COLUMN color_family TEXT;
ALTER TABLE vehicles ADD COLUMN features TEXT;
ALTER TABLE vehicles ADD COLUMN engine TEXT;
ALTER TABLE vehicles ADD COLUMN cylinders INTEGER;
ALTER TABLE vehicles ADD COLUMN transmission TEXT;
ALTER TABLE vehicles ADD COLUMN seat_rows INTEGER;
ALTER TABLE vehicles ADD COLUMN vin_body TEXT;
ALTER TABLE vehicles ADD COLUMN vin_drivetrain TEXT;
ALTER TABLE vehicles ADD COLUMN vin_fuel TEXT;
ALTER TABLE vehicles ADD COLUMN decoded_at TEXT;
CREATE INDEX IF NOT EXISTS vehicles_price ON vehicles(active, price_cents);
