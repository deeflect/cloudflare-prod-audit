import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseJSONC, parseTOML, auditRepo, discover, analyzeLive, analyzeRobots, auditLive, analyzeZone, auditAPI } from '../skills/cloudflare-prod-audit/scripts/cf-audit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, '../skills/cloudflare-prod-audit/scripts/cf-audit.mjs');
const codes = findings => findings.map(f => f.code);
const envelope = (result, info) => Response.json({ success: true, result, result_info: info });
const denied = () => Response.json({ success: false, errors: [{ code: 10000, message: 'private error details' }] }, { status: 403 });
const absent = () => Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 });
function fixture(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(here, '.cf-audit-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, value] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
  return dir;
}

test('JSONC preserves quoted comments, escaped quotes and comma-like text', () => {
  const config = parseJSONC(String.raw`{
    // comment
    "url": "https://example.test//a/*b*/,}",
    "quoted": "\"// literal", /* block
       comment */ "array": [1, 2,], "text": ",]",}`);
  assert.deepEqual(config, { url: 'https://example.test//a/*b*/,}', quoted: '"// literal', array: [1, 2], text: ',]' });
  assert.throws(() => parseJSONC('{"n":1/* gap */2}'));
});

test('TOML parses nested and array tables, literal #, multiline arrays and inline tables', () => {
  const cfg = parseTOML(`name = 'example#app' # comment
compatibility_date = 2026-01-01
[[routes]]
pattern = "one.example"
custom_domain = true
[[routes]]
pattern = "two.example"
[observability]
enabled = true
head_sampling_rate = 0.25
[env.prod.assets]
run_worker_first = [
  "/api", # keep bare path
  "/api/*",
]
[vars]
"key.with.dot" = { n = 10_000, data = [{ k = 'a,b' }, { k = 'other=val' }] }
`);
  assert.equal(cfg.routes[0].custom_domain, true);
  assert.equal(cfg.routes[1].pattern, 'two.example');
  assert.equal(cfg.name, 'example#app');
  assert.equal(cfg.compatibility_date, '2026-01-01');
  assert.equal(cfg.observability.head_sampling_rate, 0.25);
  assert.deepEqual(cfg.env.prod.assets.run_worker_first, ['/api', '/api/*']);
  assert.equal(cfg.vars['key.with.dot'].n, 10000);
  assert.equal(cfg.vars['key.with.dot'].data[1].k, 'other=val');
  assert.throws(() => parseTOML('oops = [1,\n'));
  assert.throws(() => parseTOML('x = true\nx = false'));
  parseTOML('[__proto__]\ncfAuditInjected = true');
  assert.equal({}.cfAuditInjected, undefined);
});

test('repo findings cover Worker billing, routing, deploy config and Pages inputs', t => {
  const dir = fixture(t, {
    'wrangler.jsonc': { name: 'app', main: 'src/index.ts', cache: { enabled: true }, assets: { run_worker_first: true },
      routes: ['example.test/*'], observability: { enabled: true }, compatibility_date: '2024-01-01', vars: { PASSWORD: 'private fixture' } },
    'wrangler.pages.toml': "pages_build_output_dir = 'dist'\n[env.production.assets]\nrun_worker_first=['/shop/*']",
    'package.json': { scripts: { deploy: 'wrangler deploy -c wrangler.pages.toml && npx wrangler deploy' } },
    'public/_headers': '/og/*\n  Cache-Control: public, max-age=2592000\n/assets/logo.abcdef123.png\n  Cache-Control: immutable',
    'public/_redirects': '# one redirect\n/old /new 301',
    'functions/index.ts': '', 'wrangler.sample.toml': 'this is invalid',
  });
  const report = auditRepo(dir, new Date('2026-12-02T12:00:00Z'));
  assert.deepEqual(report.unknown, []);
  for (const [code, severity] of Object.entries({
    WRANGLER_WORKERS_CACHE_WITH_ASSETS: 'HIGH', WRANGLER_RUN_WORKER_FIRST_BROAD: 'HIGH',
    WRANGLER_RUN_WORKER_FIRST_MISSING_BARE: 'MED', WRANGLER_WORKERS_DEV_EXPOSED: 'MED',
    WRANGLER_MULTI_CONFIG_UNPINNED: 'HIGH', WRANGLER_OBS_FULL_SAMPLING: 'MED',
    WRANGLER_STALE_COMPAT_DATE: 'LOW', WRANGLER_ASSETS_NO_NOT_FOUND: 'LOW',
    WRANGLER_MISSING_CPU_LIMIT: 'INFO', HEADERS_IMMUTABLE_UNHASHED: 'MED',
    PAGES_FUNCTIONS_NO_ROUTES: 'MED', WRANGLER_TOML_LEGACY: 'INFO',
  })) {
    const f = report.findings.find(f => f.code === code);
    assert.equal(f?.severity, severity, code);
    for (const key of ['category', 'layer', 'target', 'file', 'line', 'title', 'evidence', 'fix']) assert.ok(key in f, key);
  }
  const headers = report.findings.filter(f => f.code === 'HEADERS_IMMUTABLE_UNHASHED');
  assert.equal(headers.length, 1);
  assert.equal(headers[0].line, 2);
  assert.equal(report.pagesFiles[0].redirects, 1);
  assert.doesNotMatch(JSON.stringify(report), /private fixture|sample\.toml/);
});

test('narrow routes, guardrails, pinned scripts, fingerprinted assets and explicit Pages routes are quiet', t => {
  const dir = fixture(t, {
    'wrangler.json': { main: 'src/app.js', name: 'www-redirect', workers_dev: false, preview_urls: false, route: 'example.test',
      assets: { run_worker_first: ['/api', '/api/*'], not_found_handling: '404-page' }, limits: { cpu_ms: 10 }, observability: { enabled: true, head_sampling_rate: 0 } },
    'wrangler.apex.jsonc': { name: 'apex' }, 'package.json': { scripts: { deploy: 'wrangler deploy --config=wrangler.json' } },
    '_headers': '/assets/test.a1234def.png\n  Cache-Control: immutable', 'functions/test.js': '',
    '_routes.json': { version: 1, include: ['/api/*'], exclude: [] },
  });
  const r = auditRepo(dir);
  assert.deepEqual(codes(r.findings), ['WRANGLER_REDIRECT_WORKER']);
  assert.equal(r.pagesFiles[0].include, 1);
});

test('discovery finds projects, skips generated and hidden trees, handles malformed files privately', t => {
  const files = { 'a/wrangler.app.jsonc': '{BAD_SECRET', 'a/public/_headers': '', '.github/tool/wrangler.toml': '',
    'b/functions/a.js': '', 'c/public/_redirects': '', 'pkg/package.json': { scripts: { deploy: 'npx wrangler pages deploy dist' } },
    'sample/wrangler.example.toml': '' };
  for (const d of ['node_modules', '.git', 'dist', '.next', '.wrangler', '.astro', '_archive', 'target', 'vendor', '.claude/worktrees', '.local']) files[d + '/wrangler.json'] = {};
  const dir = fixture(t, files);
  assert.deepEqual(discover(dir).map(p => path.relative(dir, p)).sort(), ['.github/tool', 'a', 'b', 'c', 'pkg']);
  const r = auditRepo(path.join(dir, 'a'));
  assert.equal(r.unknown.length, 1);
  assert.equal(r.unknown[0].status, 'unknown');
  assert.doesNotMatch(JSON.stringify(r), /BAD_SECRET/);
});

test('robots groups distinguish training, retrieval, wildcard, and specific allow overrides', () => {
  const r = analyzeRobots(`# BEGIN Cloudflare Managed content
User-agent: *
Disallow: / # default
User-agent: Googlebot
User-agent: Bingbot
Allow: /
User-agent: GPTBot
Disallow: /
User-agent: OAI-SearchBot
Disallow: /private/
`);
  assert.ok(r.managed);
  assert.ok(r.trainingBlocked.includes('GPTBot'));
  assert.ok(r.searchBlocked.includes('ChatGPT-User'));
  for (const bot of ['Googlebot', 'Bingbot', 'OAI-SearchBot']) assert.ok(!r.searchBlocked.includes(bot));
  assert.equal(analyzeRobots('Content-Signal: ai-train=no').managed, true);
  assert.equal(analyzeRobots('User-agent: GPTBot\nDisallow: /').searchBlocked.length, 0);
});

test('live analysis reports response signatures, cache split, missing headers and routing evidence', () => {
  const result = analyzeLive('example.test', {
    html: '<script data-cf-settings="x"></script><a href="/cdn-cgi/l/email-protection">',
    base: { 'cf-cache-status': 'HIT' }, utm: { 'cf-cache-status': 'MISS' },
    robots: analyzeRobots('User-agent: Claude-SearchBot\nDisallow: /'),
    probes: [{ path: '/missing', status: 200 }, { path: '/missing/', status: 404, cloudflare: true }, { path: '/blocked', status: 403, cloudflare: true }],
  });
  assert.deepEqual(new Set(codes(result)), new Set(['LIVE_ROCKET_LOADER_ACTIVE', 'LIVE_EMAIL_OBFUSCATION_ACTIVE', 'LIVE_MISSING_HSTS',
    'LIVE_MISSING_NOSNIFF', 'LIVE_UTM_CACHE_BUST', 'LIVE_SEARCH_BOTS_BLOCKED', 'LIVE_PROBE_RETURNS_200', 'LIVE_PROBE_HITS_ORIGIN_OR_WORKER']));
  assert.deepEqual(analyzeLive('x', {}), []);
});

test('live collector follows redirects, limits bodies, survives host failure, omits raw URLs and private headers', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url: new URL(url), method: options.method });
    assert.equal(options.redirect, 'manual');
    assert.ok(['HEAD', 'GET'].includes(options.method));
    assert.equal(options.headers, undefined);
    const headers = { server: 'cloudflare', 'cf-ray': 'abc', 'set-cookie': 'SUPER_PRIVATE', 'strict-transport-security': 'max-age=100', 'x-content-type-options': 'nosniff' };
    if (url.protocol === 'http:') return new Response(null, { status: 308, headers: { location: 'https://example.test/' } });
    if (url.hostname === 'www.example.test') throw new Error('SUPER_PRIVATE');
    if (url.pathname === '/robots.txt') return new Response('User-agent: GPTBot\nDisallow: /');
    if (url.pathname === '/sitemap.xml') return url.host === 'example.test' ? new Response(null, { status: 301, headers: { location: 'https://other.test/sitemap.xml?SUPER_PRIVATE' } }) : new Response(null);
    if (options.method === 'HEAD') return new Response(null, { status: 403, headers: { ...headers, 'cf-mitigated': 'challenge' } });
    return new Response('<html>' + 'x'.repeat(256 * 1024) + 'rocket-loader.min.js', { headers: { ...headers, 'content-type': 'text/html', 'cf-cache-status': url.searchParams.has('utm_source') ? 'MISS' : 'HIT' } });
  };
  const r = await auditLive('https://example.test/?secret=SUPER_PRIVATE', { fetcher });
  assert.deepEqual(codes(r.findings).sort(), ['LIVE_SITEMAP_UNAVAILABLE', 'LIVE_UTM_CACHE_BUST']);
  assert.equal(r.unknown.length, 1);
  assert.deepEqual(r.robots.trainingBlocked, ['GPTBot']);
  assert.equal(calls.filter(c => c.url.searchParams.has('secret') && !c.url.searchParams.has('utm_source') && c.url.host === 'example.test').length, 2);
  assert.ok(r.probes.every(p => p.edgeChallenge));
  assert.doesNotMatch(JSON.stringify(r), /SUPER_PRIVATE|set-cookie/);
});

