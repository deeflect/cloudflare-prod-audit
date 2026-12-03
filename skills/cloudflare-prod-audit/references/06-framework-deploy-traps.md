# Framework, Runtime & Deploy Safety Traps

Compiled from verified GitHub issues (`workers-sdk`, `opennextjs-cloudflare`, `withastro/adapters`, `hono`, `sveltejs/kit`) and production fleet incidents (December 2, 2026).

## 1. Framework-Specific Regression Checks

| Framework | Known Failure Modes | What to Verify on Deployed Build |
|---|---|---|
| **Astro** (`@astrojs/cloudflare` or static + Workers Assets) | Hybrid `build.format: "file"` omitting Pages exclusions (`withastro/adapters#193`); immutable hashed `/_astro/*` revalidating unnecessarily (`astro#16692`); mobile native HTML form `POST` hitting `405` at static asset layer when not listed in `run_worker_first`; narrowing `run_worker_first` omitting R2 image routes (`404` on every image). | Verify 1 prerendered HTML page, 1 SSR/API route, 1 `/_astro/*` chunk (long immutable TTL), 1 native form `POST`, and any `/images/*` R2 proxy route. |
| **Next.js / OpenNext** (`@opennextjs/cloudflare`) | High CPU on `/_next/image` with Images binding (`opennextjs#1125`) and short-lived external image cache headers (`#701`); concurrent `opennextjs-cloudflare build` + `next dev` corrupting `.next`; Stripe's default Node HTTP client hanging in Workers (must use `Stripe.createFetchHttpClient()` + `constructEventAsync`); Better Auth returning `403` when `Origin` header missing in tests. | Check `/_next/static/*` (immutable), `/_next/image` (CPU + unique transforms meter + allowed origins), SSR page, and webhook handler using fetch client. |
| **Vite / React SPA** (`@cloudflare/vite-plugin` or Workers Static Assets) | Dev vs prod SPA fallback divergence (`workers-sdk#9778`); missing JS chunks silently returning `200 OK` with `index.html` (`Content-Type: text/html`) after deploy version skew; missing browser cache headers on React Router builds (`#8997`). | Test direct browser deep link, `/api` fetch, real hashed JS chunk, AND a deliberately missing `/assets/missing.js` (confirm it does NOT return HTML as 200!). |
| **Hono** | Legacy Workers Sites `serveStatic` deprecated (`hono#2580`); routing all static files through Hono middleware wastes Worker invocations. | Serve public static files via Workers Static Assets (`run_worker_first` only on dynamic/protected routes); keep auth checks enforced on direct navigation to private assets. |
| **SvelteKit** (`@sveltejs/adapter-cloudflare`) | Generated PWA service worker / manifest missing from Pages `_routes.json` exclusions (`kit#7640`); adapter overwriting custom route rules (`#12321`). | Inspect generated `_routes.json` or assets config; verify `/_app/*` chunks, `manifest.webmanifest`, `service-worker.js`, and dynamic endpoints. |

## 2. Multi-Config & Deploy Footguns

- **Wrong Worker deployed (`wrangler deploy` without `-c`):** Repos containing a site config (`wrangler.site.jsonc`) alongside a companion API/bot/newsletter config (`wrangler.toml`) will silently overwrite the wrong production Worker when someone runs bare `npx wrangler deploy`.
  - **Fix:** Always pin `-c wrangler.<target>.jsonc` in `package.json` scripts AND in Cloudflare Workers Builds deploy commands.
- **Stale local build pushed from laptop:** Running `wrangler deploy` without a fresh build (or outside the CI/container staging pipeline) can publish a week-old `dist/` directory. Always gate deploy scripts on build or deploy exclusively from CI/Workers Builds.
- **Double builds in Workers Builds:** If both Workers Builds' Dashboard `Build command` AND `wrangler.jsonc` `build.command` run `npm run build`, every push builds twice (wasting build minutes). Keep only one active.
- **Global Wrangler lag:** A stale global `wrangler` binary rejects newer `compatibility_date` values or misses schema/default changes (e.g., `run_worker_first` patterns need `4.20+`, Workers Cache needs `4.69+`, auto source maps changed in `4.150+`). Pin `wrangler` in repo `devDependencies` and invoke via `npx` / `pnpm exec`.
- **pnpm 11 `workerd` install skip:** Missing build-script approval in pnpm 11 silently skips `workerd` native binary installation. Approve `workerd`/`sharp`/`esbuild` in `onlyBuiltDependencies`.
- **DB migration / Worker release skew:** Reseeding or migrating production D1 ahead of deploying the API Worker (or vice versa) breaks live endpoints during the gap. Ship additive migrations first, deploy Workers, then drop old columns.

## 3. Email, Passkeys, Turnstile & Auth Gotchas

- **Email Routing vs Email Sending (different products!):**
  - **Email Routing** (`send_email` raw MIME to verified destination addresses) only delivers to **pre-verified** recipient addresses — great for contact-form-to-owner alerts, useless for transactional emails to arbitrary users.
  - **Cloudflare Email Sending** (account-level Compute onboarding) delivers to arbitrary recipients. Onboard on a dedicated bounce subdomain so you don't collide with existing Google Workspace/Resend MX records, and handle **permanent bounces returned inside HTTP `200`** responses!
- **Passkey / WebAuthn RP ID migration trap:** Moving an app from `*.workers.dev` to a custom domain changes the WebAuthn Relying Party ID — existing passkeys registered on `*.workers.dev` break unless you centralize the canonical origin before launch (or temporarily keep the old origin trusted during migration).
- **Turnstile stale-token `403`:** Users who leave a form tab open past Turnstile's 5-minute token expiry hit `403` on submit. Reset the widget and retry once automatically in the form handler.
- **Local dev vs `workerd` parity:** Bun/Vite/Astro dev servers lack real D1/R2/KV/Email bindings and hide `workerd`-only runtime errors (like Node TCP/HTTP sockets). Always verify critical flows under `wrangler dev` / `wrangler preview` before shipping.
- **Credential hygiene in preflight scripts:** Never echo `CLOUDFLARE_API_TOKEN` or `.dev.vars` values in release/preflight logs — check presence only (`Boolean(process.env.CLOUDFLARE_API_TOKEN)`).
