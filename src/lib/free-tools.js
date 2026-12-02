/**
 * T-1013: tools whose published catalogue price is 0 need no payment on any rail
 * (https://apibase.pro/pricing.md), so the challenge phases (P2, P3) must not expect a 402 from them.
 * Free = the catalogue's own price field parses to exactly 0; a missing or unparseable price is NOT free.
 */
function isFreeTool(tool) {
  const raw = tool?.pricing?.price_usd ?? tool?.price_usd;
  if (raw === undefined || raw === null || raw === '') return false;
  const n = Number(raw);
  return Number.isFinite(n) && n === 0;
}

/** Split a catalogue into the tools to challenge and the free tools to skip. */
function splitFreeTools(tools) {
  const paid = [];
  const free = [];
  for (const t of tools) (isFreeTool(t) ? free : paid).push(t);
  return { paid, free };
}

function skippedFreeLine(free) {
  return `  skipped free tools: ${free.length} (${free.map(t => t.id || t.name).join(', ')})`;
}

module.exports = { isFreeTool, splitFreeTools, skippedFreeLine };
