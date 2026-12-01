// T-0990: catalogView derivation, P0 loads the REST catalogue with view=full, and the two new P0 checks
// (catalog-full-view, catalog-default-compact). Local fixture server on 127.0.0.1 only.
const assert = require('assert');
const http = require('http');
const config = require('../src/lib/config');
const phase0 = require('../src/phases/00-discovery');
const { pickSafeProbeTool } = require('../src/utils/assert');

const d = config.deriveCatalogView;
assert.strictEqual(d('https://apibase.pro'), 'full');
assert.strictEqual(d('https://other.example'), 'none');
assert.strictEqual(d('https://apibase.pro.evil.example'), 'none');
assert.strictEqual(d('https://other.example', 'full'), 'full');
assert.strictEqual(d('https://apibase.pro', 'compact'), 'compact');
assert.strictEqual(d('https://apibase.pro', 'none'), 'none');
assert.strictEqual(d('https://apibase.pro', 'bogus'), 'full');
assert.strictEqual(d('not a url'), 'none');

const mkFull = (id, price, required) => ({
  id, name: id, description: `Returns data for ${id}.`, category: 'x', pricing: { price_usd: price },
  input_schema: { type: 'object', properties: { q: { type: 'string' } }, required },
});
const compactOf = (t) => ({ id: t.id, name: t.name, category: t.category, price_usd: t.pricing.price_usd, summary: t.description });
let FULL = [mkFull('paid.needs_param', 0.001, ['q']), mkFull('paid.no_param', 0.002, [])];
let mode = {};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const send = (o, st = 200) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/api/v1/tools/manifest') return send({ total: FULL.length });
  if (u.pathname === '/api/v1/tools') {
    const full = u.searchParams.get('view') === 'full' && !mode.fullIsCompact;
    let rows = full ? FULL : FULL.map(compactOf);
    if (!full && mode.extraKey) rows = rows.map((r) => ({ ...r, description: 'leak' }));
    if (!full && mode.priceDiff) rows = rows.map((r) => ({ ...r, price_usd: 9 }));
    return send({ data: rows, total: FULL.length, pagination: { has_more: false, limit: rows.length }, truncated: false });
  }
  return send({}, 404);
});

const run = async (cfg) => {
  const results = [];
  const scorer = {
    rec: (p, n, e, g, ok, det) => results.push({ n, ok, g, det }),
    redRec: (p, n, e, g, ok, det) => results.push({ n, ok, g, det }),
    recQ: () => {}, recCatch: () => {},
  };
  const context = {};
  await phase0(scorer, cfg, context);
  return { results, context };
};
const get = (r, n) => r.results.find((x) => x.n === n);

server.listen(0, '127.0.0.1', async () => {
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const cfg = { apiBaseUrl: base, apiUrl: `${base}/api/v1`, maxTools: 0, catalogView: 'full', apiKey: '' };

    let r = await run(cfg);
    assert.ok(r.context.catalog[0].input_schema, 'catalog rows must be full (view=full sent)');
    assert.strictEqual(pickSafeProbeTool(r.context.catalog).id, 'paid.no_param');
    assert.strictEqual(get(r, 'catalog-full-view').ok, true, JSON.stringify(get(r, 'catalog-full-view')));
    assert.strictEqual(get(r, 'catalog-default-compact').ok, true, JSON.stringify(get(r, 'catalog-default-compact')));
    assert.strictEqual(get(r, 'catalog-schema').g, '2/50');

    // catalogView none: no checks, compact rows (today's behaviour on other servers)
    r = await run({ ...cfg, catalogView: 'none' });
    assert.strictEqual(r.context.catalog[0].input_schema, undefined);
    assert.strictEqual(get(r, 'catalog-full-view'), undefined);

    mode = { extraKey: true };
    r = await run(cfg);
    assert.strictEqual(get(r, 'catalog-default-compact').ok, false);
    assert.ok(get(r, 'catalog-default-compact').det.includes('paid.needs_param'), get(r, 'catalog-default-compact').det);

    mode = { priceDiff: true };
    r = await run(cfg);
    assert.strictEqual(get(r, 'catalog-default-compact').ok, false);
    assert.ok(get(r, 'catalog-default-compact').det.includes('price_usd'));

    mode = { fullIsCompact: true };
    r = await run(cfg);
    assert.strictEqual(get(r, 'catalog-full-view').ok, false);

    console.log('PASS test-t0990');
    server.close();
  } catch (e) {
    console.error('FAIL test-t0990:', e.message);
    server.close();
    process.exit(1);
  }
});
