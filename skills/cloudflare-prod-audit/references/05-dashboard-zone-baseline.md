# Zone Dashboard, API & Wrangler Ownership Baseline

Verified against Cloudflare official documentation (December 2, 2026). Wrangler **cannot** configure zone-level SSL, Speed, Tiered Cache, WAF, Redirects, or AI Crawl Control — reconcile these via REST API, Terraform, or Dashboard.

## 1. SSL/TLS & Origin Protection

| Setting | Dashboard Path / API | Best Default | Trap |
|---|---|---|---|
| **Encryption Mode** | **SSL/TLS → Overview** (`Z/settings/ssl`) | **`Full (strict)`** (confirm Automatic SSL/TLS converged to strict) | `Flexible` uses HTTP to origin → infinite `TOO_MANY_REDIRECTS` loops + unencrypted leg. `Full` skips cert validation. |
| **Always Use HTTPS** | **SSL/TLS → Edge Certificates** (`Z/settings/always_use_https`) | **ON** (once all hostnames work over HTTPS) | On Shopify O2O, forcing HTTPS on ACME challenge paths can break cert renewal. |
| **Auto HTTPS Rewrites** | **Edge Certificates** (`Z/settings/automatic_https_rewrites`) | **ON** if mixed content exists (also fix source URLs) | — |
| **Minimum TLS Version** | **Edge Certificates** (`Z/settings/min_tls_version`) | **`1.2`** | **Cloudflare defaults to `1.0`!** Setting `1.3` excludes `1.2` clients. |
| **TLS 1.3** | **Edge Certificates** (`Z/settings/tls_1_3`) | **ON** | — |
| **HSTS** | **Edge Certificates** (`Z/settings/security_header`) | Staged rollout: short `max-age` → 1y; defer `includeSubDomains` & `preload` until every subdomain is permanently HTTPS | Browsers lock HTTPS until `max-age` expires; turning off in Dashboard does not undo browser cache. |
| **Origin Lockdown** | **Cloudflare Tunnel** OR **Origin Server → Authenticated Origin Pulls** + origin firewall restricted to CF IP ranges | Close public origin HTTP/HTTPS ports when using Tunnel; otherwise enforce AOP + IP allowlist | Orange cloud alone does not hide a previously leaked origin IP or shared DNS-only mail IP. |

## 2. Speed & Optimization (Enable vs Traps)

