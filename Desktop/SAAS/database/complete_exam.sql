CREATE OR REPLACE FUNCTION complete_exam(p_user_id UUID, p_attempt_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_exam_status TEXT;
BEGIN
    -- 1. Lock the exam_attempts row using FOR UPDATE to prevent race conditions
    SELECT status INTO v_exam_status
    FROM exam_attempts
    WHERE id = p_attempt_id AND user_id = p_user_id
    FOR UPDATE;

    -- If not found, it might belong to another user or doesn't exist
    IF NOT FOUND THEN
        RAISE EXCEPTION 'EXAM_NOT_FOUND_OR_UNAUTHORIZED';
    END IF;

    -- 2. Enforce Strict State Machine
    IF v_exam_status = 'COMPLETED' THEN
        RAISE EXCEPTION 'EXAM_ALREADY_COMPLETED';
    END IF;

    IF v_exam_status != 'IN_PROGRESS' THEN
        RAISE EXCEPTION 'EXAM_INVALID_STATE';
    END IF;

    -- 3. Transition exam status and record completion time securely on the server
    UPDATE exam_attempts
    SET status = 'COMPLETED',
        completed_at = NOW()
    WHERE id = p_attempt_id;

    -- 4. Mark all associated sections as completed
    UPDATE exam_attempt_sections
    SET status = 'COMPLETED',
        completed_at = NOW()
    WHERE exam_attempt_id = p_attempt_id AND status != 'COMPLETED';

    -- 5. Dispatch async tasks (AI Evaluation) automatically upon completion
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
    WHERE exam_attempt_id = p_attempt_id 
      AND section_type IN ('WRITING', 'SPEAKING');

END;
$$;
