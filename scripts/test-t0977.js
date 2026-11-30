// T-0977: full-list URL derivation, 4.L1, the manifest floor, and the wiring that makes P4 read the
// FULL list (not the 1-tool default list). Local fixture server, no network beyond 127.0.0.1.
const assert = require('assert');
const http = require('http');
const crypto = require('node:crypto');
const config = require('../src/lib/config');
const { judgeDefaultList, floorJudge, DISCOVERY_SET } = require('../src/lib/full-list');

// --- mcpFullListUrl ---
const d = config.deriveFullListUrl;
assert.strictEqual(d('https://apibase.pro/mcp'), 'https://apibase.pro/mcp?tools=all');
assert.strictEqual(d('https://apibase.pro/mcp?tools=shop'), 'https://apibase.pro/mcp?tools=shop');
assert.strictEqual(d('https://apibase.pro/mcp?x=1'), 'https://apibase.pro/mcp?x=1&tools=all');
assert.strictEqual(d('https://other.example/mcp'), 'https://other.example/mcp');
assert.strictEqual(d('https://apibase.pro/mcp', 'https://x.example/mcp?tools=all'), 'https://x.example/mcp?tools=all');
assert.strictEqual(d('not a url'), 'not a url');

// --- 4.L1 ---
const full = [...DISCOVERY_SET, 'a.b', 'c.d'];
assert.strictEqual(judgeDefaultList([...DISCOVERY_SET], full, undefined).ok, true);
let j = judgeDefaultList(['apibase.discovery.search'], full, undefined);
assert.strictEqual(j.ok, false);
assert.ok(j.detail.includes('apibase.discovery.categories') && j.detail.includes('apibase.tools.call') && !j.detail.includes('apibase.call'), j.detail);
j = judgeDefaultList([...DISCOVERY_SET, 'a.b'], full, undefined);
assert.strictEqual(j.ok, false);
assert.ok(j.detail.includes('extra: a.b'), j.detail);
assert.strictEqual(judgeDefaultList([...DISCOVERY_SET], full, 'cur').ok, false);
assert.strictEqual(judgeDefaultList([...DISCOVERY_SET], [...DISCOVERY_SET], undefined).ok, false); // not a strict subset
assert.strictEqual(judgeDefaultList([...DISCOVERY_SET, 'zz'], full, undefined).ok, false); // not in full

// --- floor ---
assert.strictEqual(floorJudge(1, 1390, 'https://apibase.pro/mcp?tools=all').ok, false);
assert.ok(floorJudge(1, 1390, 'https://apibase.pro/mcp?tools=all').detail.includes('1390'));
assert.strictEqual(floorJudge(1250, 1390, 'https://apibase.pro/mcp?tools=all').ok, false);
assert.strictEqual(floorJudge(1260, 1390, 'https://apibase.pro/mcp?tools=all').ok, true);
assert.strictEqual(floorJudge(1, 1390, 'https://other.example/mcp').applies, false);
assert.strictEqual(floorJudge(1, null, 'https://apibase.pro/mcp').applies, false);

// --- wiring: P4 reads the full list ---
const stable = (v) => {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v);
};
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const mk = (id) => {
  const body = { id, description: 'desc ' + id, input_schema: { type: 'object', properties: {} } };
  return { ...body, name: id, definition_sha256: sha(stable(body)) };
};
const DEFS = Array.from({ length: 12 }, (_, i) => mk(`t.tool${i}`));
DEFS.push(mk('crypto.trending'));
const rows = DEFS.map((x) => ({ name: x.name, _meta: { 'apibase/definition_sha256': x.definition_sha256 } }));

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const send = (o, h = {}) => { res.writeHead(200, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/api/v1/tools/manifest') {
    const pairs = DEFS.map((x) => [x.id, x.definition_sha256]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    return send({ total: DEFS.length, manifest_sha256: sha(stable(pairs)), tools: DEFS.map((x) => ({ id: x.id, name: x.name, definition_sha256: x.definition_sha256 })) }, { etag: '"x"' });
  }
  const m = u.pathname.match(/^\/api\/v1\/tools\/(.+)$/);
  if (m) { const x = DEFS.find((y) => y.id === decodeURIComponent(m[1])); return send(x || {}); }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const rpc = JSON.parse(body || '{}');
    const all = u.searchParams.get('tools') === 'all';
    const hdr = { 'mcp-session-id': 'sid-' + (all ? 'all' : 'default') };
    if (rpc.method === 'tools/list') return send({ jsonrpc: '2.0', id: rpc.id, result: { tools: all ? rows : rows.slice(0, 1) } }, hdr);
    return send({ jsonrpc: '2.0', id: rpc.id, result: {} }, hdr);
  });
});

server.listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  const cfg = { apiUrl: `${base}/api/v1`, mcpServerUrl: `${base}/mcp`, mcpFullListUrl: `${base}/mcp?tools=all` };
  const { loadFullList, fingerprintChecks } = require('../src/phases/04-mcp-protocol');
  const results = [];
  const scorer = {
    rec: (p, n, e, g, ok, det) => results.push({ n, ok, g, det }),
    recQ: () => {}, recCatch: (p, n, e, err) => results.push({ n, ok: false, g: 'error', det: String(err) }),
    redRec: (p, n, e, g, ok, det) => results.push({ n, ok, g, det }),
  };
  try {
    const defaultTools = rows.slice(0, 1);
    const fl = await loadFullList(cfg, cfg.mcpServerUrl, 'sid-default', null, defaultTools);
    assert.strictEqual(fl.tools.length, rows.length, 'loadFullList must return the full list, not the 1-tool default');
    await fingerprintChecks(scorer, cfg, fl, { catalog: [] });
    const f4 = results.filter((r) => r.n.startsWith('4.F4'));
    assert.ok(f4.length > 0 && f4.every((r) => r.ok), '4.F4 all match on the full list: ' + JSON.stringify(f4));
    // the old behaviour (default list as input) must be red - the mutation this test guards
    results.length = 0;
    await fingerprintChecks(scorer, cfg, { tools: defaultTools, url: cfg.mcpServerUrl, reread: async () => defaultTools }, { catalog: [] });
    assert.ok(results.filter((r) => r.n.startsWith('4.F4')).some((r) => !r.ok), '4.F4 must go red on a 1-tool default list');
    console.log('test-t0977 OK');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
