# Caching Architecture, Headers, Vary & Invalidation

Verified against Cloudflare official documentation (December 2, 2026).

## 1. Default Cache Eligibility & Rule Precedence

- **Zone CDN defaults:** Caches static file extensions (CSS, JS, PNG, SVG, WOFF2, `robots.txt`) by **extension**, not MIME type. HTML and JSON are **not** cached by default.
- **Default TTLs when origin sends no freshness header:** 120 min for `200`/`206`/`301`, 20 min for `302`/`303`, 3 min for `404`/`410`, none for other statuses. Cold eligible `HEAD` can trigger a full `GET` from origin.
- **Cache Rules** (**Caching → Cache Rules**): 10 / 25 / 50 / 300 rules (Free / Pro / Business / Enterprise). Settings accumulate; **last matching rule wins** on conflicts.
- **Worker subrequest precedence:** With `compatibility_date >= 2025-04-02`, `fetch(req, { cf: { ... } })` overrides Zone Cache Rules (which override legacy Page Rules). Cache API requires `2025-05-19+` compatibility dates for the same precedence. **Reminder:** this governs the Worker's *outbound subrequest*, not whether the Worker runs.

## 2. The `Set-Cookie` + Forced Edge TTL Auth-Leak Trap

- **Default safe behavior:** With **Eligible for cache** + **Respect origin**, an origin response containing `Set-Cookie` keeps the cookie and is **not** cached.
- **CRITICAL TRAP:** If a Cache Rule ALSO forces Edge TTL (**Ignore cache-control header and use this TTL** / `edge_ttl.mode: "override_origin"` or **Status Code TTL**), Cloudflare can **strip `Set-Cookie` and cache the personalized HTML body**, serving User A's account page to User B!
- **Fix:**
  1. Scope public HTML Cache Rules strictly to public hostnames/paths.
  2. Add a later **Bypass cache** rule matching session cookies (`http.cookie contains "session_id="`, `auth`, etc.), `Authorization` headers, and `/login`, `/admin`, `/app`, `/account`, `/checkout`.
  3. Return `Cache-Control: private, no-store` from authenticated routes and honor origin directives.
  4. Verify with two synthetic signed-in sessions + one anonymous session on the same URL — inspect **body identity**, not just headers.

## 3. Response Headers: Browser vs Edge (`stale-while-revalidate`)

Header evaluation order at Cloudflare Edge:
1. `Cloudflare-CDN-Cache-Control` (Cloudflare-only; stripped before browser)
2. `CDN-Cache-Control` (forwarded downstream)
3. `Cache-Control` (controls browser & fallback edge)

- **Origin Cache Control** is permanently ON for Free/Pro/Business. `no-cache` allows storage with revalidation; `no-store` forbids storage.
- **Public HTML pattern (fresh edge + async revalidation + no stale browser trap):**
  ```http
  Cache-Control: public, max-age=0, must-revalidate
  Cloudflare-CDN-Cache-Control: public, max-age=300, stale-while-revalidate=30
  ```
  - **SWR trap:** Keep `s-maxage`, `must-revalidate`, and `proxy-revalidate` **out** of the **edge** directive (`Cloudflare-CDN-Cache-Control`) when relying on `stale-while-revalidate` (`UPDATING`). Note: Cache API (`caches.default`) does not implement `stale-while-revalidate`.
- **Immutable header trap:** Only set `Cache-Control: public, max-age=31536000, immutable` on **content-hashed filenames** (e.g., `/_astro/*`, `/_next/static/*`, `/assets/*-[hash].js`). **Never** set `immutable` on `/favicon.ico`, `/og/*`, `/images/*`, `/robots.txt`, or `/sitemap.xml` — purging Cloudflare cannot evict a browser's fresh copy! For descriptive stable image URLs, use a short browser TTL + longer edge TTL + targeted purge on update.
- **Negative / transient error caching trap:** Never cache `5xx` or upstream failure responses in KV/D1/Cache API (`cf.cacheTtlByStatus: { "200-299": 300, "404": 5, "500-599": -1 }`). Caching an intermittent upstream `520` turns a 5-second blip into a multi-day outage until cache-versioned or purged.

## 4. `Vary` (Available on All Plans as of Nov 25, 2026)

- Default Zone CDN only varies on `Accept-Encoding` and configured image variants — serving HTML and Markdown (or locale/device variants) on one URL without configuring `Vary` causes **cross-contamination**.
- **Cache Rules → Vary** is now available on **all zone plans** (Free/Pro/Biz/Ent), or via `cf.vary` on Worker subrequests (`normalize`, `passthrough`, or `bypass`). `Vary: *` bypasses cache.
- Opt-in **Workers Cache** honors arbitrary `Vary` headers verbatim by default (watch out for cardinality explosion!).

## 5. Cache Hit Ratio Killers & Free Boosters

| Lever | Plan | Behavior & Action |
|---|---|---|
| **Smart Tiered Cache** | **All plans (Free+)** | Turn **ON** (**Caching → Tiered Cache**). Consolidates regional misses into an upper tier so origin isn't hammered from 300+ PoPs. (Generic Global / Regional / Custom are Enterprise-only.) |
| **Query String Fragmentation** | All plans (full ignore/sort); Enterprise (selective include/exclude) | Default cache key includes the full query string — `utm_source`, `fbclid`, `gclid` shatter cache hit ratios. On Free/Pro/Biz: ignore full query string on purely static paths that never use query params, OR on Pro+ strip known tracking params with a free **Snippet** (preserve signed URLs, pagination, search, affiliate `ref`). Avoid Query String Sort on signed/order-sensitive URLs. |
| **Cache Deception Armor** | **All plans (Free+)** | Opt in via Cache Rule for Zone CDN. Checks URL extension against response MIME type so `/account/profile.css` returning `text/html` is not cached. |
| **Cache Reserve** | Paid R2-backed add-on | `$0.015/GB-mo` + `$4.50/M` Class A + `$0.36/M` Class B (rounded up to millions). Requires `Content-Length` + ≥10h TTL. **Does NOT apply to public R2 buckets** (which already have $0 egress). Only enable when proven origin egress fees exceed Reserve op charges *after* Smart Tiered Cache. |
| **Purge by Tag / Prefix / File** | **All plans (Free+)** | Attach `Cache-Tag: product-42,catalog` (up to 16 KB). Free limits: single-file 800 URLs/s (100/req); tag/prefix/host bulk purge 5 req/min (burst 25, 100 ops/req). Prefix purge covers query variants. Workers Cache uses `ctx.cache.purge()` / `ctx.cache.invalidate()` instead of Zone purge. |
| **Browser TTL** | All plans | Zone default is 4 hours — set to **Respect Existing Headers** so your app controls client freshness cleanly. |

## 6. Verification Checklist

1. Fetch a public URL **twice** (`curl -sI`): verify `cf-cache-status: HIT` and incrementing `age` on request 2.
2. Repeat with `?utm_source=cf_audit_probe`: check if `cf-cache-status` drops to `MISS`.
3. For mixed format/auth URLs, alternate `Accept` headers and test anonymous vs two signed-in cookies to confirm zero cross-leakage.
4. Note on Cache Analytics (Pro+): `REVALIDATED` counts as origin-served by request count, edge-served by bytes. Always pair cache hit ratio with Worker invocation counts.
