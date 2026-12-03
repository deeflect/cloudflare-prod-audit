# Storage, Media, AI & Edge Billing Traps

Verified against Cloudflare official documentation (December 2, 2026). Workers Spend Limits do **not** cap KV, R2, D1, Images, or Argo.

## 1. R2 Object Storage

- **Standard pricing:** Free allowance = 10 GB-mo, 1M Class A (writes/lists), 10M Class B (reads/HEADs). Overage: `$0.015/GB-mo`, `$4.50/M` Class A, `$0.36/M` Class B. Internet egress is **$0**.
- **Trap 1 — `r2.dev` or Worker-proxied reads:** `r2.dev` is rate-limited and has **no CDN caching**. A Worker calling `bucket.get()` on every request bills a Class B op + Worker invocation every time (10M reads/day = ~$104/mo in Class B reads even with `$0` storage!).
  - **Fix:** Attach a **Custom Domain** under **R2 → bucket → Settings → Custom Domains** for public assets so Zone CDN + Smart Tiered Cache absorb reads before R2 is touched. Keep private buckets private.
- **Trap 2 — R2 Infrequent Access (IA):** `$0.01/GB-mo`, `$0.01/GB` retrieved, `$9/M` Class A, `$0.90/M` Class B, **no Standard free allowance**, and a **30-day minimum storage duration** (deleting early still bills 30 days). Reading 1 GB once costs `$0.01` — twice the `$0.005/mo` saved over Standard. Only use IA for true cold archives read <1× every 2+ months.
- **Trap 3 — Abandoned multipart uploads:** Pending parts consume storage and each part upload is Class A. New buckets auto-create a **7-day catch-all abort lifecycle rule**, so audit **replaced/imported** lifecycle policies (`GET /accounts/{id}/r2/buckets/{name}/lifecycle`) to confirm an enabled abort rule still covers all prefixes, and monitor `uploadCount`.

## 2. Workers KV

- **Free:** 100k reads, 1k writes/deletes/lists per day. **Paid:** 10M reads, 1M writes/deletes/lists per month; overage `$0.50/M` reads, `$5.00/M` writes/deletes/lists.
- **Traps:**
  - Bulk reads still count **per key**.
  - `list()` is 10× pricier than reads and slow — never call `KV.list()` on page render; maintain an index key or use D1.
  - `KV.get(key, { cacheTtl: 300 })` (default 60s, min 30s) reduces latency and also caches missing keys, **but does not eliminate a billed KV read** — avoid calling KV at all (serve via CDN/static/in-memory) to cut read charges.
  - Queue/webhook loops writing to KV can multiply writes exponentially; enforce idempotency keys.

## 3. D1 (SQLite)

- **Billing is rows scanned & written** — a 1-row result from an unindexed table scan bills thousands of rows!
  - **Free:** 5M rows read, 100k written/day. **Paid:** 25B rows read, 50M written/month; overage `$0.001/M` read, `$1.00/M` written.
- **Check:** Inspect `meta.rows_read` and `EXPLAIN QUERY PLAN` on hot queries. Add indexes for read-heavy lookups (each index adds a write on mutation).
- **Read replication:** Free compute/storage (same row billing), enabled in **D1 → Settings**, but requires `DB.withSession()` in code — normal `env.DB` queries still hit primary. Use session bookmarks for read-after-write consistency.
- **Atomicity:** Multi-statement writes must use `env.DB.batch([...])` so partial failures don't corrupt state.

## 4. Durable Objects & Queues

- **Durable Objects:** Paid includes 1M requests + 400k GB-s/mo; overage `$0.15/M` requests + `$12.50/M` GB-s. Active/non-hibernating objects bill duration at **128 MB allocated** even when idle. Always use the **WebSocket Hibernation API** for long-lived sockets (incoming messages bill at 20:1 ratio; outgoing messages are free) and eliminate stray timers/pending I/O keeping objects awake.
- **Queues:** Free 10k ops/day; Paid 1M ops/mo then `$0.40/M`. Each 64 KB chunk takes 3 ops (write + read + delete); retries add reads (default 3 retries). Tune `max_batch_size` (1–100, default 10) and `max_batch_timeout` (0–60s, default 5s) to cut consumer invocations, and call `msg.ack()` per succeeded message so partial batch failures don't replay succeeded work. Guard against consumers re-enqueuing jobs into infinite chains.

