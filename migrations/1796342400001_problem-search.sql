-- Up Migration
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS problems_active_title_trgm_idx
    ON public.problems USING gin (lower(title) gin_trgm_ops)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS problems_active_slug_trgm_idx
    ON public.problems USING gin (lower(slug) gin_trgm_ops)
    WHERE deleted_at IS NULL;

-- Down Migration
DROP INDEX public.problems_active_slug_trgm_idx;
DROP INDEX public.problems_active_title_trgm_idx;
-- Keep pg_trgm: other database objects may also depend on this extension.
