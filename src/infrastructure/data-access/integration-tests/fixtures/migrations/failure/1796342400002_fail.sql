-- Up Migration
ALTER TABLE public.users ADD COLUMN migration_probe text;
SELECT 1 / 0;
