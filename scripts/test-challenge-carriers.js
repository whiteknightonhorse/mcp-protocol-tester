#!/usr/bin/env node
/**
 * Fixtures for src/lib/challenge-carriers.js: each asserts the exact grade strings
 * of one shape of a 402 offer. No network.
 */
const assert = require('assert');
const { gradeHeader, gradeBody, parity, gradeResourceUrl } = require('../src/lib/challenge-carriers');

const URL_OK = 'https://apibase.pro/api/v1/tools/crypto.trending/call';
const offer = (over = {}, accept = {}) => ({
  x402Version: 2,
  resource: { url: URL_OK },
  accepts: [{ scheme: 'exact', network: 'eip155:8453', asset: '0xAsset', payTo: '0xPayee', amount: '1000', ...accept }],
  ...over,
});
const encode = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const grade = (header, body) => [gradeHeader(header), gradeBody(body), parity(header ? JSON.parse(Buffer.from(header, 'base64')) : null, body)];

const fixtures = [
  ['header-only', () => grade(encode(offer()), null), ['v2', 'absent', 'not-v2']],
  ['body-only', () => grade(null, offer()), ['absent', 'v2', 'not-v2']],
  ['both equal', () => grade(encode(offer()), offer({}, { payTo: '0xpayee' })), ['v2', 'v2', 'equal']],
  ['payTo differs', () => grade(encode(offer()), offer({}, { payTo: '0xOther' })), ['v2', 'v2', 'differs:payTo']],
  ['amount differs', () => grade(encode(offer()), offer({}, { amount: '2000' })), ['v2', 'v2', 'differs:amount']],
  ['v2 header with v1 body', () => grade(encode(offer()), offer({ x402Version: 1 })), ['v2', 'v1', 'not-v2']],
  ['relative resource url', () => gradeResourceUrl('/api/v1/tools/crypto.trending/call', URL_OK), 'relative'],
  ['http resource url', () => gradeResourceUrl(URL_OK.replace('https:', 'http:'), URL_OK), 'not-https'],
  ['path differs', () => gradeResourceUrl('https://apibase.pro/api/v1/tools/other/call', URL_OK), 'path-differs'],
];

let failed = 0;
for (const [name, run, expected] of fixtures) {
  try {
    assert.deepStrictEqual(run(), expected);
    console.log(`PASS ${name}: ${[].concat(expected).join(' | ')}`);
  } catch (e) {
    failed++;
    console.error(`FAIL ${name}: ${e.message}`);
  }
}

// The remaining grade strings.
assert.strictEqual(gradeHeader('not base64 !'), 'undecodable');
assert.strictEqual(gradeBody('<html>'), 'unparsed');
assert.strictEqual(gradeBody('{"error":"x"}'), 'not-x402');
assert.strictEqual(gradeResourceUrl(undefined, URL_OK), 'missing');
assert.strictEqual(gradeResourceUrl(URL_OK, URL_OK), 'ok');
assert.strictEqual(parity(offer(), offer({ accepts: [], resource: { url: 'x' } })), 'differs:accepts,resource.url');

if (failed) process.exit(1);
console.log(`PASS challenge carriers: ${fixtures.length} fixtures`);