test('zone analysis respects plans, disabled rules, unknown data and rule-specific exclusions', () => {
  const zone = { name: 'demo', plan: { name: 'Free Website' } };
  const rule = { action: 'set_cache_settings', action_parameters: { edge_ttl: { mode: 'override_origin' } } };
  const values = {
    ...Object.fromEntries(['tls_1_3', 'http3', 'always_use_https', 'smart_tiered_cache'].map(k => [k, { value: 'off' }])),
    ...Object.fromEntries(['rocket_loader', 'email_obfuscation', 'hotlink_protection', 'argo'].map(k => [k, { value: 'on' }])),
    ssl: { value: 'flexible' }, min_tls_version: { value: '1.0' }, bots: { fight_mode: true, ai_training: 'block' },
    http_request_firewall_custom: { rules: [{ action: 'block', expression: '(http.request.uri.path eq "/.env")', enabled: false }] },
    http_request_cache_settings: { rules: [rule, { ...rule, enabled: false }, { ...rule, expression: 'http.cookie eq ""' }] },
  };
  const findings = analyzeZone(zone, values);
  assert.equal(findings.length, 14);
  assert.equal(findings.find(f => f.code === 'API_SSL_NOT_STRICT').severity, 'HIGH');
  assert.equal(findings.filter(f => f.code === 'API_CACHE_RULE_FORCE_TTL_COOKIE_RISK').length, 1);
  assert.ok(codes(findings).includes('API_AI_TRAINING_BLOCK_MIXED'));
  assert.ok(codes(findings).includes('API_NO_PROBE_WAF_RULE'));
  assert.equal(analyzeZone(zone, { ssl: { value: 'full' } })[0].severity, 'MED');
  assert.deepEqual(analyzeZone(zone, { bots: { ai_training: 'disallow' }, ssl: { value: 'strict' } }), []);
  assert.deepEqual(analyzeZone({ name: 'pro', plan: { name: 'Pro' } }, { bots: { fight_mode: true }, http_request_firewall_custom: { rules: [] } }), []);
  assert.deepEqual(analyzeZone(zone, { http_request_firewall_custom: { rules: Array(5).fill({}) } }), []);
});

