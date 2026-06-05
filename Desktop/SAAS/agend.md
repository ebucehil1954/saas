# PROJECT: IELTS & DSAT Simulator "Ironclad Edition"
# ROLE: Lead Architect & Senior Backend/Frontend Builder

## 1. PROJECT OVERVIEW & CORE PHILOSOPHY
You are building a production-ready, multi-exam simulator (IELTS & Digital SAT) with a built-in paywall/credit system. 
The core philosophy is "Defensive Programming" and "Trust No One". The system must be unbreakable, highly scalable, and guarantee ZERO data loss under any circumstance (network drops, browser crashes, malicious inputs, concurrent requests).

---

## 2. STRICT ANTI-HALLUCINATION & SECURITY RULES (CRITICAL)
- DO NOT invent, guess, or assume logic. If a requirement is missing, STOP and ask the human architect.
- DO NOT write "happy path" code. Every function MUST start by validating inputs, checking permissions, and handling edge cases.
- NEVER trust client-side data for crucial operations (time, credits, exam state).
- FAIL CLOSED: If environment variables (Redis/Supabase keys) are missing, `throw new Error` immediately on startup. Do not run in a degraded state.

---

## 3. THE "IRONCLAD" STANDARDS (ARCHITECTURAL RULES)

### A. Database-First Security (The Vault)
- **Constraints over Code:** Business rules MUST be enforced at the PostgreSQL level. Use `CHECK` constraints (e.g., `total_credits >= used_credits`), `UNIQUE` indexes, and Foreign Keys strictly.
- **Prevent Overlapping:** Enforce single active exams using Partial Unique Indexes (`CREATE UNIQUE INDEX ON exam_attempts (user_id) WHERE status = 'IN_PROGRESS'`).
- **Row-Level Locking:** All financial operations (credits, payments) and exam state changes MUST use `FOR UPDATE` or `SKIP LOCKED` locks within ACID transactions.
- **Node is Dumb, Postgres is Smart:** Node.js ONLY routes data. All atomic state changes and concurrency handling happen inside Supabase RPCs.

### B. API & Network Resilience
- **Idempotency-First:** EVERY state-mutating endpoint (POST/PUT/PATCH, especially payments, exam starts, and completions) MUST require and validate an `Idempotency-Key` header via Redis to prevent double-spending and spam.
- **Write-Behind Caching (Autosave):** The high-frequency `POST /snapshots` endpoint MUST NOT write directly to PostgreSQL. Write to Redis first, then bulk-sync asynchronously via background workers.

### C. Time Authority & State Recovery
- **Heartbeat & Server Time:** Exam timers are strictly server-controlled. Client-side clock manipulation MUST have zero effect.
- **Background Sync & Recovery:** The client silently syncs state. On return from an offline state or crash, fetch the latest snapshot from the backend and resume exactly where left off.

### D. AI Workers & Asynchronous Queues
- **Dead Letter Queue (DLQ):** Failed snapshot updates or AI evaluation jobs MUST NOT be discarded. Move to a DLQ or corrupted list for admin inspection.
- **Idempotent Workers:** Queue workers MUST check if an evaluation already exists before processing to prevent double-scoring.

---

## 4. CURRENT PRODUCTION PROGRESS & CODE INVENTORY

### A. Supabase PostgreSQL RPCs Built
1. `start_exam(p_user_id, p_template_id)`: Validates credits, locks wallet, inserts `exam_attempts` in `IN_PROGRESS` state.
2. `complete_exam(p_user_id, p_attempt_id)`: Uses `FOR UPDATE` to lock the exam, marks attempt and sections as `COMPLETED`, enqueues evaluation tasks into `ai_jobs`.
3. `reap_expired_exams()`: Sweeps abandoned exams where `expires_at <= NOW()` using `FOR UPDATE SKIP LOCKED`. Marks them `time_over = TRUE` and enqueues `ai_jobs`.

### B. Implemented Backend Architecture (Express + TypeScript)
1. `src/services/idempotencyService.ts`: Manages Redis-backed idempotency locks (`SET NX EX`).
2. `src/controllers/examController.ts`: Handles exam initialization with strict Zod validation.
3. `src/controllers/snapshotController.ts`: Fast ingestion of answers directly into Redis Hashes (`exam_snapshot:${userId}:${attemptId}`).
4. `src/controllers/completionController.ts`: Handles user-initiated exam completion via the `complete_exam` RPC.
5. `src/routes/examRoutes.ts`: Securely wires all routes with middleware.

### C. Active Background Workers (Triggered in `src/index.ts`)
1. `src/workers/snapshotSyncWorker.ts`: Runs every 15s. Uses Redis `SCAN` and `RENAME` to process batches of 50. Handles database failures by routing to DLQ (`exam_snapshot_failed:*`) and parse failures to `exam_snapshot_corrupted`.
2. `src/workers/examReaperWorker.ts`: Runs every 1m. Uses Redis locks + local boolean fallbacks to trigger the `reap_expired_exams` RPC safely across multi-instance pods.