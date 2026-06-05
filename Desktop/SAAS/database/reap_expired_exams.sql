CREATE OR REPLACE FUNCTION reap_expired_exams()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_reaped_count integer := 0;
    v_attempt RECORD;
BEGIN
    -- Loop through all expired, in-progress exams using row-level locking
    FOR v_attempt IN 
        SELECT id 
        FROM exam_attempts 
        WHERE status = 'IN_PROGRESS' 
          AND expires_at <= NOW()
        FOR UPDATE SKIP LOCKED
    LOOP
        -- 1. Transition exam status and record completion
        UPDATE exam_attempts
        SET status = 'COMPLETED',
            time_over = TRUE,
            completed_at = NOW()
        WHERE id = v_attempt.id;

        -- 2. Mark all associated sections as completed
        UPDATE exam_attempt_sections
        SET status = 'COMPLETED',
            completed_at = NOW()
        WHERE exam_attempt_id = v_attempt.id AND status != 'COMPLETED';

        -- 3. Dispatch async tasks (AI Evaluation) automatically upon completion
        -- MEDIUM-3 FIX: Added ELSE fallback to prevent NULL job_type if schema evolves
        INSERT INTO ai_jobs (exam_attempt_section_id, job_type, status, created_at)
        SELECT id, 
               CASE 
                 WHEN section_type = 'WRITING' THEN 'WRITING_EVAL'
                 WHEN section_type = 'SPEAKING' THEN 'SPEAKING_EVAL'
                 ELSE 'UNKNOWN_EVAL'
               END,
               'PENDING',
               NOW()
        FROM exam_attempt_sections
        WHERE exam_attempt_id = v_attempt.id 
          AND section_type IN ('WRITING', 'SPEAKING');

        -- Increment reaper count
        v_reaped_count := v_reaped_count + 1;
    END LOOP;

    RETURN v_reaped_count;
END;
$$;

-- Index for the reaper to make this 1-minute query extremely fast
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_exam_attempts_reaper 
ON exam_attempts (status, expires_at);
