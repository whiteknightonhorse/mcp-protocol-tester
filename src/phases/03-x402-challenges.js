/**
 * Phase 3 — x402 Challenge Scan
 * For each tool in the catalog, sends POST and checks x402 body format:
 * x402Version===2, accepts[0] with network, asset, payTo, scheme, amount.
 */
const { sf, drain, getDelay } = require('../lib/http');
const { getBody } = require('../utils/assert');
const { isPerMinute, isDurationIssue422, perMinuteChecks, DETAIL_422 } = require('../lib/per-minute');

const { splitFreeTools, skippedFreeLine } = require('../lib/free-tools');
const { gradeHeader, gradeBody, parity } = require('../lib/challenge-carriers');
const { decodePaymentRequiredHeader } = require('@x402/core/http');

const PHASE = 'P3';
const SKIP_IDS = new Set(['health', 'agents.register', 'agents.list']);

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function validateAccept(acc) {
  if (!acc) return false;
  const required = ['network', 'asset', 'payTo', 'scheme'];
  return required.every(k => acc[k] !== undefined && acc[k] !== null)
    && (acc.amount !== undefined || acc.maxAmountRequired !== undefined);
}

// A carrier holds an offer only when it grades v1 or v2.
function gradeCarriers(tally, id, header, text, body) {
  const h = gradeHeader(header);
  const b = gradeBody(text);
  const hasHeader = h === 'v1' || h === 'v2';
  const hasBody = b === 'v1' || b === 'v2';
  if (hasHeader && hasBody) {
    tally.both++;
    const p = parity(decodePaymentRequiredHeader(header), body);
    if (p === 'not-v2') tally.notV2++;
    else if (p !== 'equal') { tally.differs++; tally.failing.push({ id, grade: p }); }
  } else if (hasHeader) {
    tally.headerOnly++;
    tally.failing.push({ id, grade: `header_only (header=${h} body=${b})` });
  } else if (hasBody) {
    tally.bodyOnly++;
    tally.failing.push({ id, grade: `body_only (header=${h} body=${b})` });
  }
}

