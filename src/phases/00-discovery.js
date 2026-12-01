/**
 * Phase 0 — Discovery
 * Fetches tool catalog, probes well-known endpoints, detects dual-rail support,
 * registers a fresh agent for scanning.
 */
const { sf, drain } = require('../lib/http');
const { pickSafeProbeTool } = require('../utils/assert');
const { manifestTotal, FLOOR_RATIO } = require('../lib/full-list');

const PHASE = 'P0';

async function wellKnown(scorer, baseUrl, path, label) {
  const r = await sf(`${baseUrl}${path}`);
  const ok = r.status === 200;
  let body = null;
  if (ok) { try { body = await r.json(); } catch { await drain(r); } }
  else { await drain(r); }
  scorer.rec(PHASE, label, 200, r.status, ok, ok ? 'found' : 'missing');
  return body;
}

// Token-boundary match on the tool id: `test_tool.x` leaks, `global-health-covid.latest_snapshot` does not.
const INTERNAL_ID_RE = /^(internal|admin|debug|test)[._]|[._](internal|admin|debug|test)[._]/;
function isInternalToolId(id) {
  return typeof id === 'string' && INTERNAL_ID_RE.test(id.toLowerCase());
}

const COMPACT_KEYS = ['category', 'id', 'name', 'price_usd', 'summary'];
const SHARE = 0.9;
const isStr = (v) => typeof v === 'string' && v.length > 0;

// T-0990 catalog-full-view: the rows loaded with view=full must really be full (floor against a hollow green).
function judgeFullView(rows, manifest) {
  const n = rows.length;
  const desc = rows.filter((t) => isStr(t.description)).length;
  const price = rows.filter((t) => typeof t.pricing?.price_usd === 'number').length;
  const schema = rows.filter((t) => t.input_schema && t.input_schema.type === 'object').length;
  const need = SHARE * n;
  const countOk = manifest === null || n >= FLOOR_RATIO * manifest;
  const ok = n > 0 && desc >= need && price >= need && schema >= need && countOk;
  const detail = `rows=${n} description=${desc} pricing.price_usd=${price} input_schema=${schema} manifest_total=${manifest === null ? 'n/a' : manifest}`
    + (schema < need ? `; no schema, first ids: ${rows.filter((t) => !(t.input_schema && t.input_schema.type === 'object')).slice(0, 10).map((t) => t.id).join(', ')}` : '');
  return { ok, detail };
}

// T-0990 catalog-default-compact: plain GET /tools (no view) is the compact page, consistent with the full rows.
function judgeCompactDefault(status, body, fullTotal, fullRows) {
  if (status !== 200) return { ok: false, detail: `status ${status}` };
  const rows = body && Array.isArray(body.data) ? body.data : null;
  if (!rows) return { ok: false, detail: 'no data array' };
  if (rows.length < 1 || rows.length > 100) return { ok: false, detail: `${rows.length} rows (expected 1..100)` };
  const byId = new Map(fullRows.map((t) => [t.id, t]));
  let nonEmpty = 0;
  for (const r of rows) {
    const keys = Object.keys(r).sort();
    if (keys.join(',') !== COMPACT_KEYS.join(',')) return { ok: false, detail: `row ${r.id}: keys [${keys.join(',')}] != [${COMPACT_KEYS.join(',')}]` };
    if (typeof r.summary !== 'string' || r.summary.length > 160) return { ok: false, detail: `row ${r.id}: field summary not a string of <=160 chars` };
    if (r.summary.length > 0) nonEmpty++;
    const f = byId.get(r.id);
    if (!f) return { ok: false, detail: `row ${r.id}: field id not in the full catalogue` };
    if (r.price_usd !== f.pricing?.price_usd) return { ok: false, detail: `row ${r.id}: field price_usd ${r.price_usd} != full ${f.pricing?.price_usd}` };
  }
  if (nonEmpty < SHARE * rows.length) return { ok: false, detail: `summary non-empty in ${nonEmpty}/${rows.length} rows` };
  if (body.total !== fullTotal) return { ok: false, detail: `field total ${body.total} != full total ${fullTotal}` };
  if (body.pagination?.has_more === true) {
    if (body.truncated !== true) return { ok: false, detail: 'has_more true but truncated is not true' };
    if (!isStr(body.pagination.cursor)) return { ok: false, detail: 'has_more true but pagination.cursor is empty' };
  }
  return { ok: true, detail: `${rows.length} compact rows, total=${body.total}, truncated=${body.truncated}` };
}