test('API paginates, joins account metadata only once, handles absence and scope errors, and bounds requests', async () => {
  const calls = [];
  let active = 0, max = 0;
  const fetcher = async (input, options) => {
    const url = new URL(input), p = url.pathname.replace(/^\/client\/v4/, '');
    assert.equal(url.origin, 'https://api.cloudflare.com');
    assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer fake-only');
    calls.push(p + url.search);
    active++; max = Math.max(max, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    const page = Number(url.searchParams.get('page') ?? 1);
    if (p === '/zones') {
      assert.equal(url.searchParams.get('status'), 'active');
      return envelope([{ id: 'z' + page, name: 'z' + page + '.test', status: 'active', plan: { name: 'Free' }, account: { id: 'a' } }], { total_pages: 2 });
    }
    if (p === '/accounts/a/workers/scripts') return envelope([{ id: 'my worker' }, { id: 'route' }, { id: 'other' }]);
    if (p === '/accounts/a/workers/domains') return envelope(page === 2 ? [{ service: 'my worker', hostname: 'app.z2.test', zone_id: 'z2' }] : [{ service: 'other', zone_id: 'unselected' }], { total_pages: 2 });
    if (p.endsWith('/subdomain')) return envelope({ enabled: true, previews_enabled: false });
    if (p.endsWith('/workers/routes')) return envelope([{ pattern: '*.z1.test/*', script: 'route' }]);
    if (p.endsWith('/settings/ssl')) return denied();
    if (p.endsWith('/settings/hotlink_protection')) return Response.json({ success: false, errors: [{ code: 10000 }] });
    if (p.includes('/settings/')) return envelope({ id: p.split('/').at(-1), value: p.endsWith('transformations_allowed_origins') ? ['cdn.example.test'] : 'on' });
    if (p.includes('/rulesets/')) return p.includes('z2') ? denied() : absent();
    if (p.endsWith('/url_normalization')) return envelope({ scope: 'both', type: 'rfc3986' });
    if (p.endsWith('/bot_management')) return envelope({ fight_mode: true });
    return envelope({ value: 'off' });
  };
  const r = await auditAPI({ token: 'fake-only', concurrency: 3, fetcher });
  assert.equal(r.inventory.length, 2);
  assert.deepEqual(r.inventory[0].normalization, { scope: 'both', type: 'rfc3986' });
  assert.deepEqual(r.inventory[0].settings.transformations_allowed_origins, ['cdn.example.test']);
  assert.equal(calls.filter(p => p === '/accounts/a/workers/scripts').length, 1);
  assert.ok(calls.includes('/accounts/a/workers/scripts/my%20worker/subdomain'));
  assert.ok(calls.includes('/zones/z1/cache/tiered_cache_smart_topology_enable'));
  assert.ok(calls.includes('/zones/z1/argo/smart_routing'));
  assert.ok(!calls.includes('/zones/z1/settings'));
  assert.deepEqual(r.findings.filter(f => f.code === 'API_WORKERS_DEV_ENABLED_WITH_DOMAIN').map(f => f.target).sort(), ['my worker', 'route']);
  assert.equal(r.findings.filter(f => f.code === 'API_NO_PROBE_WAF_RULE').length, 1);
  assert.ok(r.unknown.some(u => u.httpStatus === 403 && u.codes.includes(10000)));
  assert.ok(r.unknown.some(u => u.httpStatus === 200 && u.codes.includes(10000)));
  assert.ok(!r.unknown.some(u => u.httpStatus === 404));
  assert.ok(max > 1 && max <= 3);
  assert.doesNotMatch(JSON.stringify(r), /fake-only|private error details/);
});

test('API retries short Retry-After and records unavailable filtered zones', async () => {
  let calls = 0;
  const fetcher = async input => {
    assert.equal(new URL(input).searchParams.get('name'), 'example.test');
    if (++calls === 1) return Response.json({}, { status: 429, headers: { 'retry-after': '0' } });
    return envelope([]);
  };
  const r = await auditAPI({ token: 'fixture', zones: ['EXAMPLE.TEST'], fetcher });
  assert.equal(calls, 2);
  assert.equal(r.unknown.length, 1);
  assert.deepEqual(r.inventory, []);
});

test('CLI reports via stdout and file, preserves existing files, rejects invalid options privately', t => {
  const dir = fixture(t, { 'wrangler.json': { main: 'src/server.js' } });
  const out = path.join(dir, 'report.json');
  const run = args => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, CLOUDFLARE_API_TOKEN: '' } });
  assert.equal(run(['--help']).status, 0);
  const r = run(['--repo', dir, '--format', 'json', '--out', out]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(out)).findings[0].code, 'WRANGLER_MISSING_CPU_LIMIT');
  assert.equal(run(['--repo', dir, '--out', out]).status, 1);
  assert.match(run(['--scan-root', dir]).stdout, /# Cloudflare production audit/);
  assert.equal(run(['--api']).status, 1);
  const invalid = run(['--timeout', 'SUPER_PRIVATE']);
  assert.equal(invalid.status, 1);
  assert.doesNotMatch(invalid.stderr, /SUPER_PRIVATE/);
});

