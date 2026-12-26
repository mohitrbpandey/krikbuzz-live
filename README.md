# Krikbuzz Live

Real-time cricket match centre with sequenced ball replay, over predictions, moderated fan chat, and grounded AI commentary/Q&A.

## Local Setup

1. Backend:
   python3 -m venv backend/.venv
   source backend/.venv/bin/activate
   pip install -r backend/requirements.txt
   cp backend/.env.example backend/.env

2. Frontend build:
   npm --prefix frontend install
   npm --prefix frontend run build

3. Run single server (API + WebSockets + built UI):
   PYTHONPATH=backend backend/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000

## Environment Variables
See backend/.env.example:
- DATABASE_URL: PostgreSQL URL (Neon/Supabase) or SQLite fallback for local dev
- JWT_SECRET: secret key for signing Bearer tokens
- GEMINI_API_KEY and GEMINI_MODEL: optional LLM key (deterministic fallbacks keep the feed working if unset)
- ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME: seeded admin account
- BALL_INTERVAL_SECONDS: simulator cadence (default 2.5 seconds)
- REDIS_URL: optional Redis URL for multi-instance WebSocket pub/sub

## Test Logins
- Admin (seeded on startup): admin@krikbuzz.live / AdminPass123!
- Fan: Create any account via POST /api/auth/signup or the Sign in modal (role is always enforced as fan on the server).

## Feature Status
- M1 Auth and roles: Done (bcrypt hashing, JWT Bearer auth, server-enforced fan/admin, admin-only POST /api/matches/:id/simulate)
- M2 Live feed and scorecard: Done (strictly increasing seq, legal-ball-only overs, run rate, looping demo match)
- M3 Realtime and gap-free reconnect: Done (/ws?matchId=<id>&since=<seq> buffers live events during DB replay and deduplicates by seq)
- M4 Predictions and leaderboard: Done (locked once over starts, unique per fan/loop/innings/over, 10 exact / 3 adjacent / 0 otherwise)
- M5 Fan chat: Done (realtime room broadcast, 5 messages / 10s sliding-window limit returning 429, moderation returning 422)
- M6 Grounded AI: Done (non-blocking ball commentary via asyncio.create_task; SQL-grounded POST /api/matches/:id/ask with refusal when data is missing)
- M7 Product quality: Done (mobile-first dark UI, loading/empty/error states, aria-live scoreboard, keyboard-friendly controls)
- G1 Redis pub/sub hub: Done (enabled automatically when REDIS_URL is configured)
- G2 Innings summary: Done (3-bullet highlight card emitted when an innings completes)
- Bonus: Offline PWA (manifest.webmanifest + sw.js caching /api/matches), browser wicket notifications, voice input on Ask the Match

## AI Usage Log
- Where AI helped: Drafting FastAPI boilerplate, Tailwind responsive layout classes, and contract verification scripts.
- Where AI output was checked and fixed:
  1. Buffered live WebSocket messages in a per-client asyncio.Queue while replaying seq > since from the database, preventing gaps and duplicate deliveries on reconnect.
  2. Kept seq monotonically increasing across demo match loops (loop_number separates prediction rounds) so reconnecting clients never reset behind an older since cursor.
  3. Updated dependency pins (psycopg[binary]>=3.2.10, pydantic>=2.10.4) after Python 3.14 wheel resolution failed on older pinned versions.
- Where AI was intentionally avoided: Legal-ball over math, run rate calculation, prediction locking/scoring (10/3/0), chat rate limits, and server-side RBAC are all deterministic code.
