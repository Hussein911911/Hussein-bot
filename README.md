# Obsidian Quantum Terminal

A dark, responsive crypto-trading command center with a React/TypeScript dashboard, a Cloudflare Worker execution service, and a Supabase PostgreSQL/Realtime data layer. The initial state is **paused and TESTNET**. The UI runs in safe preview mode until connected; it does not invent live prices or submit simulated orders.

> **Trading risk:** automated derivatives trading can lose more than expected, including through slippage, outages, and exchange-side liquidation. Start on testnet. The risk guard is defense in depth, not a guarantee against loss. Review and test the code, exchange permissions, and operational setup before enabling real-money trading.

## Repository layout

- `frontend/` — Vite, React, TypeScript, responsive command center and Supabase Realtime client.
- `worker/` — Cloudflare Worker, scheduled market scan, Bybit V5 signing, indicators, decision engine, order and risk modules.
- `supabase/schema.sql` — idempotent schema for bot parameters, trades, logs, and equity snapshots, with restrictive RLS and Realtime publication. It defines no credential/key storage columns.

## Requirements

- Node.js 20 or newer and npm.
- A Supabase project.
- A Cloudflare account with Workers and Pages enabled.
- Bybit API credentials. Use a **testnet-only** key for initial verification.
- An OpenAI-compatible API key only when using `AI_HYBRID`; deterministic strategies do not need an AI key.

## Local development

```sh
npm install
npm run dev:worker
```

In another terminal, run `npm run dev`. The Vite development server proxies `/api/*` to the Worker on port 8787, so browser code uses same-origin relative API paths locally. For private Supabase data, provide `frontend/.env.local`:

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-public-anon-key
```

The Supabase anon/publishable key is a public client key protected by RLS; **never** put the service-role key, Bybit credentials, or AI key in the frontend. Without the Pages values the dashboard deliberately displays safe, clearly labeled preview data and all order controls remain disabled. `.env.example` labels Pages values, Worker secrets, and Worker runtime vars separately; copy only the Pages section into Cloudflare Pages.

### Secret boundary

**Cloudflare Worker secrets** (create with `wrangler secret put`; never use a `VITE_` prefix):

| Secret | Purpose |
|---|---|
| `BYBIT_API_KEY`, `BYBIT_API_SECRET` | Bybit testnet credentials for the safe default mode |
| `SUPABASE_SERVICE_ROLE_KEY` | Worker-only database access; bypasses RLS and must remain private |
| `AI_API_KEY` | Optional server-only key for `AI_HYBRID`; missing key fails closed to HOLD |
| `BYBIT_MAINNET_API_KEY`, `BYBIT_MAINNET_API_SECRET` | Optional, separate Worker-only keys if MAINNET is deliberately enabled |

The Worker also requires **non-secret runtime vars** `SUPABASE_URL` and `SUPABASE_ANON_KEY` to call Supabase Auth and validate access tokens. `SUPABASE_ANON_KEY` is public by design (the Pages counterpart is `VITE_SUPABASE_ANON_KEY`); it is not a service key. Set these as ordinary Worker vars in Cloudflare/Wrangler, not as secrets. `FRONTEND_ORIGIN`, `BYBIT_RECV_WINDOW`, `BYBIT_BASE_URL`, `AI_API_URL`, and `AI_MODEL` are also non-secret Worker vars. `AI_API_URL` defaults to the OpenAI-compatible chat-completions endpoint. Set `FRONTEND_ORIGIN` to the exact deployed Pages origin.

The Worker mode-selects the exchange API host, starts paused in TESTNET, and requires separate mainnet credentials before it can sign MAINNET private requests. Do not store any of these credentials in Supabase.

Useful checks:

```sh
npm run build
```

## Three-step deployment

### 1. Prepare Supabase

1. Run `supabase/schema.sql` in the Supabase SQL editor. It is idempotent and seeds one **inactive TESTNET** config row.
2. Email auth is enabled in the connected project, but self-signup is disabled. Create or invite the operator in Supabase Auth, set that user's **`app_metadata`** to `{ "role": "quant_admin" }` through the dashboard or a trusted server-side admin process, then configure the allowed redirect URLs for local development and Cloudflare Pages. Configure custom SMTP if magic-link delivery is not already set up. Do not put a service-role key in a browser. Only this role can read dashboard tables, change config, or invoke Worker control endpoints; other signed-in accounts cannot access trading data under RLS.
3. Copy the project URL and public anon key for Pages/Worker configuration, plus the service-role key for the Worker only.

### 2. Deploy the Cloudflare Worker

From `worker/`:

```sh
npx wrangler secret put BYBIT_API_KEY
npx wrangler secret put BYBIT_API_SECRET
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
# Optional only for AI_HYBRID:
npx wrangler secret put AI_API_KEY
# Optional separate keys only after testnet validation and deliberate MAINNET setup:
npx wrangler secret put BYBIT_MAINNET_API_KEY
npx wrangler secret put BYBIT_MAINNET_API_SECRET

