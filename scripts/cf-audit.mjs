#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

export function parseJSONC(source) {
  // Replacing comments with whitespace preserves token boundaries and line numbers.
  const tokens = /"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g;
  const clean = source.replace(/^\uFEFF/, '').replace(tokens, s => s[0] === '"' ? s : s.replace(/[^\r\n]/g, ' '));
  return JSON.parse(clean.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, s => s === ',' ? '' : s));
}

export function parseTOML(source) {
  const table = () => Object.create(null);
  const root = table();
  let section = root, pos = 0;
  const fail = () => { throw new Error('Unsupported TOML at line ' + source.slice(0, pos).split('\n').length); };
  function take(re) {
    re.lastIndex = pos;
    const match = re.exec(source);
    if (match) pos = re.lastIndex;
    return match?.[0];
  }
  const space = () => take(/[ \t]*/y);
  const trivia = () => take(/(?:\s+|#[^\n]*)*/y);
  function expect(s) {
    if (!source.startsWith(s, pos)) fail();
    pos += s.length;
  }
  function string() {
    const token = take(/"(?:\\.|[^"\\\n])*"|'[^'\n]*'/y);
    if (!token) fail();
    return token[0] === '"' ? JSON.parse(token) : token.slice(1, -1);
  }
  function keys() {
    const parts = [];
    do {
      space();
      parts.push(/["']/.test(source[pos] || ' ') ? string() : take(/[\w-]+/y) ?? fail());
      space();
    } while (take(/\./y));
    return parts;
  }
  function descend(obj, names) {
    for (const name of names) {
      obj[name] ??= table();
      obj = Array.isArray(obj[name]) ? obj[name].at(-1) : obj[name];
      if (!obj || typeof obj !== 'object') fail();
    }
    return obj;
  }
  function assignment(obj) {
    const parts = keys(), key = parts.pop();
    expect('='); space();
    const parent = descend(obj, parts);
    if (Object.hasOwn(parent, key)) fail();
    parent[key] = value();
  }
  function value() {
    if (source[pos] === '"' || source[pos] === "'") return string();
    if ('[{'.includes(source[pos] ?? ' ')) {
      const array = source[pos++] === '[', end = array ? ']' : '}';
      const obj = array ? [] : table();
      trivia();
      while (source[pos] !== end) {
        if (array) obj.push(value()); else assignment(obj);
        trivia();
        if (source[pos] === end) break;
        expect(','); trivia();
      }
      pos++;
      return obj;
    }
    const raw = take(/[^\s#,}\]]+/y) ?? fail();
    if (raw === 'true' || raw === 'false') return raw === 'true';
    if (/^[+-]?\d[\d_]*(?:\.[\d_]+)?(?:e[+-]?\d+)?$/i.test(raw)) return Number(raw.replaceAll('_', ''));
    if (/^\d{4}-\d\d-\d\d(?:T.*)?$/.test(raw)) return raw;
    fail();
  }
  trivia();
  while (pos < source.length) {
    if (source[pos] === '[') {
      const array = source.startsWith('[[', pos);
      pos += array ? 2 : 1;
      const parts = keys();
      expect(array ? ']]' : ']');
      if (array) {
        const key = parts.pop(), parent = descend(root, parts);
        (parent[key] ??= []).push(section = table());
      } else section = descend(root, parts);
    } else assignment(section);
    space(); take(/#[^\n]*/y);
    if (pos !== source.length && !take(/\r?\n/y)) fail();
    trivia();
  }
  return root;
}

const finding = (ctx, severity, category, code, title, evidence, fix) =>
  ({ file: null, line: null, ...ctx, severity, category, code, title, evidence, fix });
const configName = name => /^wrangler(?:\..+)?\.(?:toml|jsonc?)$/i.test(name) && !/\.(?:sample|example)/i.test(name);
const read = file => fs.readFileSync(file, 'utf8');
const present = file => fs.existsSync(file);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const skipDirs = new Set(['node_modules', 'dist', 'target', 'vendor', '_archive']);
function projectFiles(dir, filename) {
  return [path.join(dir, 'public', filename), path.join(dir, filename)].filter(present);
}

export function discover(root, unknown = []) {
  const projects = [];
  function visit(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { unknown.push({ target: dir, status: 'unknown', reason: 'Directory unreadable' }); return; }
    const names = new Set(entries.filter(e => e.isFile()).map(e => e.name));
    const pagesFiles = ['_headers', '_redirects', '_routes.json'];
    const pages = pagesFiles.some(f => present(path.join(dir, 'public', f)) || (path.basename(dir) !== 'public' && names.has(f)));
    let deploysPages = false;
    if (names.has('package.json')) {
      try { deploysPages = Object.values(JSON.parse(read(path.join(dir, 'package.json'))).scripts ?? {}).some(s => /\bwrangler\s+pages\b/.test(s)); }
      catch { /* A Wrangler config or Pages files can still identify this project. */ }
    }
    if ([...names].some(configName) || pages || deploysPages || entries.some(e => e.isDirectory() && e.name === 'functions')) projects.push(dir);
    for (const e of entries) {
      if (e.isDirectory() && !skipDirs.has(e.name) && (!e.name.startsWith('.') || e.name === '.github')) visit(path.join(dir, e.name));
    }
  }
  visit(path.resolve(root));
  return projects;
}

const bindingKeys = 'kv_namespaces r2_buckets d1_databases durable_objects services queues analytics_engine_datasets ai vectorize hyperdrive workflows browser dispatch_namespaces mtls_certificates pipelines containers assets vars secrets_store_secrets send_email wasm_modules text_blobs data_blobs unsafe images vpc_services version_metadata ratelimits'.split(' ');
function configFindings(cfg, ctx, source, now) {
  const result = [];
  function add(key, ...args) {
    const token = new RegExp('(?:^|[\\s,{.\\[])["\']?' + key + '["\']?\\s*(?:[:=\\].])');
    const lines = source.split('\n').flatMap((line, i) => token.test(line) ? [i + 1] : []);
    result.push(finding({ ...ctx, line: lines.length === 1 ? lines[0] : null }, ...args));
  }
  const assets = cfg.assets, first = assets?.run_worker_first;
  if (assets && cfg.cache?.enabled === true)
    add('cache', 'HIGH', 'billing', 'WRANGLER_WORKERS_CACHE_WITH_ASSETS', 'Workers Cache changes request billing', 'cache.enabled is true alongside assets.', 'Review July 2026 billing before enabling Workers Cache. Static asset and service binding requests that were free can become billable.');
  if (first === true || (Array.isArray(first) && first.some(p => p === '*' || p === '/*')))
    add('run_worker_first', 'HIGH', 'routing', 'WRANGLER_RUN_WORKER_FIRST_BROAD', 'Static and unknown paths invoke the Worker first', 'run_worker_first selects every path.', 'Inventory R2 image routes, form POSTs and auth callbacks. Narrow execution to required paths, including both /api and /api/* when applicable.');
  if (Array.isArray(first) && first.some(p => typeof p === 'string' && /^\/[^*]+\/\*$/.test(p) && !first.includes(p.slice(0, -2))))
    add('run_worker_first', 'MED', 'routing', 'WRANGLER_RUN_WORKER_FIRST_MISSING_BARE', 'A wildcard omits its bare route', 'A /prefix/* entry has no matching /prefix entry.', 'Add the bare path for each intended dynamic prefix. Workers and Pages use different matching rules.');
  if ((cfg.route || cfg.routes?.length || cfg.custom_domain) && (cfg.workers_dev !== false || cfg.preview_urls !== false))
    add('route', 'MED', 'exposure', 'WRANGLER_WORKERS_DEV_EXPOSED', 'Check public Worker and preview endpoints', 'Production routes coexist with enabled or unpinned workers_dev or preview_urls.', 'Set workers_dev and preview_urls explicitly to false if these public endpoints are unnecessary.');
  if (/(?:redirect|(?:^|[\W_])apex(?:$|[\W_]))/i.test([cfg.name, cfg.main, ctx.file].join(' ')) && !bindingKeys.some(k => cfg[k] && (!object(cfg[k]) || Object.keys(cfg[k]).length) && (!Array.isArray(cfg[k]) || cfg[k].length)))
    add('name', 'MED', 'routing', 'WRANGLER_REDIRECT_WORKER', 'Possible redirect-only Worker', 'Name or path suggests a redirect and no recognized bindings were found.', 'Confirm the Worker only redirects and move that redirect to an Edge Single Redirect.');
  if (cfg.observability?.enabled === true && !(typeof cfg.observability.head_sampling_rate === 'number' && cfg.observability.head_sampling_rate < 1))
    add('observability', 'MED', 'billing', 'WRANGLER_OBS_FULL_SAMPLING', 'Observability uses full head sampling', 'No head_sampling_rate below one was found.', 'Review noisy logs and sample busy routes against the December 1, 2026 Observability ingestion meter.');
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 18);
  if (typeof cfg.compatibility_date === 'string' && cfg.compatibility_date < [cutoff.toISOString().slice(0, 10), '2025-04-01'].sort().at(-1))
    add('compatibility_date', 'LOW', 'runtime', 'WRANGLER_STALE_COMPAT_DATE', 'Review the compatibility date', 'The configured date predates the audit threshold.', 'Test current process.env population and SPA navigation behavior before advancing the date.');
  if (cfg.main && assets && (!assets.not_found_handling || assets.not_found_handling === 'none'))
    add('assets', 'LOW', 'routing', 'WRANGLER_ASSETS_NO_NOT_FOUND', 'Asset misses can invoke the script', 'No static 404 or SPA fallback is configured.', 'Choose 404-page or single-page-application after testing dynamic routes.');
  if (cfg.main && cfg.limits?.cpu_ms == null)
    add('main', 'INFO', 'billing', 'WRANGLER_MISSING_CPU_LIMIT', 'Dynamic Worker has no explicit CPU limit', 'main is present without limits.cpu_ms.', 'Set a CPU guardrail suited to the workload and plan.');
  return result;
}

export function auditRepo(dir, now = new Date()) {
  dir = path.resolve(dir);
  const ctx = { layer: 'repo', target: dir };
  const findings = [], unknown = [], inspected = [], pagesFiles = [];
  let worker = false, pages = false;
  function inspect(file, fn) {
    try { fn(read(file)); inspected.push(file); }
    catch { unknown.push({ target: dir, file, status: 'unknown', reason: 'Unreadable or unsupported file' }); }
  }
  const names = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && configName(e.name)).map(e => e.name).sort();
  const headers = projectFiles(dir, '_headers'), routes = projectFiles(dir, '_routes.json');
  const functions = fs.statSync(path.join(dir, 'functions'), { throwIfNoEntry: false })?.isDirectory() === true;
  for (const name of names) {
    const file = path.join(dir, name);
    inspect(file, source => {
      const toml = name.endsWith('.toml');
      const cfg = toml ? parseTOML(source) : parseJSONC(source);
      if (!object(cfg)) throw new Error();
      worker ||= Boolean(cfg.main || cfg.assets);
      pages ||= typeof cfg.pages_build_output_dir === 'string';
      findings.push(...configFindings(cfg, { ...ctx, file }, source, now));
      for (const [env, overrides] of Object.entries(cfg.env ?? {})) {
        if (object(overrides)) findings.push(...configFindings(overrides, { ...ctx, file, target: dir + ' (env ' + env + ')' }, source, now));
      }
      if (toml) findings.push(finding({ ...ctx, file }, 'INFO', 'config', 'WRANGLER_TOML_LEGACY', 'Wrangler uses TOML', 'TOML configuration detected.', 'Consider wrangler.jsonc with $schema for newer configuration features.'));
    });
  }
  const pkg = path.join(dir, 'package.json');
  if (present(pkg)) inspect(pkg, source => {
    const scripts = Object.values(JSON.parse(source).scripts ?? {});
    pages ||= scripts.some(s => typeof s === 'string' && /\bwrangler\s+pages\b/.test(s));
    if (names.length > 1 && scripts.some(s => typeof s === 'string' && s.split(/&&|\|\||[;|\n]/).some(cmd => /\bwrangler\s+deploy\b/.test(cmd) && !/(?:^|\s)(?:-c(?:\s|=|[^\s])|--config[=\s])/.test(cmd))))
      findings.push(finding({ ...ctx, file: pkg }, 'HIGH', 'deployment', 'WRANGLER_MULTI_CONFIG_UNPINNED', 'Deploy can select the wrong Worker', names.length + ' Wrangler files and an unpinned deploy command.', 'Pass -c or --config to each wrangler deploy command.'));
  });
  for (const file of headers) inspect(file, source => {
    let route = '';
    for (const [index, line] of source.split(/\r?\n/).entries()) {
      if (line.startsWith('/') || line.startsWith('https://')) route = line.trim().replace(/^https:\/\/[^/]+/, '');
      const cache = line.match(/^\s+cache-control:\s*(.*)/i)?.[1] ?? '';
      const long = /\bimmutable\b/i.test(cache) || Number(/(?:^|,)\s*max-age\s*=\s*"?(\d+)/i.exec(cache)?.[1]) >= 2592000;
      if (long && /^\/(?:\*$|favicon|og\/|im(?:age|g)s?\/|assets\/.*\.(?:png|jpe?g|webp|svg)$|.*\.html$|robots\.txt$|sitemap\.xml$)/i.test(route) && !/[._/-][a-f\d]{8,}(?=[._/-]|$)/i.test(route))
        findings.push(finding({ ...ctx, file, line: index + 1 }, 'MED', 'cache', 'HEADERS_IMMUTABLE_UNHASHED', 'A stable asset URL has long browser caching', 'Long-lived Cache-Control on a non-fingerprinted path.', 'Use short revalidation on stable URLs or fingerprint the filename.'));
    }
  });
  for (const file of routes) inspect(file, source => {
    const policy = JSON.parse(source);
    if (!Array.isArray(policy.include) || !Array.isArray(policy.exclude)) throw new Error();
    pagesFiles.push({ file, include: policy.include.length, exclude: policy.exclude.length });
  });
  for (const file of projectFiles(dir, '_redirects')) inspect(file, source => {
    pagesFiles.push({ file, redirects: source.split(/\r?\n/).filter(line => /^\s*[^#\s]+\s+\S+/.test(line)).length });
  });
  if (functions && (pages || !worker) && !routes.length) findings.push(finding({ ...ctx, file: path.join(dir, 'functions') }, 'MED', 'routing', 'PAGES_FUNCTIONS_NO_ROUTES', 'Check Pages Functions invocation scope', 'functions/ exists without a root or public _routes.json.', 'Inspect the generated deployment routes and exclude static paths where appropriate.'));
  return { target: dir, inspected, functions, pagesFiles, findings, unknown };
}

const searchBots = 'Googlebot Bingbot Applebot OAI-SearchBot ChatGPT-User Claude-SearchBot Claude-User PerplexityBot Perplexity-User'.split(' ');
const trainingBots = 'GPTBot ClaudeBot CCBot Bytespider'.split(' ');
export function analyzeRobots(body) {
  const groups = [];
  let agents = [], rules = [];
  function save() {
    if (agents.length) groups.push({ agents, rules });
    agents = []; rules = [];
  }
  for (const line of body.split(/\r?\n/)) {
    const m = /^\s*(user-agent|allow|disallow)\s*:\s*([^#]*?)(?:\s*#.*)?$/i.exec(line);
    if (!m) continue;
    if (m[1].toLowerCase() === 'user-agent') {
      if (rules.length) save();
      agents.push(m[2].trim().toLowerCase());
    } else if (agents.length) rules.push([m[1].toLowerCase(), m[2].trim()]);
  }
  save();
  function blocked(bot) {
    const specific = groups.filter(g => g.agents.includes(bot.toLowerCase()));
    const applicable = specific.length ? specific : groups.filter(g => g.agents.includes('*'));
    const root = applicable.flatMap(g => g.rules).filter(([, p]) => p === '/');
    return root.some(([verb]) => verb === 'disallow') && !root.some(([verb]) => verb === 'allow');
  }
  return { managed: /#\s*BEGIN Cloudflare Managed content|^\s*Content-Signal:/im.test(body),
    searchBlocked: searchBots.filter(blocked), trainingBlocked: trainingBots.filter(blocked) };
}

export function analyzeLive(target, { html, base = {}, utm = {}, robots, probes = [] }) {
  const findings = [];
  const add = (...args) => findings.push(finding({ layer: 'live', target }, ...args));
  if (/rocket-loader\.min\.js|data-cf-settings/i.test(html ?? ''))
    add('HIGH', 'html', 'LIVE_ROCKET_LOADER_ACTIVE', 'Rocket Loader markup detected', 'The response contains a Rocket Loader signature.', 'Check script ordering and disable Rocket Loader where it changes application behavior.');
  if (/\/cdn-cgi\/l\/email-protection|email-decode\.min\.js/i.test(html ?? ''))
    add('MED', 'html', 'LIVE_EMAIL_OBFUSCATION_ACTIVE', 'Email obfuscation markup detected', 'The response contains Cloudflare email protection markup.', 'Check machine-readable content and disable obfuscation where necessary.');
  if (html !== undefined && !base['strict-transport-security'])
    add('MED', 'headers', 'LIVE_MISSING_HSTS', 'HSTS header is missing', 'No Strict-Transport-Security on canonical HTML.', 'Confirm HTTPS readiness and configure HSTS.');
  if (html !== undefined && base['x-content-type-options']?.toLowerCase() !== 'nosniff')
    add('LOW', 'headers', 'LIVE_MISSING_NOSNIFF', 'Canonical HTML lacks nosniff', 'X-Content-Type-Options did not specify nosniff.', 'Set X-Content-Type-Options to nosniff.');
  if (base['cf-cache-status'] === 'HIT' && utm['cf-cache-status'] === 'MISS')
    add('LOW', 'cache', 'LIVE_UTM_CACHE_BUST', 'Tracking query may fragment the cache', 'The base request was HIT and the UTM variant was MISS.', 'Review the cache key for benign tracking parameters after checking personalized responses.');
  if (robots?.searchBlocked.length)
    add('HIGH', 'robots', 'LIVE_SEARCH_BOTS_BLOCKED', 'Robots policy restricts search or retrieval', robots.searchBlocked.join(', ') + ' match Disallow: /. More specific path exceptions may apply.', 'Allow intended search and retrieval agents and review training policy separately.');
  for (const p of probes) {
    if (p.status === 200) add('MED', 'routing', 'LIVE_PROBE_RETURNS_200', 'A missing-path probe returned 200', p.path + ' returned 200.', 'Check SPA fallback and static 404 routing.');
    if (p.status === 404 && p.cloudflare) add('LOW', 'routing', 'LIVE_PROBE_HITS_ORIGIN_OR_WORKER', 'A missing path returned a Cloudflare-proxied 404', p.path + ' returned 404. HTTP alone cannot identify the compute layer.', 'Check Worker logs and consider a Free WAF rule for confirmed unwanted paths.');
  }
  return findings;
}

async function mapLimit(items, n, fn) {
  let cursor = 0;
  const results = [];
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index]);
    }
  }));
  return results;
}
const bodyLimit = 256 * 1024;
async function prefix(response) {
  if (!response.body) return '';
  const reader = response.body.getReader(), chunks = [];
  let bytes = 0;
  try {
    while (bytes < bodyLimit) {
      const { done, value } = await reader.read();
      if (done) break;
      const piece = value.subarray(0, bodyLimit - bytes);
      chunks.push(Buffer.from(piece)); bytes += piece.length;
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks).toString('utf8');
}
const headerNames = 'cf-cache-status age cache-control cdn-cache-control vary content-encoding strict-transport-security x-content-type-options referrer-policy speculation-rules server cf-ray'.split(' ');
function httpURL(input, base) {
  const url = new URL(input, base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid HTTP URL');
  return url;
}
export async function auditLive(input, { timeout = 10000, fetcher = fetch, verifiedZones = [] } = {}) {
  const start = httpURL(input);
  if (start.protocol !== 'https:') throw new Error('Expected HTTPS');
  const target = start.origin, findings = [], unknown = [], requests = [];
  async function probe(label, inputURL, { method = 'GET', body = false, follow = true } = {}) {
    const chain = [], signal = AbortSignal.timeout(timeout);
    requests.push({ label, chain });
    let url = inputURL;
    try {
      for (let hop = 0; hop < 9; hop++) {
        const r = await fetcher(url, { method, redirect: 'manual', signal });
        const headers = Object.fromEntries(headerNames.filter(h => r.headers.has(h)).map(h => [h, r.headers.get(h)]));
        // Speculation-Rules may contain signed URLs. Record header presence only.
        if (headers['speculation-rules']) headers['speculation-rules'] = 'present';
        chain.push({ origin: url.origin, status: r.status, headers });
        const redirect = [301, 302, 303, 307, 308].includes(r.status) && r.headers.get('location');
        if (redirect) {
          await r.body?.cancel();
          const next = httpURL(redirect, url);
          chain.at(-1).redirectOrigin = next.origin;
          if (!follow) return { url, status: r.status, next, headers };
          if (url.protocol === 'https:' && next.protocol === 'http:') break;
          url = next;
          continue;
        }
        let text;
        if (body && r.ok) text = await prefix(r); else await r.body?.cancel();
        return { url, status: r.status, headers, text, mitigated: r.headers.get('cf-mitigated') === 'challenge', type: r.headers.get('content-type') ?? '' };
      }
    } catch { /* Network, redirect and timeout failures are local to this observation. */ }
    unknown.push({ target, check: label, status: 'unknown', reason: 'Request failed or redirect limit reached' });
    return {};
  }
  const add = (...args) => findings.push(finding({ layer: 'live', target }, ...args));
  const plain = new URL('/', start); plain.protocol = 'http:';
  const upgrade = await probe('http-upgrade', plain, { follow: false });
  if (upgrade.status && (![301, 308].includes(upgrade.status) || upgrade.next?.protocol !== 'https:'))
    add('MED', 'routing', 'LIVE_HTTP_REDIRECT', 'HTTP lacks a permanent HTTPS redirect', 'HTTP root returned ' + upgrade.status + '.', 'Configure a 301 or 308 redirect to HTTPS.');
  const first = await probe('canonical-first', start, { body: true });
  const canonical = first.url ?? start;
  const alternate = new URL('/', start);
  if (!/^[\d.]+$|:/.test(start.hostname)) {
    alternate.hostname = start.hostname.startsWith('www.') ? start.hostname.slice(4) : 'www.' + start.hostname;
    await probe('alternate-host', alternate);
  }
  const second = await probe('canonical-repeat', canonical, { body: true });
  const utm = new URL(canonical); utm.searchParams.set('utm_source', 'cf_audit_probe');
  const tagged = await probe('utm', utm);
  const robot = await probe('robots', new URL('/robots.txt', canonical), { body: true });
  const robots = robot.text !== undefined && !/^\s*</.test(robot.text) ? analyzeRobots(robot.text) : undefined;
  const sitemapMatch = robot.text?.match(/^\s*Sitemap:\s*(https?:\/\/\S+)/im);
  let sitemapUrl = new URL('/sitemap.xml', canonical);
  if (sitemapMatch) {
    try { const u = new URL(sitemapMatch[1].trim()); if (u.host === canonical.host) sitemapUrl = u; } catch {}
  }
  let sitemap = await probe('sitemap', sitemapUrl, { method: 'HEAD' });
  if (sitemap.status === 404 && sitemapUrl.pathname === '/sitemap.xml')
    sitemap = await probe('sitemap-index', new URL('/sitemap-index.xml', canonical), { method: 'HEAD' });
  if (sitemap.status === 404 || sitemap.status >= 500 || (sitemap.url && sitemap.url.host !== canonical.host))
    add('MED', 'discovery', 'LIVE_SITEMAP_UNAVAILABLE', 'Check the sitemap URL', 'Sitemap status ' + sitemap.status + ' or unexpected final host.', 'Serve a valid sitemap or advertise its intentional location in robots.txt.');
  if (!robots && robot.status) unknown.push({ target, check: 'robots', status: 'unknown', reason: 'No usable robots response (HTTP ' + robot.status + ')' });
  const probes = [];
  // Use real WAF match paths only on an active, token-visible zone's apex or www hostname.
  const verified = canonical.protocol === 'https:' && verifiedZones.some(zone =>
    canonical.hostname === zone || canonical.hostname === 'www.' + zone);
  const paths = verified ? ['/.env', '/wp-login.php'] : ['/cf-audit-missing-7e842.txt', '/cf-audit-missing-7e842/'];
  for (const p of paths) {
    const r = await probe(p, new URL(p, canonical), { method: 'HEAD', follow: false });
    const cloudflare = /^cloudflare$/i.test(r.headers?.server ?? '');
    probes.push({ path: p, status: r.status ?? null, cloudflare, edgeChallenge: r.status === 403 && r.mitigated });
  }
  const html = [second, first].find(r => r.text !== undefined && (/html/i.test(r.type) || /^\s*<(?:!doctype html|html)\b/i.test(r.text)));
  if (!html && second.status) unknown.push({ target, check: 'html', status: 'unknown', reason: 'No successful HTML response' });
  const sameResource = tagged.url?.origin === canonical.origin && tagged.url.pathname === canonical.pathname && tagged.url.searchParams.get('utm_source') === 'cf_audit_probe';
  findings.push(...analyzeLive(target, { html: html?.text, base: html?.headers ?? second.headers, utm: sameResource && tagged.status === 200 && second.status === 200 ? tagged.headers : {}, robots, probes }));
  return { target, canonicalOrigin: canonical.origin, requests, robots, probes, findings, unknown };
}

const settings = 'ssl min_tls_version tls_1_3 always_use_https automatic_https_rewrites http3 0rtt rocket_loader email_obfuscation hotlink_protection speed_brain early_hints security_header transformations_allowed_origins'.split(' ');
const phases = 'http_request_firewall_custom http_request_cache_settings http_request_dynamic_redirect http_response_headers_transform http_config_settings'.split(' ');
const zonePaths = { smart_tiered_cache: 'cache/tiered_cache_smart_topology_enable', argo: 'argo/smart_routing', normalization: 'url_normalization', bots: 'bot_management', routes: 'workers/routes' };
function freeZone(zone) { return /\bfree\b/i.test(zone.plan?.name ?? zone.plan?.legacy_id ?? ''); }
export function analyzeZone(zone, values) {
  const findings = [], target = zone.name;
  const add = (...args) => findings.push(finding({ layer: 'api', target }, ...args));
  const toggles = [
    ['tls_1_3', 'off', 'LOW', 'tls', 'API_TLS13_OFF', 'TLS 1.3 is disabled', 'Enable TLS 1.3 after client compatibility checks.'],
    ['http3', 'off', 'LOW', 'network', 'API_HTTP3_OFF', 'HTTP/3 is disabled', 'Evaluate HTTP/3 for supported clients.'],
    ['always_use_https', 'off', 'MED', 'tls', 'API_ALWAYS_HTTPS_OFF', 'Always Use HTTPS is disabled', 'Check existing edge redirects before enabling.'],
    ['smart_tiered_cache', 'off', 'LOW', 'cache', 'API_SMART_TIERED_CACHE_OFF', 'Smart Tiered Cache is disabled', 'Review origin traffic and enable when appropriate.'],
    ['rocket_loader', 'on', 'HIGH', 'html', 'API_ROCKET_LOADER_ON', 'Rocket Loader is enabled', 'Test application script execution and disable unneeded rewrites.'],
    ['email_obfuscation', 'on', 'MED', 'html', 'API_EMAIL_OBFUSCATION_ON', 'Email obfuscation is enabled', 'Check public contact details and machine-readable pages.'],
    ['hotlink_protection', 'on', 'LOW', 'images', 'API_HOTLINK_ON', 'Hotlink Protection is enabled', 'Verify legitimate embeds and image previews.'],
    ['argo', 'on', 'INFO', 'billing', 'API_ARGO_ON', 'Argo Smart Routing is enabled', 'Audit accelerated origin-transfer GB on the invoice.'],
  ];
  for (const [key, match, sev, cat, code, title, fix] of toggles)
    if (values[key]?.value === match) add(sev, cat, code, title, key + ' = ' + match, fix);
  const ssl = values.ssl?.value, tls = values.min_tls_version?.value;
  if (['off', 'flexible', 'full'].includes(ssl))
    add(ssl === 'full' ? 'MED' : 'HIGH', 'tls', 'API_SSL_NOT_STRICT', 'Origin TLS lacks strict validation', 'ssl = ' + ssl, 'Provision a trusted origin certificate and use Full (strict).');
  if (/^1\.[01]$/.test(tls))
    add('MED', 'tls', 'API_MIN_TLS_LOW', 'Legacy TLS versions are accepted', 'min_tls_version = ' + tls, 'Check client support and raise the minimum to TLS 1.2 or later.');
  if (freeZone(zone) && values.bots?.fight_mode === true)
    add('MED', 'bots', 'API_BFM_ON_FREE', 'Bot Fight Mode is enabled on Free', 'fight_mode = true', 'Check APIs and webhooks. WAF Skip rules cannot bypass Free Bot Fight Mode.');
  if ([values.bots?.ai_training, values.bots?.ai_bots_protection].some(mode => ['block', 'only_on_ad_pages'].includes(mode)))
    add('HIGH', 'bots', 'API_AI_TRAINING_BLOCK_MIXED', 'Training blocks can affect mixed-purpose crawlers', 'Training or legacy AI blocking is active on all or eligible ad pages.', 'Review the September 2026 policy for Googlebot, Bingbot and Applebot. Use Disallow if training is unwanted but search access is required.');
  for (const [index, rule] of (values.http_request_cache_settings?.rules ?? []).entries()) {
    if (!rule || rule.enabled === false || rule.action !== 'set_cache_settings') continue;
    const params = rule.action_parameters;
    if (params?.cache === false || params?.edge_ttl?.mode !== 'override_origin') continue;
    const expr = rule.expression ?? '';
    const exclusion = /\bhttp\.cookie\s+eq\s+""|\bnot\s+\(*\s*(?:http\.cookie\s+contains|(?:any\()?http\.request\.headers\["(?:authorization|cookie)"\]|"(?:authorization|cookie)"\s+in\s+http\.request\.headers\.names)/i;
    if (!exclusion.test(expr) || /\b(?:or|xor)\b|\bnot\s*\(\s*not\b/i.test(expr))
      add('HIGH', 'cache', 'API_CACHE_RULE_FORCE_TTL_COOKIE_RISK', 'Forced edge TTL needs a session exclusion', 'Cache rule ' + (index + 1) + ' overrides origin TTL without a recognized cookie or authorization exclusion in its expression.', 'Verify all matching rules in order. Bypass authenticated and personalized responses before caching.');
  }
  const waf = values.http_request_firewall_custom?.rules;
  if (freeZone(zone) && Array.isArray(waf) && waf.length < 5 && !waf.some(r => r && r.enabled !== false && r.action === 'block' && /\/\.env\b|\/wp-login\.php\b/i.test(r.expression)))
    add('LOW', 'waf', 'API_NO_PROBE_WAF_RULE', 'Free WAF has room for a probe rule', waf.length + ' custom rules with no recognized block for the example paths.', 'Confirm these paths are unused and review broader existing rules before adding a block.');
  return findings;
}

export async function auditAPI({ token, zones = [], concurrency = 6, timeout = 10000, fetcher = fetch }) {
  const unknown = [], findings = [], inventory = [], workers = [], accounts = new Map();
  let retryAt = 0;
  function missing(endpoint, status, codes = [], reason = 'Request unavailable') {
    unknown.push({ endpoint, status: 'unknown', httpStatus: status, codes, reason });
  }
  async function get(endpoint, entrypoint = false) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const delay = retryAt - Date.now();
        if (delay > timeout) { missing(endpoint, 429, [], 'Retry-After exceeds timeout'); return; }
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
        const res = await fetcher('https://api.cloudflare.com/client/v4' + endpoint, {
          method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(timeout),
        });
        const data = await res.json().catch(() => ({}));
        const codes = (Array.isArray(data?.errors) ? data.errors : []).map(e => e?.code).filter(Number.isInteger);
        if (res.status === 429) {
          const header = res.headers.get('retry-after');
          const duration = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
          retryAt = Math.max(retryAt, Date.now() + (Number.isFinite(duration) ? Math.max(0, duration) : 1000));
          if (!attempt) continue;
        }
        if (entrypoint && res.status === 404 && data?.success === false && !codes.includes(10000)) return { result: { rules: [] } };
        if (!res.ok || data?.success !== true || data.result == null || codes.includes(10000)) {
          missing(endpoint, res.status, codes); return;
        }
        return data;
      } catch { missing(endpoint, null); return; }
    }
  }
  async function list(endpoint) {
    const all = [];
    let previousFirst;
    for (let page = 1; ; page++) {
      const data = await get(endpoint + (endpoint.includes('?') ? '&' : '?') + 'page=' + page);
      if (!data) return all;
      if (!Array.isArray(data.result)) { missing(endpoint, 200, [], 'Expected array'); return all; }
      if (!data.result.length) return all;
      const first = data.result[0]?.id ?? data.result[0]?.hostname;
      if (page > 1 && first && first === previousFirst) { missing(endpoint, 200, [], 'Repeated API page'); return all; }
      previousFirst = first;
      all.push(...data.result);
      const info = data.result_info;
      if (info?.total_pages != null ? page >= info.total_pages : data.result.length !== info?.per_page) return all;
    }
  }
  const selected = new Set(zones.map(z => z.toLowerCase()));
  const zoneGroups = selected.size ? await mapLimit([...selected], concurrency, z => list('/zones?name=' + encodeURIComponent(z))) : [await list('/zones?status=active')];
  const observed = new Set();
  for (const zone of zoneGroups.flat()) {
    if (!zone?.id || !zone.name || (selected.size ? !selected.has(zone.name.toLowerCase()) : zone.status !== 'active') || observed.has(zone.id)) continue;
    observed.add(zone.id);
    const base = '/zones/' + encodeURIComponent(zone.id) + '/';
    const pairs = [...settings.map(k => [k, 'settings/' + k]), ...Object.entries(zonePaths), ...phases.map(k => [k, 'rulesets/phases/' + k + '/entrypoint'])];
    const values = Object.fromEntries(await mapLimit(pairs, concurrency, async ([key, suffix]) => {
      const data = await get(base + suffix, phases.includes(key));
      const v = data?.result;
      if (v !== undefined) {
        const valid = phases.includes(key) ? Array.isArray(v.rules)
          : key === 'routes' ? Array.isArray(v)
          : ['bots', 'normalization'].includes(key) ? object(v)
          : object(v) && Object.hasOwn(v, 'value');
        if (!valid) { missing(base + suffix, 200, [], 'Unexpected response shape'); return [key, undefined]; }
      }
      return [key, v];
    }));
    findings.push(...analyzeZone(zone, values));
    const view = { zone: zone.name, status: zone.status, settings: {}, rules: {}, normalization: values.normalization, bots: {}, routes: values.routes?.length };
    for (const k of [...settings, 'argo', 'smart_tiered_cache']) {
      const val = values[k]?.value;
      if (val === undefined) continue;
      view.settings[k] = val;
      if (k === 'transformations_allowed_origins' && !Array.isArray(val) && val !== '*')
        missing(base + 'settings/' + k, 200, [], 'Ambiguous allowed-origins value');
    }
    for (const k of phases) if (Array.isArray(values[k]?.rules)) view.rules[k] = values[k].rules.length;
    for (const k of ['fight_mode', 'ai_training', 'ai_bots_protection', 'ai_user', 'ai_search', 'sbfm_definitely_automated'])
      if (values.bots?.[k] !== undefined) view.bots[k] = values.bots[k];
    inventory.push(view);
    if (zone.account?.id) {
      const account = accounts.get(zone.account.id) ?? { zones: new Set(), routed: new Set() };
      account.zones.add(zone.id);
      for (const r of values.routes ?? []) if (r?.script) account.routed.add(r.script);
      accounts.set(zone.account.id, account);
    }
  }
  for (const name of selected) if (!inventory.some(z => z.zone.toLowerCase() === name)) missing('/zones?name=' + encodeURIComponent(name), null, [], 'Requested zone was not returned');
  for (const [id, account] of accounts) {
    const base = '/accounts/' + encodeURIComponent(id) + '/workers/';
    const scripts = (await get(base + 'scripts'))?.result ?? [];
    if (!Array.isArray(scripts)) { missing(base + 'scripts', 200, [], 'Expected script list'); continue; }
    const domains = await list(base + 'domains');
    for (const domain of domains) if (account.zones.has(domain?.zone_id)) account.routed.add(domain.service);
    await mapLimit(scripts, concurrency, async script => {
      if (!script?.id) return;
      const data = await get(base + 'scripts/' + encodeURIComponent(script.id) + '/subdomain');
      workers.push({ account: id, script: script.id, enabled: data?.result.enabled ?? null, previewsEnabled: data?.result.previews_enabled ?? null });
      if (data?.result.enabled === true && account.routed.has(script.id))
        findings.push(finding({ layer: 'api', target: script.id }, 'MED', 'exposure', 'API_WORKERS_DEV_ENABLED_WITH_DOMAIN', 'Worker also serves a workers.dev endpoint', 'A selected zone has a custom domain or route for this script and its subdomain is enabled.', 'Review direct access and explicitly disable workers_dev where unnecessary.'));
    });
  }
  return { inventory, workers, unknown, findings };
}

const help = `Cloudflare production audit · Node 20+
  --repo DIR            Inspect a project (repeatable)
  --scan-root DIR       Discover Wrangler and Pages projects
  --url HTTPS_URL       Inspect redirects, HTML, robots, caching and missing-path routing (repeatable)
                       Synthetic missing paths by default. With --api, active zone apex/www use HEAD on /.env and /wp-login.php.
  --urls-file FILE      Read one HTTPS URL per line (# comments accepted)
  --api                 Inspect Cloudflare using CLOUDFLARE_API_TOKEN
  --wrangler-oauth      Allow local Wrangler OAuth as fallback for --api
  --zone DOMAIN         Limit API zone checks (repeatable, defaults to active zones)
  --format FORMAT       markdown (default) or json
  --out FILE            Write report to a new file (default stdout)
  --timeout MS          Per-request timeout (default 10000)
  --concurrency N       Concurrent targets or API calls (default 6)
  --help                Show usage`;
function options(args) {
  const opt = { repo: [], url: [], zone: [], format: 'markdown', timeout: 10000, concurrency: 6 };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (['--api', '--wrangler-oauth', '--help'].includes(flag)) { opt[flag.slice(2)] = true; continue; }
    if (!['--repo', '--url', '--zone', '--scan-root', '--urls-file', '--format', '--out', '--timeout', '--concurrency'].includes(flag)) throw new Error('Unknown option. See --help.');
    const key = flag.slice(2), val = args[++i];
    if (!val || val.startsWith('--')) throw new Error('Missing value for ' + flag);
    if (Array.isArray(opt[key])) opt[key].push(val);
    else if (key === 'timeout' || key === 'concurrency') {
      if (!/^\d+$/.test(val) || Number(val) < 1 || Number(val) > 2147483647) throw new Error('Expected a positive integer for ' + flag);
      opt[key] = Number(val);
    } else opt[key] = val;
  }
  if (!['markdown', 'json'].includes(opt.format)) throw new Error('Expected --format markdown or json.');
  return opt;
}
function markdown(report) {
  const lines = ['# Cloudflare production audit', '', report.findings.length + ' findings · ' + report.unknown.length + ' unknown checks', ''];
  for (const f of report.findings) {
    lines.push('## ' + f.severity + ' · ' + f.title, '', f.code + ' · ' + f.target, '', f.evidence, '', f.fix, '');
    if (f.file) lines.push('File: ' + f.file + (f.line ? ':' + f.line : ''), '');
  }
  lines.push('## Observations', '', '```json', JSON.stringify(report.observations, null, 2), '```');
  if (report.unknown.length) lines.push('', '## Unknown checks', '', '```json', JSON.stringify(report.unknown, null, 2), '```');
  return lines.join('\n');
}
async function main() {
  const opt = options(process.argv.slice(2));
  if (opt.help || process.argv.length === 2) { console.log(help); return; }
  if (opt['urls-file']) {
    try { opt.url.push(...read(opt['urls-file']).split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'))); }
    catch { throw new Error('Cannot read --urls-file.'); }
  }
  if (!opt.repo.length && !opt.url.length && !opt['scan-root'] && !opt.api) throw new Error('Select a project, URL or --api. See --help.');
  const report = { findings: [], unknown: [], observations: { repos: [], live: [] } };
  const collect = ({ findings, unknown, ...data }) => {
    report.findings.push(...findings); report.unknown.push(...unknown);
    return data;
  };
  if (opt['scan-root']) opt.repo.push(...discover(opt['scan-root'], report.unknown));
  for (const dir of new Set(opt.repo.map(d => path.resolve(d)))) {
    try { report.observations.repos.push(collect(auditRepo(dir))); }
    catch { report.unknown.push({ target: dir, status: 'unknown', reason: 'Project unavailable' }); }
  }
  let token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (opt.api) {
    if (!token && opt['wrangler-oauth']) {
      const configDir = process.platform === 'darwin' ? 'Library/Preferences' : '.config';
      try { token = parseTOML(read(path.join(os.homedir(), configDir, '.wrangler/config/default.toml'))).oauth_token; }
      catch { /* Missing, expired or unsupported local credentials stay private. */ }
    }
    if (typeof token !== 'string' || !token) throw new Error('No Cloudflare API token available. See --help.');
    report.observations.api = collect(await auditAPI({ token, zones: opt.zone, concurrency: opt.concurrency, timeout: opt.timeout }));
  }
  const verifiedZones = (report.observations.api?.inventory ?? []).filter(z => z.status === 'active').map(z => z.zone);
  report.observations.live = await mapLimit([...new Set(opt.url)], opt.concurrency, async url => {
    try { return collect(await auditLive(url, { timeout: opt.timeout, verifiedZones })); }
    catch { report.unknown.push({ status: 'unknown', reason: 'Invalid or unavailable HTTPS target' }); return null; }
  });
  const order = ['HIGH', 'MED', 'LOW', 'INFO'];
  report.findings.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.target.localeCompare(b.target) || a.code.localeCompare(b.code));
  let output = (opt.format === 'json' ? JSON.stringify(report, null, 2) : markdown(report)) + '\n';
  if (token) output = output.replaceAll(token, '[redacted]');
  if (opt.out) {
    try { fs.writeFileSync(opt.out, output, { flag: 'wx', mode: 0o600 }); }
    catch { throw new Error('Cannot create --out file. Choose a writable, unused path.'); }
  } else process.stdout.write(output);
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
