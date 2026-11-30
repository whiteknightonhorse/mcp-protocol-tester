// T-0977: reading the FULL MCP tool list (config.mcpFullListUrl) in its own session, and the
// pure judgements built on it. tools/call is never sent on a session opened here.
const { mcpRequest } = require('./mcp-client');
const { sf, drain } = require('./http');

const MAX_PAGES = 200;
// 4.L1: the default list of apibase.pro is exactly these (MCP names).
const DISCOVERY_SET = ['apibase.discovery.search', 'apibase.discovery.categories', 'apibase.discovery.describe', 'apibase.tools.call'];
const FLOOR_RATIO = 0.9;

function isApibase(url) {
  try { return new URL(url).hostname === 'apibase.pro'; } catch { return false; }
}

// initialize + notifications/initialized + tools/list (nextCursor followed). Own session.
async function readFullList(url, apiKey, clientName = 'mcp-protocol-tester') {
  const init = await mcpRequest(url, 'initialize', {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: clientName, version: '1.0.0' },
  }, null, apiKey);
  if (init.status !== 200) throw new Error(`initialize status ${init.status}`);
  const sid = init.sessionId;
  if (sid) { try { await mcpRequest(url, 'notifications/initialized', {}, sid, apiKey); } catch { /* optional */ } }
  const tools = [];
  let cursor;
  for (let i = 0; i < MAX_PAGES; i++) {
    const r = await mcpRequest(url, 'tools/list', cursor ? { cursor } : {}, sid, apiKey);
    const res = r.body && r.body.result;
    if (r.status !== 200 || !res || !Array.isArray(res.tools)) throw new Error(`tools/list status ${r.status}`);
    tools.push(...res.tools);
    if (typeof res.nextCursor === 'string' && res.nextCursor) cursor = res.nextCursor;
    else return { tools, sid };
  }
  throw new Error('tools/list did not end (page limit)');
}

// REST manifest `total`, or null when unreadable.
async function manifestTotal(config) {
  try {
    const r = await sf(`${config.apiUrl}/tools/manifest`);
    let body = null;
    try { body = await r.json(); } catch { await drain(r); }
    return r.status === 200 && body && Number.isInteger(body.total) ? body.total : null;
  } catch { return null; }
}

// Floor against a hollow green: on apibase.pro the full list must hold >= 90% of the manifest total.
function floorJudge(count, total, url) {
  if (!isApibase(url) || total === null) return { applies: false, ok: true, detail: '' };
  const ok = count >= FLOOR_RATIO * total;
  return { applies: true, ok, detail: `full list ${count} tools, manifest total ${total} (floor ${Math.ceil(FLOOR_RATIO * total)})` };
}

// 4.L1: the default list is a strict subset of the full list, has no nextCursor, holds exactly DISCOVERY_SET.
function judgeDefaultList(defaultNames, fullNames, nextCursor) {
  const full = new Set(fullNames);
  const def = new Set(defaultNames);
  const missing = DISCOVERY_SET.filter((n) => !def.has(n));
  const extra = defaultNames.filter((n) => !DISCOVERY_SET.includes(n));
  const notInFull = defaultNames.filter((n) => !full.has(n));
  const strict = def.size < full.size;
  const cursor = typeof nextCursor === 'string' && nextCursor !== '';
  const ok = missing.length === 0 && extra.length === 0 && notInFull.length === 0 && strict && !cursor;
  const detail = `default ${defaultNames.length} of full ${fullNames.length}; missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'}`
    + `${notInFull.length ? '; not in full list: ' + notInFull.join(', ') : ''}${strict ? '' : '; not a strict subset'}${cursor ? '; nextCursor present' : ''}`;
  return { ok, detail };
}

module.exports = { readFullList, manifestTotal, floorJudge, judgeDefaultList, DISCOVERY_SET, FLOOR_RATIO, isApibase };