npx wrangler deploy
```

Before deployment, configure Worker vars `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `FRONTEND_ORIGIN` in Wrangler/Cloudflare. The Supabase URL and anon key are non-secret project/client configuration; set them as ordinary Worker vars, not secret bindings. `FRONTEND_ORIGIN` must match the exact Pages origin. `wrangler.toml` schedules a one-minute Cron Trigger. A scheduled scan reads the persisted config, checks account drawdown, writes an equity snapshot, analyzes market structure and risk, and only considers execution when the master switch is active. The hard gates reject confidence below 75, invalid/directionally incorrect stops, R:R below 1.5, wide spreads, duplicate same-symbol exposure, or exchange-invalid sizing. The daily loss guard disables the bot and submits reduce-only market closes for remaining linear positions.

The trading-mode selector uses separate testnet and optional mainnet keys. The seeded mode is TESTNET; the mainnet option is disabled while the agent is active. Do not enable MAINNET until you have verified testnet fills, stop/target behavior, drawdown handling, and key permissions. Use keys without withdrawal permissions and set exchange-level limits as an additional safeguard.

### 3. Deploy the frontend to Cloudflare Pages

Create a Pages project connected to this repository (or upload the build output) with:

- **Root directory:** `/`
- **Build command:** `npm run build --workspace frontend`
- **Build output directory:** `frontend/dist`

Set these Pages environment variables for both production and preview deployments:

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-public-anon-key
VITE_WORKER_URL=https://obsidian-quantum-worker.your-account.workers.dev
```

`VITE_WORKER_URL` is the public Worker origin used by browser API calls; it is not a secret. The Worker verifies the Supabase access token and enforces the `quant_admin` role. Configure the Worker `FRONTEND_ORIGIN` to the Pages hostname to enable CORS. Redeploy Pages after setting its variables. Confirm the dashboard's Supabase Realtime indicator is live, review the Worker `/api/health` route, test controls using testnet, and leave the master switch off until ready.

## Operating notes

- **AI fails closed:** missing or malformed AI responses cannot become trades. `AI_HYBRID` returns HOLD without `AI_API_KEY`. Trend and mean-reversion strategies are deterministic rule sets and still pass through the same hard risk checks.
- **API authentication:** every manual Worker command—including `/api/bot/config`, `/api/bot/toggle`, `/api/bot/close-all`, and `/api/bot/trigger-scan`—requires a bearer access JWT validated by Supabase Auth (`/auth/v1/user`) and an authenticated owner with `app_metadata.role = quant_admin`. The Worker does not trust a client-supplied role or toggle state. The close-all command pauses the bot first and submits reduce-only market orders; exchange fills can be asynchronous and slippage is possible.
- **Database safety:** only the authenticated `quant_admin` role can read dashboard tables. Browser database privileges are read-only; the Worker’s server-side service role performs all writes after verifying the administrator session. Realtime is enabled for all four tables.
- **Account model:** position sizing uses account equity × configured risk fraction ÷ stop distance, then rounds down to the exchange quantity step and checks instrument min/max limits. Actual fills, fees, funding, gaps, and exchange liquidation can differ from estimates.
- **Decision scope:** candle-derived RSI/EMA/ATR and relative volume are analysis signals, not a promise of predictive performance. The exchange is the source of truth for positions and account state.
- **Logs:** Worker-side errors are returned to authenticated callers and recorded when Supabase is reachable. Treat all keys and account logs as sensitive operational data.
