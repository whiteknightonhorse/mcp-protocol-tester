/**
 * Phase 26 — Coverage parity (Э3, Fable's audit 2026-09-02).
 *
 * The audit's own diagnosis of the missing meta-class: "prod grew
 * (moderation, devices, balance rail, public pages) and nothing in the
 * tester goes red when a new, unprobed surface appears." This phase is
 * that meta-class, made concrete: read the REAL nginx location list off
 * the same box apibase runs on (this tester already lives on
 * apibase@5.78.135.159 alongside it — this is not reaching into a third
 * party's infrastructure) and diff it against PROBED_PREFIXES, a
 * hand-maintained list of what this whole test suite actually exercises.
 * A new nginx location with no matching prefix here is a real, currently
 * unprobed public surface — exactly the shape of how P0-P19 missed
 * /connect/device/vendors and /appeals/:id before Э3 added them.
 *
 * Control (proven below, not just asserted): a synthetic fake route
 * spliced into the parsed location list must fail this check; the real
 * list (today) must pass it once every real location has a probed prefix.
 */
const fs = require('fs');
const { sf, drain } = require('../lib/http');

const PHASE = 'P26';
const NGINX_CONF = '/home/apibase/apibase/nginx/nginx.conf';

// Every route prefix some phase in this suite actually sends a request to.
// Keep this in sync when a new phase is added — that IS the parity contract.
const PROBED_PREFIXES = [
  '/api/v1/tools', '/api/v1/agents', '/mcp', '/sse', '/messages',
  '/.well-known/', '/health', '/oauth/', '/connect', '/appeals', '/api/v1/appeals',
  '/pricing', '/catalog', '/dashboard', '/contact', '/privacy', '/terms',
  '/policy/moderation', '/frameworks', '/x402/',
  // Fable's classification of the 13 gaps found in the first live run
  // (2026-09-02 follow-up), decision rule: "can a wrong answer here cost
  // money, leak data, or mislead a machine consumer? Yes -> real probe."
  // These 4 carry real logic/money/machine-contract meaning — real
  // assertions below (26.2), not just an allow-list entry.
  '/api', '/api/v1', '/onboard', '/openapi.json',
  // T-08 (2026-09-05): the operator who ships a new public nginx location
  // owns its probe too — 26.1 caught these two red for 3 days after they
  // went live (content-machine's /guides/ and T-02's /autopilot/incident),
  // named by prefix, with no other phase in this corpus sending them a
  // request. Neither carries money/logic/machine-contract meaning (both are
  // human-facing HTML), so tier 2 — real liveness assertions in 26.3 below,
  // same discipline as robots.txt et al, not a bare allow-list entry.
  '/guides/', '/autopilot/incident',
  // T-0222 (2026-09-28, TESTER-reds-0928.ruling-1 §1): probed in P24
  // (STATIC_PAGES — stale tool_id reference check), not here.
  '/why', '/partners', '/flight-search-intent', '/image-generation-intent',
  '/company-research-intent',
  // T-0222: real probes in 26.2 (machine-readable contract docs) and 26.4
  // (slash-canonical redirects) below — entries here just make the prefix
  // list honest about what's covered.
  '/why.md', '/auth.md', '/video', '/guides',
  // T-0348: probed by P27 (/m/, /shops, /integrator), P34 (/legal) and P24
  // 24.4 (/about, /index.md). Data only; the parity logic is untouched.
  '/m/', '/shops', '/legal', '/integrator', '/about', '/index.md',
  // T-0512: exact asset location, real probe in 26.5 below (a stylesheet
  // is not covered by STATIC_ASSET_RE, and every static page links it).
  '/assets/site-m.css',
  // T-0512: A-GA-01 receipts (/r/) and A-GA-02 attest page (/attest*) went
  // live after the daily run; real probes in 26.5 below.
  '/r/', '/attest',
  // T-0670 (T-0591 shipped these six public locations; rule T-08: the shipper
  // owns the probe): tier 2, liveness + twin equality in 26.3, slash canon in
  // 26.4, JSON-LD types and forbidden phrases in P24 (STATIC_PAGES, 24.6).
  '/x402-vs-mpp', '/x402-vs-mpp.md', '/what-is-an-mcp-gateway', '/what-is-an-mcp-gateway.md',
  '/faq', '/faq.md',
  // T-0712: refund policy JSON (A-GD-01); real probe in 26.5 below.
  '/policy/refunds.json',
  // T-0898 (T-0882 shipped this exact location; rule T-08: the shipper owns the
  // probe): an exact entry per /policy/* file, never a general '/policy/'
  // prefix, so a future /policy/* location goes red until it has its own probe.
  // Real probe in 26.5 below.
  '/policy/test-wallets.json',
  // T-1354 (T-1234 shipped this exact location; rule T-08: the shipper owns the
  // probe): exact entry, no general '/policy/' prefix. Two records in 26.5.
  '/policy/paid-traffic.json',
  // T-0773 (A-GD-02 shipped the /dispute page and /dispute/dispute.js; rule
  // T-08: the shipper owns the probe): '/dispute' covers /dispute/ and
  // /dispute/dispute.js; real liveness probes in 26.3 below.
  '/dispute',
];
// The bare root '/' can only ever be an EXACT match — treating it as a
// startsWith() prefix would trivially match every route on earth (every
// path starts with '/'), which is exactly the false-green shape this whole
// phase exists to catch elsewhere. Caught live: a synthetic unprobed route
// silently passed until this was split out.
const PROBED_EXACT = new Set(['/']);

