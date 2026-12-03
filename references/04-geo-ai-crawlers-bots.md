# GEO, SEO, AI Crawlers & Bot Mitigation

Verified against Cloudflare official documentation, Radar, and announcements (December 2, 2026).

## 1. The Sept 15, 2026 AI Crawler Policy Split (CRITICAL for GEO/SEO)

Cloudflare replaced its legacy single "Block AI bots" switch with three behavior policies under **Security → Settings → Bot traffic → AI Crawler and Agent access policies**:

| Policy | Recommended (want Search + AI citations, block training) | Recommended (training OK) | Danger / Trap |
|---|---|---|---|
| **Search** | **Allow (do not block)** | **Allow** | Blocking kills search/GEO indexing. |
| **Agents** | **Allow (do not block)** | **Allow** | Legacy "Block AI" zones auto-migrated to **Block on pages with ads**, silently killing `ChatGPT-User`/`Claude-User` retrieval on ad-bearing pages! |
| **Training** | **Disallow** (+ **Enable Bot Preference Sync ON**) | **Allow** | **CRITICAL TRAP:** Since **Sept 15, 2026**, **Training → Block** ALSO blocks **mixed-use crawlers (`Googlebot`, `Bingbot`, `Applebot`)** even when Search is set to Allow! |

- **Why `Training → Disallow` + `Bot Preference Sync` works:** It publishes `robots.txt` opt-out directives AND edge-blocks single-purpose training crawlers while **exempting mixed-use search crawlers** (`Googlebot`, `Bingbot`, `Applebot`).
- **Always check migrated zones:** New domains default to `Allow` across all three, but zones onboarded during the July 2025–Sept 2026 window may have migrated restrictions or per-crawler WAF blocks still active.

## 2. Crawler-by-Crawler GEO Reference

