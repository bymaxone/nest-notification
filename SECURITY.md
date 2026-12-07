# Security Policy

`@bymax-one/nest-notification` ships transactional notification primitives — one-time
passwords, multi-tenant key isolation, and an audit trail — that downstream applications
rely on for verification and account-security flows. We take vulnerability reports
seriously and triage them ahead of feature work.

## Supported versions

Only the most recent minor release receives security fixes.
Every earlier version is unsupported: if you run one, upgrade to the latest release.

| Version             | Status                              |
| ------------------- | ----------------------------------- |
| Most recent minor   | ✅ Active — receives security fixes |
| Any earlier version | ❌ Not supported — upgrade          |

## Reporting a vulnerability

**Do not report security issues through public GitHub Issues, Discussions, or pull
requests.** Public reports give attackers a window between disclosure and patch deployment.

Use GitHub **Private Vulnerability Reporting**, which is enabled on this repository:

➡️ [Open a private security advisory](https://github.com/bymaxone/nest-notification/security/advisories/new)

If you cannot use the GitHub form (e.g., you do not have an account), email
**support@bymax.one** with `[security] @bymax-one/nest-notification` in the subject line.

### What to include

A useful report contains:

- A clear description of the vulnerability and its impact (CIA triad — confidentiality,
  integrity, availability)
- Step-by-step reproduction against the latest release
- The affected subpath (`.`, `./shared`, `./react`, `./testing`)
- A suggested fix or mitigation, if you have one
- Whether you would like to be credited in the published advisory (and how — name, handle,
  affiliation)

### Response timeline

| Phase                                   | Target                                |
| --------------------------------------- | ------------------------------------- |
| Acknowledgement of receipt              | within **72 hours**                   |
| Initial assessment and severity rating  | within **7 days**                     |
| Coordinated fix for **Critical / High** | within **90 days** of acknowledgement |
| Coordinated fix for **Medium / Low**    | best effort, tracked in advisory      |

We follow [coordinated vulnerability disclosure](https://en.wikipedia.org/wiki/Coordinated_vulnerability_disclosure)
and publish the advisory only after a fixed version is on npm, unless active exploitation
forces an earlier publication. Reporters are credited in the GitHub Security Advisory and
the CHANGELOG entry unless they request anonymity.

## In-scope vulnerabilities

The following classes are explicitly in scope:

- **OTP generation weaknesses** — predictable or biased codes, use of a non-CSPRNG, lost
  entropy, or leading-zero loss that shrinks the keyspace.
- **Timing attacks on code comparison** — any path where OTP verification short-circuits
  on a per-character basis instead of using a constant-time comparison.
- **Attempt / cooldown bypass** — circumventing `maxAttempts` or the resend cooldown via a
  race condition (non-atomic read-modify-write on the store).
- **Multi-tenant isolation breaks** — a path where one tenant's OTP, cooldown, or
  verification can touch another tenant's, or recipient enumeration from store keys.
- **Audit tenant forgery** — `NotificationAuditInterceptor` filing an entry under a
  `tenantId` the caller sent, instead of what `tenantIdResolver` returned or `''`. The
  resolver enforces nothing else: which tenant a caller may act for is the application's
  check.
- **Audit / log leakage** — an OTP code, full recipient, or stack trace reaching an audit
  entry, console line, or error message.
- **Supply-chain integrity** — compromised dependency, malicious typosquat, tampered
  release artifact, or a missing/invalid provenance attestation.
- **CodeQL `security-extended` alerts** — anything the automated scan surfaces in the
  Security tab.

## Threat model: same-process code

Code that runs in the same process as this library is trusted, as it is in Node itself. The
realm guards around the OTP verdict, the email providers and the readiness check (the baseline
of built-ins, the pinned awaits, the boxed host values) are best-effort hardening against
accidental or hostile objects handed in by a consumer's own adapters. They are not a security
boundary against code that can already patch built-ins, and a report that needs such code is
out of scope.

The application must keep `Object.prototype` clean. A key planted or locked there while a send
runs can end the process inside Node or Nodemailer; Node's
[security policy](https://github.com/nodejs/node/blob/main/SECURITY.md#prototype-pollution-attacks-cwe-1321)
(CWE-1321) leaves preventing that to the application. Replacing `Object.prototype.toString`
during a send with something that is not a function, which throws inside Nodemailer where it
formats an error, is the same act and is outside this threat model.

Known limits: the first `import()` of an optional peer is awaited unpinned; a throwing
`setTimeout` or `addEventListener` planted by same-process code can end a send in an unhandled
rejection; and the realm-root check compares a fixed list of built-ins, so two kinds of change
pass it:

- **A global outside that list.** `Date.now` (OTP expiry, the cooldown, the readiness TTL) is read
  live on purpose, so fake timers keep working. The `./testing` contract and the `./react` hooks
  run no check and read `Promise` live.
- **A host getter between a check and the next read.** The check runs before a step, not on
  every read inside it, so an accessor of the host that answers differently the second time it is
  read, or a built-in replaced and restored inside one synchronous call, is not seen.

## Out of scope

These are not vulnerabilities in `@bymax-one/nest-notification` itself:

- Issues only reproducible in pre-`1.0.0` versions.
- Vulnerabilities inside a **consumer-supplied** `IEmailProvider`, `IOtpStorage`,
  `IEmailTemplateRenderer`, or `INotificationLogRepository` implementation — those are the
  consumer's code.
- Misconfigurations in the **consuming application** (a `tenantId` taken from the request
  and not authenticated, a weak/shared Redis instance, missing transport TLS) unless they
  reproduce with the documented default configuration.
- Issues in optional peer dependencies (`ioredis`, `resend`, `react`, …) when the upstream
  maintainer has already accepted them or when the dependency is not exercised by the
  library.
- Self-XSS, social engineering, or denial of service via legitimate authenticated load.
- Theoretical attacks without a practical demonstration (e.g., a SHA-256 preimage).

## Security best practices for consumers

- Pass every service call a `tenantId` your application authenticated, never one taken
  from the request body.
- Apply `NotificationAuditInterceptor` to the handlers that dispatch, and set
  `global.tenantIdResolver`: without it, and outside HTTP, an entry has `tenantId: ''`
  and the caller's value is only in `metadata.claimedTenantId`. Do not attribute by it.
- Set `audit.maskRecipient` to minimize recipient PII before it is persisted.
- Pin the package to an exact version in production, verify the publish provenance
  (`npm audit signatures`), and subscribe to this repository's security advisories.
- Keep your OTP store (Redis) on a private network with authentication and TLS — the
  SHA-256 keys protect recipient privacy, but the values still carry live codes under TTL.

## Acknowledgements

We are grateful to the security community and to every reporter who takes the time to
investigate and disclose responsibly.
