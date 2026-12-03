# cloudflare-prod-audit

An open-source AI agent skill + zero-dependency read-only audit CLI for **Cloudflare production hardening, GEO/AI crawler visibility, caching, and stopping Worker/billing waste**.

> **Complements [`cloudflare/skills`](https://github.com/cloudflare/skills):** Cloudflare's official 24 skills teach agents how to *build* with Workers, Wrangler, `cf` CLI, and frameworks. `cloudflare-prod-audit` audits and reconciles **deployed production truth** across the three layers Cloudflare splits apart: **Repo/Wrangler ↔ Zone Dashboard/API ↔ Live HTTP/GEO/Billing**.

## What it catches (updated December 2026)

- **Worker invocation & billing waste:** blanket `run_worker_first: true`, the **July 2026 Workers Cache trap** (`cache.enabled: true` bills cache hits and turns normally-free static assets into billed requests), dedicated redirect Workers that should be free Edge Single Redirects, **Dec 1, 2026 Observability ingestion billing** on 100%-sampled logs, unpinned multi-config `wrangler deploy` footguns, and missing spend-limit coverage (Workers limits exclude KV/R2/D1).
- **GEO & AI crawler breakage:** the **Sept 15, 2026 AI Crawler split** where `Training → Block` also blocks `Googlebot`, `Bingbot`, and `Applebot` (use `Search → Allow`, `Agents → Allow`, `Training → Disallow` + `Bot Preference Sync`), Managed `robots.txt` overriding wildcard allows, Perplexity's Verified Bot de-listing, and Free Bot Fight Mode breaking webhooks/APIs (unskippable by WAF).
- **Caching & security leaks:** `Set-Cookie` stripped by forced Edge TTL (`Eligible for cache` + `override_origin`), `immutable` headers on unhashed paths (`/favicon.ico`, `/og/`), UTM query-string cache fragmentation, missing Smart Tiered Cache (free on all plans), `Minimum TLS 1.0` default, `Rocket Loader` & `Email Address Obfuscation` HTML rewrites, and `/.env` / `/wp-login.php` probes hitting SSR Workers instead of a Free WAF rule.
- **Storage, AI & edge cost traps:** `r2.dev` bypassing CDN (Class B reads), R2 Infrequent Access 30-day/retrieval trap, open `/cdn-cgi/image` arbitrary-width abuse, Containers idle RAM/disk billing, Browser Run `/crawl` uncapped page limits, Search for Agents ($0.75/1k semantic queries), Argo origin-transfer bills, and monorepo build-minute waste.

## Install

### Skills CLI (`skills.sh` — Claude Code, Codex, Cursor, Antigravity)
```bash
npx skills add deeflect/cloudflare-prod-audit
```

### Manual install
Clone or copy this folder into your agent's skills directory:
- **Claude Code:** `~/.claude/skills/cloudflare-prod-audit`
- **Codex:** `~/.codex/skills/cloudflare-prod-audit`
- **Project-local:** `.agents/skills/cloudflare-prod-audit`

## Standalone Read-Only CLI (`scripts/cf-audit.mjs`)

Requires **Node 20+**. Zero npm dependencies. Strictly read-only (`GET`/`HEAD` only). Never prints tokens.

```bash
# Audit a single repo
node scripts/cf-audit.mjs --repo /path/to/app

# Audit an entire workspace of Cloudflare repos
node scripts/cf-audit.mjs --scan-root /path/to/coding

# Probe live hostnames (redirects, cache hit/UTM split, /robots.txt GEO, HTML traps, WAF probes)
node scripts/cf-audit.mjs --url https://example.com --url https://docs.example.com

# Full 3-layer audit (Repo + Live HTTP + Read-Only Cloudflare API)
CLOUDFLARE_API_TOKEN=your_ro_token node scripts/cf-audit.mjs \
  --api --zone example.com --repo /path/to/app --url https://example.com

# Or reuse existing local Wrangler OAuth login (read-only)
node scripts/cf-audit.mjs --api --wrangler-oauth --zone example.com
```

### Recommended Read-Only Cloudflare API Token Permissions

Create a scoped Custom Token in **My Profile → API Tokens** with read-only scopes for the zones/accounts you want to audit:

| Scope | Permission | What it checks |
|---|---|---|
| Zone | `Zone:Read` | Zone list, plan tier, status |
| Zone | `Zone Settings:Read` | SSL, Min TLS, TLS 1.3, HTTP/3, Rocket Loader, Email Obfuscation, Speed Brain, Early Hints, Smart Tiered Cache, Argo, Image Origins |
| Zone | `Sanitize:Read` | URL Normalization (`incoming` / `both`) |
| Zone | `Bot Management:Read` | Bot Fight Mode, SBFM, AI Crawl Control flags |
| Zone | `Zone WAF:Read`, `Cache Settings:Read`, `Dynamic URL Redirects:Read`, `Zone Transform Rules:Read`, `Config Settings:Read` | Ordered ruleset entrypoints (WAF probes, Cache Rules cookie leaks, Edge Redirects, Security headers) |
| Account | `Workers Metadata Read-Only` (or `Workers Scripts:Read` + `Workers Routes:Read`) | Deployed Workers, `workers.dev` exposure, custom domains, routes |

Missing scopes never crash the audit — any `403` check is cleanly reported as `unknown` with the Dashboard click path.

## Example Output

```markdown
| Severity | Layer | Target | Finding | Evidence |
|---|---|---|---|---|
| HIGH | Wrangler | site/wrangler.jsonc:13 | Broad `run_worker_first: true` | Invokes Worker on static assets & 404s |
| HIGH | API | example.com | `ssl` is `flexible` | Redirect loops & unencrypted origin leg |
| HIGH | Live | https://example.com/robots.txt | AI search bot blocked | `User-agent: OAI-SearchBot` / `Disallow: /` |
| MED | Wrangler | app/wrangler.jsonc:8 | Full log sampling (`1.0`) | Dec 2026 Observability ingestion billing |
| MED | Live | https://example.com | Email obfuscation injected | `/cdn-cgi/l/email-protection` in HTML |
```

## Layout

```text
cloudflare-prod-audit/
├── SKILL.md                                     # Agent workflow & safety guardrails
├── references/
│   ├── 01-workers-routing-billing.md            # Static Assets, Workers Cache trap, Observability, Spend limits, Snippets
│   ├── 02-storage-ai-edge-billing-traps.md      # R2, KV, D1, DO, Images, Containers, Workers AI, Browser Run, Argo
│   ├── 03-caching-headers-vary.md               # CDN vs Worker order, Set-Cookie trap, Vary, Query keys, Purge
│   ├── 04-geo-ai-crawlers-bots.md               # Sept 2026 AI Crawler split, Managed robots.txt, Perplexity, BFM vs SBFM
│   ├── 05-dashboard-zone-baseline.md            # Full Dashboard vs API vs Wrangler ownership & plan matrix
│   └── 06-framework-deploy-traps.md             # Astro, Next/OpenNext, Vite, Hono, SvelteKit, deploy safety, Email
├── scripts/cf-audit.mjs                         # Zero-dependency Node 20+ read-only auditor
└── tests/cf-audit.test.mjs                      # `node --test` suite
```

## License

MIT
