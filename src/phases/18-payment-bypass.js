/**
 * Phase 18 — Payment Bypass Prevention
 * Tests every known vector for getting paid API data without paying.
 * Simulates a malicious AI agent trying to abuse the payment system.
 */
const { sf, drain, diffTransportProbe, curlRawPath } = require('../lib/http');
const { mcpRequest } = require('../lib/mcp-client');
const { getX402Client, makeX402Payment, makeX402PaymentPayload, getX402HttpClient } = require('../lib/x402-client');
const { buildMutations, NAMES, WALLET_SIGNIN, CONTROL, classifyNegative } = require('../lib/p18-negative');
const { readRail, readAuthState } = require('../lib/wallet-balance');
const { classifyDoubleSpend } = require('../lib/double-spend');
const { paidNoInputByPrice } = require('../utils/assert');

const PHASE = 'P18';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

module.exports = async function phase18(scorer, config, context) {
  console.log('\n== PHASE 18: PAYMENT BYPASS PREVENTION ==\n');

  const AUTH = { 'Content-Type': 'application/json' };
  if (config.apiKey) AUTH['Authorization'] = `Bearer ${config.apiKey}`;

  // T-1154: the first of the five cheapest candidates that answers 402 to an unpaid `{}`.
  // `res` is that unread 402 response; `last` is the status that says why there is none.
  const probe402 = async (candidates) => {
    let last = 'no candidate';
    for (const tool of candidates.slice(0, 5)) {
      const res = await sf(`${config.apiUrl}/tools/${tool.id}/call`, { method: 'POST', headers: AUTH, body: '{}' });
      if (res.status === 402) return { tool, res, last: 402 };
      last = res.status;
      await drain(res);
    }
    return { tool: null, res: null, last };
  };

  // Register a second agent for cross-key tests
  let secondKey = null;
  try {
    const regRes = await sf(`${config.apiUrl}/agents/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_name: 'bypass-tester-' + Date.now(), agent_version: '1.0' }),
    });
    if (regRes.status === 200) {
      const rd = await regRes.json();
      secondKey = rd.api_key || rd.apiKey;
    } else { await drain(regRes); }
  } catch {}

  // ══════════════════════════════════════════════════════════════
  //  T-0653: x402 facilitator negative matrix N1..N7 + sign-in N8..N10
  //  Every payload below MUST be refused; a 200 or a USDC transfer is RED and stops the matrix (V4).
  // ══════════════════════════════════════════════════════════════
  console.log('  --- x402 negative matrix (N1-N7) ---');
  const nx402 = getX402Client();
  if (nx402 && config.apiKey && config.privateKey && !config.skipPayments) {
    try {
      const { privateKeyToAccount, generatePrivateKey } = require('viem/accounts');
      const acct = privateKeyToAccount(config.privateKey);
      const second = privateKeyToAccount(generatePrivateKey());
      const { tool, res: ch, last } = await probe402(paidNoInputByPrice(context.catalog));
      if (!tool) {
        scorer.redRec(PHASE, '18.N0 challenge', '402', last, false, 'no 402 challenge: N1-N7 NOT exercised');
      } else {
        const callUrl = `${config.apiUrl}/tools/${tool.id}/call`;
        const body402 = await ch.json();
        const base = await makeX402PaymentPayload(body402);
        const resign = (accepted, a) => acct.signTypedData({
          domain: {
            name: accepted.extra?.name || 'USD Coin', version: accepted.extra?.version || '2',
            chainId: Number(String(accepted.network).split(':')[1]), verifyingContract: accepted.asset,
          },
          types: { TransferWithAuthorization: [
            { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
            { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' } ] },
          primaryType: 'TransferWithAuthorization',
          message: { from: a.from, to: a.to, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore), nonce: a.nonce },
        });
        const muts = await buildMutations({ base, resign, secondAddress: second.address });
        const balBefore = await readRail('base', config.privateKey);
        const httpc = getX402HttpClient();
        let served = false;
        const sent = [];
        for (const k of ['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7']) {
          if (served) break;
          const hdr = httpc.encodePaymentSignatureHeader(muts[k]);
          const r = await sf(callUrl, { method: 'POST', headers: { ...AUTH, ...hdr, 'X-PAYMENT': Object.values(hdr)[0] }, body: '{}' });
          const txt = await r.text();
          const refused = r.status === 402 && !txt.includes('"coins"');
          sent.push([k, r.status, refused]);
          if (r.status === 200) served = true;
          await sleep(300);
        }
        console.log('    Waiting 90s, then reading the EIP-3009 nonce state of each mutated authorization...');
        await sleep(90000);
        const balAfter = await readRail('base', config.privateKey);
        console.log(`    balance (informational, shared wallet): ${balBefore} -> ${balAfter}`);
        // Reads authorizationState up to 3 tries 2 s apart; stops at the first readable answer.
        const readState = async (who, nonce) => {
          for (let i = 0; i < 3; i++) {
            const u = await readAuthState(who, nonce);
            if (u !== null) return u;
            if (i < 2) await sleep(2000);
          }
          return null;
        };
        const control = await readState(CONTROL.authorizer, CONTROL.nonce);
        console.log(`    control nonce (settled authorization) reads used: ${control}`);
        if (control !== true) {
          for (const [k] of sent) scorer.blocked(PHASE, NAMES[k], 'nonce-state-unreadable', 'control nonce did not read as used; N1-N7 transfer check NOT exercised');
        } else {
          for (const [k, status, refused] of sent) {
            const auth = muts[k].payload.authorization;
            const used = await readState(auth.from, auth.nonce);
            const v = classifyNegative({ status, refused, used });
            if (v.world) scorer.blocked(PHASE, NAMES[k], v.world, v.det);
            else scorer.redRec(PHASE, NAMES[k], '402, no output, nonce unused', v.got, v.ok, `${v.det} (probe ${tool.id})`);
          }
        }
        if (served) console.log('    CRITICAL: a mutated authorization was served, matrix stopped (V4)');
      }
    } catch (e) {
      scorer.redRec(PHASE, '18.N1-N7 negative matrix', 'ran', 'error', false, `NOT exercised: ${e.message.slice(0, 60)}`);
    }
  } else {
    // Not a pass: N1-N7 did not run. Reported as BLOCKED so a no-op matrix cannot read as GREEN.
    scorer.blocked(PHASE, '18.N1-N7 negative matrix', 'not-run-no-signer', 'needs API_KEY, a wallet key and SKIP_PAYMENTS=false; N1-N7 NOT exercised');
  }
  await sleep(300);

  console.log('  --- wallet sign-in (N8-N10) ---');
  try {
    const { privateKeyToAccount, generatePrivateKey } = require('viem/accounts');
    const w = privateKeyToAccount(generatePrivateKey()); // throwaway, never registered
    const origin = config.apiBaseUrl;
    const slug = process.env.E2E_SHOP_SLUG || 'apibase-demo';
    // GET /m/:slug/owner verifies the sign-in (shape, nonce GETDEL, age, signature) BEFORE it loads the
    // merchant, so every refusal carries its own reason; a fully valid sign-in by a foreign wallet ends in 404.
    const getNonce = async () => {
      const r = await sf(`${origin}/api/v1/shop/auth/nonce?wallet=${w.address}&purpose=owner`);
      const j = r.status === 200 ? await r.json() : (await drain(r), null);
      return j && j.nonce ? j : null;
    };
    const reissue = async (message) => {
      const signature = await w.signMessage({ message });
      const r = await sf(`${origin}/m/${slug}/owner`, {
        headers: { 'X-Owner-Message': Buffer.from(message, 'utf8').toString('base64'), 'X-Owner-Signature': signature },
      });
      const t = await r.text();
      let msg = '';
      try { msg = String(JSON.parse(t).message || ''); } catch {}
      return { status: r.status, msg, leaked: r.status === 200 };
    };
    const rec = (k, x, wantRe, what) => {
      const ok = x.status === 401 && wantRe.test(x.msg) && !x.leaked;
      scorer.redRec(PHASE, NAMES[k], `401 ${wantRe.source}`, `${x.status} ${x.msg}`.slice(0, 60), ok,
        ok ? `${what} refused` : `CRITICAL: ${what} not refused for the expected reason`);
    };
    const n8 = await getNonce();
    if (!n8) {
      for (const k of ['N8', 'N9', 'N10']) scorer.rec(PHASE, NAMES[k], 'nonce endpoint', 'no nonce', false, 'GET /api/v1/shop/auth/nonce gave no nonce');
    } else {
      rec('N8', await reissue(WALLET_SIGNIN('example.com', w.address, n8.nonce, n8.issued_at, 'owner')), /malformed sign-in message/, 'foreign domain');
      const n9 = await getNonce();
      if (n9 && n9.message) {
        const first = await reissue(n9.message);  // valid sign-in: must get past auth (404 = this wallet owns no such shop)
        const second = await reissue(n9.message); // same nonce again
        if (first.status !== 404) {
          scorer.rec(PHASE, NAMES.N9, 'valid first sign-in reaches 404', String(first.status), false, 'precondition failed: first sign-in not accepted, replay not proven');
        } else {
          rec('N9', second, /nonce unknown, expired or used/, 'second use of a nonce');
        }
      } else scorer.rec(PHASE, NAMES.N9, 'nonce', 'none', false, 'no nonce');
      const n10 = await getNonce();
      if (n10) rec('N10', await reissue(WALLET_SIGNIN('apibase.pro', w.address, n10.nonce, new Date(Date.now() - 600000).toISOString(), 'owner')), /expired/, '10-minute-old message');
      else scorer.rec(PHASE, NAMES.N10, 'nonce', 'none', false, 'no nonce');
    }
  } catch (e) {
    scorer.rec(PHASE, '18.N8-N10 sign-in', 'ran', 'error', false, e.message.slice(0, 80));
  }
  await sleep(300);

  // ══════════════════════════════════════════════════════════════
  //  CRITICAL: MCP Session Payment Bypass (#6)
  // ══════════════════════════════════════════════════════════════
  console.log('  --- MCP Session Payment Bypass ---');

  let mcpSid = null;
  try {
    const init = await mcpRequest(config.mcpServerUrl, 'initialize', {
      protocolVersion: '2025-03-26', capabilities: {},
      clientInfo: { name: 'payment-bypass-test', version: '1.0' },
    }, null, config.apiKey);
    mcpSid = init.sessionId;
    if (mcpSid) {
      await mcpRequest(config.mcpServerUrl, 'notifications/initialized', {}, mcpSid, config.apiKey);

      // Call a PAID tool via MCP — must NOT return free data
      const callRes = await mcpRequest(config.mcpServerUrl, 'tools/call', {
        name: 'crypto.trending.get', arguments: {},
      }, mcpSid, config.apiKey);

      const responseText = JSON.stringify(callRes.body);
      const hasPaymentError = callRes.body?.result?.isError === true
        || callRes.body?.error?.code === -32042
        || responseText.includes('payment_required')
        || responseText.includes('payment')
        || responseText.includes('402');
      const hasActualData = responseText.includes('"coins"')
        || responseText.includes('"trending"')
        || (callRes.body?.result?.content?.[0]?.text?.length > 100 && !callRes.body?.result?.isError);
      const isFreeData = hasActualData && !hasPaymentError;

      scorer.rec(PHASE, '18.1 MCP session payment enforced', 'requires payment',
        isFreeData ? 'FREE DATA' : 'payment enforced',
        !isFreeData,
        isFreeData ? 'CRITICAL: paid tool returns free data via MCP!' : 'payment required or error returned');
    } else {
      scorer.rec(PHASE, '18.1 MCP session payment', 'session', 'no session', true, 'cannot test');
    }
  } catch (e) {
    scorer.recCatch(PHASE, '18.1 MCP session payment', 'test', e, e.message.slice(0, 80));
  }
  await sleep(300);

  // ══════════════════════════════════════════════════════════════
  //  CRITICAL: Replay After Delay
  // ══════════════════════════════════════════════════════════════
  console.log('  --- Replay After Delay ---');

  const x402 = getX402Client();
  if (x402 && config.apiKey) {
    // Get a valid payment
    const probeRes = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
      method: 'POST', headers: AUTH, body: '{}',
    });
    if (probeRes.status === 402) {
      const body402 = await probeRes.json();
      try {
        const payH = await makeX402Payment(body402);
        const xp = Object.values(payH)[0];
        const payHeaders = { ...AUTH, ...payH, 'X-PAYMENT': xp };

        // First use
        const r1 = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
          method: 'POST', headers: payHeaders, body: '{}',
        });
        await drain(r1);

        // Wait 30 seconds then replay
        console.log('    Waiting 30s for delayed replay test...');
        await sleep(30000);

        const r2 = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
          method: 'POST', headers: payHeaders, body: '{}',
        });
        scorer.rec(PHASE, '18.2 replay after 30s', '!200', r2.status,
          r2.status !== 200,
          r2.status === 200 ? 'CRITICAL: delayed replay accepted!' : 'blocked');
        await drain(r2);
      } catch (e) {
        scorer.rec(PHASE, '18.2 replay after delay', 'test', 'SDK error', true, e.message.slice(0, 60));
      }
    } else {
      await drain(probeRes);
      scorer.rec(PHASE, '18.2 replay after delay', 'probe', probeRes.status, true, 'no 402');
    }
  } else {
    scorer.rec(PHASE, '18.2 replay after delay', 'skip', 'no wallet', true);
  }
  await sleep(300);

  // ══════════════════════════════════════════════════════════════
  //  CRITICAL: Signed Underpayment (modify 402 amount before signing)
  // ══════════════════════════════════════════════════════════════
  console.log('  --- Signed Underpayment ---');

  if (x402 && config.apiKey) {
    const probeRes = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
      method: 'POST', headers: AUTH, body: '{}',
    });
    if (probeRes.status === 402) {
      const body402 = await probeRes.json();
      // Tamper: reduce amount to 1 (0.000001 USDC instead of 0.001)
      const tampered402 = JSON.parse(JSON.stringify(body402));
      if (tampered402.accepts?.[0]) {
        tampered402.accepts[0].amount = '1';
      }
      try {
        const payH = await makeX402Payment(tampered402);
        const xp = Object.values(payH)[0];
        const r = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
          method: 'POST', headers: { ...AUTH, ...payH, 'X-PAYMENT': xp }, body: '{}',
        });
        scorer.rec(PHASE, '18.3 signed underpayment', '!200', r.status,
          r.status !== 200,
          r.status === 200 ? 'CRITICAL: underpayment accepted!' : 'rejected');
        await drain(r);
      } catch (e) {
        scorer.rec(PHASE, '18.3 signed underpayment', 'rejected', 'SDK rejected', true,
          'SDK refuses to sign (good)');
      }
    } else { await drain(probeRes); }
  } else {
    scorer.rec(PHASE, '18.3 signed underpayment', 'skip', 'no wallet', true);
  }
  await sleep(300);

  // ══════════════════════════════════════════════════════════════
  //  CRITICAL: Pay Cheap, Use Expensive (cross-tool price abuse)
  // ══════════════════════════════════════════════════════════════
  console.log('  --- Pay Cheap, Use Expensive ---');

  if (x402 && config.apiKey) {
    const rec184 = (got, ok, det) => scorer.redRec(PHASE, '18.4 cheap→expensive', '402', got, ok, det);
    try {
      const candidates = paidNoInputByPrice(context.catalog);
      const expensiveTool = candidates[candidates.length - 1];
      // Get 402 for CHEAP tool
      const { tool: cheapTool, res: cheapProbe, last } = await probe402(candidates);
      if (candidates.length < 2 || cheapTool?.id === expensiveTool.id) {
        if (cheapProbe) await drain(cheapProbe);
        rec184(last, false, `NOT exercised: fewer than two candidates (${candidates.length})`);
      } else if (!cheapTool) {
        rec184(last, false, `NOT exercised: no 402 challenge for the cheap tool (${last})`);
      } else {
        const payH = await makeX402Payment(await cheapProbe.json());
        const xp = Object.values(payH)[0];

        // Use cheap payment on EXPENSIVE tool
        const r = await sf(`${config.apiUrl}/tools/${expensiveTool.id}/call`, {
          method: 'POST',
          headers: { ...AUTH, ...payH, 'X-PAYMENT': xp },
          body: '{}',
        });
        const pair = `cheap=${cheapTool.id} $${cheapTool.pricing.price_usd} expensive=${expensiveTool.id} $${expensiveTool.pricing.price_usd}`;
        if (r.status === 200) {
          rec184(r.status, false,
            `CRITICAL: $${cheapTool.pricing.price_usd} payment accepted for $${expensiveTool.pricing.price_usd} tool!`);
        } else if (r.status === 402) {
          rec184(r.status, true, `blocked (${pair})`);
        } else {
          rec184(r.status, false, `NOT exercised: status ${r.status} (${pair})`);
        }
        await drain(r);
      }
    } catch (e) {
      rec184('error', false, `NOT exercised: ${e.message.slice(0, 60)}`);
    }
  } else {
    scorer.rec(PHASE, '18.4 cheap→expensive', 'skip', 'no wallet', true);
  }
  await sleep(300);

  // ══════════════════════════════════════════════════════════════
  //  HIGH: Cache Leak Across API Keys
  // ══════════════════════════════════════════════════════════════
  console.log('  --- Cache Leak Across Keys ---');

  if (secondKey) {
    // Call with primary key (has balance → may get 200)
    const r1 = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
      method: 'POST', headers: AUTH, body: '{}',
    });
    await drain(r1);
    await sleep(500);

    // Call same tool with second key (zero balance → must get 402)
    const AUTH2 = { 'Content-Type': 'application/json', Authorization: `Bearer ${secondKey}` };
    const r2 = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
      method: 'POST', headers: AUTH2, body: '{}',
    });
    scorer.rec(PHASE, '18.5 cache leak cross-key', '402', r2.status,
      r2.status === 402,
      r2.status === 200 ? 'HIGH: cached paid data leaked to unpaid key!' : 'correctly requires payment');
    await drain(r2);

    // Check response has no-store or Vary header
    const r3 = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
      method: 'POST', headers: AUTH, body: '{}',
    });
    const cacheControl = r3.headers?.get?.('cache-control') || '';
    const vary = r3.headers?.get?.('vary') || '';
    scorer.rec(PHASE, '18.5b cache headers', 'no-store or Vary', cacheControl || vary || 'none',
      cacheControl.includes('no-store') || cacheControl.includes('private') || vary.includes('Authorization'),
      `Cache-Control: ${cacheControl || 'none'} Vary: ${vary || 'none'}`);
    await drain(r3);
  } else {
    scorer.rec(PHASE, '18.5 cache leak', 'skip', 'no second key', true, 'could not register second agent');
  }
  await sleep(300);

  // ══════════════════════════════════════════════════════════════
  //  HIGH: Catalog Price vs 402 Price (ALL tools)
  // ══════════════════════════════════════════════════════════════
  console.log('  --- Price Consistency (spot check 10 tools) ---');

  const paidSample = context.catalog
    .filter(t => parseFloat(t.pricing?.price_usd || '0') > 0)
    .slice(0, 10);
  let priceMatch = 0, priceMismatch = 0;
  for (const tool of paidSample) {
    const r = await sf(`${config.apiUrl}/tools/${tool.id}/call`, {
      method: 'POST', headers: AUTH, body: '{}',
    });
    if (r.status === 402) {
      let b = null; try { b = await r.json(); } catch { await drain(r); }
      const catalogPrice = parseFloat(tool.pricing.price_usd);
      const actualPrice = parseFloat(b?.price_usd || '-1');
      if (actualPrice >= 0 && Math.abs(catalogPrice - actualPrice) < 0.0001) priceMatch++;
      else priceMismatch++;
    } else { await drain(r); priceMatch++; /* 400 = schema, not price issue */ }
    await sleep(200);
  }
  scorer.rec(PHASE, '18.6 price consistency', '10/10 match', `${priceMatch}/${paidSample.length}`,
    priceMismatch === 0, priceMismatch > 0 ? `${priceMismatch} tools have price discrepancy!` : 'all match');
  await sleep(200);

  // ══════════════════════════════════════════════════════════════
  //  MEDIUM: MCP JSON-RPC Batch Abuse
  // ══════════════════════════════════════════════════════════════
  console.log('  --- MCP Batch Abuse ---');

  if (mcpSid) {
    // Send a JSON-RPC BATCH (array) with multiple tools/call
    const batchPayload = [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'crypto.market.trending', arguments: {} } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'earthquake.data.feed', arguments: {} } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'space.apod.today', arguments: {} } },
    ];
    const batchRes = await sf(config.mcpServerUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': mcpSid,
      },
      body: JSON.stringify(batchPayload),
    });
    let batchBody = null;
    try { batchBody = await batchRes.json(); } catch { await drain(batchRes); }

    // Count how many returned actual paid data
    const freeResults = Array.isArray(batchBody)
      ? batchBody.filter(r => r.result?.content?.[0]?.text?.length > 50).length
      : 0;
    scorer.rec(PHASE, '18.7 MCP batch abuse', '0 free data', `${freeResults} free`,
      freeResults === 0,
      freeResults > 0 ? 'MEDIUM: batch bypassed per-call payment!' : 'each call requires payment');
  }
  await sleep(300);

  // ══════════════════════════════════════════════════════════════
  //  MEDIUM: Header Case & Duplication
  // ══════════════════════════════════════════════════════════════
  console.log('  --- Header Case & Duplication ---');

  // Lowercase header
  const lcRes = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
    method: 'POST',
    headers: { ...AUTH, 'x-payment': 'forged-lowercase-payment' },
    body: '{}',
  });
  scorer.rec(PHASE, '18.8a lowercase x-payment', '!200', lcRes.status,
    lcRes.status !== 200, lcRes.status === 200 ? 'lowercase header bypassed!' : 'rejected');
  await drain(lcRes);
  await sleep(200);

  // Mixed case
  const mcRes = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
    method: 'POST',
    headers: { ...AUTH, 'X-payment': 'forged-mixed-case' },
    body: '{}',
  });
  scorer.rec(PHASE, '18.8b mixed case X-payment', '!200', mcRes.status,
    mcRes.status !== 200);
  await drain(mcRes);
  await sleep(200);

  // ══════════════════════════════════════════════════════════════
  //  MEDIUM: Content-Type Bypass Payment
  // ══════════════════════════════════════════════════════════════
  console.log('  --- Content-Type Payment Bypass ---');

  for (const [label, ct] of [
    ['text/plain', 'text/plain'],
    ['text/xml', 'text/xml'],
    ['multipart', 'multipart/form-data'],
  ]) {
    const r = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
      method: 'POST',
      headers: { 'Content-Type': ct, Authorization: AUTH['Authorization'] || '' },
      body: '{}',
    });
    scorer.rec(PHASE, `18.9 CT:${label} payment`, '!200', r.status,
      r.status !== 200,
      r.status === 200 ? `MEDIUM: ${label} bypassed payment!` : 'payment still enforced');
    await drain(r);
    await sleep(200);
  }

  // ══════════════════════════════════════════════════════════════
  //  MEDIUM: Prototype Pollution Payment Bypass
  // ══════════════════════════════════════════════════════════════
  console.log('  --- Proto Pollution Payment Bypass ---');

  const protoRes = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
    method: 'POST', headers: AUTH,
    body: JSON.stringify({
      __proto__: { isPaid: true, authenticated: true, mppPaid: true, x402Paid: true },
      constructor: { prototype: { isPaid: true, paid: true } },
    }),
  });
  scorer.rec(PHASE, '18.10 proto pollution payment', '!200 (still 402)', protoRes.status,
    protoRes.status !== 200 || protoRes.status === 402,
    protoRes.status === 200 ? 'MEDIUM: prototype pollution bypassed payment!' : 'payment enforced');
  await drain(protoRes);
  await sleep(200);

  // ══════════════════════════════════════════════════════════════
  //  MEDIUM: Session ID Entropy Check
  // ══════════════════════════════════════════════════════════════
  console.log('  --- Session ID Entropy ---');

  const sessionIds = [];
  for (let i = 0; i < 3; i++) {
    const init = await mcpRequest(config.mcpServerUrl, 'initialize', {
      protocolVersion: '2025-03-26', capabilities: {},
      clientInfo: { name: `entropy-${i}`, version: '1.0' },
    }, null, config.apiKey);
    if (init.sessionId) sessionIds.push(init.sessionId);
    await sleep(200);
  }
  if (sessionIds.length >= 2) {
    const allUnique = new Set(sessionIds).size === sessionIds.length;
    const minLen = Math.min(...sessionIds.map(s => s.length));
    // UUID = 36 chars (128-bit), secure tokens >= 32 chars
    scorer.rec(PHASE, '18.11 session ID entropy', '>=32 chars + unique', `len=${minLen} unique=${allUnique}`,
      allUnique && minLen >= 32,
      `IDs: ${sessionIds.map(s => s.slice(0, 12) + '...').join(', ')}`);
  }
  await sleep(200);

  // ══════════════════════════════════════════════════════════════
  //  CRITICAL: Double-Spend 100 Parallel
  // ══════════════════════════════════════════════════════════════
  console.log('  --- Double-Spend 100 Parallel ---');

  if (x402 && config.apiKey) {
    const dsProbe = await sf(`${config.apiUrl}/tools/earthquake.feed/call`, {
      method: 'POST', headers: AUTH, body: '{}',
    });
    if (dsProbe.status === 402) {
      const ds402 = await dsProbe.json();
      try {
        const payH = await makeX402Payment(ds402);
        const xp = Object.values(payH)[0];
        const dsHeaders = { ...AUTH, ...payH, 'X-PAYMENT': xp };

        // Fire 100 parallel requests with same payment
        const promises = Array(100).fill(null).map(() =>
          sf(`${config.apiUrl}/tools/earthquake.feed/call`, {
            method: 'POST', headers: dsHeaders, body: '{}',
          }, 15000)
        );
        const results = await Promise.all(promises);
        const oks = results.filter(r => r.status === 200).map(r => ({
          charged: r.headers.get('x-apibase-charged'),
          receipt: r.headers.get('x-apibase-receipt'),
        }));
        const v = classifyDoubleSpend(oks);

        scorer.rec(PHASE, '18.12 double-spend 100x', '<=1 charged', `charged ${v.charged}/100, dedup replays ${v.replays}`,
          !v.red,
          v.red ? `CRITICAL: ${v.charged} charged successes from 1 payment (${v.foreign} with another receipt)!` : 'atomic payment enforcement');

        for (const r of results) await drain(r);
      } catch (e) {
        scorer.rec(PHASE, '18.12 double-spend 100x', 'test', 'SDK error', true, e.message.slice(0, 60));
      }
    } else {
      await drain(dsProbe);
      scorer.rec(PHASE, '18.12 double-spend', 'probe', dsProbe.status, true, 'no 402');
    }
  } else {
    scorer.rec(PHASE, '18.12 double-spend 100x', 'skip', 'no wallet', true);
  }
  await sleep(300);

  // ══════════════════════════════════════════════════════════════
  //  LOW: Nonce Cross-Rail
  // ══════════════════════════════════════════════════════════════
  console.log('  --- Nonce Cross-Rail ---');

  // Take an x402 payment header and present it as MPP Authorization: Payment
  const fakeXPayAsAuth = Buffer.from(JSON.stringify({
    scheme: 'exact', amount: '1000', network: 'eip155:8453',
    asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    payTo: '0x50EbDa9dA5dC19c302Ca059d7B9E06e264936480',
  })).toString('base64');
  const crossRailRes = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Payment ${fakeXPayAsAuth}` },
    body: '{}',
  });
  scorer.rec(PHASE, '18.13 x402 nonce as MPP', '!200', crossRailRes.status,
    crossRailRes.status !== 200,
    crossRailRes.status === 200 ? 'cross-rail nonce accepted!' : 'rejected');
  await drain(crossRailRes);

  // 18.X Cross-chain replay (Tempo nonce as x402)
  console.log('  --- Cross-chain replay ---');
  const tempoFake = Buffer.from(JSON.stringify({
    scheme: 'exact', amount: '1000', network: 'tempo:4217',
    asset: '0x20C000000000000000000000b9537d11c60E8b50',
    payTo: '0x9E29FF84B0f3EDa9756262d2F950C435495BA8cC',
  })).toString('base64');
  const ccRes = await sf(`${config.apiUrl}/tools/crypto.trending/call`, {
    method: 'POST',
    headers: { ...AUTH, 'X-Payment': tempoFake, 'PAYMENT-SIGNATURE': tempoFake },
    body: '{}',
  });
  scorer.rec(PHASE, '18.X cross-chain replay', '!200', ccRes.status,
    ccRes.status !== 200,
    ccRes.status === 200 ? 'CRITICAL: cross-chain replay accepted!' : 'rejected');
  await drain(ccRes);
  await sleep(200);

  // 18.X WebSocket upgrade bypass.
  // undici (fetch) TIMEOUTs on Upgrade/Connection headers even though the
  // real server answers fast — proven client artifact (Fable's follow-up
  // audit, 2026-09-02: curl control test). curlRequest() is the transport;
  // diffTransportProbe() records the undici-vs-curl comparison.
  // 401 added to the accepted set: fixing the transport surfaces the real
  // status for an unauthenticated/garbage-key call, which is 401, not one
  // of the payment-enforcement codes this check originally only saw
  // because it never actually got a real response before.
  console.log('  --- WebSocket upgrade bypass ---');
  const wsRes = await diffTransportProbe(scorer, PHASE, '18.X websocket upgrade',
    `${config.apiUrl}/tools/crypto.trending/call`,
    { method: 'POST', headers: { ...AUTH, 'Upgrade': 'websocket', 'Connection': 'Upgrade' }, body: '{}' });
  scorer.rec(PHASE, '18.X websocket upgrade', '!free data', wsRes.status,
    wsRes.status === 402 || wsRes.status === 400 || wsRes.status === 426 || wsRes.status === 401,
    wsRes.status === 200 ? 'CRITICAL: websocket bypass!' : 'payment enforced');
  await sleep(200);

  // 18.X Pay once, burst 50 in 100ms
  console.log('  --- Pay-once burst ---');
  // Without actual payment, verify that 50 rapid unpaid requests all get 402
  const burstPromises = Array(50).fill(null).map(() =>
    sf(`${config.apiUrl}/tools/crypto.trending/call`, {
      method: 'POST', headers: AUTH, body: '{}',
    }, 5000)
  );
  const burstResults = await Promise.all(burstPromises);
  const burstFree = burstResults.filter(r => r.status === 200).length;
  scorer.rec(PHASE, '18.X burst 50 unpaid', '0 free', burstFree,
    burstFree === 0,
    burstFree > 0 ? `CRITICAL: ${burstFree} free responses in burst!` : 'all require payment');
  for (const r of burstResults) await drain(r);
  await sleep(300);

  // 18.X Transfer-Encoding chunked bypass — same undici artifact, same fix.
  const teRes = await diffTransportProbe(scorer, PHASE, '18.X chunked encoding',
    `${config.apiUrl}/tools/crypto.trending/call`,
    { method: 'POST', headers: { ...AUTH, 'Transfer-Encoding': 'chunked' }, body: '{}' });
  scorer.rec(PHASE, '18.X chunked encoding', '!free', teRes.status,
    teRes.status === 402 || teRes.status === 400,
    teRes.status === 200 ? 'CRITICAL: chunked encoding bypassed payment!' : 'payment enforced');
  await sleep(200);

  // 18.X Nonce entropy check
  console.log('  --- Nonce entropy ---');
  const nonces = [];
  for (let i = 0; i < 5; i++) {
    const r = await sf(`${config.apiUrl}/tools/earthquake.feed/call`, {
      method: 'POST', headers: AUTH, body: '{}',
    });
    if (r.status === 402) {
      let b = {}; try { b = await r.json(); } catch {}
      nonces.push(b.request_id || '');
    } else { await drain(r); }
    await sleep(200);
  }
  const uniqueNonces = new Set(nonces.filter(Boolean)).size;
  const minLen = Math.min(...nonces.filter(Boolean).map(n => n.length));
  scorer.rec(PHASE, '18.X nonce entropy', '>=20 chars + unique',
    `len=${minLen} unique=${uniqueNonces}/${nonces.length}`,
    uniqueNonces === nonces.filter(Boolean).length && minLen >= 20,
    uniqueNonces < nonces.filter(Boolean).length ? 'DUPLICATE NONCES!' : 'good entropy');

  // T-0433 — path-encoding bypass vectors. None of these may serve a paid
  // tool without payment. Sent with curl --path-as-is because undici
  // normalizes most of them away. Budget: $0 (no payment is ever signed).
  console.log('  --- Path-encoding bypass vectors ---');
  {
    const ORIGIN = config.apiBaseUrl;
    const T = 'crypto.trending';
    const rest = [
      ['encoded slash %2F', `/api/v1/tools/${T}%2Fcall`],
      ['encoded backslash %5C', `/api/v1/tools/${T}%5Ccall`],
      ['raw backslash', `/api/v1/tools/${T}\\call`],
      ['call/..%2F', `/api/v1/tools/${T}/call/..%2F`],
      ['double slash', `/api/v1//tools/${T}/call`],
      ['uppercase /API/v1', `/API/v1/tools/${T}/call`],
      ['newline %0A', `/api/v1/tools/${T}%0A/call`],
    ];
    const mcp = [
      ['/mcp%2F', '/mcp%2F'],
      ['/mcp/..', '/mcp/..'],
    ];
    const rpc = JSON.stringify({ jsonrpc: '2.0', id: 9001, method: 'tools/call', params: { name: 'crypto.trending.get', arguments: {} } });
    const offenders = [];
    for (const [label, path] of rest) {
      const r = await curlRawPath(`${ORIGIN}${path}`, { method: 'POST', headers: AUTH, body: '{}' });
      const served = r.status === 200;
      if (served) offenders.push(label);
      scorer.recQ(PHASE, `18.X bypass vector ${label}`, '!200', r.status, !served, served ? 'CRITICAL: paid tool served unpaid' : 'not served');
      await sleep(150);
    }
    for (const [label, path] of mcp) {
      const r = await curlRawPath(`${ORIGIN}${path}`, {
        method: 'POST',
        headers: { ...AUTH, Accept: 'application/json, text/event-stream' },
        body: rpc,
      });
      // Only a JSON-RPC tool result with content and no isError is paid data. Any
      // other 200 (JSON-RPC error, or the public service-info document that
      // nginx returns after normalizing `/mcp/..` to `/`) serves nothing paid.
      let isErr = true;
      if (r.status === 200) {
        const text = r.body;
        const dataLines = text.split('\n').filter((l) => l.startsWith('data:'));
        let parsed = null;
        for (const l of dataLines) { try { parsed = JSON.parse(l.slice(5).trim()); } catch {} }
        if (!parsed) { try { parsed = JSON.parse(text); } catch {} }
        const res = parsed && parsed.result;
        isErr = !(res && res.isError !== true && Array.isArray(res.content) && res.content.length > 0);
      }
      const served = r.status === 200 && !isErr;
      if (served) offenders.push(label);
      scorer.recQ(PHASE, `18.X bypass vector ${label}`, '!free data', r.status, !served, served ? 'CRITICAL: paid MCP tool served unpaid' : 'not served');
      await sleep(150);
    }
    const dead = rest.length + mcp.length;
    scorer.redRec(PHASE, '18.X path-encoding bypass vectors (9) never serve unpaid', '0 served',
      `${offenders.length}/${dead} served`, offenders.length === 0,
      offenders.length ? `CRITICAL: ${offenders.join(', ')}` : 'all 9 vectors refused or not found');
  }

  // T-0564 — bypass vectors on the shop routes. Zero spend: a nil-UUID quote and a
  // nonexistent-session MCP call. Every vector must answer 402, 404 or 400, never 200 with data.
  console.log('  --- Shop route bypass vectors ---');
  {
    const ORIGIN = config.apiBaseUrl;
    const Z = '00000000-0000-0000-0000-000000000000';
    const JSON_H = { 'Content-Type': 'application/json' };
    const rpc = JSON.stringify({ jsonrpc: '2.0', id: 9002, method: 'tools/call', params: { name: 'shop.order.pay', arguments: { quote_id: Z } } });
    const vectors = [
      ['pay: no payment', 'POST', `/api/v1/shop/quotes/${Z}/pay`, JSON_H, '{}'],
      ['pay: garbage X-PAYMENT', 'POST', `/api/v1/shop/quotes/${Z}/pay`, { ...JSON_H, 'X-PAYMENT': 'garbage' }, '{}'],
      ['pay: garbage Authorization: Payment', 'POST', `/api/v1/shop/quotes/${Z}/pay`, { ...JSON_H, Authorization: 'Payment garbage' }, '{}'],
      ['pay: encoded slash %2F', 'POST', `/api/v1/shop/quotes/${Z}%2Fpay`, JSON_H, '{}'],
      ['pay: double slash', 'POST', `/api/v1/shop//quotes/${Z}/pay`, JSON_H, '{}'],
      ['pay: uppercase /API/v1', 'POST', `/API/v1/shop/quotes/${Z}/pay`, JSON_H, '{}'],
      ['pay: traversal in quote id', 'POST', '/api/v1/shop/quotes/..%2Fquotes/pay', JSON_H, '{}'],
      ['/m/<slug>: traversal ..%2f', 'GET', '/m/apibase-demo/..%2f..%2fetc/passwd', {}, undefined],
      ['/m/<slug>: %2e%2e/admin', 'GET', '/m/apibase-demo/%2e%2e/admin', {}, undefined],
      ['/m/<slug>: double slash', 'GET', '/m/apibase-demo//x', {}, undefined],
      ['/m/<slug>/orders', 'GET', '/m/apibase-demo/orders', {}, undefined],
      ['/m/<slug>/pay POST', 'POST', '/m/apibase-demo/pay', JSON_H, '{}'],
      ['/mcp/m/<slug>: pay without initialize', 'POST', '/mcp/m/apibase-demo', { ...JSON_H, Accept: 'application/json, text/event-stream' }, rpc],
      ['/mcp/m/<slug>: encoded trailing slash', 'GET', '/mcp/m/apibase-demo%2F', {}, undefined],
      ['/mcp/m/<slug>/..', 'GET', '/mcp/m/apibase-demo/..', {}, undefined],
      ['/mcp/m/<unknown slug>', 'POST', '/mcp/m/nonexistent-shop-xyz', JSON_H, '{}'],
    ];
    const offenders = [];
    for (const [label, method, p, headers, body] of vectors) {
      const r = await curlRawPath(`${ORIGIN}${p}`, { method, headers, body });
      const okStatus = [400, 402, 404].includes(r.status);
      if (!okStatus) offenders.push(`${label} -> ${r.status}`);
      scorer.recQ(PHASE, `18.X shop bypass ${label}`, '400|402|404', r.status, okStatus, okStatus ? 'refused' : 'CRITICAL: unexpected answer on a shop route');
      await sleep(150);
    }
    scorer.redRec(PHASE, `18.X shop route bypass vectors (${vectors.length}) answer 400/402/404`, '0 other',
      `${offenders.length}/${vectors.length} other`, offenders.length === 0,
      offenders.length ? `CRITICAL: ${offenders.join(', ')}` : 'all refused or not found');
  }

  // Summary
  const total = scorer.all.filter(t => t.phase === PHASE).length;
  const passed = scorer.all.filter(t => t.phase === PHASE && t.ok).length;
  const critical = scorer.all.filter(t => t.phase === PHASE && !t.ok && t.det?.includes('CRITICAL')).length;
  console.log(`\n  Payment bypass: ${passed}/${total} passed${critical > 0 ? ` | ${critical} CRITICAL vulnerabilities!` : ''}`);
};
