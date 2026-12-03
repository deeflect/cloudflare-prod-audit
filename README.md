<h1 align="center">cloudflare-prod-audit</h1>
<p align="center"><strong>Agent skill + read-only CLI that checks what your Cloudflare sites do in production</strong></p>
<p align="center"><a href="#install">Install</a> · <a href="#standalone-cli">CLI</a> · <a href="#example-output">Example</a> · <a href="skills/cloudflare-prod-audit/SKILL.md">SKILL.md</a> · <a href="https://github.com/deeflect/cloudflare-prod-audit/issues/new">Report an issue</a></p>
<p align="center"><img src="https://img.shields.io/badge/agent%20skill-SKILL.md-7C9A5B?style=flat-square" alt="agent skill: SKILL.md"> <img src="https://img.shields.io/badge/works%20with-Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity-7C9A5B?style=flat-square" alt="works with Claude Code, Codex, Cursor, Antigravity"> <img src="https://img.shields.io/badge/node-20%2B%20%C2%B7%20zero%20deps-7C9A5B?style=flat-square" alt="node 20+, zero deps"> <img src="https://img.shields.io/badge/license-MIT-7C9A5B?style=flat-square" alt="license: MIT"></p>
<p align="center"><img src="assets/hero.png" alt="cloudflare-prod-audit: repo, zone API and live HTTP findings in one read-only pass" width="100%"></p>

cloudflare-prod-audit is an open-source agent skill for Claude Code, Codex, Cursor, and Antigravity, plus a zero-dependency read-only Node 20+ CLI.

It audits deployed Cloudflare sites across repo/Wrangler config, zone dashboard/API settings, and live HTTP behavior, catching Worker billing waste, AI crawler/GEO breakage, caching leaks, and storage cost traps.

Cloudflare's [`cloudflare/skills`](https://github.com/cloudflare/skills) teach agents how to build. This one checks what is deployed.

Read-only: `GET`/`HEAD` only, never prints tokens, and missing token scopes report as `unknown` instead of crashing.

## What it catches

Updated December 2026.

- **Worker invocation & billing waste:** blanket `run_worker_first: true`, the **July 2026 Workers Cache trap** (`cache.enabled: true` bills cache hits and turns normally-free static assets into billed requests), dedicated redirect Workers that should be free Edge Single Redirects, **Dec 1, 2026 Observability ingestion billing** on 100%-sampled logs, unpinned multi-config `wrangler deploy` footguns, and missing spend-limit coverage (Workers limits exclude KV/R2/D1).
- **GEO & AI crawler breakage:** the **Sept 15, 2026 AI Crawler split** where `Training → Block` also blocks `Googlebot`, `Bingbot`, and `Applebot` (use `Search → Allow`, `Agents → Allow`, `Training → Disallow` + `Bot Preference Sync`), Managed `robots.txt` overriding wildcard allows, Perplexity's Verified Bot de-listing, and Free Bot Fight Mode breaking webhooks/APIs (unskippable by WAF).
- **Caching & security leaks:** `Set-Cookie` stripped by forced Edge TTL (`Eligible for cache` + `override_origin`), `immutable` headers on unhashed paths (`/favicon.ico`, `/og/`), UTM query-string cache fragmentation, missing Smart Tiered Cache (free on all plans), `Minimum TLS 1.0` default, `Rocket Loader` & `Email Address Obfuscation` HTML rewrites, and `/.env` / `/wp-login.php` probes hitting SSR Workers instead of a Free WAF rule.
- **Storage, AI & edge cost traps:** `r2.dev` bypassing CDN (Class B reads), R2 Infrequent Access 30-day/retrieval trap, open `/cdn-cgi/image` arbitrary-width abuse, Containers idle RAM/disk billing, Browser Run `/crawl` uncapped page limits, Search for Agents ($0.75/1k semantic queries), Argo origin-transfer bills, and monorepo build-minute waste.

## Install

### Claude Code plugin

```bash
/plugin marketplace add deeflect/cloudflare-prod-audit
/plugin install cloudflare-prod-audit@cloudflare-prod-audit
```

### Codex plugin

```bash
codex plugin marketplace add deeflect/cloudflare-prod-audit
codex plugin add cloudflare-prod-audit@cloudflare-prod-audit
```

### Skills CLI (`skills.sh`: Claude Code, Codex, Cursor, Antigravity, and more)

```bash
npx skills add deeflect/cloudflare-prod-audit
```

### Manual

Copy `skills/cloudflare-prod-audit/` into your agent's skills folder:

