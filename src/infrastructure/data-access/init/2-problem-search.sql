CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS problems_active_title_trgm_idx
    ON public.problems USING gin (lower(title) gin_trgm_ops)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS problems_active_slug_trgm_idx
    ON public.problems USING gin (lower(slug) gin_trgm_ops)
    WHERE deleted_at IS NULL;
