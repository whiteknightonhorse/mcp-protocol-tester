#!/usr/bin/env node
// T-1354 self-test: the P26 probe of /policy/paid-traffic.json (T-1234).
// Fixture nginx conf for 26.1, fixture responses for judgePaidTraffic.
const p26 = require('../src/phases/26-coverage-parity');

let fail = 0;
const check = (name, got, want) => { const ok = got === want; if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${got} (want ${want})`); };

// a. 26.1 parity
const conf = 'location = /policy/paid-traffic.json { }\n';
const count = () => p26.parseNginxLocations(conf).filter((r) => !p26.isProbed(r)).length;
check('a. after change: unprobed', count(), 0);
const saved = p26.PROBED_PREFIXES.slice();
const keep = saved.filter((x) => x !== '/policy/paid-traffic.json');
p26.PROBED_PREFIXES.length = 0; p26.PROBED_PREFIXES.push(...keep);
check('a. mutation (entry removed): unprobed', count(), 1);
p26.PROBED_PREFIXES.length = 0; p26.PROBED_PREFIXES.push(...saved);
check('a. restored: unprobed', count(), 0);

const NOW = Date.parse('2030-03-15T06:00:00Z');
const line = (w) => `${w.from} to ${w.to} (UTC days): ${w.listed.paid_calls} paid calls by wallets on our list, ` +
  `${w.other.paid_calls} paid calls by other wallets, ${w.other.distinct_payers} distinct other payers, ` +
  `${w.other.payers_on_more_than_one_day} of them paid on more than one day.`;
function win(days, from, listed, calls, payers, repeat) {
  const w = {
    days, from, to: '2030-03-14',
    listed: { paid_calls: listed, usd: '1.0000' },
    other: { paid_calls: calls, usd: '0.0000', distinct_payers: payers, payers_on_more_than_one_day: repeat },
  };
  return { ...w, line: line(w) };
}
const doc = (calls = 0, payers = 0, repeat = 0) => ({
  schema: 'apibase-paid-traffic/1',
  measured_at: '2030-03-15T05:25:00.000Z',
  wallet_list: 'https://apibase.pro/policy/test-wallets.json',
  scope: 'scope text',
  note: 'note text',
  windows: [win(7, '2030-03-08', 5264, calls, payers, repeat), win(30, '2030-02-13', 9000, calls, payers, repeat)],
});
const ok200 = (body) => ({ status: 200, ct: 'application/json; charset=utf-8', cc: 'public, max-age=300', retryAfter: '', body: JSON.stringify(body) });
const res503 = (extra) => ({
  status: 503, ct: 'application/json; charset=utf-8', cc: 'no-store', retryAfter: '3600',
  body: JSON.stringify({ schema: 'apibase-paid-traffic/1', status: 'unavailable', error: 'figures_unavailable', message: 'x', ...extra }),
});
const judge = (res) => p26.judgePaidTraffic(res, NOW);
const both = (name, res, leakOk, shapeGot) => {
  const v = judge(res);
  check(`${name} leak.ok`, v.leak.ok, leakOk);
  check(`${name} shape.got`, v.shape.got, shapeGot);
  check(`${name} shape.ok`, v.shape.ok, shapeGot.endsWith(' ok'));
};
const GOOD = '200 application/json windows=7,30 ok';

both('b. good 200, no other payer:', ok200(doc()), true, GOOD);
both('c. good 200, other payers:', ok200(doc(12, 3, 1)), true, GOOD);
both('d. contract 503:', res503(), true, '503 figures_unavailable');
both('e. 503 with a figure:', res503({ paid_calls: 0 }), false, '503 figures_unavailable');
check('e. leak.got', judge(res503({ paid_calls: 0 })).leak.got, 'figure-without-200');

const address = `0x${'ab'.repeat(20)}`;
const withAddress = ok200({ ...doc(), note: `payer ${address}` });
both('f. 200 with an address:', withAddress, false, GOOD);
check('f. leak.got', judge(withAddress).leak.got, 'payer-address');
check('f. no got-string carries the address', JSON.stringify(judge(withAddress)).includes(address), false);

const shape = (name, edit, want) => {
  const d = doc(12, 3, 1);
  edit(d);
  both(`g. ${name}:`, ok200(d), true, want);
};
shape('bad-schema', (d) => { d.schema = 'apibase-paid-traffic/2'; }, 'bad-schema');
shape('extra top-level key', (d) => { d.extra = 1; }, 'extra-or-missing-key');
shape('missing top-level key', (d) => { delete d.note; }, 'extra-or-missing-key');
shape('key payers added to other', (d) => { d.windows[0].other.payers = []; }, 'bad-window-keys');
shape('stale-or-future (28 h old)', (d) => { d.measured_at = new Date(NOW - 28 * 3600000).toISOString(); }, 'stale-or-future');
shape('bad-dates', (d) => { d.windows[0].from = '2030-03-07'; d.windows[0].line = line(d.windows[0]); }, 'bad-dates');
shape('bad-number-type (usd as a number)', (d) => { d.windows[0].listed.usd = 1.0001; }, 'bad-number-type');
shape('inconsistent (repeat above distinct)', (d) => { const w = d.windows[0]; w.other.payers_on_more_than_one_day = 4; w.line = line(w); }, 'inconsistent');
shape('window-order', (d) => { const w = d.windows[1]; w.listed.paid_calls = 1; w.line = line(w); }, 'window-order');
shape('line-mismatch', (d) => { d.windows[0].line = d.windows[0].line.replace('12 paid', '13 paid'); }, 'line-mismatch');

const comma = doc();
comma.windows[0].line = comma.windows[0].line.replace('5264 paid calls', '5,264 paid calls');
check('h. fixture has the thousands comma', comma.windows[0].line.includes('5,264 paid calls'), true);
both('h. thousands comma in line:', ok200(comma), true, GOOD);

process.exit(fail ? 1 : 0);
