# ERP bridge — staging contract, not installed in MGL ERP

The Review service is independent; ERP is authoritative for active employees, roles and project membership. The adapter is implemented and tested against a simulated HTTP ERP service. No production ERP endpoint was created or changed. Paths below are proposed contract paths relative to the configured bridge URL, not claims about existing ERP endpoints.

## Configuration

Use a dedicated staging origin, HTTPS, independently managed bridge credential (32+ characters), and separate storage from local pilot. Do not reuse ERP JWT signing secrets. Environment variables:

- `MGL_ERP_BRIDGE_URL`: server-to-server HTTPS base URL.
- `MGL_ERP_BRIDGE_SECRET`: service bearer secret, from secret manager.
- `MGL_ERP_LAUNCH_URL`: ERP browser authorization endpoint.
- `MGL_REVIEW_ORIGIN`: fixed HTTPS Review origin.
- `MGL_REVIEW_DATA`: private database and asset folder.

Do not enable local accounts in ERP mode. The sample FastAPI app is a staging pilot, not hardened for public deployment.

## Required ERP endpoints

1. Browser launch: ERP receives `state` and exact `redirect_uri`. Authenticate using existing ERP session checks, including tenant, active account and access revocation. Allowlist redirect URI. Generate short-lived single-use authorization code bound to user, client, state and redirect URI. Redirect back with `code` and `state`. Never include ERP bearer tokens in the redirect URL. Review validates state with an HttpOnly Secure cookie. Deep links use validated issue IDs and are restored after sign-in.
2. `POST /exchange`: authenticate service bearer, validate and atomically consume code and state, return `{ "session": "opaque-review-session-reference" }`. Code replay must fail. The reference must be scoped to Review, expiring and revocable. Review stores it server-side and gives browser an independent random HttpOnly Secure session token; the database stores only a hash of that browser token. Reference storage requires encryption/secret handling in production.
3. `POST /identity`: accepts `{ "session": "..." }`. Verify active session and current permissions on every call; return `{ "user": {"id":"tenant:employee-id","name":"Employee","role":"employee"}, "employees":[...], "projects":{"tenant:project-id":["tenant:employee-id", ...]} }`. Every returned project must contain current actor. Each member must appear in authorized directory. Use tenant-qualified immutable IDs; map only designated review roles to reviewer. Return only directory information allowed for current actor. Never include passwords, JWTs, salary, or unrelated personal data. Optional profile images are not implemented yet. Review additionally requires document-level membership; ERP project revocation removes access even if document membership remains.
4. `POST /notifications`: authenticated service call with `event_key`, `recipient`, `project`, `status`, `kind`, `issue_id`, `url`. Verify recipient active and authorized for project; enforce URL allowlist and exact issue deep-link shape. Store notification with unique event_key atomically and return `{"accepted":true}` for new event or already-accepted retry. Define explicit permanent rejection/dead-letter policy before production. Never notify a revoked employee. Existing ERP notification read routes should remain unchanged; add an authorized external integration insertion path and safe navigation handling. Test with staging accounts.

Review delivery uses a transactional outbox, at-least-once attempts and acknowledgment before delivered flag. Run `python -m scripts.deliver_erp` from the project root as a one-shot worker, scheduled with backoff, monitoring and a single-run lease. A failed attempt remains pending. A crash after ERP acceptance but before local ack may repeat a request: ERP must dedupe by key. Local pilot events without ERP project IDs are excluded. Production needs queue retries, dead-letter and alerting, retention, secret rotation and audit. 

## Integration acceptance

- Actual ERP launch from deep link, valid session reuse, CSRF/state rejection, replay rejection, logout/session revocation and cross-tenant isolation.
- Active employee lookup and access changes while viewing; CEO/reviewer privilege mapping, document + project permission checks.
- Assignment, markup edit, submission, rejection and approval notifications in actual ERP; retry produces one visible notification; clicking opens correct drawing and marker.
- Verify ERP frontend can safely navigate approved Review origin and existing notifications continue working.
- Keep private ERP implementation in private ERP repository. Do not commit this pilot's local accounts or real drawings to public repository.
