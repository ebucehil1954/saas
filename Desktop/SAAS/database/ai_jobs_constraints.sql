-- MEDIUM-3 FIX: Enforce NOT NULL on ai_jobs.job_type at the database level.
-- Combined with the ELSE 'UNKNOWN_EVAL' fallback in complete_exam.sql and
-- reap_expired_exams.sql, this guarantees that no AI job can ever be created
-- without a defined evaluation type — even if future code changes introduce
-- new section_type values.

-- Idempotent: uses DO block to check before altering
DO $$
BEGIN
    -- Only add the constraint if the column currently allows NULLs
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'ai_jobs'
          AND column_name = 'job_type'
          AND is_nullable = 'YES'
    ) THEN
        ALTER TABLE ai_jobs ALTER COLUMN job_type SET NOT NULL;
    END IF;
END;
$$;

-- Additional safety: add a CHECK constraint to restrict job_type to known values
-- This acts as an application-level enum enforced at the DB layer
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_ai_jobs_job_type_valid'
    ) THEN
        ALTER TABLE ai_jobs ADD CONSTRAINT chk_ai_jobs_job_type_valid
        CHECK (job_type IN ('WRITING_EVAL', 'SPEAKING_EVAL', 'UNKNOWN_EVAL'));
    END IF;
END;
$$;