test('CLI OAuth fallback and env precedence, with HEAD-only WAF checks on a token-visible zone', t => {
  const configDir = process.platform === 'darwin' ? 'Library/Preferences' : '.config';
  const dir = fixture(t, {
    [configDir + '/.wrangler/config/default.toml']: 'oauth_token = "fixture-oauth"\nrefresh_token = "private-refresh"',
    'urls': '# canonical\nhttps://www.example.test/\n\n',
    'fetch.mjs': `globalThis.fetch = async (url, options) => {
      url = new URL(url);
      if (url.origin === 'https://api.cloudflare.com') {
        if (options.headers.Authorization !== 'Bearer ' + process.env.EXPECT_TOKEN) throw new Error('Bad credential choice');
        const result = url.pathname === '/client/v4/zones'
          ? [{ id: 'z', name: 'example.test', status: 'active', plan: { name: 'Free' } }]
          : url.pathname.endsWith('/routes') ? [] : url.pathname.endsWith('/entrypoint') ? { rules: [] } : { value: 'off' };
        return Response.json({ success: true, result });
      }
      if (options.headers) throw new Error('Unexpected public headers');
      if (['/.env', '/wp-login.php'].includes(url.pathname)) {
        if (options.method !== 'HEAD' || options.redirect !== 'manual') throw new Error('Expected HEAD');
        return new Response(null, { status: 403, headers: { 'cf-mitigated': 'challenge', server: 'cloudflare' } });
      }
      return new Response(null, { status: 404 });
    };`,
  });
  for (const token of ['', 'fixture-env']) {
    const r = spawnSync(process.execPath, ['--import', path.join(dir, 'fetch.mjs'), cli, '--api', '--wrangler-oauth',
      '--zone', 'example.test', '--urls-file', path.join(dir, 'urls'), '--format', 'json'], { encoding: 'utf8',
      env: { ...process.env, HOME: dir, CLOUDFLARE_API_TOKEN: token, EXPECT_TOKEN: token || 'fixture-oauth' } });
    assert.equal(r.status, 0, r.stderr);
    const report = JSON.parse(r.stdout);
    assert.equal(report.observations.api.inventory.length, 1);
    const probes = report.observations.live[0].probes;
    assert.deepEqual(probes.map(p => p.path), ['/.env', '/wp-login.php']);
    assert.ok(probes.every(p => p.edgeChallenge));
    assert.doesNotMatch(r.stdout + r.stderr, /fixture-oauth|private-refresh|fixture-env/);
  }
});

test('API distinguishes denied entrypoints from absent rules and stops on a long rate limit', async () => {
  const throttle = () => Response.json({ success: false }, { status: 429, headers: { 'retry-after': '60' } });
  let count = 0;
  const limited = await auditAPI({ token: 'fixture', timeout: 25, fetcher: () => { count++; return throttle(); } });
  assert.equal(count, 1);
  assert.equal(limited.unknown[0].httpStatus, 429);
  const fetcher = url => {
    const p = new URL(url).pathname;
    if (p === '/client/v4/zones') return envelope([{ id: 'z', name: 'example.test', status: 'active', plan: { name: 'Free' } }]);
    if (p.endsWith('/entrypoint')) return Response.json({ success: false, errors: [{ code: 10000 }] }, { status: 404 });
    return denied();
  };
  const r = await auditAPI({ token: 'fixture', fetcher });
  assert.equal(r.unknown.filter(u => u.httpStatus === 404 && u.codes.includes(10000)).length, 5);
  assert.deepEqual(r.findings, []);
});
