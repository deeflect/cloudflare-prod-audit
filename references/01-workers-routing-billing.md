# Workers Routing, Static Assets & Billing Guardrails

Verified against Cloudflare official documentation (December 2, 2026).

## 1. Which Requests Run Code and Which Count Toward the Bill

A cache hit alone does not mean a free request. Execution order determines billing:

| Request path (in order) | Worker runs? | Billed as Workers request? | Notes |
|---|---|---|---|
| Fresh browser cache | No | No | Revalidation still hits Cloudflare. |
| Proxied origin or no-script route exclusion → Zone CDN | No | No | More specific route with no script exempts a path from a broader Worker route. |
| **Workers Static Assets** (matching asset served first, `cache.enabled` OFF) | No | **No (free, unlimited)** | Assets can be HTML. Calling `env.ASSETS.fetch()` from an already-running Worker still billed that invocation. |
| Ordinary Worker route → handler → `fetch(origin)` → Zone CDN | **Yes** | **Yes** (+ CPU) | Zone Cache Rules do **not** put the Zone CDN ahead of an incoming Worker route. |
| Handler → `caches.default.match()` | **Yes** | **Yes** (+ CPU) | Data-center-local only; does not populate Tiered Cache. Saves backend/R2/D1 ops, not Worker invocations. |
| Opt-in **Workers Cache** (`cache.enabled: true`, Wrangler 4.69+) | No on fresh hit | **Yes (0 CPU)** | **Billing trap:** every hit counts at the Workers request rate, AND enabling it makes normally-free static asset requests and service-binding calls on that Worker billable. |

**Rule of thumb:** Keep `cache.enabled` OFF on asset-first static/hybrid sites. Only consider `cache.enabled: true` on a dedicated compute-heavy API/SSR Worker where skipping CPU + backend calls outweighs paying per-request on hits (and never share it with high-volume static assets).

## 2. Workers Static Assets & `run_worker_first`

- Limits: 20,000 files (Free) / 100,000 files (Paid), max **25 MiB per file**. Move >25 MiB artifacts (WASM, media packs) to R2 behind a custom domain.
- `assets.run_worker_first: false` (default): matching static assets are served free before code runs. Missing files still fall through to the Worker unless `assets.not_found_handling` (`"404-page"` or `"single-page-application"`) handles them.
- `assets.run_worker_first: true` or `["/*"]`: invokes the Worker on **every** request, including CSS/JS/images and scanner 404s.
- **Narrow pattern array** (Wrangler 4.20+, max 100 entries):
  ```jsonc
  "assets": {
    "directory": "./dist/client",
    "binding": "ASSETS",
    "not_found_handling": "404-page",
    "run_worker_first": ["/api", "/api/*", "!/api/docs", "!/api/docs/*"]
  }
  ```
  - **Bare-path trap:** Unlike Pages `_routes.json` (where `/api/*` also matched `/api`), Workers requires **both** `"/api"` and `"/api/*"`.
  - Negative matches (`!…`) route to assets and win regardless of order; on Free quota exhaustion, positive matches return `429` while negative matches still serve assets.
  - **Audit before tightening:** Always inspect the Worker entrypoint for R2 image proxy routes, HTML form `POST` endpoints (native mobile forms hit `405` at the asset layer!), webhooks, auth callbacks, and redirects before removing `run_worker_first: true`.
- **Pages → Workers migration:** Cloudflare recommends Workers Static Assets for new projects. Existing Pages sites with `functions/` must inspect generated `_routes.json` (max 100 rules, max 100 chars each) so static assets aren't billed as Function invocations.

## 3. Workers Pricing, CPU, Placement & Subrequests

