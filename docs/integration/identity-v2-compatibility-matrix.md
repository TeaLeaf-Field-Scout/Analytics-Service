# Analytics-to-Central Identity v2 Compatibility Matrix (Stage A)

**Status:** Reconciled (Isolated / Not Wired into `AppModule`)  
**Target Module:** `backend/` (`src/analytics/infrastructure/{jwks-rs256-verifier.ts,identity-v2-evaluator.ts}`, `src/analytics/application/exact-pair-authorization.ts`, `src/analytics/presentation/report-error.filter.ts`)  
**Live Production Wiring:** **DISABLED** (no live JWKS fetch, no live Identity v2 HTTP calls, no `AppModule` binding)

> **Non-Assumption Notice:** Analytics does **not** independently finalize Identity-owned JWT claims, `sub` semantics, S2S authentication, or session revocation SLAs. Every item marked **PENDING** requires authoritative confirmation from the Central Identity owner / Team Leader Senuthi before live wiring begins.

---

## 10-Point Compatibility Matrix

| # | Requirement Area | Current Isolated Implementation | Status | Owner Confirmation Required |
| --- | --- | --- | --- | --- |
| **1** | **JWT signing algorithm (`RS256`), JWKS discovery & key rotation** | `JwksRs256Verifier` enforces a strict `RS256` allowlist (rejects `HS256`, `none`, `RS384`, `RS512`, `ES*`), rejects embedded header params (`jwk`, `jku`, `x5u`, `x5c`), requires non-empty `kid`, and requires exactly **1** matching RSA `use='sig'` key from `jwksProvider`. Uses Node built-in `node:crypto` only. | **PARTIAL (Isolated)** | **PENDING:** Live JWKS discovery URL, cache TTL, refresh-on-unknown-`kid` rate limiting, and overlapping key-rotation window from Central Identity. |
| **2** | **Exact required JWT claims** | Currently validates: `iss`, `aud`, `exp`, `nbf`, `sub`, `role`, `sid` (all non-empty / finite numbers; default `clockSkewSeconds = 30`, bounded `0..120`). | **PARTIAL (Isolated)** | **PENDING:** Authoritative Identity v2 JWT claim specification (whether `iat`, `jti`, `companyUserId`, or token-version claims are mandatory or optional). |
| **3** | **Issuer (`iss`) and audience (`aud`) configuration** | Strict equality check on `iss`; exact string equality or non-empty string-array membership on `aud`. Constructor throws `RangeError` if `issuer` or `audience` is empty. | **READY (Config Pending)** | **PENDING:** Exact per-environment `iss` and `aud` values for staging and production (`analytics-service` audience URI). |
| **4** | **Internal UUID vs. public Company User ID (`USR-*`) semantics** | `jwks-rs256-verifier.ts` line `38` currently matches `SUBJECT_PATTERN = /^USR-[A-Za-z0-9_-]+$/`. **Do NOT assume production JWT `sub` carries `USR-*`.** | **BLOCKED — NO ASSUMPTION** | **PENDING (Critical):** Confirm whether JWT `sub` carries an internal UUID (with `USR-*` in a separate claim such as `publicUserId` / `companyUserId`) or carries `USR-*` directly. Update `SUBJECT_PATTERN` only after written confirmation. |
| **5** | **Canonical user (`USR-*`), estate (`EST-*`), and division (`DIV-*`) identifiers** | Analytics APIs, SQL tables, and authorization pairs use opaque public identifiers only (`USR-*`, `EST-*`, `DIV-*`). `validateExactPairs` rejects empty IDs, unknown estates/divisions, ambiguous division IDs, or parent mismatches (`division.estateId !== estateId`) with `503`. | **READY (Isolated)** | **PENDING:** Confirm exact regex/length constraints and casing guarantees across Central Identity, Estates/Divisions directory, Capture, Review, and Cases. |
| **6** | **Session validation (`sid`) and immediate revocation** | `JwksRs256Verifier` requires non-empty `sid`. `evaluateDashboardAuthority` enforces `revoked === false` and `expiresAt > Date.now()`, returning `401 AUTHENTICATION_REQUIRED` on expired/revoked sessions. JWT-only trust is explicitly prohibited. | **PARTIAL (Isolated)** | **PENDING:** Confirm live per-request session check & revocation propagation mechanism/SLA inside `POST /api/v2/internal/authorization/evaluate` (and whether a revocation stream/denylist is also published). |
| **7** | **Authorization evaluator endpoint (`POST /api/v2/internal/authorization/evaluate`), request & response DTOs** | `IdentityV2Evaluator` posts `{ permission }` to `<baseUrl>/api/v2/internal/authorization/evaluate` with `Authorization: Bearer <token>`, `x-correlation-id`, `2000ms` default timeout (bounded `1..10000ms`), and HTTPS enforcement (loopback HTTP allowed only when `allowLoopbackHttp: true` in tests). Parses `{ allowed: boolean, pairs: [{ estateId, divisionId }] }`. **Never trusts body `role`, `userId`, `actorId`, or `sub`.** | **PARTIAL (Isolated)** | **PENDING:** Finalize exact Identity v2 request/response DTO schema (e.g., whether `pairs` is wrapped in `scope`, `grants`, or `data`; whether `revision`, `expiresAt`, `revoked`, or `decisionId` are returned for two-stage export re-validation). |
| **8** | **Independent service-to-service authentication** | Not implemented or assumed in `IdentityV2Evaluator`; only forwards caller `Authorization: Bearer <token>` and `x-correlation-id`. | **PENDING (Unselected)** | **PENDING (Critical):** Central Identity & Platform Architecture must select the production S2S auth mechanism (e.g., mTLS, signed workload/service JWT, or OAuth2 client-credentials). Analytics will NOT self-select a production S2S mechanism. |
| **9** | **Permission & exact organizational scope enforcement** | Enforces opaque operational permissions `analytics.report.read_scoped` and `analytics.estate.export_scoped` (dual permission required for `POST /api/v1/analytics/estates/export`; both fail-closed/disabled by default). `MAX_AUTHORIZED_PAIRS = 100` enforced strictly **before deduplication** (`> 100` → `503`). Exact `(estateId, divisionId)` pair matching only — **no wildcards, no Cartesian expansion, no role-only/admin bypass**. Two-stage binding check (`read` vs `release`) prevents scope drift during export generation. | **READY (Isolated)** | **PENDING:** Confirm exact production permission string names and whether Central Identity guarantees pair deduplication / cap `<= 100` upstream. |
| **10** | **Error responses (`401`, `403`, `503`) & envelope reconciliation** | `ReportErrorFilter` sets `x-correlation-id` and `Cache-Control: private, no-store` and maps: `401 AUTHENTICATION_REQUIRED` (invalid/missing/expired/revoked token), `403 FORBIDDEN` (denied permission, empty pairs, out-of-scope filter, changed auth binding), `503 ANALYTICS_UNAVAILABLE` (evaluator timeout/error, malformed JSON, `> 100` raw pairs, invalid/ambiguous catalogue pair). | **READY w/ Envelope Diff** | **PENDING (Senuthi):** Analytics currently returns nested `{ error: { code, message, correlationId } }` matching existing frontend clients, whereas the shared draft mentions flat `{ code, correlationId, details }`. Preserved untouched pending team-wide error envelope freeze. |

