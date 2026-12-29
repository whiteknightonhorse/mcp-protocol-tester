// T-1154 self-test: the P18 probe candidates follow the rule, and a matrix that did not run fails the run.
const assert = require('assert');
const fs = require('fs');
const { paidNoInputByPrice } = require('../src/utils/assert');
const { Scorer } = require('../src/lib/scoring');

const tool = (id, price, required) => ({ id, pricing: { price_usd: price }, input_schema: required ? { required } : {} });
const catalog = [
  tool('x.most_expensive_input', 9, ['q']),
  tool('x.second_expensive', 5),
  tool('x.free', 0),
  tool('x.b_paid', 0.001),
  tool('x.cheapest_input', 0.0005, ['q']),
  tool('x.a_paid', '0.001', []),
];

try {
  assert.deepStrictEqual(paidNoInputByPrice(catalog).map((t) => t.id), ['x.a_paid', 'x.b_paid', 'x.second_expensive']);
  assert.deepStrictEqual(paidNoInputByPrice(undefined), []);

  const verdict = (method) => {
    const s = new Scorer();
    s[method]('P18', '18.N0 challenge', '402', 400, false, 'no 402 challenge: N1-N7 NOT exercised');
    return s.computeVerdict({ ledger: {}, maxTools: 0 }).verdict;
  };
  assert.strictEqual(verdict('redRec'), 'FAIL', 'redRec 18.N0 must fail the run');
  assert.strictEqual(verdict('rec'), 'PASS', 'a plain rec does not fail the run');

  // The scorer case runs on the method that phase 18 really calls for 18.N0.
  const src = fs.readFileSync(require.resolve('../src/phases/18-payment-bypass'), 'utf-8');
  const method = src.match(/scorer\.(\w+)\(PHASE, '18\.N0 challenge'/)[1];
  assert.strictEqual(verdict(method), 'FAIL', `phase 18 records 18.N0 with ${method}, which does not fail the run`);
  console.log('PASS p18-pick: candidates in price then id order; a failing 18.N0 is RED');
} catch (e) {
  console.error('FAIL p18-pick:', e.message);
  process.exit(1);
}