## 5. Image Transformations (`/cdn-cgi/image/`)

- **Pricing:** Free includes 5,000 unique transformations/month (then HTTP error `9422` on new variants; cached variants keep serving). Paid includes 5,000, then `$0.50/1,000`.
- **Uniqueness trap:** One source image requested at 5 widths counts as **5 unique transforms/month** (format & quality excluded). If `/cdn-cgi/image/` is open to arbitrary query widths or origins, any crawler/attacker can probe `width=101,102,103...` and burn quota or run up a bill.
- **Fix:**
  1. Restrict allowed source origins & path prefixes (default allows all same-zone subdomains and only checks the *initial* URL before redirects!).
  2. Map **named sizes** to a small fixed set of widths in a Worker, validate source paths server-side, and disable the public URL transformation interface if it creates an unprotected alternate path.

## 6. Containers

- Requires Workers Paid. Metered every 10 ms: **25 GiB-h RAM** (`$0.0000025/GiB-s`), **375 vCPU-min** (`$0.000020/vCPU-s`), **200 GB-h disk** (`$0.00000007/GB-s`), plus Worker + DO charges and egress above regional free tiers (1 TB NA/EU, 500 GB elsewhere).
- **Trap:** RAM and disk bill at **provisioned size until the container sleeps**, even at 0% CPU. Audit `setInactivityTimeout(ms)` (current API) / legacy `sleepAfter`, ensure quiet batch jobs have an overlap guard and appropriate timeout, and stay within the 50 GB/account registry cap.

## 7. Workers AI, Browser Run & Search for Agents

- **Workers AI:** 10,000 neurons/account/day free (resets 00:00 UTC); Paid `$0.011/1,000` extra neurons. Never expose unauthenticated inference routes — enforce auth, per-caller rate limits, and `max_tokens`.
- **Browser Run (formerly Browser Rendering):** Free = 10 browser-min/day (3 concurrent); Paid = 10 browser-hr/mo (`$0.09/hr`) + 10 concurrent browsers averaged across daily peaks (`$2/extra browser/mo`, runtime cap 200). Always close sessions promptly!
  - **`POST /accounts/{id}/browser-run/crawl` trap:** Paid supports up to **100,000 pages/job** — always pass an explicit small `limit`. Static `render: false` is unbilled during beta (slated for Workers pricing post-beta); JSON extraction can add Workers AI charges.
- **Search for Agents (`/.well-known/search`):** Account-wide AI Search billing started **Dec 1, 2026** (1,000 free semantic queries/mo shared across all zones, then `$0.75/1,000` billed to the site owner!). Keep **OFF** on $5 Workers Paid accounts unless gated by a WAF rate limit on `/.well-known/search` and monitored closely.

## 8. AI Gateway, Argo, Logpush, Vectorize, Hyperdrive, Workflows

- **AI Gateway:** Caching defaults **OFF** (**AI → AI Gateway → Settings → Cache Responses**). Exact-match key saves upstream LLM inference cost (`cf-aig-cache-status: HIT/MISS`, `cf-aig-cache-ttl` 60s–1mo). When global caching is OFF, per-request opt-in requires `cf-aig-cache-key` (TTL header alone does not opt in; default TTL with custom key = 5 min). Verify gateway ID matches live config so fallback code doesn't mask a misconfigured gateway!
- **Argo Smart Routing:** `$5/zone/mo` (1 GB included) + `$0.10/GB` transferred **between Cloudflare and origin**. Can cause surprise bills on media-heavy or low-cache-hit zones (1,001 GB origin fill = `$105/mo`). Enable **Smart Tiered Cache** (free!) first before ever paying for Argo.
- **General Logpush (non-Enterprise):** 25 GB/mo internal (`$0.03/GB`), 25 GB/mo external (`$0.10/GB`), 1 GB transform input (`$0.04/GB`). Separate from Observability Logs and Workers Trace Events Logpush.
- **Vectorize:** Metered by dimensions (Free 30M queried / 5M stored; Paid 50M / 10M, then `$0.01/M` queried).
- **Hyperdrive:** Free counts cached reads + mutations toward 100k queries/day; Paid = unlimited queries (upstream DB billing separate).
- **Workflows:** Shares Workers req/CPU pricing + steps (Free 3k/day, Paid 500k/mo then `$0.80/100k` + `$0.20/GB-mo` state). Waiting uses zero CPU.
