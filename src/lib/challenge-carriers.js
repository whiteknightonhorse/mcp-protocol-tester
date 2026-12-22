/**
 * A 402 offer travels in two carriers: the PAYMENT-REQUIRED header and the JSON body.
 * Pure grading of each carrier, of their agreement, and of the resource URL. No network.
 */
const { decodePaymentRequiredHeader } = require('@x402/core/http');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const versionGrade = (o) => (isObject(o) && (o.x402Version === 1 || o.x402Version === 2) ? `v${o.x402Version}` : null);

/** `absent` | `undecodable` | `v1` | `v2` */
function gradeHeader(headerValue) {
  if (headerValue === undefined || headerValue === null || headerValue === '') return 'absent';
  if (typeof headerValue !== 'string') return 'undecodable';
  try {
    return versionGrade(decodePaymentRequiredHeader(headerValue)) || 'undecodable';
  } catch {
    return 'undecodable';
  }
}

/** `absent` | `unparsed` | `not-x402` | `v1` | `v2`; takes the raw body text or the parsed value. */
function gradeBody(json) {
  if (json === undefined || json === null || json === '') return 'absent';
  let value = json;
  if (typeof json === 'string') {
    try { value = JSON.parse(json); } catch { return 'unparsed'; }
  }
  return versionGrade(value) || 'not-x402';
}

const ENTRY_FIELDS = {
  scheme: (a) => a?.scheme,
  network: (a) => a?.network,
  asset: (a) => a?.asset,
  payTo: (a) => (typeof a?.payTo === 'string' ? a.payTo.toLowerCase() : a?.payTo),
  amount: (a) => String(a?.amount ?? a?.maxAmountRequired),
};

/** `equal` | `differs:<comma list of fields>` | `not-v2` */
function parity(headerObj, bodyObj) {
  if (gradeBody(headerObj) !== 'v2' || gradeBody(bodyObj) !== 'v2') return 'not-v2';
  const h = Array.isArray(headerObj.accepts) ? headerObj.accepts : [];
  const b = Array.isArray(bodyObj.accepts) ? bodyObj.accepts : [];
  const fields = [];
  if (h.length !== b.length) fields.push('accepts');
  const shared = Math.min(h.length, b.length);
  for (const [name, read] of Object.entries(ENTRY_FIELDS)) {
    for (let i = 0; i < shared; i++) {
      if (read(h[i]) !== read(b[i])) { fields.push(name); break; }
    }
  }
  if (headerObj.resource?.url !== bodyObj.resource?.url) fields.push('resource.url');
  return fields.length ? `differs:${fields.join(',')}` : 'equal';
}

/** `ok` | `missing` | `relative` | `not-https` | `path-differs` */
function gradeResourceUrl(url, requestUrl) {
  if (typeof url !== 'string' || url === '') return 'missing';
  let parsed;
  try { parsed = new URL(url); } catch { return 'relative'; }
  if (parsed.protocol !== 'https:') return 'not-https';
  return parsed.pathname === new URL(requestUrl).pathname ? 'ok' : 'path-differs';
}

module.exports = { gradeHeader, gradeBody, parity, gradeResourceUrl };