| Setting | API / Path | Recommendation | Why |
|---|---|---|---|
| **HTTP/3 (QUIC)** | `Z/settings/http3` | **ON** | Faster connections on mobile/lossy networks (all plans). |
| **Compression** | Default auto-negotiated (**Rules → Compression Rules**) | **Keep default** | Defaults: **Zstandard on Free**, Brotli on Pro/Biz, gzip on Enterprise. |
| **Smart Tiered Cache** | `Z/cache/tiered_cache_smart_topology_enable` | **ON** | Free on all plans; slashes origin fan-out misses. |
| **Early Hints** | `Z/settings/early_hints` | **ON** (public pages only) | Sends `103` before Worker auth runs — keep private URLs out of `Link` preload headers. |
| **Speed Brain** | `Z/settings/speed_brain` | **OK ON** (default ON on Free) | Excludes Worker routes and never hits origin on cache miss (returns prefetch `503`). Blame framework/app `<Link prefetch>` if SSR spikes. |
| **URL Normalization** | `Z/url_normalization` | **Incoming ON** (default RFC 3986; Cloudflare mode also fixes `\` and `//`) | Prevents WAF path bypasses and cache-key splits. Test signed URLs before enabling normalization to origin (`both`). |
| **Crawler Hints** | **Caching → Configuration** | **ON** (public indexable sites) | Free IndexNow pings, zero Worker invocations. Ensure preview hosts are `noindex`/authed first. |
| **Rocket Loader** | `Z/settings/rocket_loader` | **OFF** | Defers JS execution; breaks React, Next.js, Astro hydration and analytics. |
| **Email Obfuscation** | `Z/settings/email_obfuscation` | **OFF** | **ON by default at signup!** Injects `/cdn-cgi/l/email-protection` & deferred decoder JS; breaks DOM stability/copyable contact emails. |
| **0-RTT** | `Z/settings/0rtt` | **OFF** (unless all GET/HEAD/OPTIONS are strictly idempotent) | Replay risk (`Early-Data: 1`). Safe on pure static sites. |
| **Hotlink Protection** | `Z/settings/hotlink_protection` | **OFF** (or exempt `/og/*` via Configuration Rule / `hotlink-ok`) | Blocks non-empty external referrers on images, breaking embeds/social shares. |
| **Mirage / Auto Minify** | Legacy | **Ignore / remove from checklists** | **Mirage retired Sept 15, 2025.** **Auto Minify deprecated Aug 5, 2024** (minify in build). |

## 3. Free Ruleset Budgets (Zero Worker Cost!)

Maximize Cloudflare's built-in edge rules before writing a single line of Worker code:

| Feature | Free / Pro / Biz Allowance | Highest-ROI Uses |
|---|---|---|
| **WAF Custom Rules** (`http_request_firewall_custom`) | **5 / 20 / 100** | 1. **Block impossible probes before compute** on non-WP hosts: `http.request.uri.path in {"/wp-login.php" "/xmlrpc.php" "/.env"}` (scoped by hostname!).<br>2. **Selected AI/bad crawler blocks** (AI Crawl Control shares 1 rule).<br>3. **Protect real admin paths** (avoid blanket country/ASN blocks that cut off Stripe/Googlebot). |
| **Rate Limiting Rules** (`http_ratelimit`) | **1 / 2 / 5** | Free = 1 rule, **10s window / 10s block**, IP-only, Path/Verified Bot fields only, **cached requests count**. Spend it on your costliest public endpoint (e.g., `/api/search`, `/api/contact`, `/.well-known/search`). |
| **Single Redirects** (`http_request_dynamic_redirect`) | **10 / 25 / 50** | Canonical `www` ↔ apex `301`/`308` at the edge with **zero Worker invocations**. Note: built-in www templates match HTTPS-only — pair with Always Use HTTPS or match both schemes. |
| **Bulk Redirects** (Account) | **10k / 25k / 50k entries** | Redirect production `project.pages.dev` → custom domain (avoid SEO duplication) & large URL migration maps. Single Redirects run before Bulk Redirects. |
| **Response Header Transform Rules** (`http_response_headers_transform`) | **10 / 25 / 50** | Inject `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Robots-Tag: noindex` on preview hosts, or strip `X-Powered-By` without running a Worker. (Runs after cache evaluation.) |
| **Configuration Rules** (`http_config_settings`) | **10 / 25 / 50** | Scoped per-path overrides (e.g., turn off Email Obfuscation on API/JSON paths or Hotlink Protection on `/og/*`). |
| **Cache Rules** (`http_request_cache_settings`) | **10 / 25 / 50** | Public HTML eligibility + cookie/auth bypass + `Vary` + Cache Deception Armor. |

- **Managed WAF:** `Cloudflare Free Managed Ruleset` is automatically active on Free (separate from your 5 custom rules).
- **Security Level:** Now automatic (legacy Low/Med/High obsolete); only **Under Attack Mode** remains for active incidents (breaks APIs/webhooks while on).
- **Turnstile:** Free = 20 widgets, 10 hostnames/widget, unlimited challenges. Always verify server-side via Siteverify (5-min expiry) and handle stale-token `403` with one widget reset + retry.

## 4. DNS, Web Analytics & O2O Traps

- **Proxy (Orange) vs DNS-Only (Grey):** Proxy public HTTP/HTTPS + redirect source hostnames. Keep **DNS-Only (Grey)** for mail targets, SSH/non-HTTP ports, and CNAME-based DKIM or third-party ownership verification records (also keep verification CNAMEs unflattened!).
- **DNSSEC:** Enable after confirming delegation and publishing DS records at the registrar.
- **Web Analytics (Free):** Zero Worker cost, measures real-user LCP/INP/CLS. If CSP is strict, allow `static.cloudflareinsights.com` in `script-src` and `'self'` (auto-inject) or `cloudflareinsights.com` (manual) in `connect-src`. Origin `Cache-Control: no-transform` blocks auto-inject.
- **Orange-to-Orange (O2O):** Confirmed supported on all plans for **Shopify** (`shops.myshopify.com`, Workers/Snippets disabled on `/checkout`) and **Webflow** (`cdn.webflow.com`). Neither **Vercel** nor **Netlify** is in Cloudflare's O2O provider directory — default to DNS-only unless the provider explicitly confirms proxied cert renewal.
- **Alternate host hygiene:** Production `project.pages.dev` does **not** get covered by preview Access policies (redirect via Bulk Redirect or protect explicitly with Access). Production `*.workers.dev` and Version URLs must be disabled in `wrangler.jsonc` (`workers_dev: false`, `preview_urls: false`) or gated behind Access.