---

## Summary of Blocking Decisions Before Live Identity v2 Wiring

1. Confirm JWT `sub` claim semantics (`USR-*` vs internal UUID + separate public-ID claim) — **Item 4**.
2. Select and specify independent service-to-service authentication for internal evaluator calls — **Item 8**.
3. Freeze `POST /api/v2/internal/authorization/evaluate` request/response DTOs (including `revision`/`expiresAt`/`revoked` fields needed for export two-stage release check) — **Items 6 & 7**.
4. Freeze per-environment `iss`, `aud`, JWKS URL, cache TTL, and revocation SLA — **Items 1, 2, 3, 6**.
5. Confirm production error envelope format (`{ error: { code, message, correlationId } }` vs `{ code, correlationId, details }`) — **Item 10**.

---

## Source Evidence References

- `src/analytics/infrastructure/jwks-rs256-verifier.ts`
- `src/analytics/infrastructure/identity-v2-evaluator.ts`
- `src/analytics/application/exact-pair-authorization.ts`
- `src/analytics/presentation/report-error.filter.ts`
- `src/analytics/infrastructure/identity-v2-auth.spec.ts`
- `src/analytics/application/exact-pair-authorization.spec.ts`

---

## Audited Findings — `identity-service` (`main` @ `fedf030`, 2026-12-29)

Read-only audit against `https://github.com/TeaLeaf-Field-Scout/identity-service` (`main` @ `fedf030`) confirmed the following concrete mismatches blocking live Identity v2 integration. **No Analytics verifier guarantees were weakened (`jwks-rs256-verifier.ts` remains strictly `RS256`-only).**

1. **Signing Algorithm & JWKS (`HS256` vs `RS256`):** `identity-service` signs access tokens with symmetric **`HS256`** (`JWT_SECRET`, base64url >= 32 bytes) in `src/infrastructure/security/jwt-token.service.ts`. There is **no `/.well-known/jwks.json` endpoint** and no RSA keypair generation/rotation in `src/`.
2. **JWT `sub` Claim Semantics (UUID vs `USR-*`):** `sub` is validated against an internal **UUID** regex, not public `USR-*` Company User IDs.
3. **Missing `role` and `nbf` Claims:** Issued JWT payloads contain `iat`, `exp`, `sid`, `jti`, `version`, `amr`, and optional `mfaVersion` (plus `iss`, `aud`, `sub`), with **no `role` claim** and **no `nbf` claim**. (`FIELD_WORKER` appends `'-mobile'` to `aud`.)
4. **Analytics Permissions Not Active:** In `src/domain/permissions.ts`, both `analytics.report.read_scoped` and `analytics.estate.export_scoped` are currently marked **`status: 'approved'`** (not `'active'`), so `eligibleV1` denies them.
5. **Isolated v2 Evaluator Is Test-Only & Review-Only:** `POST /api/v2/internal/authorization/evaluate` (`src/presentation/controllers/common-authorization.ts`) throws `'Isolated contract only'` outside `NODE_ENV=test`, is absent from `AppModule`, expects mTLS peer-cert authentication (`authenticate(connection: Socket)`), and `supported()` (`src/domain/evaluation.ts`) is closed strictly to `caller === 'Review'`.
6. **Pair Cap Mismatch:** `identity-service` sets `maxPairs = 16` (`src/domain/evaluation.ts`) vs `MAX_AUTHORIZED_PAIRS = 100` in Analytics (`src/analytics/application/exact-pair-authorization.ts`).
7. **Evaluator DTO Mismatch:** `identity-service` v2 expects `{ permission, scope/scopes }` and returns `{ decision: 'ALLOW' | 'DENY', subject, scopes, authorizationVersion, sessionExpiresAt, validUntil }`, whereas Analytics `IdentityV2Evaluator` posts `{ permission }` and parses `{ allowed: boolean, pairs: [{ estateId, divisionId }] }`.
8. **CORS Header Gap:** `identity-service/src/main.ts` sets `allowedHeaders: ['Content-Type', 'Authorization', 'X-Correlation-Id']`, omitting **`Idempotency-Key`**.
