# mcp-protocol-tester

[![SafeSkill 87/100](https://img.shields.io/badge/SafeSkill-87%2F100_Passes%20with%20Notes-yellow)](https://safeskill.dev/scan/whiteknightonhorse-mcp-protocol-tester)

[![Security Audit](https://github.com/whiteknightonhorse/mcp-protocol-tester/actions/workflows/security-audit.yml/badge.svg)](https://github.com/whiteknightonhorse/mcp-protocol-tester/actions/workflows/security-audit.yml)
[![CI](https://github.com/whiteknightonhorse/mcp-protocol-tester/actions/workflows/ci.yml/badge.svg)](https://github.com/whiteknightonhorse/mcp-protocol-tester/actions/workflows/ci.yml)
[![version](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fwhiteknightonhorse%2Fmcp-protocol-tester%2Fmain%2Fpackage.json&query=%24.version&label=version)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js)](https://nodejs.org)
[![No Secrets](https://img.shields.io/badge/Secrets-None%20Detected-brightgreen?logo=keybase)](https://github.com/whiteknightonhorse/mcp-protocol-tester/actions/workflows/security-audit.yml)
[![CodeQL](https://img.shields.io/badge/CodeQL-Protected-blue?logo=github)](https://github.com/whiteknightonhorse/mcp-protocol-tester/actions/workflows/security-audit.yml)

Universal test suite for MCP servers with dual-rail payment testing.

Tests **x402** (USDC on Base) and **MPP** (USDC on Tempo) protocols simultaneously across all tools on any MCP-compatible server.

## Features

- **Phased test suite** (see [docs/PHASES.md](docs/PHASES.md)) — assertions across discovery, payments, security, anti-abuse, and agent UX
- **Dual-rail payment testing** — x402 + MPP in parallel with cross-rail price validation
- **Full MCP protocol validation** — initialize, tools/list, tools/call, resources/list, prompts/list, version negotiation
- **402 challenge validation** — every tool checked for correct payment challenge fields (payTo, network, asset, amount)
- **Payment security** — replay attacks, race conditions, double-spend (RED only on more than one charged delivery or distinct receipt; dedup replays are allowed; 8.2 pays with its own `date` argument so the 2-minute dedup window cannot swallow its payment, and an all-replay run reports INCONCLUSIVE (INFO), not red - T-0717), amount manipulation, stale challenges
- **Declared tool safety hints** (P36) — the suite checks the `readOnlyHint` / `destructiveHint` each listed tool declares against its name, description and input schema, statically, and never calls a tool to do so. Rules: [docs/ADDING-PHASES.md](docs/ADDING-PHASES.md#annotation-honesty-p36-t-0858)
- **Advanced security** — SSRF, timing attacks, CORS, header injection, fuzz testing, response analysis
- **Payment bypass prevention** — replay, double-spend 100x, signed underpayment, cache leak, MCP session abuse, cross-rail nonce
- **Resilience testing** — brute force, SSL/TLS cipher/cert validation, enumeration, error cascade
- **Load testing** — ramp-up stress, latency percentiles (p50/p95/p99), sustained load
- **Tool discovery** — discover_tools prompt validation, stemming, category enumeration, abuse testing
- **Platform features** — usage analytics, tool quality index, batch API, cross-feature validation
- **Agent experience** — zero-knowledge bootstrap, description quality, error actionability, E2E lifecycle
- **Provider health map** — per-provider status and latency tracking
- **Universal** — works with ANY MCP server, not just APIbase
- **Scoring** — 0-100 score with A+/A/B/C/D/F grade
- **CI-ready** — GitHub Actions with TruffleHog, Gitleaks, CodeQL, npm audit
- **Zero build** — plain Node.js, no TypeScript compilation needed

## Quick Start

```bash
git clone https://github.com/whiteknightonhorse/mcp-protocol-tester.git
cd mcp-protocol-tester
npm install
cp .env.example .env
# Edit .env with your server URL (and, only to spend, a wallet key)
npm test
```

`npm test` runs every phase with zero spend: `.env.example` ships `SKIP_PAYMENTS=true`, no `PHASES` filter and an empty `API_KEY`. `SKIP_PAYMENTS=false` spends in every phase whose Cost column is not $0 (the list is in the phase table below and in [docs/PHASES.md](docs/PHASES.md)).

## Usage

```bash
# All phases (zero spend while SKIP_PAYMENTS=true)
npm test

# Dry run — no real payments, tests challenges and security only
npm run test:dry

# Fast mode — discovery + infrastructure + MCP only
npm run test:fast

# Security audit (basic + payment + advanced + resilience)
npm run test:security

# Payment tests only
npm run test:payments

# Custom server
API_BASE_URL=https://my-server.com npm test

# Specific phases
PHASES=0,1,7,8,9,10 npm test

# Load test with 10 concurrent requests
CONCURRENCY=10 npm test
```

## Scoring

| Grade | Score   | Meaning                                  |
|-------|---------|------------------------------------------|
| A+    | 97-100  | Production-ready, all protocols verified |
| A     | 93-96   | Excellent, minor recommendations         |
| A-    | 90-92   | Very good, few non-critical issues       |
| B+    | 87-89   | Good, some improvements needed           |
| B     | 83-86   | Functional, recommendations available    |
| B-    | 80-82   | Acceptable, notable gaps                 |
| C     | 70-79   | Basic functionality, significant gaps    |
| D     | 60-69   | Critical issues found                    |
| F     | <60     | Major failures, not production-ready     |

> **Note:** Any CRITICAL (500) server error automatically caps the grade at D. Skipped phases score 0%.
>
> **The score is a trend metric; the VERDICT gates.** A run can score 100 and still FAIL (standing reds, blocked money checks, a truncated catalog). The rules are stated once in [docs/SCORING.md](docs/SCORING.md#verdict-layer-e1-read-this-first).

## Phases

One numbering: file prefix = `PHASES` value = report label. The table below and [docs/PHASES.md](docs/PHASES.md) (files, weights, what each phase tests) are generated by `npm run phases:doc` from `src/index.js` and `src/lib/reporter.js`; `npm test` runs `phases:check` first and fails on drift. P24 (documentation truth): red means the site contradicts the code.

<!-- phases:begin (generated by npm run phases:doc, do not edit) -->
| Phase | Name | Cost |
|-------|------|------|
| P0 | Discovery | $0 |
| P1 | Infrastructure | $0 |
| P2 | MPP Challenges | $0 |
| P3 | x402 Challenges | $0 |
| P4 | MCP Protocol | ~$0.001 |
| P5 | MPP Payments | ~$0.01 |
| P6 | x402 Payments | ~$0.05 |
| P7 | Basic Security | $0 |
| P8 | Payment Security | ~$0.01 |
| P9 | Advanced Security | $0 |
| P10 | Resilience | $0 |
| P11 | Load Test | $0 |
| P12 | Provider Health | $0 |
| P13 | Cache & Simulation | $0 |
| P14 | Discover Tools | $0 |
| P16 | Platform Features | $0 |
| P17 | Agent Experience | $0 |
| P18 | Payment Bypass | ~$0.01 |
| P19 | CDP Facilitator | $0 |
| P20 | Moderation E2E | ~$0.001 |
| P21 | Appeals | $0 |
| P22 | Balance Rail | varies |
| P23 | Devices | $0 |
| P24 | Docs/Catalog Truth | $0 |
| P25 | Time Promises | ~$0.001 |
| P26 | Coverage Parity | $0 |
| P27 | Storefront Surface | $0 |
| P28 | Shop Order Flow | $0 |
| P29 | Subscriptions | $0 |
| P32 | Webhook Signature | $0 |
| P34 | Legal 428 Gate | $0 |
| P35 | Shop Paid E2E | $0.02-0.05 |
| P36 | Annotation Honesty | $0 |

Phases that can spend (Cost not $0): P4, P5, P6, P8, P18, P20, P22, P25, P35. What each phase tests, its file and weight: [docs/PHASES.md](docs/PHASES.md).
<!-- phases:end -->

P18 now carries 19 checks (9 older ones plus the x402 negative matrix 18.N1-18.N10: payTo, asset, network, validity window, signer and signature mutations, and wallet sign-in domain, nonce replay and age). Cost is unchanged (~$0.01, only the one valid flow spends); every N-check must be refused, and a 200 is RED. Details: [docs/PHASES.md](docs/PHASES.md).

The moderation, balance and device phases (P20, P22, P23, P25) need an operator-provisioned
sacrificial/test identity (`MODERATION_TEST_API_KEY`, `BALANCE_RAIL_TEST_KEY`,
`DEVICE_TEST_API_KEY` — see `.env.example`) and SKIP cleanly without one;
they never fall back to the primary `API_KEY`.

**First-party daily purchase (P35, $0.05/day cap, wallet listed as internal).** P35 buys the $0.01 `__apibase_test` SKU of the demo shop `apibase-demo` once on x402 (Base) and once on MPP (Tempo) with the tester's own wallet, checks delivery on the order view (`tx_hash`, payer `fulfillment`, `events[]` PAID then delivered), that the Base USDC Transfer log payer is the tester wallet, that a repeat without payment answers `already_placed` and a replay of the signed payment creates no second order (the wallet balance moves once), and the cancel of an unpaid quote. The target shop is `E2E_SHOP_SLUG` (default `apibase-demo`). The shop pay response carries no `X-APIbase-Receipt` yet, so the phase asserts nothing on receipts and records the receipt id in the ledger only if the header appears. It spends only with `SKIP_PAYMENTS=false` **and** `E2E_SHOP_PAID=true`, and only while the signer is listed in APIbase `config/autopilot/internal-wallets.json` on `main` (checked every run; otherwise the phase is SKIP with the reason). The planned spend is checked against the $0.05 cap before the first payment and again after the run; each run appends `spent_usd` per rail to `reports/spend-YYYYMM.tsv`. The `shop.order.paid` webhook delivery is not checked by P35 (it needs a public receiver and the merchant key); the report lists it as a recommendation.

**Total estimated cost** with `SKIP_PAYMENTS=false`: ~$0.07 per full run; $0 with `SKIP_PAYMENTS=true` (the shipped default) (plus a few tenths of a cent
more once the sacrificial-key phases are provisioned). The P6 receipt-retrieve check (T-0678) reuses an existing P6 paid call and the retrieve is free, so the total is unchanged.

## Environment Variables

| Variable          | Required | Default                             | Description                          |
|-------------------|----------|-------------------------------------|--------------------------------------|
| `API_BASE_URL`    | Yes      | `https://apibase.pro`               | Target server base URL               |
| `MCP_SERVER_URL`  | No       | `{API_BASE_URL}/mcp`                | MCP endpoint URL; the default `tools/list` of this URL is checked by P4 (4.L1) and the session checks |
| `CATALOG_VIEW` | No | `full` on apibase.pro, no `view` parameter elsewhere | `view` sent by P0 to `GET /api/v1/tools` (`full`, `compact` or `none`); the plain request returns compact rows |
| `MCP_FULL_LIST_URL` | No     | on apibase.pro `{MCP_SERVER_URL}?tools=all`, elsewhere `MCP_SERVER_URL` | MCP URL whose `tools/list` is the full catalogue; P4 fingerprint checks (4.F1, 4.F4, 4.F6), P16 16.22 and P36 read it in their own session (no `tools/call`) |
| `API_KEY`         | No       | (none)                              | Leave empty for unauthenticated probing; set only for authenticated checks |
| `PRIVATE_KEY`     | No*      | (none)                              | Wallet private key for payments      |
| `CONCURRENCY`     | No       | `5`                                 | Parallel requests in load test       |
| `SKIP_PAYMENTS`   | No       | `false` in code, `true` in the shipped example file | `true`: no wallet is loaded and no phase spends |
| `PHASES`          | No       | unset = all phases                  | Comma-separated phase numbers        |
| `MAX_TOOLS`       | No       | `0` (all)                           | Max tools to test (0 = unlimited); a value above 0 truncates the catalog and makes the verdict FAIL |
| `TIMEOUT_MS`      | No       | `30000`                             | Per-request timeout in ms            |
| `MAX_USDC_BUDGET` | No       | `0.25`                              | Spending cap per protocol            |
| `E2E_SHOP_PAID`   | No       | unset                               | `true` lets P35 spend (needs `SKIP_PAYMENTS=false`); anything else: P35 runs quote and cancel only |
| `E2E_SHOP_SLUG`   | No       | `apibase-demo`                      | Merchant slug the shop phases (P28, P29, P35) target |
| `E2E_MERCHANT_KEY`| No       | (none)                              | Reserved for the future webhook-delivery card; no phase reads it today |
| `TERMS_TEST_SHOP_SLUG` | No  | `tester-terms-pending`              | Never-activated fixture merchant P34.2 probes for the 428 terms gate; registered once by the tester wallet if missing, never activated |
| `TERMS_TEST_CONTACT_EMAIL` | No | `tester-terms-pending@apibase.pro` | Contact e-mail used only when P34 registers the fixture merchant |
| `ANNOTATION_EXTRA_MCP_URLS` | No | unset (on apibase.pro: the storefront list P27 uses) | Comma list of extra MCP URLs whose `tools/list` P36 checks, next to `MCP_SERVER_URL`; set empty to check only `MCP_SERVER_URL` |
| `WALLET_FLOOR_USD` | No      | `1.50`                              | P5/P6 print `wallet-balance:` for both rails and warn below this floor; below the per-run need (0.035 Tempo, 0.030 Base) the phase is BLOCKED(wallet-empty) |

> \* `PRIVATE_KEY` is required by every phase whose Cost column is not $0. The same key works on both Base and Tempo chains.

## Testing Your Own MCP Server

1. Your server must support MCP protocol (Streamable HTTP at `/mcp`)
2. For payment tests: server must return HTTP 402 with payment challenge
3. Set `API_BASE_URL` in `.env` to your server
4. Optional: set `PRIVATE_KEY` for real payment tests
5. Run `npm test`

### Minimum server requirements for each phase:

| Phase | Server must support                                                           |
|-------|-------------------------------------------------------------------------------|
| P0    | `GET /api/v1/tools?view=full` (+ the compact default once) + `/.well-known/mcp.json` |
| P1    | `GET /health/ready`                                                           |
| P2    | HTTP 402 with `WWW-Authenticate: Payment` header                              |
| P3    | HTTP 402 with x402 JSON body and PAYMENT-REQUIRED header carrying the same offer |
| P4    | MCP Streamable HTTP (`POST /mcp`) with initialize, tools/list (default list; fingerprint checks read the full list), tools/call |
| P5    | MPP payment verification via `mppx` (server-side `mppx` >= 0.13.5 recommended; clients >= 0.6.16 supported, 0.8.19 tested as the legacy lane) |
| P6    | x402 payment verification via `@x402/core`                                    |
| P7-P10| Standard REST API (any MCP server)                                            |
| P11   | Any HTTP endpoint                                                             |
| P12   | `POST /api/v1/tools/{id}/call`                                                |
| P13   | REST + MCP endpoints                                                          |
| P14   | `apibase.discover` tool and `GET /api/v1/discover`; MCP `prompts/get` `discover_tools` as the compatibility check; `categories_count` in `/.well-known/mcp.json` |
| P16   | Platform tools: `account.usage`, `platform.tool_quality`, `platform.call_batch` (16.22 reads the full MCP list) |
| P17   | `.well-known/*` discovery, MCP session, tool descriptions, error messages      |

## Reports

Reports are saved to `reports/` directory (git-ignored). Each run creates:

- `dual-rail-report-YYYYMMDD_HHMMSS.txt` — human-readable text
- `dual-rail-report-YYYYMMDD_HHMMSS.json` — machine-readable JSON

### JSON report structure:

```json
{
  "timestamp": "2026-03-27T09:00:00.000Z",
  "server": "https://apibase.pro",
  "score": 85,
  "grade": "B",
  "assertions": { "total": 920, "pass": 890, "fail": 30 },
  "financial": { "x402": 0.05, "mpp": 0.01 },
  "errors": [],
  "recommendations": [],
  "failures": []
}
```

## Payment Protocols

### x402 (USDC on Base)

Standard HTTP 402 payment protocol. Client sends request, gets 402 with payment requirements (`accepts` array with `network`, `asset`, `payTo`, `scheme`, `amount`), signs USDC transfer on Base chain, retries with `X-Payment` + `PAYMENT-SIGNATURE` headers.

**Validation:** P3 checks every tool's 402 response for correct `payTo` address, `network` (eip155:8453), `asset` (USDC contract), and reasonable `amount`. Multi-accept entries are all validated. P3 also grades each carrier of the 402 (header, body) and fails when they disagree; P17 checks that resource.url is an absolute https URL.

### MPP (USDC on Tempo)

Machine Payments Protocol by Stripe/Tempo. Client sends request, gets 402 with `WWW-Authenticate: Payment` header containing challenge (id, realm, method, intent, request, expires), signs payment on Tempo chain via `mppx` SDK, retries with `Authorization: Payment <credential>`.

**Validation:** P2 checks every tool for correct `recipient`, `chainId` (4217), and reasonable `amount`. P8 validates cross-rail price consistency (x402 vs MPP amounts must match).

Both protocols can coexist on the same server — this tester verifies both work correctly and consistently.

## Security

### This tool is safe to use

| Check | Status | How |
|-------|--------|-----|
| **No hardcoded secrets** | Verified on every commit | [TruffleHog](https://github.com/trufflesecurity/trufflehog) + [Gitleaks](https://github.com/gitleaks/gitleaks) scan |
| **No code vulnerabilities** | Verified on every commit | [GitHub CodeQL](https://codeql.github.com/) static analysis |
| **No dependency vulnerabilities** | Weekly scan | `npm audit --omit=dev --audit-level=high` (fails the job on high or critical; unfixable advisories only via a dated allowlist, see [CI Scanners](docs/SECURITY.md#ci-scanners)) |
| **No data exfiltration** | Verified on every commit | Custom scan for eval(), child_process, suspicious fetch calls |
| **No secret logging** | Verified on every commit | Grep for console.log with env vars |
| **Private keys stay local** | `.env` in `.gitignore` | Keys never leave your machine |
| **No telemetry** | By design | Zero analytics, zero tracking, zero external calls except target server |
| **Open source** | MIT license | Full source code available for audit |

### What this tool tests on YOUR server

| Category | Tests | What it looks for |
|----------|-------|-------------------|
| **Payment Replay** | 5 | Reused payment signatures (same tool, cross-tool, modified body) |
| **Double-Spend** | 2 | 10 + 100 parallel requests with same payment |
| **Amount Manipulation** | 8 | Zero, negative, underpay, tampered payTo, float precision, integer overflow (2^64), off-by-one (999 vs 1000), wrong network (testnet→mainnet) |
| **SSRF** | 7 | AWS/GCP metadata, localhost, file://, IPv6 `[::1]`, octal `0177.0.0.1`, decimal `2130706433` |
| **Timing Attacks** | 2 | Valid vs invalid key timing differential |
| **CORS** | 5 | Evil origin, null origin, preflight with credentials, subdomain confusion, expose-headers audit |
| **Header Injection** | 4 | CRLF in auth, 64KB header, Host override, request smuggling (CL+TE) |
| **Fuzz** | 5 | Null bytes, unicode, JSON bomb, prototype pollution, MAX_SAFE_INTEGER |
| **XXE/SSTI** | 4 | XML entity injection, template injection `{{7*7}}`, `${7*7}`, `<%= %>` |
| **Brute Force** | 3 | 50 random keys, XFF bypass, lockout recovery |
| **IP Spoofing** | 5 | X-Real-IP, X-Client-IP, CF-Connecting-IP, True-Client-IP, Forwarded |
| **SSL/TLS** | 4 | Protocol version, cipher strength, certificate expiry, TLSv1.1 rejection |
| **Enumeration** | 4 | Uniform errors, hidden endpoints (+10 paths), tool ID injection, path traversal |
| **Response Analysis** | 4 | Stack trace leaks, X-Powered-By, Server header, internal path leakage |
| **MCP Session** | 4 | Payment enforcement, batch abuse, session fixation, oversized payload |
| **Cache** | 4 | Cross-key leak, cache headers, cache poisoning (X-Forwarded-Host), cache key collision |
| **Signed Underpayment** | 1 | Valid signature with tampered amount |
| **Cross-Tool Price** | 1 | Cheap tool payment used for expensive tool |
| **Cross-Chain Replay** | 2 | Tempo nonce as x402, cross-chain payment proof |
| **Double-Spend 100x** | 1 | 100 parallel requests with single payment; RED only on more than one charged success (T-0526 dedup replays are counted separately) |
| **Replay After Delay** | 1 | Same payment replayed after 30 seconds |
| **Expired Challenge** | 1 | Payment with maxTimeoutSeconds=0 |
| **Proto Pollution** | 1 | `__proto__.isPaid=true` bypass attempt |
| **HTTP Method Override** | 3 | X-HTTP-Method-Override, X-HTTP-Method, X-Method-Override |
| **Content-Type Bypass** | 3 | text/plain, text/xml, multipart with payment check |
| **WebSocket Bypass** | 1 | Upgrade: websocket to bypass HTTP payment middleware |
| **Chunked Encoding** | 1 | Transfer-Encoding: chunked to bypass payment check |
| **Burst Attack** | 1 | 50 unpaid requests in 100ms — none should return 200 |
| **Nonce Entropy** | 2 | Challenge nonce uniqueness + minimum length (≥20 chars) |
| **Session Entropy** | 1 | Session IDs >= 128-bit, unpredictable |
| **Rate Limit** | 1 | Per-key not per-IP (one abuser doesn't block others) |
| **Batch Injection** | 2 | Recursive batch, path traversal in tool_id |
| **ReDoS** | 1 | 50K-char input within 5s timeout |
| **CDP Facilitator** | 16 | PayAI/CDP health, wallet consistency, network/USDC/version, Bazaar, facilitator TLS |
| **Price Consistency** | 10 | Catalog price matches 402 challenge for 10 tools |

### Verify yourself

```bash
# Check for secrets in code
node scripts/secret-gate.js .github/secret-allowlist.json src scripts
# Should exit 0: only the public chain values listed with proof in .github/secret-allowlist.json

# Check for eval/exec
grep -rn "eval(\|child_process\|\.exec(" --include="*.js" src/
# Should return: no matches

# Check what HTTP endpoints are called
grep -rn "fetch\|http\." --include="*.js" src/lib/
# Should only reference: config.apiUrl, config.apiBaseUrl, config.mcpServerUrl,
# facilitator.payai.network, rpc.tempo.xyz
```

> **Warning:** Never commit your `.env` file. Never share your `PRIVATE_KEY`.

See [docs/SECURITY.md](docs/SECURITY.md) for details on what the security test phases cover.

## Project Structure

```
mcp-protocol-tester/
├── src/
│   ├── index.js                   # Main entry point / CLI
│   ├── phases/                    # one file per phase, see docs/PHASES.md
│   ├── lib/
│   │   ├── config.js              # dotenv + env loader
│   │   ├── http.js                # HTTP client with timeout + provider delays
│   │   ├── mpp-client.js          # MPP client wrapper (mppx 0.13.5 + legacy 0.8.19 lane)
│   │   ├── mpp-pay.js             # manual credential flow + `mppx validate` child process
│   │   ├── x402-client.js         # x402 payment wrapper (@x402/core)
│   │   ├── mcp-client.js          # MCP JSON-RPC session handler
│   │   ├── scoring.js             # Score/grade calculator
│   │   └── reporter.js            # Report formatter (txt + json) + weights
│   └── utils/
│       └── assert.js              # Body builders (30+ heuristics), 70+ known params
├── reports/                       # Generated reports (git-ignored)
├── docs/
│   ├── SCORING.md                 # Scoring methodology
│   ├── ADDING-PHASES.md           # How to add test phases
│   └── SECURITY.md                # Security test details
├── .github/workflows/
│   ├── security-audit.yml         # TruffleHog + Gitleaks + CodeQL + npm audit + custom scans
│   └── ci.yml                     # Syntax check + dry run on Node 18/20/22
├── .env.example                   # Template (no real keys)
├── .gitignore
├── package.json
├── LICENSE                        # MIT
└── README.md
```

## Contributing

PRs welcome! See [docs/ADDING-PHASES.md](docs/ADDING-PHASES.md) for how to add new test phases.

## License

MIT
