// T-1013: P2/P3 challenge only paid tools; price-0 tools are skipped. Fixture catalogue, no network.
const assert = require('assert');
const { isFreeTool, splitFreeTools, skippedFreeLine } = require('../src/lib/free-tools');

const catalog = [
  { id: 'crypto.trending', pricing: { price_usd: '0.001' } },
  { id: 'apibase.call', pricing: { price_usd: '0' } },
  { id: 'flat.free', price_usd: 0 },
  { id: 'no.price' },
  { id: 'bad.price', pricing: { price_usd: 'abc' } },
];
const { paid, free } = splitFreeTools(catalog);
assert.deepStrictEqual(paid.map(t => t.id), ['crypto.trending', 'no.price', 'bad.price']);
assert.deepStrictEqual(free.map(t => t.id), ['apibase.call', 'flat.free']);
assert.strictEqual(isFreeTool({ pricing: { price_usd: '0.0000' } }), true);
assert.strictEqual(isFreeTool({ pricing: { price_usd: '0.000001' } }), false);
assert.strictEqual(skippedFreeLine(free), '  skipped free tools: 2 (apibase.call, flat.free)');

// wiring: both phases use the filter
const fs = require('fs');
for (const f of ['02-mpp-challenges', '03-x402-challenges']) {
  const src = fs.readFileSync(`${__dirname}/../src/phases/${f}.js`, 'utf8');
  assert.ok(src.includes('splitFreeTools(') && src.includes('skippedFreeLine('), `${f} does not use the free-tool filter`);
}
console.log('test-t1013: ok');