// Two DIFFERENT kinds of "not a real gap", kept separate and each with its
// own evidence, rather than one catch-all allow-list (LAW: allow-list what
// you inspect — an exemption needs a reason on file, not just a shorter
// failure list):
//  - NOT_PUBLIC: confirmed by reading nginx.conf directly, not assumed —
//    /stub_status lives on a SEPARATE listener (port 8080) with an
//    allow/deny IP restriction; this parser reads the whole file and can't
//    yet tell server{} blocks apart, so it would otherwise misreport an
//    internal, firewalled metrics endpoint as unprobed public surface.
//  - STATIC_ASSET: pure branding files with zero request-handling logic —
//    a probe here would test nginx's static-file serving, not this
//    project's own code, which is what every other probed prefix is for.
const NOT_PUBLIC = new Set(['/stub_status']);

// Public files a HUMAN reads, not our logic/money/machine-contract — a
// wrong answer here is cheap (Fable's rule, tier 2: not a real probe, but
// not a blind exemption either — one liveness assertion each, 26.3 below).
// Was .png/.svg/.ico/favicon only; the first live run miscounted
// robots.txt/ai.txt/llms.txt/sitemap.xml/video/ as "unprobed" purely
// because this regex never covered their extensions.
const STATIC_ASSET_RE = /\.(png|svg|ico|txt|xml)$|^\/favicon|^\/video\//;

// Genuinely unreachable as public surface, confirmed 404 on direct GET
// (nginx's own default error page, not even a custom one) — these are
// referenced only by nginx's internal error_page directive, never served
// directly. Kept separate from NOT_PUBLIC (a live, IP-restricted listener)
// on purpose: same shape ("not a real gap"), different evidence, so each
// exemption's reason stays legible instead of merging into one vague list.
const ERROR_DOC = new Set(['/502.json', '/503.json', '/504.json', '/50x.json']);

const T0591_SLUGS = ['/x402-vs-mpp', '/what-is-an-mcp-gateway', '/faq'];

function isProbed(route) {
  if (PROBED_EXACT.has(route)) return true;
  if (NOT_PUBLIC.has(route)) return true;
  if (ERROR_DOC.has(route)) return true;
  if (STATIC_ASSET_RE.test(route)) return true;
  return PROBED_PREFIXES.some((p) => route === p || route.startsWith(p));
}

