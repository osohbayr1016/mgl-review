# ERP bridge

## Cloudflare Pages authentication

The hosted Review tier uses the ERP browser login at `mgl-design-system.pages.dev`. Review creates a short-lived, HttpOnly browser verifier. On the ERP side, an authenticated employee confirms the handoff. The ERP issues a 60-second code bound to that verifier, and the browser returns it to Review in a fragment. Review removes the fragment and exchanges the code through the company-only `ReviewAuth` Cloudflare service binding. A compare-and-swap update consumes the code. The ERP token and credentials stay within ERP.

ERP staff roles `admin`, `senior`, `engineer`, and `architect` can sign in. Review maps ERP `admin` to reviewer. ERP remains authoritative for account status, office network policy, token and password expiry, and project visibility. A Review drawing also requires its own membership record. The project selector uses the names of ERP projects visible to the signed-in employee. Signing out of either app invalidates the corresponding Review session. Pilot tokens are disabled in ERP mode. Historical pilot drawings are scoped separately from ERP drawings.

When a drawing owner creates a correction, the assignee selector includes active employees and ERP admins eligible for the drawing's ERP project. The owner and assignee must be different people. The server rechecks eligibility at submission. It synchronizes the assignee's Review identity and creates drawing membership in the same D1 transaction as the issue, so the assignee can open the correction link. The assignee still needs current ERP project access when opening the drawing. An admin assignee can start work and submit evidence, while the assigned reviewer approves or requests changes. My work includes both assigned corrections and pending reviews for the admin.

When another drawing member creates a correction, the assignee selector includes active ERP project teammates who already have drawing membership and eligible Management members. ERP marks Management from the user's membership in team `MGMT`. Assigning one creates membership for that drawing in the same transaction as the correction if needed. The drawing owner is the reviewer, and the creator and reviewer are excluded from the assignee choices. The assignment queues the existing ERP notice for the assignee and records the creator in the issue audit history.

The Cloudflare deployment uses `cloud/wrangler.jsonc`. The ERP Worker exports `ReviewAuth` from `backend/src/routes/reviewAuthWorker.ts`, with grants stored by ERP migration `0510_review_grants.sql`. Review migration `0002_erp_auth.sql` adds source tracking for sessions and associates new drawings with ERP projects.

## Hosted ERP correction notifications

Review migration `0004_erp_notices.sql` queues new assignments, submissions for approval, requests for rework and approvals in the same transaction as their issue events. The private `ReviewAuth.deliverNotice` binding checks the active recipient and ERP project, then inserts an idempotent entry in the existing ERP inbox. The team Worker retries temporary failures for up to seven days. The notice carries a fixed Review correction link and sheet number. Selecting it in ERP opens Review on the exact marked revision and page after any required sign-in. Review rechecks project and drawing access on opening.

## Historical FastAPI staging contract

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


## ERP project detail integration — 2026-12-11

The ERP Review tab opens `/embed/<project-id>` on the canonical Review origin. The iframe accepts messages from the canonical ERP origin and asks the ERP page to authorize a challenge bound to the project and frame verifier. Review exchanges the existing one-use ERP code through the private service and keeps the project-bound token in the frame's memory. The server permits catalog, new-upload, folder and PDF rename, and PDF move calls for that token and rechecks ERP project access and document membership. The iframe uses dedicated framing headers. Its versioned PDF worker request uses a separate cache key and the matching embedder policy.

The standalone `/erp-projects/<project-id>` route survives ERP sign-in. Both surfaces use the same `mgl:<id>` document association and Review storage. The ERP Review tab offers in-place PDF upload and navigates to the full Review project when requested. Opening a PDF from the iframe uses the full Review viewer.


## Automatic project access for new PDFs — 2026-12-11

The hosted Review upload requests project sharing without sending selected employee IDs. Review finds the active users eligible for the authorized ERP project in the directory returned by the private ERP binding. A pending project shares only with users eligible for pending projects. Review synchronizes these identities and records membership at publication time. A new member joining after publication can still be given access by existing correction assignment logic. ERP project access remains required to open the PDF.

## Active staff in Add people

ERP supplies active employees to Review, including the `worker` role. It excludes client, TV and support accounts, the TEST username and blocked accounts from the assignment directory. Active workers sign in through the Review handoff using their existing account and follow the same office and session checks. They receive an employee identity for corrections on eligible ERP projects.

Workers are available for individual assignments and excluded from automatic sharing on upload. A reviewer who owns the PDF can grant membership on that PDF when assigning it. Drawing members can also grant membership to an eligible Management recipient when assigning a correction. A worker's viewer bootstrap exposes only projects with accessible drawings, coworkers on those drawings and eligible Management recipients on those projects. The assigned worker can submit the correction, and the designated reviewer can approve it.



## ERP My Tasks — 2026-12-14

The ERP task list reads actionable corrections through the private ReviewTasks.list(id, role, projects) binding on mgl-review-team. It includes assigned open, in-progress and returned work plus pending approvals for the responsible reviewer. Unassigned shared annotations have no task owner. Links use the existing /?issue=<32 hex digits> sign-in and revision flow. No tasks are copied into ERP progress or time records.