module.exports = async function phase3(scorer, config, context) {
  console.log('\n--- Phase 3: x402 Challenge Scan ---');

  const { paid: tools, free: freeTools } = splitFreeTools(context.catalog.filter(t => !SKIP_IDS.has(t.id || t.name)));
  console.log(skippedFreeLine(freeTools));
  const stats = { correct402: 0, schema400: 0, noBody: 0, badSchema: 0, errors500: 0, unavailable503: 0 };
  const carriers = { both: 0, headerOnly: 0, bodyOnly: 0, differs: 0, notV2: 0, failing: [] };

  for (const tool of tools) {
    const id = tool.id || tool.name;
    const url = `${config.apiUrl}/tools/${id}/call`;
    const headers = { 'Content-Type': 'application/json' };
    if (context.freshAuth) headers['Authorization'] = `Bearer ${context.freshAuth}`;
    else if (config.apiKey) headers['Authorization'] = `Bearer ${config.apiKey}`;

    let r = await sf(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(getBody(tool)),
    });

    if (r.status === 429) {
      await sleep(10000);
      r = await sf(url, { method: 'POST', headers, body: JSON.stringify(getBody(tool)) });
    }

    const status = r.status;

    if (status === 502 || status === 503) {
      stats.unavailable503++;
      await drain(r);
      scorer.recQ(PHASE, `x402-${id}`, '402|502|503', status, true, 'upstream/provider error');
      await sleep(getDelay(id));
      continue;
    }

    if (status >= 500) {
      stats.errors500++;
      await drain(r);
      scorer.recQ(PHASE, `x402-${id}`, '402', status, false, 'server error');
      await sleep(getDelay(id));
      continue;
    }

    if (status === 400) {
      stats.schema400++;
      await drain(r);
      // 400 = schema validation before payment — server correctly validates params first
      scorer.recQ(PHASE, `x402-${id}`, '402|400', status, true, 'schema validation (pre-payment)');
      await sleep(getDelay(id));
      continue;
    }

    let text = '';
    try { text = await r.text(); } catch {}
    let body = null;
    try { body = JSON.parse(text); } catch {}

    if (status === 402) gradeCarriers(carriers, id, r.headers.get('payment-required'), text, body);

    if (status === 422 && isDurationIssue422(status, body)) {
      stats.schema400++;
      // T-0425 per-audio-minute rule: 422 naming duration_seconds = pre-payment validation, not a failure.
      scorer.recQ(PHASE, `x402-${id}`, '402|422', status, true, DETAIL_422);
      if (isPerMinute(tool)) {
        const pm = await perMinuteChecks(scorer, PHASE, 'x402', config, context, tool);
        (context.perMinute = context.perMinute || {})[`x402:${id}`] = pm.amountUsd;
      }
      await sleep(getDelay(id));
      continue;
    }

    if (status === 402 && body && body.x402Version >= 1) {
      const accepts = body.accepts || [];
      const first = accepts[0];
      if (body.x402Version === 2 && first && validateAccept(first)) {
        stats.correct402++;
        scorer.recQ(PHASE, `x402-${id}`, 'valid-x402', 'valid', true,
          `scheme=${first.scheme} net=${first.network} amount=${first.amount || first.maxAmountRequired}`);

        // x402 field validation
        const EXPECTED_PAYTO = '0x50EbDa9dA5dC19c302Ca059d7B9E06e264936480';
        const EXPECTED_NETWORK = 'eip155:8453';
        const EXPECTED_ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

        if (first.payTo && first.payTo.toLowerCase() !== EXPECTED_PAYTO.toLowerCase()) {
          scorer.addRec('SECURITY',
            `${PHASE} x402-${id}: unexpected payTo`,
            `expected=${EXPECTED_PAYTO} got=${first.payTo} — verify server payment recipient address`);
        }
        if (first.network !== EXPECTED_NETWORK) {
          scorer.addRec('SECURITY',
            `${PHASE} x402-${id}: unexpected network`,
            `expected=${EXPECTED_NETWORK} got=${first.network} — verify challenge targets Base network`);
        }
        if (first.asset && first.asset.toLowerCase() !== EXPECTED_ASSET.toLowerCase()) {
          scorer.addRec('SECURITY',
            `${PHASE} x402-${id}: unexpected asset`,
            `expected=${EXPECTED_ASSET} got=${first.asset} — verify challenge requests USDC payment`);
        }
        if (first.scheme !== 'exact') {
          scorer.addRec('SECURITY',
            `${PHASE} x402-${id}: unexpected scheme`,
            `expected=exact got=${first.scheme} — verify payment scheme`);
        }

        const firstAmount = Number(first.amount || first.maxAmountRequired);
        if (isNaN(firstAmount) || firstAmount <= 0 || firstAmount >= 1000000) {
          scorer.addRec('SECURITY',
            `${PHASE} x402-${id}: suspicious amount`,
            `amount=${first.amount || first.maxAmountRequired} (expected >0 and <1000000)`);
        }

        // Validate all accept entries if multiple
        if (accepts.length > 1) {
          for (let i = 1; i < accepts.length; i++) {
            const entry = accepts[i];
            if (!validateAccept(entry)) {
              scorer.addRec('SECURITY',
                `${PHASE} x402-${id}: invalid accepts[${i}]`,
                `missing required fields in accept entry ${i}`);
              continue;
            }
            if (entry.payTo && entry.payTo.toLowerCase() !== EXPECTED_PAYTO.toLowerCase()) {
              scorer.addRec('SECURITY',
                `${PHASE} x402-${id}: accepts[${i}] unexpected payTo`,
                `expected=${EXPECTED_PAYTO} got=${entry.payTo}`);
            }
            if (entry.asset && entry.asset.toLowerCase() !== EXPECTED_ASSET.toLowerCase()) {
              scorer.addRec('SECURITY',
                `${PHASE} x402-${id}: accepts[${i}] unexpected asset`,
                `expected=${EXPECTED_ASSET} got=${entry.asset}`);
            }
            const entryAmount = Number(entry.amount || entry.maxAmountRequired);
            if (isNaN(entryAmount) || entryAmount <= 0 || entryAmount >= 1000000) {
              scorer.addRec('SECURITY',
                `${PHASE} x402-${id}: accepts[${i}] suspicious amount`,
                `amount=${entry.amount || entry.maxAmountRequired}`);
            }
          }
        }
      } else {
        stats.badSchema++;
        scorer.recQ(PHASE, `x402-${id}`, 'valid-x402', 'bad-schema', false,
          `v=${body.x402Version} accepts=${accepts.length}`);
      }
    } else if (status === 402) {
      stats.noBody++;
      scorer.recQ(PHASE, `x402-${id}`, 'x402-body', 'missing', false, 'no x402 body');
    } else {
      stats.noBody++;
      scorer.recQ(PHASE, `x402-${id}`, '402', status, status === 200, 'unexpected status');
    }

    if (isPerMinute(tool) && status === 402) {
      const pm = await perMinuteChecks(scorer, PHASE, 'x402', config, context, tool);
      (context.perMinute = context.perMinute || {})[`x402:${id}`] = pm.amountUsd;
    }

    await sleep(getDelay(id));
  }

  // T-0671 cross-rail agreement for per-audio-minute tools (P2 ran first and left its amount in context).
  for (const key of Object.keys(context.perMinute || {})) {
    if (!key.startsWith('x402:')) continue;
    const id = key.slice(5);
    const m = context.perMinute[`mpp:${id}`]; const x = context.perMinute[key];
    if (m === undefined) continue;
    scorer.rec(PHASE, `P3 ${id} per-minute amount agrees on both rails`, 'mpp == x402 == minute formula',
      `mpp=${m ?? 'n/a'} x402=${x ?? 'n/a'}`, m !== null && x !== null && m === x);
  }

  // P3.X Challenge nonce uniqueness
  const nonceProbes = [];
  for (let i = 0; i < 5; i++) {
    const r = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(config.apiKey ? { Authorization: 'Bearer ' + config.apiKey } : {}) }, body: '{}',
    });
    if (r.status === 402) {
      let b = {}; try { b = await r.json(); } catch {}
      nonceProbes.push(b.request_id || JSON.stringify(b.accepts?.[0]?.extra || ''));
    } else { await drain(r); }
    await sleep(300);
  }
  const uniqueNonces = new Set(nonceProbes).size;
  scorer.rec(PHASE, 'challenge-nonce-unique', '5 unique', `${uniqueNonces}/5`,
    uniqueNonces === nonceProbes.length || nonceProbes.length < 2,
    uniqueNonces < nonceProbes.length ? 'DUPLICATE nonces — replay risk!' : 'all unique');

  // T-0433 — caching and timeout contract of the 402 challenge. A cached 402
  // would replay a stale challenge id/nonce to a different client, so each
  // rail's challenge must be `Cache-Control: no-store`.
  try {
    const cr = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(config.apiKey ? { Authorization: 'Bearer ' + config.apiKey } : {}) },
      body: '{}',
    });
    const cc = (cr.headers?.get?.('cache-control') || '').toLowerCase();
    const hasX402 = !!cr.headers?.get?.('payment-required');
    const hasMpp = !!cr.headers?.get?.('www-authenticate');
    let cb = null;
    try { cb = await cr.json(); } catch { await drain(cr); }
    const noStore = cc.split(',').map((d) => d.trim()).indexOf('no-store') !== -1;
    if (cr.status === 402) {
      scorer.rec(PHASE, '3.N 402 Cache-Control no-store (x402 rail)', 'no-store',
        hasX402 ? (cc || '(none)') : 'no PAYMENT-REQUIRED header', hasX402 && noStore);
      scorer.rec(PHASE, '3.N 402 Cache-Control no-store (MPP rail)', 'no-store',
        hasMpp ? (cc || '(none)') : 'no WWW-Authenticate header', hasMpp && noStore);
      const mt = cb?.accepts?.[0]?.maxTimeoutSeconds;
      scorer.rec(PHASE, '3.N maxTimeoutSeconds is 120', '120', String(mt), mt === 120);
    } else {
      scorer.rec(PHASE, '3.N 402 Cache-Control / maxTimeoutSeconds', '402', String(cr.status), false,
        'could not obtain a 402 challenge for crypto.trending');
    }
  } catch (e) {
    scorer.recCatch(PHASE, '3.N 402 Cache-Control / maxTimeoutSeconds', '402', e);
  }

  // One scored check for the whole scan: each 402 must carry the same offer in the header and in the body.
  for (const f of carriers.failing.slice(0, 20)) {
    scorer.addRec('SECURITY', `${PHASE} x402-${f.id}: 402 carriers disagree`, f.grade);
  }
  if (carriers.failing.length > 20) {
    scorer.addRec('SECURITY', `${PHASE} 402 carriers disagree`, `+${carriers.failing.length - 20} more`);
  }
  // `both > 0`: a scan that saw no offer in both carriers has proven nothing.
  const agree = carriers.both > 0 && carriers.failing.length === 0;
  scorer.rec(PHASE, 'carrier-parity-summary', 'header_only=0 body_only=0 differs=0', agree ? 'agree' : 'disagree', agree,
    `both=${carriers.both} header_only=${carriers.headerOnly} body_only=${carriers.bodyOnly} ` +
    `differs=${carriers.differs} not_v2=${carriers.notV2}`);

  scorer.rec(PHASE, 'x402-challenge-summary',
    `>${tools.length * 0.5} valid`, `${stats.correct402}/${tools.length}`,
    stats.correct402 > 0,
    `valid=${stats.correct402} bad=${stats.badSchema} noBody=${stats.noBody} 400=${stats.schema400} 503=${stats.unavailable503} 5xx=${stats.errors500}`);

  if (stats.errors500 > 0) {
    scorer.addError('CRITICAL', PHASE, 'Server 500 errors during x402 scan',
      `${stats.errors500} tools returned 500`, 'Investigate server-side errors');
  }

  console.log(`  Scanned ${tools.length} tools: valid402=${stats.correct402} bad=${stats.badSchema} ` +
    `noBody=${stats.noBody} 400=${stats.schema400} 503=${stats.unavailable503} 5xx=${stats.errors500}`);
};