function parseNginxLocations(conf) {
  // Matches `location /path {` and `location = /path {` (ignores regex
  // locations `location ~ ...` — those are provider-specific, not part of
  // the public route surface this parity check is about).
  const re = /location\s+(?:=\s+)?(\/[^\s{]*)\s*\{/g;
  const routes = new Set();
  let m;
  while ((m = re.exec(conf)) !== null) routes.add(m[1]);
  return [...routes];
}

const PAID_TRAFFIC_SCHEMA = 'apibase-paid-traffic/1';
const WALLET_LIST_URL = 'https://apibase.pro/policy/test-wallets.json';
const FIGURE_KEY_RE = /"(paid_calls|usd|distinct_payers|payers_on_more_than_one_day)"\s*:/;
const USD_RE = /^\d+\.\d{4}$/;
const DAY_MS = 86400000;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasExactKeys = (o, keys) => isObject(o) && Object.keys(o).sort().join() === [...keys].sort().join();
const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);

// First failing shape rule of /policy/paid-traffic.json, or null. No figure,
// and no wording of scope or note, is compared with a typed value.
function paidTrafficDefect(res, nowMs) {
  let j = null;
  try { j = JSON.parse(res.body); } catch { /* not JSON */ }
  const isJson = String(res.ct).includes('application/json');
  const cc = String(res.cc);
  if (res.status === 503) {
    const contract = isJson && cc.includes('no-store') && isObject(j) && j.schema === PAID_TRAFFIC_SCHEMA &&
      j.status === 'unavailable' && j.error === 'figures_unavailable';
    return contract ? '503 figures_unavailable' : '503 bad-contract';
  }
  if (res.status !== 200) return `${res.status}`;
  if (!isJson) return 'bad-content-type';
  if (!cc.includes('max-age=') || cc.includes('no-store')) return 'bad-cache';
  if (!isObject(j)) return 'not-json';
  if (j.schema !== PAID_TRAFFIC_SCHEMA) return 'bad-schema';
  if (!hasExactKeys(j, ['schema', 'measured_at', 'wallet_list', 'scope', 'note', 'windows'])) return 'extra-or-missing-key';
  if (j.wallet_list !== WALLET_LIST_URL) return 'bad-wallet-list';
  if (![j.scope, j.note].every((t) => typeof t === 'string' && t.length > 0)) return 'bad-scope-or-note';
  const at = typeof j.measured_at === 'string' ? Date.parse(j.measured_at) : NaN;
  if (!(at <= nowMs + 5 * 60000 && at >= nowMs - 27 * 3600000)) return 'stale-or-future';
  const w = j.windows;
  if (!Array.isArray(w) || w.length !== 2 || !w.every(isObject)) return 'bad-windows';
  const w7 = w.find((x) => x.days === 7);
  const w30 = w.find((x) => x.days === 30);
  if (!w7 || !w30) return 'bad-windows';
  if (!w.every((x) => hasExactKeys(x, ['days', 'from', 'to', 'listed', 'other', 'line']) &&
    hasExactKeys(x.listed, ['paid_calls', 'usd']) &&
    hasExactKeys(x.other, ['paid_calls', 'usd', 'distinct_payers', 'payers_on_more_than_one_day']))) return 'bad-window-keys';
  const day = Date.parse(utcDate(at));
  if (!w.every((x) => x.to === utcDate(day - DAY_MS) && x.from === utcDate(day - x.days * DAY_MS))) return 'bad-dates';
  const isCount = (n) => Number.isInteger(n) && n >= 0;
  const isUsd = (u) => typeof u === 'string' && USD_RE.test(u);
  if (!w.every((x) => [x.listed.paid_calls, x.other.paid_calls, x.other.distinct_payers, x.other.payers_on_more_than_one_day].every(isCount) &&
    isUsd(x.listed.usd) && isUsd(x.other.usd))) return 'bad-number-type';
  if (!w.every(({ other: o }) => o.payers_on_more_than_one_day <= o.distinct_payers && o.distinct_payers <= o.paid_calls &&
    (o.paid_calls === 0) === (o.distinct_payers === 0))) return 'inconsistent';
  if (!(w30.listed.paid_calls >= w7.listed.paid_calls && w30.other.paid_calls >= w7.other.paid_calls &&
    w30.other.distinct_payers >= w7.other.distinct_payers)) return 'window-order';
  if (!w.every((x) => typeof x.line === 'string' && x.line.replace(/(\d),(?=\d)/g, '$1') ===
    `${x.from} to ${x.to} (UTC days): ${x.listed.paid_calls} paid calls by wallets on our list, ` +
    `${x.other.paid_calls} paid calls by other wallets, ${x.other.distinct_payers} distinct other payers, ` +
    `${x.other.payers_on_more_than_one_day} of them paid on more than one day.`)) return 'line-mismatch';
  return null;
}

// T-1354: pure judge of one response (no network, no clock). `leak` is the RED
// promise of T-1234 (no payer address, no figure without 200); `shape` is the
// plain one. Neither got-string carries any part of the body.
function judgePaidTraffic(res, nowMs) {
  let leakGot = null;
  if (/0x[0-9a-fA-F]{40}/.test(res.body)) leakGot = 'payer-address';
  else if (res.status !== 200 && FIGURE_KEY_RE.test(res.body)) leakGot = 'figure-without-200';
  const defect = paidTrafficDefect(res, nowMs);
  return {
    leak: { ok: leakGot === null, got: leakGot || `${res.status} no-address no-figure-leak` },
    shape: { ok: defect === null, got: defect || '200 application/json windows=7,30 ok' },
  };
}

module.exports.judgePaidTraffic = judgePaidTraffic;
module.exports.PROBED_PREFIXES = PROBED_PREFIXES;
module.exports.parseNginxLocations = parseNginxLocations;
module.exports.isProbed = isProbed;
const phase26 = async function phase26(scorer, config, context) {
  console.log('\n--- Phase 26: Coverage parity ---');

  // 26.0 — control: a synthetic unprobed route must be caught.
  const fixtureRoutes = ['/api/v1/tools', '/totally-new-surface-nobody-probes'];
  const fixtureUnprobed = fixtureRoutes.filter((r) => !isProbed(r));
  scorer.rec(PHASE, '26.0 self-test: synthetic unprobed route caught', '>=1', `${fixtureUnprobed.length}`,
    fixtureUnprobed.length >= 1, fixtureUnprobed.join(', ') || 'control did not fire');

  let conf = '';
  try {
    conf = fs.readFileSync(NGINX_CONF, 'utf-8');
  } catch (e) {
    scorer.skip(PHASE, `cannot read ${NGINX_CONF} (${e.code || e.message}) — this box's file layout ` +
      'changed, or this tester no longer runs alongside apibase; adjust NGINX_CONF');
    return;
  }

  const liveRoutes = parseNginxLocations(conf);
  const unprobed = liveRoutes.filter((r) => !isProbed(r));

  // RED: this is the audit's named missing meta-class, made into a gate —
  // a new public surface with zero probe coverage is a real risk, not a
  // point deduction.
  scorer.redRec(PHASE, '26.1 every public nginx location has a probed prefix', '0 unprobed',
    `${unprobed.length} unprobed`, unprobed.length === 0,
    unprobed.length > 0 ? `add coverage for: ${unprobed.join(', ')}` : `${liveRoutes.length} locations, all covered`);

  // 26.2 — real probes for the 4 routes Fable's classification named as
  // carrying our own logic, money, or a machine-readable contract (a wrong
  // answer here is not cheap). These are what make the PROBED_PREFIXES
  // entries above honest rather than a bare allow-list.
  const realProbes = [
    { path: '/api', expectStatus: [402], expectJson: true },
    { path: '/api/v1', expectStatus: [402], expectJson: true },
    // T-0563: /onboard is an HTML page; its JSON twin needs Accept: application/json and is not documented anywhere, so not asserted.
    { path: '/onboard', expectStatus: [200], expectCt: 'text/html' },
    { path: '/openapi.json', expectStatus: [200], expectJson: true },
    // T-0222 (2026-09-28, TESTER-reds-0928.ruling-1 §1): machine-readable
    // contract docs — isitagentready's authMd check reads /auth.md with
    // Accept: text/markdown (T-0185c), so a wrong content-type breaks that
    // integration silently. /auth.md additionally must not LIE about auth:
    // its body has to name a bearer-style credential AND a payment rail, or
    // the document is actively misleading a machine reader.
    { path: '/why.md', expectStatus: [200], expectCt: 'text/markdown' },
    { path: '/auth.md', expectStatus: [200], expectCt: 'text/markdown',
      bodyGroups: [['Bearer', 'X-API-Key'], ['x402', 'Payment']] },
  ];
  for (const probe of realProbes) {
    try {
      const r = await sf(`${config.apiBaseUrl}${probe.path}`);
      const statusOk = probe.expectStatus.includes(r.status);
      const ct = r.headers?.get?.('content-type') || '';
      const ctOk = probe.expectCt ? ct.includes(probe.expectCt) : (!probe.expectJson || ct.includes('json'));
      const body = await (async () => { try { return await r.text(); } catch { return ''; } })();
      const bodyOk = !probe.bodyGroups || probe.bodyGroups.every((group) => group.some((s) => body.includes(s)));
      const ok = statusOk && ctOk && bodyOk;
      const expectLabel = probe.expectCt ? probe.expectCt : 'json';
      scorer.rec(PHASE, `26.2 ${probe.path}`, `${probe.expectStatus.join('|')} ${expectLabel}`,
        `${r.status} ${ct.split(';')[0]}${probe.bodyGroups ? (bodyOk ? ' body-ok' : ' body-missing-terms') : ''}`, ok,
        ok ? 'ok' : 'unexpected status, content-type, or body content for a real-logic/machine-contract route');
    } catch (e) {
      scorer.recCatch(PHASE, `26.2 ${probe.path}`, `${probe.expectStatus.join('|')} ${probe.expectCt || 'json'}`, e);
    }
  }

  // 26.3 — liveness only for public files a human reads, not our logic
  // (Fable's tier 2: cheap, free, still measured — not a blind exemption).
  // 200 + a real content-type + non-empty body; content truth-checking
  // (matching ai.txt/llms.txt claims against the live catalog) is
  // deliberately NOT here — if the operator wants that, it moves to P24.
  const livenessRoutes = [
    { path: '/robots.txt' }, { path: '/ai.txt' }, { path: '/llms.txt' }, { path: '/sitemap.xml' },
    { path: '/video/' }, { path: '/guides/' }, { path: '/autopilot/incident' },
    // T-0773: A-GD-02 dispute page and its script (no Markdown twin is served).
    { path: '/dispute/', ct: 'text/html' }, { path: '/dispute/dispute.js', ct: 'javascript' },
    // T-0670: the six T-0591 locations; page = text/html, twin = text/markdown.
    ...T0591_SLUGS.flatMap((s) => [{ path: s, ct: 'text/html' }, { path: `${s}.md`, ct: 'text/markdown' }]),
  ].map((e) => (typeof e === 'string' ? { path: e } : e));
  for (const { path, ct: wantCt } of livenessRoutes) {
    try {
      const r = await sf(`${config.apiBaseUrl}${path}`);
      const ct = r.headers?.get?.('content-type') || '';
      const body = await (async () => { try { return await r.text(); } catch { return ''; } })();
      const ok = r.status === 200 && ct.length > 0 && body.length > 0 && (!wantCt || ct.includes(wantCt));
      scorer.rec(PHASE, `26.3 ${path} liveness`, `200 + ${wantCt || 'content-type'} + non-empty`,
        `${r.status} ${ct.split(';')[0]} ${body.length}b`, ok);
    } catch (e) {
      scorer.recCatch(PHASE, `26.3 ${path} liveness`, '200 + non-empty', e);
    }
  }

  // 26.3b (T-0670) — shared $homepage_type map of T-0591: `GET /<slug>` with
  // Accept: text/markdown must be byte-identical to `GET /<slug>.md`.
  const sha = (t) => require('crypto').createHash('sha256').update(t).digest('hex');
  for (const slug of T0591_SLUGS) {
    try {
      const a = await sf(`${config.apiBaseUrl}${slug}`, { headers: { Accept: 'text/markdown' } });
      const ab = a.status === 200 ? await a.text() : (await drain(a), '');
      const b = await sf(`${config.apiBaseUrl}${slug}.md`);
      const bb = b.status === 200 ? await b.text() : (await drain(b), '');
      const act = a.headers?.get?.('content-type') || '';
      const ok = a.status === 200 && act.includes('text/markdown') && ab.length > 0 && sha(ab) === sha(bb);
      scorer.rec(PHASE, `26.3 ${slug} Accept markdown equals ${slug}.md`, '200 text/markdown, sha256 equal',
        `${a.status} ${act.split(';')[0]} ${sha(ab).slice(0, 12)} vs ${sha(bb).slice(0, 12)}`, ok);
    } catch (e) {
      scorer.recCatch(PHASE, `26.3 ${slug} Accept markdown equals ${slug}.md`, '200 text/markdown, sha256 equal', e);
    }
  }

  // 26.4 — slash-canonical redirects (T-0222, 2026-09-28,
  // TESTER-reds-0928.ruling-1 §1). `/video` and `/guides` are bare
  // `location = /x { return 301 .../x/; }` blocks (directory-backed roots,
  // canonical WITH the trailing slash) — distinct from the `/video/` and
  // `/guides/` prefix locations already covered by 26.3 liveness above, and
  // otherwise invisible to 26.1 since the parser only reads exact/prefix
  // `location` blocks, not the redirect target. `/pricing/` is one instance
  // of the OTHER direction (T-0217's `location ~ ^/(...)/$` regex whitelist,
  // itself skipped by parseNginxLocations() since it only matches non-regex
  // locations) — static pages are canonical WITHOUT the trailing slash.
  // Exact match required on both status and Location, not just "is a
  // redirect": a wrong target silently sends every client somewhere else.
  const redirectProbes = [
    { path: '/video', location: 'https://apibase.pro/video/' },
    { path: '/guides', location: 'https://apibase.pro/guides/' },
    { path: '/pricing/', location: 'https://apibase.pro/pricing' },
    // T-0670: T-0591 pages are canonical without the trailing slash.
    ...T0591_SLUGS.map((s) => ({ path: `${s}/`, location: `https://apibase.pro${s}` })),
  ];
  for (const probe of redirectProbes) {
    try {
      const r = await sf(`${config.apiBaseUrl}${probe.path}`, { redirect: 'manual' });
      const loc = r.headers?.get?.('location') || '';
      await drain(r);
      const ok = r.status === 301 && loc === probe.location;
      scorer.rec(PHASE, `26.4 ${probe.path} slash-canonical redirect`, `301 -> ${probe.location}`,
        `${r.status} -> ${loc || '(none)'}`, ok);
    } catch (e) {
      scorer.recCatch(PHASE, `26.4 ${probe.path} slash-canonical redirect`, `301 -> ${probe.location}`, e);
    }
  }

  // 26.5 — shared stylesheet (T-0512). Every static page links
  // /assets/site-m.css; a wrong status/content-type (nginx falling through to
  // the app, an HTML error page) silently unstyles the whole site, and the
  // immutable cache header is how the site serves it (cache-busted by name).
  try {
    const r = await sf(`${config.apiBaseUrl}/assets/site-m.css`);
    const ct = r.headers?.get?.('content-type') || '';
    const cc = r.headers?.get?.('cache-control') || '';
    const body = await (async () => { try { return await r.text(); } catch { return ''; } })();
    const ok = r.status === 200 && ct.includes('text/css') && /max-age=\d+/.test(cc) && body.length > 0;
    scorer.rec(PHASE, '26.5 /assets/site-m.css stylesheet', '200 text/css + max-age cache + non-empty',
      `${r.status} ${ct.split(';')[0]} ${cc || '(no cache-control)'} ${body.length}b`, ok);
  } catch (e) {
    scorer.recCatch(PHASE, '26.5 /assets/site-m.css stylesheet', '200 text/css + max-age cache', e);
  }

  // A-GA-02 attest page: canonical redirect, page, bundled script.
  const attestProbes = [
    { path: '/attest', status: 301, ct: null },
    { path: '/attest/', status: 200, ct: 'text/html' },
    { path: '/attest/attest.js', status: 200, ct: 'javascript' },
    // A-GA-01 receipts: an unknown receipt id must be a JSON 404, not an HTML page or a 5xx.
    { path: '/r/00000000-0000-0000-0000-000000000000.json', status: 404, ct: 'json' },
  ];
  for (const probe of attestProbes) {
    try {
      const r = await sf(`${config.apiBaseUrl}${probe.path}`, { redirect: 'manual' });
      const ct = r.headers?.get?.('content-type') || '';
      await drain(r);
      const ok = r.status === probe.status && (!probe.ct || ct.includes(probe.ct));
      scorer.rec(PHASE, `26.5 ${probe.path}`, `${probe.status} ${probe.ct || ''}`.trim(),
        `${r.status} ${ct.split(';')[0]}`, ok);
    } catch (e) {
      scorer.recCatch(PHASE, `26.5 ${probe.path}`, `${probe.status} ${probe.ct || ''}`.trim(), e);
    }
  }

  // T-0712: /policy/refunds.json — 200, application/json, body parses.
  // The policy wording is deliberately not asserted.
  try {
    const r = await sf(`${config.apiBaseUrl}/policy/refunds.json`);
    const ct = r.headers?.get?.('content-type') || '';
    const body = await (async () => { try { return await r.text(); } catch { return ''; } })();
    let parsed = false;
    try { JSON.parse(body); parsed = true; } catch { /* not JSON */ }
    const ok = r.status === 200 && ct.includes('application/json') && parsed;
    scorer.rec(PHASE, '26.5 /policy/refunds.json', '200 application/json + parses',
      `${r.status} ${ct.split(';')[0]} ${parsed ? 'json' : 'not-json'}`, ok);
  } catch (e) {
    scorer.recCatch(PHASE, '26.5 /policy/refunds.json', '200 application/json + parses', e);
  }

  // T-0898: /policy/test-wallets.json (T-0882). Asserts the contract shape only;
  // the wallet count, version, description text and addresses are deliberately
  // not asserted (the list grows by design).
  try {
    const r = await sf(`${config.apiBaseUrl}/policy/test-wallets.json`);
    const ct = r.headers?.get?.('content-type') || '';
    const body = await (async () => { try { return await r.text(); } catch { return ''; } })();
    let j = null;
    try { j = JSON.parse(body); } catch { /* not JSON */ }
    let got;
    if (r.status !== 200) got = `${r.status}`;
    else if (!ct.includes('application/json')) got = `200 ${ct.split(';')[0] || '(no content-type)'}`;
    else if (j === null || typeof j !== 'object') got = '200 application/json not-json';
    else if (j.schema !== 'apibase-test-wallets/1') got = '200 application/json bad-schema';
    else if (!Array.isArray(j.wallets) || j.wallets.length === 0) got = '200 application/json no-wallets';
    else if (!j.labels || typeof j.labels !== 'object' || Array.isArray(j.labels)) got = '200 application/json bad-labels';
    else if (!j.wallets.every((w) => w && typeof w.address === 'string' && /^0x[0-9a-f]{40}$/.test(w.address))) got = '200 application/json bad-address';
    else if (!j.wallets.every((w) => typeof w.label === 'string' && Object.prototype.hasOwnProperty.call(j.labels, w.label))) got = '200 application/json bad-label';
    else got = `200 application/json wallets=${j.wallets.length} ok`;
    scorer.rec(PHASE, '26.5 /policy/test-wallets.json', '200 application/json + schema apibase-test-wallets/1 + valid wallets',
      got, got.endsWith(' ok'));
  } catch (e) {
    scorer.recCatch(PHASE, '26.5 /policy/test-wallets.json', '200 application/json + schema apibase-test-wallets/1 + valid wallets', e);
  }

  // T-1354: /policy/paid-traffic.json (T-1234), judged by judgePaidTraffic.
  const paidName = '26.5 /policy/paid-traffic.json';
  const paidExp = '200 application/json + schema apibase-paid-traffic/1 + consistent windows';
  try {
    const r = await sf(`${config.apiBaseUrl}/policy/paid-traffic.json`);
    if (r._timeout) {
      // sf() does not throw on a dead server: record it as a thrown request,
      // so that no response is never scored as "no leak".
      scorer.rec(PHASE, paidName, paidExp, r.status, false);
    } else {
      const { leak, shape } = judgePaidTraffic({
        status: r.status,
        ct: r.headers.get('content-type') || '',
        cc: r.headers.get('cache-control') || '',
        retryAfter: r.headers.get('retry-after') || '',
        body: await r.text(),
      }, Date.now());
      scorer.redRec(PHASE, '26.5 /policy/paid-traffic.json no payer address, no figure without 200',
        'no 0x address; no figure key unless 200', leak.got, leak.ok);
      scorer.rec(PHASE, paidName, paidExp, shape.got, shape.ok);
    }
  } catch (e) {
    scorer.recCatch(PHASE, paidName, paidExp, e);
  }

  console.log(`  Coverage parity: ${liveRoutes.length} nginx locations, ${unprobed.length} unprobed`);
};
module.exports = Object.assign(phase26, module.exports);