- **Free:** 100,000 requests/day (resets 00:00 UTC), 10 ms CPU/request, 50 external subrequests/request (1,000 internal).
- **Paid ($5/mo account):** 10M requests + 30M CPU-ms included; overage `$0.30/M` requests + `$0.02/M` CPU-ms. No wall-clock duration charge on standard HTTP Workers (network wait is free). Paid default CPU limit is 30,000 ms (max 300,000 ms). Paid default subrequests: 10,000 (configurable up to 10M via `limits.subrequests`).
- **`limits.cpu_ms`:** Caps CPU per single invocation — does **not** cap total request count or monthly spend.
- **`ctx.waitUntil()`:** Extends lifetime up to 30s after response; still consumes CPU and can be canceled. Use Queues for durable delivery.
- **`placement.mode: "smart"`:** Moves execution closer to slow backends automatically; improves latency, does not change request count.
- **Service Bindings:** Avoid public URL hops; on standard Workers (without `cache.enabled`), charge 1 incoming request + combined CPU (max 32-invocation chain).

## 4. Observability Pricing Shift (Effective December 1, 2026)

- Free/Pro/Business accounts moved from event-count billing to shared **Cloudflare Observability ingestion + storage** pricing (Enterprise transitions at renewal):
  - **Free:** 0.5 GB uncompressed ingestion/day, 7-day retention (hard stop at daily cap).
  - **Paid:** 50 GB ingestion + 10 GB-month storage/cycle; overage `$0.25/GB` ingestion + `$0.10/GB-month` storage.
- **Default trap:** Newly created Workers turn `observability.enabled` ON at `head_sampling_rate: 1` (100%) plus automatic invocation logs.
- **Fix:** Set `"observability": { "enabled": true, "head_sampling_rate": 0.1 }` (or `0.01` on busy public sites), or `"logs": { "invocation_logs": false }`, or disable on privacy-sensitive endpoints. Note: **Workers Trace Events Logpush** retains its separate meter (10M reqs/mo included on Paid, then `$0.05/M`).

## 5. Account Spend Limits (November 2026)

- Workers and Durable Objects now support separate account-wide spending limits (Dashboard or CLI).
- **Critical boundaries:**
  1. Hitting a spend limit interrupts **every** app using that product across the whole account.
  2. A Workers spend limit covers **requests + CPU only** — it **excludes KV, R2, D1, and the $5 subscription**.
  3. Reporting/enforcement lag means bills can slightly exceed the configured threshold.
  4. Account Budget Alerts send notifications only — they do not stop traffic.

## 6. Workers Builds & Pages Builds (Monorepo Waste)

- **Workers Builds:** 3,000 build min/mo Free (1 concurrent) / 6,000 min Paid (6 concurrent), then `$0.005/min`, 20-min timeout.
- **Pages Builds:** Metered by **build count** (500 Free / 5,000 Pro / 20,000 Business), 20-min timeout.
- **Traps:**
  - Setting a monorepo build root alone does **not** filter pushes — configure **Build Watch Paths** for the app directory, shared packages, and lockfile.
  - Avoid double builds when both Workers Builds' `Build command` AND `wrangler.jsonc`'s `build.command` run `npm run build` (leave one empty, or keep one CI trigger per branch).

## 7. Cloudflare Snippets (Pro+ Free Compute)

- **Pro / Business / Enterprise** include **unlimited Snippet invocations at $0** (25 / 50 / 300 snippets; 2 / 3 / 5 subrequests; 5 ms CPU, 2 MB RAM, 32 KB bundle). Not available on Free.
- On Pro+ zones, replace lightweight Workers that only strip tracking params (`utm_*`), rewrite headers, or run dynamic redirects (with no bindings) with Snippets to cut Worker invocations to zero.

## 8. Wrangler Ownership & Clean Config Baseline

- Prefer `wrangler.jsonc` with `"$schema": "./node_modules/wrangler/config-schema.json"`.
- From `compatibility_date >= 2026-08-04`, `nodejs_compat` v2 is ON by default (from `2025-04-01`, `nodejs_compat_populate_process_env` is ON when Node compat is enabled).
- Always persist `"workers_dev": false` and `"preview_urls": false` in config on custom-domain production Workers — disabling in the Dashboard alone gets reverted on the next `wrangler deploy`.
- `wrangler deploy` reconciles `vars` and `routes` unless `keep_vars: true` is set. Separate environments under `env.staging` must re-declare non-inherited `vars` and bindings.
- From Wrangler `4.150.0`, `upload_source_maps` defaults on for resolvable maps (15 MiB gzip / 60 MiB raw max); keep server source maps outside `assets.directory`.
