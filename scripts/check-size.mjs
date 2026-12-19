#!/usr/bin/env node
// Zero-dependency bundle-size gate. Measures every published subpath's ESM
// bundle (raw + brotli-compressed) and fails when any subpath exceeds the
// hard-coded budget below.
//
// Why zero deps: this library ships `"dependencies": {}` on purpose. The
// CI/release runner must stay free of third-party tooling so a compromised
// devDep cannot tamper with the bundle before `pnpm publish`. `node:zlib`'s
// brotli matches what npm/CDN compression produces on the wire.

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants } from 'node:zlib'

import { openPackage } from './package-under-test.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// The tarball when PACKAGE_TARBALL names one, the working tree's `dist/` otherwise.
const PACKAGE = openPackage(ROOT)

// Budgets are in bytes (KiB units, `n * 1024`) measured against the brotli'd
// .mjs bundle — what a consumer's bundler/CDN ships. Brotli, not gzip, to match
// real wire compression. The .mjs ships UNMINIFIED with JSDoc on purpose:
// readable stack traces inside a consumer's node_modules outweigh a few KB on a
// backend lib. These are bloat tripwires (catch a peer dep leaking into the
// bundle), not hard design ceilings — raise them with a note when real growth
// is legitimate; tighten them when the artifact shrinks.
//
// Calibration: final for the shipped surface (email + OTP channels, services,
// reference providers, multi-tenant + audit, React hooks). Current brotli
// headroom: server ~15.5/30 kB, shared ~0.8/4 kB, react ~1.7/8 kB. The budgets
// sit roughly 2x over the real artifact so a peer dep leaking into the bundle
// trips the gate well before it ships; revisit when the SMS/Push channels land.
// Server and observability budgets: a byte count that follows the measured artifact, a few tens of
// bytes above it, rather than a margin set ahead of it; the other budgets keep the margin the
// calibration above describes.
// The .mjs ships unminified with JSDoc, so every line of runtime code and every contract case
// counts in full. A budget is re-derived from the artifact of the change that needs it, and not
// raised ahead of it.
// Budgets: server 81_611 B, testing 12_825 B, push entry 9_243 B, push/fcm 10_406 B, push/apns 10_734 B and
// observability 3_956 B, admin 9_355 B follow the measured artifact. The push entry is 30 B over its artifact (9_213 B);
// push/fcm and push/apns are 3 B and 2 B over theirs (10_403 and 10_732 B).
// A budget changes only with the owner's approval.
// Observability 3_956 B is the measured 3_926 B plus 30 B: the timer bound the readiness check shares with the providers, and the readiness check keeps its verification in the registry that ./admin reads, so a provider is probed once for both, and it holds each window to a positive safe integer, the option named in the error.
// Admin 9_355 B is the measured 9_325 B plus 30 B: the test send, its two slot stores, the throttle key and the dispatch gate with its unknown-outcome mapping.
// Server 81_611 B is the measured 81_581 B plus 30 B: the conditional delete of a preference row, its retry, and the reload that tells an applied write from a lost one. Before it, 81_025 B was the measured 80_995 B plus 30 B: the warning for a certificate check that is off, with its closed event, the push token check that refuses the characters the store refuses, the test marks of a template send, its dispatch hook, its audit purpose and the purpose check of a caller-rendered send, the subject of a template send, the three error codes, and the comments that state each constraint.
// Testing 12_825 B is the measured 12_795 B plus 30 B: the preference store contract cases for the conditional delete. Before it, 12_531 B was the measured 12_507 B plus 24 B: the push device store contract cases for two users racing on one token and for ill-formed tokens, with the rendering of a refusal that shows the token was not carried. The log reader contract cases, the exact message each broken reader must produce, a walk that survives a cyclic value and stops at a depth, and the cases for equal timestamps, a blank tenant id and a cursor taken to another list stay inside it.
// Testing 9_803 B is 30 B over 9_773 B: the push device store contract cases for the write guards.
// Testing 5_671 B is 30 B over 5_641 B: the contract case for consecutive versions.
const BUDGETS = [
  { name: 'server (NestJS module)', path: 'dist/server/index.mjs', brotli: 81_611 },
  { name: 'shared (types + constants)', path: 'dist/shared/index.mjs', brotli: 4 * 1024 },
  { name: 'react (hooks)', path: 'dist/react/index.mjs', brotli: 8 * 1024 },
  { name: 'testing (storage contract)', path: 'dist/testing/index.mjs', brotli: 12_825 },
  { name: 'push (reference adapters)', path: 'dist/push/index.mjs', brotli: 9_243 },
  { name: 'push/fcm (FCM adapter)', path: 'dist/push/fcm/index.mjs', brotli: 10_406 },
  { name: 'push/apns (APNs adapter)', path: 'dist/push/apns/index.mjs', brotli: 10_734 },
  {
    name: 'observability (metrics, spans, health)',
    path: 'dist/observability/index.mjs',
    brotli: 3_956
  },
  { name: 'admin (operator reads)', path: 'dist/admin/index.mjs', brotli: 9_355 }
]

const fmt = (n) => `${(n / 1024).toFixed(2)} kB`

const BROTLI_OPTS = {
  params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY }
}

let failed = 0
const rows = []

for (const { name, path, brotli: limit } of BUDGETS) {
  const abs = resolve(PACKAGE.root, path)
  // Read directly and handle the read error — no stat-then-read check, which
  // would be a TOCTOU file-system race (CodeQL js/file-system-race).
  let raw
  try {
    raw = readFileSync(abs)
  } catch {
    console.error(
      PACKAGE.tarball
        ? `Missing build artifact: ${path} is not in ${PACKAGE.tarball}`
        : `Missing build artifact: ${path} — run \`pnpm build\` first.`
    )
    process.exit(2)
  }
  const compressed = brotliCompressSync(raw, BROTLI_OPTS).length
  const ok = compressed <= limit
  if (!ok) failed += 1
  rows.push({ name, raw: raw.length, brotli: compressed, limit, delta: compressed - limit, ok })
}

const pad = (s, n) => String(s).padEnd(n)
const padL = (s, n) => String(s).padStart(n)

console.log('')
console.log(
  `  ${pad('Subpath', 38)}${padL('Raw', 12)}${padL('Brotli', 12)}${padL('Budget', 12)}  Status`
)
console.log(`  ${'-'.repeat(38)}${'-'.repeat(12)}${'-'.repeat(12)}${'-'.repeat(12)}  ------`)
for (const r of rows) {
  const status = r.ok ? 'PASS' : `FAIL +${fmt(r.delta)}`
  console.log(
    `  ${pad(r.name, 38)}${padL(fmt(r.raw), 12)}${padL(fmt(r.brotli), 12)}${padL(fmt(r.limit), 12)}  ${status}`
  )
}
console.log('')

if (failed > 0) {
  console.error(`${failed} subpath(s) exceeded the brotli budget.`)
  process.exit(1)
}
