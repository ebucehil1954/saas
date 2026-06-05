-- HIGH-3 FIX: Source-controlled start_exam RPC
-- Called by examController.ts as: supabase.rpc('start_exam', { p_user_id, p_exam_template_id })
--
-- This function enforces ALL Ironclad Standards:
--   §3.A: Database-First Security (constraints, FOR UPDATE locks, ACID transactions)
--   §3.B: Idempotency at the DB layer via partial unique index
--   §2:   Fail-closed error handling (RAISE EXCEPTION, never silent degradation)

CREATE OR REPLACE FUNCTION start_exam(p_user_id UUID, p_exam_template_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_wallet_id UUID;
    v_total_credits INTEGER;
    v_used_credits INTEGER;
    v_exam_cost INTEGER;
    v_attempt_id UUID;
    v_template RECORD;
    v_section RECORD;
    v_expires_at TIMESTAMPTZ;
BEGIN
    -- ═══════════════════════════════════════════════════════════════
    -- 1. VALIDATE: Fetch and lock the exam template (immutable data)
    -- ═══════════════════════════════════════════════════════════════
    SELECT id, title, exam_type, duration_minutes, credit_cost
    INTO v_template
    FROM exam_templates
    WHERE id = p_exam_template_id AND is_active = TRUE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'TEMPLATE_NOT_FOUND';
    END IF;

    v_exam_cost := v_template.credit_cost;

    -- ═══════════════════════════════════════════════════════════════
    -- 2. GUARD: Check for active exam (enforced by partial unique index,
    --    but we check explicitly to return a clean error instead of a
    --    constraint violation message)
    -- ═══════════════════════════════════════════════════════════════
    PERFORM 1
    FROM exam_attempts
    WHERE user_id = p_user_id AND status = 'IN_PROGRESS';

    IF FOUND THEN
        RAISE EXCEPTION 'USER_HAS_ACTIVE_EXAM';
    END IF;

    -- ═══════════════════════════════════════════════════════════════
    -- 3. LOCK & VALIDATE CREDITS: Lock the wallet row with FOR UPDATE
    --    to prevent concurrent credit deductions (double-spending)
    -- ═══════════════════════════════════════════════════════════════
    SELECT id, total_credits, used_credits
    INTO v_wallet_id, v_total_credits, v_used_credits
    FROM wallets
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'WALLET_NOT_FOUND';
    END IF;

    -- Check available balance (total_credits - used_credits >= exam_cost)
    IF (v_total_credits - v_used_credits) < v_exam_cost THEN
        RAISE EXCEPTION 'INSUFFICIENT_CREDITS';
    END IF;

    -- ═══════════════════════════════════════════════════════════════
    -- 4. DEDUCT CREDITS: Increment used_credits atomically
    --    The CHECK constraint (total_credits >= used_credits) on the
    --    wallets table acts as a DB-level safety net.
    -- ═══════════════════════════════════════════════════════════════
    UPDATE wallets
    SET used_credits = used_credits + v_exam_cost,
        updated_at = NOW()
    WHERE id = v_wallet_id;

    -- ═══════════════════════════════════════════════════════════════
    -- 5. CREATE EXAM ATTEMPT: Insert with server-controlled timestamps
    --    The partial unique index prevents duplicates even if this
    --    function were somehow called concurrently.
    -- ═══════════════════════════════════════════════════════════════
    v_expires_at := NOW() + (v_template.duration_minutes || ' minutes')::INTERVAL;

    INSERT INTO exam_attempts (
        user_id,
        exam_template_id,
        status,
        started_at,
        expires_at,
        created_at
    ) VALUES (
        p_user_id,
        p_exam_template_id,
        'IN_PROGRESS',
        NOW(),
        v_expires_at,
        NOW()
    )
    RETURNING id INTO v_attempt_id;

    -- ═══════════════════════════════════════════════════════════════
    -- 6. CREATE SECTIONS: Auto-generate attempt sections from template
    -- ═══════════════════════════════════════════════════════════════
    INSERT INTO exam_attempt_sections (
        exam_attempt_id,
        section_template_id,
        section_type,
        status,
        created_at
    )
    SELECT
        v_attempt_id,
        id,
        section_type,
        'IN_PROGRESS',
        NOW()
    FROM exam_template_sections
    WHERE exam_template_id = p_exam_template_id
    ORDER BY sort_order;

    -- ═══════════════════════════════════════════════════════════════
    -- 7. RETURN: Structured response for the API layer
    -- ═══════════════════════════════════════════════════════════════
    RETURN jsonb_build_object(
        'attempt_id', v_attempt_id,
        'template_id', p_exam_template_id,
        'exam_type', v_template.exam_type,
        'title', v_template.title,
        'started_at', NOW(),
        'expires_at', v_expires_at,
        'duration_minutes', v_template.duration_minutes
    );
END;
$$;

-- ═══════════════════════════════════════════════════════════════════
-- SUPPORTING CONSTRAINTS & INDEXES (idempotent — safe to re-run)
-- ═══════════════════════════════════════════════════════════════════

-- §3.A: Partial Unique Index — enforces single active exam per user at the DB level
CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_attempts_single_active
ON exam_attempts (user_id) WHERE status = 'IN_PROGRESS';

-- §3.A: CHECK constraint — wallet balance can never go negative
-- (ALTER TABLE is idempotent with IF NOT EXISTS in PG 12+, but we use DO block for safety)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_wallet_credits_balance'
    ) THEN
        ALTER TABLE wallets ADD CONSTRAINT chk_wallet_credits_balance
        CHECK (total_credits >= used_credits);
    END IF;
END;
$$;
