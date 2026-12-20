-- Up Migration
ALTER TABLE public.users ADD COLUMN migration_probe text;

-- Down Migration
ALTER TABLE public.users DROP COLUMN migration_probe;