Confirm verified status in [Cloudflare Radar Bot Directory](https://radar.cloudflare.com/bots/directory) — never rely on raw User-Agent strings for security bypasses:

| Operator | Allow for GEO / Search / Retrieval | Decide Separately (Training / Bulk) | Special Caveat |
|---|---|---|---|
| **OpenAI** | `OAI-SearchBot` (AI Search), `ChatGPT-User` (user fetch) | `GPTBot` (AI Crawler) | Separate bots; keep search/user allowed for ChatGPT citations. |
| **Anthropic** | `Claude-SearchBot` (AI Search), `Claude-User` (user fetch) | `ClaudeBot` (AI Crawler) | Separate bots. |
| **Perplexity** | `PerplexityBot` (AI Search), `Perplexity-User` (user fetch) | — | **De-listed from Verified Bots** (2025, reiterated Oct 2026). Do **not** assume `cf.client.bot` or "Allow Verified Bots" covers Perplexity! |
| **Google** | `Googlebot` (Search, mixed-use) | `Google-Extended` (robots token, NOT a crawler UA), `Google-CloudVertexBot` | Never block `Googlebot` via `Training → Block`; control reuse via `Google-Extended` in `robots.txt`. |
| **Microsoft** | `bingbot` (Search, mixed-use) | Interim control: page-level `NOARCHIVE` (site-level robots token targeted early 2027) | `Training → Block` can cut off Bing indexing. |
| **Apple** | `Applebot` (AI Search, mixed-use) | `Applebot-Extended` (robots token) | Keep `Applebot` allowed; control training via `Applebot-Extended`. |
| **Meta** | `meta-externalfetcher` (user fetch) + link previews | `meta-externalagent`, `FacebookBot` | Operator-wide block breaks social/assistant fetches. |
| **Amazon** | `Amzn-SearchBot` | `Amazonbot` | Separate bots. |
| **Common Crawl / ByteDance** | — | `CCBot`, `Bytespider` | Bulk crawlers; block if burning origin/Worker compute without value. |
| **Link Previews** | `facebookexternalhit`, `Twitterbot`, Slackbot (`Page Preview`) | — | Test real unfurls (HTML meta tags + OG image URL). |

## 3. Managed `robots.txt`, Content Signals & AI Crawl Control

- **Managed `robots.txt` trap:** With **Bot Preference Sync** ON and any restrictive policy, Cloudflare prepends `# BEGIN Cloudflare Managed content` rules to your HTTP 200 `/robots.txt`. Because specific `User-agent:` groups override `User-agent: *`, Cloudflare's prepended blocks can silently override your wildcard `Allow: /`! **Always fetch live `/robots.txt` on every canonical host after saving.**
- **Indexation vs `robots.txt` trap:** Blocking a URL in `robots.txt` stops Google from fetching the page to see `<meta name="robots" content="noindex">` — leave it crawlable until de-indexed.
- **Content Signals (`Content-Signal:`):** `search` (indexing/excerpts, excludes AI summaries), `ai-input` (real-time grounding/retrieval), `ai-train` (training). Self-authored GEO-friendly example: `Content-Signal: search=yes, ai-input=yes, ai-train=no`.
- **AI Crawl Control WAF budget:** Blocking 1 or 50 named crawlers via **AI Crawl Control → Crawlers** consumes **1** Custom WAF rule total (allowing all consumes 0). Check **Security → Security rules → Custom rules** for earlier Skip or conflicting Challenge rules.
- **Crawler Hints (Free):** Turn ON for public indexable sites — uses cache misses as change signals to ping IndexNow participants at zero Worker cost. Ensure staging/preview hosts have `noindex` and auth first.
- **AI Labyrinth (Free):** Opt-in invisible honeypot links for scrapers; observational only (does not block/reduce original request cost). Skip unless actively investigating scrapers.
- **Markdown for Agents (GA — Pro / Business / Enterprise / SSL for SaaS):** Converts eligible HTML (≤6 MiB) on `Accept: text/markdown` with `Vary: Accept` (old token-count headers removed Oct 2026). Optional for docs; no proven ranking uplift; skip upgrading zones to Pro solely for this.
- **Pay Per Crawl (Private Beta, Enterprise + Bot Mgmt):** Adds a `402` barrier — keep **Allow** for engines you want citing you.

## 4. Bot Mitigation by Plan Tier (Webhook & API Breakage)

| Plan | Feature | Critical Behavior & Safe Posture |
|---|---|---|
| **Free** | **Bot Fight Mode (BFM)** | Runs **outside the Ruleset Engine** — **WAF Custom Skip rules CANNOT bypass it!** Challenges webhooks (Stripe, GitHub, Clerk), APIs, CLI/curl, RSS, and monitors with HTML challenge pages (`cf-mitigated: challenge`). **Leave OFF** on any zone with APIs/webhooks; use Free's 5 Custom WAF rules + 1 Rate Limit rule instead. |
| **Pro** | **Super Bot Fight Mode (SBFM)** | Controls **Definitely Automated** and **Verified Bots** (no Likely Automated). **Can** be skipped with scoped WAF Custom Rules (`Skip → All Super Bot Fight Mode rules` — keeps Managed WAF & Rate Limits intact!). Keep `Verified Bots → Allow`; start `Definitely Automated → Allow` while mapping webhooks, then trial Managed Challenge on browser routes. |
| **Business / Ent (no BM)** | **SBFM (+ Likely Automated)** | **Cloudflare Tunnel caveat:** Cloudflare explicitly advises **`Definitely Automated → Allow`** if using Cloudflare Tunnel, or tunnel connections fail! |
| **Enterprise + Bot Mgmt** | `cf.bot_management.score` | Score `1` automated, `2–29` likely automated, `30–99` likely human, `0` uncomputed. Start with `Log` action on route-scoped rules. |

**WAF field compatibility note:** Legacy `cf.verified_bot_category` strings (`AI Search`, `Search Engine Crawler`, `Page Preview`, `Webhooks`, etc.) are retained, while July 2026 behaviors group newer search crawlers under **Search**. An exception matching only legacy `"AI Search"` can miss newer crawlers.