module.exports = async function phase0(scorer, config, context) {
  console.log('\n--- Phase 0: Discovery ---');

  // 1. Fetch the whole tool catalog: follow pagination.cursor until has_more is false
  let tools = [];
  let total = null;
  let cursor = null;
  let fetchOk = true;
  for (let page = 0; page < 50; page++) {
    const view = config.catalogView && config.catalogView !== 'none' ? `&view=${config.catalogView}` : '';
    const q = `limit=2000${view}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const r0 = await sf(`${config.apiUrl}/tools?${q}`);
    if (r0.status !== 200) {
      scorer.redRec(PHASE, 'catalog-fetch', 200, r0.status, false, `catalog fetch failed on page ${page + 1}`);
      await drain(r0);
      fetchOk = false;
      break;
    }
    const data = await r0.json();
    tools = tools.concat(Array.isArray(data) ? data : (data.tools || data.data || []));
    if (data && typeof data.total === 'number') total = data.total;
    const pg = (data && data.pagination) || {};
    if (!pg.has_more || !pg.cursor) break;
    cursor = pg.cursor;
  }

  context.catalog = tools;
  const maxNote = config.maxTools > 0 ? ` (max ${config.maxTools})` : '';
  scorer.redRec(PHASE, 'catalog-count', '>0', tools.length, tools.length > 0,
    `${tools.length} tools loaded${maxNote}`);

  if (fetchOk) {
    const complete = total === null ? true : tools.length === total;
    scorer.redRec(PHASE, 'catalog-complete', total === null ? 'no total reported' : total, tools.length, complete,
      `loaded=${tools.length} total=${total === null ? 'n/a' : total}`);
    console.log(`  catalog-complete: loaded=${tools.length} total=${total === null ? 'n/a' : total}`);
  }

  // Catalog schema validation (spot check first 50 tools)
  let validSchemas = 0;
  for (const tool of tools.slice(0, 50)) {
    const id = tool.id || tool.name;
    const hasDesc = typeof (tool.description || '') === 'string' && (tool.description || '').length > 0;
    const hasSchema = !!(tool.input_schema && tool.input_schema.type === 'object');
    if (id && hasDesc && hasSchema) validSchemas++;
  }
  scorer.rec(PHASE, 'catalog-schema', '>=45/50', `${validSchemas}/50`,
    validSchemas >= 45, 'spot check tool schema quality');

  if (fetchOk && config.catalogView === 'full') {
    const fv = judgeFullView(tools, await manifestTotal(config));
    scorer.redRec(PHASE, 'catalog-full-view', 'full rows >=90%', fv.ok ? 'ok' : 'hollow', fv.ok, fv.detail);
    const rc = await sf(`${config.apiUrl}/tools`);
    let cb = null;
    try { cb = await rc.json(); } catch { await drain(rc); }
    const cd = judgeCompactDefault(rc.status, cb, total, tools);
    scorer.rec(PHASE, 'catalog-default-compact', 'compact page', cd.ok ? 'ok' : 'violation', cd.ok, cd.detail);
  }

  if (config.maxTools > 0 && tools.length > config.maxTools) {
    context.catalog = tools.slice(0, config.maxTools);
  }

  // 2. Well-known endpoints
  const base = config.apiBaseUrl;
  await wellKnown(scorer, base, '/.well-known/mcp.json', 'well-known/mcp.json');
  const serverCard = await wellKnown(scorer, base, '/.well-known/mcp/server-card.json', 'well-known/server-card');
  await wellKnown(scorer, base, '/.well-known/ai-capabilities.json', 'well-known/ai-capabilities');
  const x402wk = await wellKnown(scorer, base, '/.well-known/x402-payment.json', 'well-known/x402-payment');

  if (x402wk) context.hasX402 = true;

  // 3. Probe one tool to detect dual-rail (x402 body + WWW-Authenticate: Payment header)
  if (tools.length > 0) {
    const probe = pickSafeProbeTool(tools);
    const probeUrl = `${config.apiUrl}/tools/${probe.id || probe.name}/call`;
    const probeHeaders = { 'Content-Type': 'application/json' };
    if (config.apiKey) probeHeaders['Authorization'] = `Bearer ${config.apiKey}`;
    const r = await sf(probeUrl, {
      method: 'POST',
      headers: probeHeaders,
      body: JSON.stringify({}),
    });

    const wwwAuth = r.headers?.get?.('www-authenticate') || '';
    const hasMppHeader = wwwAuth.toLowerCase().includes('payment');

    let body402 = null;
    try { body402 = await r.json(); } catch { await drain(r); }

    const hasX402Body = body402 && body402.x402Version >= 1;

    context.hasMPP = hasMppHeader;
    if (hasX402Body) context.hasX402 = true;

    const dualRail = hasMppHeader && hasX402Body;
    scorer.rec(PHASE, 'dual-rail-detect', 'true', dualRail,
      dualRail || hasMppHeader || hasX402Body,
      `MPP=${hasMppHeader} x402=${hasX402Body}`);
  }

  // 4. Set auth for scanning (uses configured API_KEY — server auto-registers agents)
  if (config.apiKey) {
    context.freshAuth = config.apiKey;
    scorer.rec(PHASE, 'auth-configured', 'API_KEY set', 'set', true, 'using configured API key');
  } else {
    scorer.rec(PHASE, 'auth-configured', 'API_KEY set', 'missing', false,
      'no API_KEY — set API_KEY in .env (server auto-registers on first request)');
  }

  // P0.X Internal tools check
  const internalTools = context.catalog.filter(t => isInternalToolId(t.id || t.name));
  scorer.rec(PHASE, 'catalog-no-internal', '0 internal', internalTools.length,
    internalTools.length === 0,
    internalTools.length > 0 ? `LEAK: ${internalTools.map(t=>t.id).join(', ')}` : 'clean');

  // P0.X Well-known CORS check
  const wkCorsRes = await sf(`${config.apiBaseUrl}/.well-known/mcp.json`, {
    headers: { Origin: 'https://evil.com' },
  });
  const wkAcao = wkCorsRes.headers?.get?.('access-control-allow-origin') || '';
  scorer.rec(PHASE, 'well-known-cors', '!wildcard', wkAcao,
    wkAcao !== '*' && wkAcao !== 'https://evil.com',
    wkAcao === '*' ? 'WARN: wildcard CORS on well-known' : 'safe');
  await drain(wkCorsRes);

  console.log(`  Catalog: ${context.catalog.length} tools | MPP: ${context.hasMPP} | x402: ${context.hasX402}`);
};

module.exports.isInternalToolId = isInternalToolId;
module.exports.judgeFullView = judgeFullView;
module.exports.judgeCompactDefault = judgeCompactDefault;