- **Claude Code:** `~/.claude/skills/cloudflare-prod-audit`
- **Codex:** `~/.codex/skills/cloudflare-prod-audit`
- **Project-local:** `.agents/skills/cloudflare-prod-audit`

Then ask your agent something like "audit this repo's Cloudflare setup before launch" or "why is my Workers bill this high?"

## Standalone CLI

`skills/cloudflare-prod-audit/scripts/cf-audit.mjs` needs Node 20+ and nothing else.

```bash
# Audit a single repo
node skills/cloudflare-prod-audit/scripts/cf-audit.mjs --repo /path/to/app

# Audit an entire workspace of Cloudflare repos
node skills/cloudflare-prod-audit/scripts/cf-audit.mjs --scan-root /path/to/coding

# Probe live hostnames (redirects, cache hit/UTM split, /robots.txt GEO, HTML traps, WAF probes)
node skills/cloudflare-prod-audit/scripts/cf-audit.mjs --url https://example.com --url https://docs.example.com

# Full 3-layer audit (Repo + Live HTTP + Read-Only Cloudflare API)
CLOUDFLARE_API_TOKEN=your_ro_token node skills/cloudflare-prod-audit/scripts/cf-audit.mjs \
  --api --zone example.com --repo /path/to/app --url https://example.com

# Or reuse existing local Wrangler OAuth login (read-only)
node skills/cloudflare-prod-audit/scripts/cf-audit.mjs --api --wrangler-oauth --zone example.com
```

### Read-only API token scopes

Create a scoped Custom Token in **My Profile → API Tokens** with read-only scopes for the zones/accounts you want to audit:

| Scope | Permission | What it checks |
|---|---|---|
| Zone | `Zone:Read` | Zone list, plan tier, status |
| Zone | `Zone Settings:Read` | SSL, Min TLS, TLS 1.3, HTTP/3, Rocket Loader, Email Obfuscation, Speed Brain, Early Hints, Smart Tiered Cache, Argo, Image Origins |
| Zone | `Sanitize:Read` | URL Normalization (`incoming` / `both`) |
| Zone | `Bot Management:Read` | Bot Fight Mode, SBFM, AI Crawl Control flags |
| Zone | `Zone WAF:Read`, `Cache Settings:Read`, `Dynamic URL Redirects:Read`, `Zone Transform Rules:Read`, `Config Settings:Read` | Ordered ruleset entrypoints (WAF probes, Cache Rules cookie leaks, Edge Redirects, Security headers) |
| Account | `Workers Metadata Read-Only` (or `Workers Scripts:Read` + `Workers Routes:Read`) | Deployed Workers, `workers.dev` exposure, custom domains, routes |

A `403` on any check shows up as `unknown` with the dashboard click path, so you can start with fewer scopes.

## Example output

<img src="assets/example-output.png" alt="Example audit findings table" width="100%">

The agent gets the same findings as a Markdown table with evidence:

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
├── skills/cloudflare-prod-audit/
│   ├── SKILL.md                                 # Agent workflow & safety guardrails
│   ├── references/
│   │   ├── 01-workers-routing-billing.md        # Static Assets, Workers Cache trap, Observability, Spend limits, Snippets
│   │   ├── 02-storage-ai-edge-billing-traps.md  # R2, KV, D1, DO, Images, Containers, Workers AI, Browser Run, Argo
│   │   ├── 03-caching-headers-vary.md           # CDN vs Worker order, Set-Cookie trap, Vary, Query keys, Purge
│   │   ├── 04-geo-ai-crawlers-bots.md           # Sept 2026 AI Crawler split, Managed robots.txt, Perplexity, BFM vs SBFM
│   │   ├── 05-dashboard-zone-baseline.md        # Full Dashboard vs API vs Wrangler ownership & plan matrix
│   │   └── 06-framework-deploy-traps.md         # Astro, Next/OpenNext, Vite, Hono, SvelteKit, deploy safety, Email
│   └── scripts/cf-audit.mjs                     # Zero-dependency Node 20+ read-only auditor
├── .claude-plugin/                              # Claude Code plugin + marketplace manifests
├── .codex-plugin/  .agents/plugins/             # Codex plugin + marketplace manifests
├── assets/                                      # Icon, hero, social preview (HTML sources in assets/src)
└── tests/cf-audit.test.mjs                      # `node --test tests/cf-audit.test.mjs`
```

## License

[MIT](LICENSE) · built by [Dee](https://deeflect.com)
