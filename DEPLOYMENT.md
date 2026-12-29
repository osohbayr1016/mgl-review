# Deployment and operations runbook

## Cloudflare production (free tier) — current

`mgl-review.pages.dev` is the MGL E&C production hostname. Since Pages release `e2f84238` (2026-12-21), the app no longer uses a server-side PDF renderer. It uses only the products below, which all have free allowances. The retired Container Worker and its container application were deleted the same day:

| Piece | Cloudflare product | Purpose |
|---|---|---|
| `mgl-review` Pages project (`cloud/worker.mjs`) | Pages + Functions | Static viewer and the authorized `/api` |
| `mgl-review-db` | D1 | Identities, sessions, membership, revisions, markups, journal and audit |
| `mgl-review-files` | R2 (private) | Original PDFs, attachments and prepared sheet images |
| `mgl-review-team` (`cloud/team-worker.mjs`) | Worker + SQLite Durable Object + cron | Live drawing rooms and ERP notice retries |
| `ERP_AUTH` | Service binding to the company ERP Worker | Sign-in and project permissions |

At current scale (a few dozen ERP accounts, a handful of active sessions and a few dozen PDFs totalling under 1 GiB as of 2026-12-21) request, D1 and R2 usage stay well inside the free allowances. R2 egress is free. Keep originals under the 10 GB free R2 storage.

**Workers Free plan (10 ms CPU per request).**
- Every PDF, whatever its size, uploads through `/api/pdf-uploads` in 8 MiB parts that stream straight into R2. The single-request `/api/upload` route, which hashed files in the Worker, was removed.
- Attachments are no longer hashed, because nothing used the checksum. Duplicate corrected PDFs are still detected through R2's multipart ETag.
- The largest remaining per-request CPU work is decoding a screenshot reply of up to 768 KB or a markup image of up to 64 KB.
- The ERP Worker `mgl-progress-api` is a separate Worker; check its own needs before changing the account's plan.

**PDF rendering happens on each member's computer.**

- **Preparation.** The uploader's browser prepares sheets from the local file while the PDF uploads (single and batch uploads). A pool of up to 4 PDFium WASM workers renders the 2048 px overviews and thumbnails in parallel, and PDF.js reads each sheet's number and title. Results go out with `PUT /api/revisions/:id/prepared/:page` as soon as the revision exists. If preparation is interrupted, the first member to open the revision prepares the missing sheets.
- **Image format.** Overviews are lossless WebP when the browser encodes it (Chromium/Edge): 2–8× smaller than PNG for the same pixels. Other browsers send PNG. The server accepts only PNG or lossless VP8L WebP, through the shared `web/image-format.mjs`, and serves either from the same `…/fit.png` URL with the right content type. Earlier sheets stay PNG.
- **Caching and budget.** Prepared images are served `private, max-age=31536000, immutable`, so a browser downloads each one only once. Preview storage stays capped at 256 MiB per revision.
- **Detail.** Zoomed detail tiles are rendered locally by a pool of up to 3 PDFium WASM workers, the same engine as the overviews. Custom layer styles, and any sheet PDFium declines, use PDF.js, which in turn uses PDFium for sheets past its drawing-complexity limit. Use the original-PDF download when a sheet exceeds both renderers' budgets.
- **Local copy.** The first time a member reads the PDF itself (detail zoom, layers, search or object picking), the browser downloads the immutable original once into Cache Storage. Later renders, zooms, searches and reopenings read local disk with no server requests. The copy is limited to 40 % of the site's storage quota and at most 4 GiB, evicting least recently used revisions first. Sign-out deletes it.
- **Memory budgets.** Rendered-tile memory follows `navigator.deviceMemory`. Machines with 8 GB or more keep 224 MiB of tiles and a 48 MiB visible detail budget. Phones keep the earlier 24 MiB / 16 MiB.

Tradeoffs: preparation uses the uploader's CPU, about 0.13–0.16 s per heavy A1 sheet on a 20-thread workstation (slower on smaller PCs). Any member can publish a missing sheet image. The server checks membership, PNG structure and exact dimensions, but cannot prove that the image matches the PDF. This is acceptable for an internal team and is recorded in ARCHITECTURE.md.

From `cloud/`, use Node 24. Wrangler is pinned in `package.json` (run it with `npx wrangler`); select the MGL E&C account through `CLOUDFLARE_ACCOUNT_ID`:

```powershell
$env:NODE_OPTIONS = '--dns-result-order=ipv4first'
npm.cmd ci
npm.cmd test
node --test ..\tests\*.test.mjs
npm.cmd run build
node browser-prepare-smoke.mjs dist
npx wrangler d1 migrations apply mgl-review-db --remote --env production
npx wrangler deploy --config wrangler.team.jsonc
npx wrangler pages deploy dist --project-name mgl-review --branch main
node erp-smoke.mjs
```

Release any required ERP `ReviewAuth` change before Review Pages. Keep the previous live PDF.js assets in the Pages bundle during upgrades so open tabs can finish loading. `GET /healthz` checks the D1 schema, the R2 binding and the company ERP integration. A Pages rollback reverts the deployed code, while D1 and R2 keep their records. Older Pages versions still work with the additive schema.

### Retired: native renderer Container

The `mgl-review-native-render` Worker (Cloudflare Containers, Workers Paid plan) and its `NATIVE_RENDER` binding were removed from the source on 2026-12-21. Its D1 tables (`native_raster_pages`, `review_preview_jobs` lease columns) stay in place unused, and earlier prepared images in R2 remain valid. The deployed Worker was deleted on 2026-12-21 with `wrangler delete --name mgl-review-native-render`. Its container application `mgl-review-native-render-nativeraster` was deleted separately with `wrangler containers delete`, because deleting a Worker leaves its container application running and billing. The account now lists no containers. Run Wrangler outside `cloud/`, or it treats the command as a Pages project. The pre-removal source is kept in Git history and under the local ref `refs/backup/pre-refactor-2026-12-21`.

## Sheet review

Apply the additive Review D1 migration 0015_sheet_reviews.sql after 0014. Deploy the Pages Worker with index.html, static/workspace.js, static/workspace.css, static/live.mjs and static/sheet-reviews.mjs. Preserve the private Revit archive and prior renderer bundles. The existing Team Worker signals journal changes. No other service needs deployment for this feature. On rollback retain the table, trigger and view, and keep support for the earlier shared markup migration.

Run node sheet-review-smoke.mjs against the matching Pages build in cloud. With MGL_SHEET_REVIEWS_RELEASE=1, node reaction-smoke.mjs DIST also tests sheet reviews in two local Miniflare sessions. After release set MGL_SHEET_REVIEWS_RELEASE=1 along with the native, prepared and preparation gate flags for node erp-smoke.mjs. Run node sheet-review-smoke.mjs --live for the published viewer with synthetic accounts and the local packaged Worker. This exercise makes no authenticated production writes.

## Local P7 staging runbook

## Release boundary
This is a tested local modular monolith, not a public production release. Do not expose local account-token authentication on the Internet. ERP deployment is deferred. Browser E2E, real Revit/2 GiB tests, dependency audit, container build, OS-level renderer sandbox, and final security review remain release gates.

## Local run
Use Python 3.11+ and Node 20+. Install `requirements-runtime.txt` for the application or `requirements.txt` for benchmarks. `PyMuPDF` is benchmark-only; review licensing before distribution. Generate a local account configuration with `python scripts/init_local.py`, keep it private, and set `MGL_REVIEW_ACCOUNTS` to its absolute path. Set `MGL_REVIEW_DATA` to a dedicated private directory. Run a single process:

```sh
python -m uvicorn review.app:factory --factory --host 127.0.0.1 --port 8080 --workers 1 --ws-max-size 4096 --no-proxy-headers --no-access-log
```

Do not use multiple server workers: the renderer pool, login rate limits, disk reservations and presence are process-local. Restrict local data and configuration to the service account. On Linux the reusable PDF children have a 1.5 GiB address-space limit, 256 MiB per-file output limit, cumulative 600 CPU-second soft limit, core dumps disabled, 90-second task wall timeout, max two concurrent workers, twelve queued requests and a five-second queue wait. Children recycle after 64 successful tasks, on errors or timeout. Child environment excludes application secrets. These are containment measures, **not** a security sandbox: the worker shares the API's OS identity and filesystem/network permissions; before public deployment use isolated unprivileged workers with restricted filesystem and egress, and independently audit native libraries. Windows lacks the POSIX resource limits. Cold worker start and recycling add latency. Cached tile HTTP requests bypass workers.

`MGL_REVIEW_STORAGE_BYTES` defaults to 20 GiB. Admission checks conservatively reserve maximum writer output, verify free disk space and enforce actual upload length. The database, derived assets and temporary outputs count toward disk usage; reservations are deliberately conservative and do not constitute a hard filesystem quota. Configure a dedicated volume with real disk quotas in production. Current storage accounting scans files on cache misses; benchmark at large cache sizes. A configurable per-employee quota now applies to original PDFs and attachments, including in-flight reservations; derived cache files count toward the global budget only. Automatic online eviction and resumable uploads remain pending. Under pressure stop accepting new work and expand the private volume; do not delete source drawings or database rows manually. Failed workers can leave temporary assets; remove only verified unreferenced temporary files during maintenance.

## Container staging recipe (not executed in this environment)
Build the included Dockerfile on a workstation with Docker. Provision a dedicated volume writable by UID/GID 10001 and a read-only local accounts file readable by that UID. Keep mount paths private. For a local-only test:

```sh
docker build -t mgl-review:staging .
docker run --rm --name mgl-review -p 127.0.0.1:8080:8080 \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,size=128m \
  --cap-drop ALL --security-opt no-new-privileges \
  --memory=4g --cpus=4 --pids-limit=128 \
  --mount type=bind,src=/absolute/private-data,dst=/data \
  --mount type=bind,src=/absolute/accounts.local.json,dst=/config/accounts.json,readonly \
  -e MGL_REVIEW_ACCOUNTS=/config/accounts.json mgl-review:staging
```

No public deployment before actual TLS/ERP auth and security gates. In ERP staging only, configure the HTTPS origin and bridge settings as specified in ERP_BRIDGE.md. Do not put secrets in images, logs, source control, or query strings beyond the protocol-required one-time exchange. Disable reverse proxy access logging for SSO callback query strings. Keep WebSocket message size and upstream body/time limits; configure proxy headers only from a trusted proxy. Restrict public origin host and use TLS. Do not expose the container directly in ERP mode. Login rate limit is process-local and per peer IP; add gateway rate limiting before any public rollout. Shared-office NAT may need a different policy.

## Health and monitoring
`GET /healthz` is a minimal SQLite connectivity probe; it does not guarantee renderer readiness or disk capacity. `GET /api/ops` requires a local reviewer session and provides process-local render starts/completions/failures/busy counts, elapsed task time, storage usage and live connections. Monitor 429/507/503, p95 latency, process memory, worker restarts, disk free space and pending notifications externally. No central monitoring or alerts configured. Keep access logs free of document names, tokens and correction content.

## Backup and recovery — offline
Stop the server and ERP notification runner first; ensure no external writer modifies the data directory. Use a separate encrypted backup volume, with restricted access, adequate free space and retention. No automatic schedule is installed. An optional GnuPG encrypted snapshot workflow is available below. Backups include the SQLite snapshot, referenced originals, revision manifests and derived assets, and attachments; session rows are cleared. Credentials/configuration are not included. Checksums detect accidental corruption, not malicious substitution. Protect the manifest with trusted backup storage.

```sh
python -m review.backup create /path/to/private-data /path/to/backup-new --offline
python -m review.backup verify /path/to/backup-new
python -m review.backup restore /path/to/backup-new /path/to/restored-new --offline
```

Restore always uses a new directory, verifies SHA-256 plus SQLite integrity and rewrites absolute asset paths. Never restore over running data. Point `MGL_REVIEW_DATA` to the restored path, sign in again and verify document, tile, attachment, review history and notification functionality. Retain the original data directory until sign-off. Repeat restore drills and establish RPO/RTO with the business owner; no recovery SLA verified yet.

## Release acceptance gates
- [x] Local API permissions, state transitions, worker timeout and overload, malformed PDF rejection, backup round-trip and tamper detection.
- [x] Local 100-client event delivery benchmark; no loss observed in five rounds.
- [ ] Chromium end-to-end on a permitted host and keyboard/screen reader audit; complete Mongolian localization.
- [ ] Real Revit corpus and PDF fidelity, 2 GiB upload/render and peak memory; sustained mixed viewer + collaboration workload.
- [ ] Actual container build, dependency vulnerability audit and secure OS-level renderer sandbox; verify filesystem-level quotas and automatic online cache eviction; application-level employee quotas and offline eviction are implemented.
- [ ] Automated encrypted offsite backup and recovery drill; monitoring/alerts and external penetration review.
- [ ] ERP auth/project permissions and notification contract deployed and verified separately; no live ERP changes in this checkpoint.

## P7 additional operator controls (latest checkpoint)

- `MGL_REVIEW_USER_STORAGE_BYTES`: defaults to 5 GiB per identity. The quota is reconstructed from committed revision/attachment records and reserves concurrent uploads; missing referenced files fail closed. Does not replace OS/volume quotas. Limits are process-local; do not run multiple API processes. Unknown-length uploads reserve the maximum allowed size, which can reject an otherwise small upload near quota. No deletion of immutable source/evidence is exposed.
- Login failure accounting is atomic; the throttle remains per source IP in memory. Local factory restricts HTTP Host to `localhost` or `127.0.0.1` (not a substitute for binding loopback). WebSocket admission caps: 128/document, 8/identity, 512/server. Slow writes are timed out after 5 seconds. Keep transport-level message size limit enabled.
- `compose.yaml` is a local-only staging recipe with a read-only root filesystem, dropped capabilities, no-new-privileges, bounded memory/CPU/PIDs, private volume and loopback port. Set `MGL_REVIEW_ACCOUNTS_HOST` to an absolute private account configuration readable by UID 10001, then `docker compose up --build`. It has not been built or executed here. Do not expose it on the Internet.

### Reclaim generated cache space safely

```sh
python -m review.maintenance /path/to/data --keep-bytes 1073741824
# Stop API and all writers before actually applying:
python -m review.maintenance /path/to/data --keep-bytes 1073741824 --apply --offline
```

The command only selects recognizable derived PNGs from published lazy-rendered revisions, skips symlinks, retains initial page preview tiles, original PDFs, manifests, text indexes, attachments and database. Selection is oldest modification time, not LRU. Dry run is default. Regeneration was tested byte-for-byte for a synthetic fixture. The target refers to eligible derived cache only, not total data size. Never run deletion concurrently with the API or renderer.

### Encrypted offsite backup workflow

Requires GnuPG on the operator host (not in the runtime image). Generate/maintain an encryption key separately and pin the complete recipient fingerprint after verifying it through a trusted channel. Keep the private key offsite, backed up securely, with a tested unlock procedure. The backup host only needs the public key. Example after stopping all writers:

```sh
python -m review.backup create /path/to/data /private/snapshot-new --offline
python -m review.encrypted_backup seal /private/snapshot-new /offsite-staging/snapshot.gpg --recipient YOUR_FULL_KEY_FINGERPRINT
# On authorized recovery host with the private key:
python -m review.encrypted_backup unseal /offsite-staging/snapshot.gpg /private/recovered-snapshot
python -m review.backup restore /private/recovered-snapshot /private/restored-data --offline
```

Encryption streams a verified tar snapshot through GPG; recovery stages files privately and rejects unsafe entries, over-budget extraction, ciphertext errors and manifest mismatches before publishing. GPG encryption does not authenticate the sender; keep trusted offsite storage and independent integrity controls. The source snapshot remains plaintext and must be protected; use an encrypted volume and approved disposal policy. Transfer the encrypted output to authorized offsite storage and schedule the offline backup with an approved maintenance window. No automatic upload, scheduler, or retention policy has been installed. Restore drills and operational RPO/RTO still require real infrastructure.

## Published markup deletion

Apply additive Review D1 migration `0007_deleted_markups.sql` before the Pages build that enables deletion. The existing issue-version trigger publishes the audit/journal event. After a markup has been deleted, roll back only to a Pages build that recognizes the deletion flag. Earlier Pages reads would otherwise show retained rows again.

## Review layers

Apply D1 migration `0010_review_layers.sql` before the Pages layer build. This adds the base layer default to issues and creates the layer, history and personal view tables and triggers. It does not enqueue any work or touch R2. Keep the previous PDF.js directories for active tabs. The Pages distribution includes the versioned PDF.js build, layer modules, pdf-writer.mjs and its license. No native or team Worker rollout is needed for this migration.

Run `npm.cmd test`, `npm.cmd run build`, and `node layer-smoke.mjs` in cloud. After release run the ERP smoke with native, prepared and gate flags, then `node layer-smoke.mjs --live`. The latter exercises the published static assets against local synthetic responses only. Verify anonymous GET and PUT to the layers route return 401. Prefer a forward fix after layer edits. Pre-layer clients cannot display the layout, and the additive D1 tables, issue membership and lock protection must be retained.

## Catalog deletion and Revit Live Bridge

Apply Review D1 migrations `0011_catalog_deletions.sql` and `0012_issue_revit.sql` before rolling out the Team Worker and Pages. Deploy the Team Worker to enforce withdrawal during room reauthorization. Preserve the existing native and PDF.js assets. After the first withdrawal, roll forward with clients and Workers that respect the active views. Rolling back to older read paths can expose withdrawn documents. Originals and attachments still consume storage quota.

Run `npm.cmd run build` in cloud. On the Windows packaging workstation use `revit/Package.ps1` with the .NET 10 SDK, .NET Framework 4.8 reference assemblies and Revit 2021, 2024 and 2027 installed. Pass `-Dist` with an absolute path for an isolated release. The postbuild step copies the last local ZIP when available. Verify `dist/api/revit/MglReviewBridge.zip` is present before publishing. A release machine without Autodesk installations can carry over the last tested ZIP when the add-in is unchanged. The installer contains no Autodesk libraries. Sign and review the package before broader distribution.

On each workstation, download the ZIP under Revit Live Bridge in a correction, extract it, and run `Install.ps1` as the current Windows user. The optional `-Update` switch replaces an existing copy. Restart Revit and review its add-in prompt. The program uses the per-user Revit Addins directory. To disable it, close Revit and move the corresponding MglReviewBridge.addin manifest outside the Addins directory. It does not require an ERP token on the workstation.

For local development only, start Revit with `MGL_REVIEW_LOCAL_BRIDGE=1` to trust the exact local pilot origin `http://127.0.0.1:8080` in addition to hosted Review. The production page may need browser permission for local network access. Do not expose ports 47821, 47824 or 47827 to the LAN. The endpoint test uses 47824, so run it only with that version closed. Run `dotnet run --project revit/tests/EndpointSmoke.csproj -f net48 -- --serve` or use `-f net10.0`. With a loopback Pages pilot at port 8080 and synthetic accounts in the current cloud directory, run `node bridge-smoke.mjs`. It uses a synthetic selection and a prepared PNG. For native acceptance use a saved test model, link a visible element, switch views and verify the original view, selection and zoom from another Review account. Repeat with a different active model and a hidden element to verify refusal.

## Drawing and markup tools

Deploy the Worker validation together with the workspace HTML, stylesheet, script, markup-model.mjs, markup-controls.mjs, markup-geometry.mjs, markup-svg.mjs and polygon-clip.mjs. The shapes use the existing issue JSON. Older clients cannot render all new geometry, so use a compatible build after new shapes have been published. Keep the existing PDF renderer versions, layer assets and private bridge archive. Run `node cloud/markup-smoke.mjs PATH_TO_DIST` before deployment and `node cloud/markup-smoke.mjs --live` after the production ERP smoke. The markup browser runner intercepts API calls with a synthetic drawing. Use the matching bundled Worker and fixture for layer checks.

## ChatGPT review handoff

Ship the workspace HTML, CSS, JS and `static/chatgpt-review.mjs` together. The FastAPI static allowlist and hosted build include the module. No extra bindings, OpenAI credentials, public file routes or schema changes are required. Use `node cloud/chatgpt-smoke.mjs PATH_TO_DIST`, then `node cloud/chatgpt-smoke.mjs --live` after the regular ERP smoke. The test uses synthetic Review data and intercepts clipboard and ChatGPT requests. Keep the existing protection on originals, prepared sheets and manifests. The handoff produces a local copy for manual sharing. Only use approved documents and accounts.

## Live markup previews and reactions — 2026-12-14

Apply 0013_reactions.sql before the reaction-aware Pages release. Preserve the previous PDF and Revit assets. Deploy the room Worker with its sketch validator and Pages together. The release on cab7e4b5 supports correction and PDF reactions. The shared tree also integrates standalone markups and requires 0014_shared_markups.sql for that release. Keep the reaction journal filter for older tabs. Roll forward with readers that understand existing event kinds. Do not remove the reaction history on rollback.

In cloud run npm.cmd test, npm.cmd run build and node reaction-smoke.mjs PATH_TO_DIST. Use MINIFLARE_PATH pointing to Wrangler's node_modules/miniflare when it is not installed locally. The smoke uses an ephemeral HTTPS loopback server, local D1/R2, a Durable Object, a synthetic drawing and two Edge contexts. Run the production ERP smoke with all prepared/native flags. Check that anonymous GET and PUT to /api/revisions/:revision/reactions fail with 401.

## Shared markups for drawing members — 2026-12-14

Apply Review D1 migration 0014_shared_markups.sql after 0013. Deploy the membership-aware Team Worker and the corresponding Pages Worker, index.html, static/live.mjs, static/markup-controls.mjs and static/workspace.js. Keep the current renderer versions, emoji assets and private Revit archive. Preserve opt-in markup event filtering for older open tabs. Roll forward with readers that support shared markups. Do not remove history, image assets or layer protection.

Run the Worker and local API tests, then work-conversation-smoke.mjs, markup-smoke.mjs, layer-smoke.mjs and reaction-smoke.mjs in the documented environments. The layer runner uses the matching built Worker and now verifies independent author and owner sessions. After publishing, run the production ERP smoke with all renderer gates, repeat markup and layer checks with --live and check anonymous denial on the markup and image routes.

## Background preparation for ChatGPT

Publish the six matching assets together, including static/chatgpt-worker.mjs and static/browser-pdf.mjs. The worker is a browser module using the existing same-origin policy. No new Cloudflare Worker or binding is needed. Keep the exact versioned PDF imports of the target distribution. Test `node cloud/chatgpt-smoke.mjs PATH_TO_DIST` and then `node cloud/chatgpt-smoke.mjs --live` alongside the ERP smoke. Existing open tabs should reload before a new request. Switching revisions or refreshing ends the in-memory preparation.

The receipt recovery update ships `static/chatgpt-review.mjs` over the current Pages bundle. The browser smoke covers legacy receipt migration, import in a new tab, explicit recovery and rejection of sheets outside the open revision. Reload the viewer before reopening Review findings to load the updated module.

## PDF object selection and Revit launch

Build and publish the workspace assets with pdf-pick.mjs, raster-pick.mjs, revit-pick.mjs, browser-pdf.mjs and the private bridge archive. Preserve the PDF.js version directories and ChatGPT worker. The npm postbuild step copies the modules and archive. Package.ps1 also compiles the fixed-year Windows launcher with the .NET Framework x64 compiler. Install.ps1 -Update requires Revit closed. It verifies the installed add-ins and registers mglreview-revit-2021, mglreview-revit-2024 and mglreview-revit-2027 for matching installations under the current user's Software\Classes. The commands use a fixed year, without a URI argument. The launcher takes no file from the web and skips an already running instance of that version. These links only start the application. Open the matching saved project and retry. Permit local network access for Review when prompted.

With Revit closed, use EndpointSmoke with --serve and run node cloud/revit-pick-smoke.mjs PATH_TO_DIST --listener. Add --live after the production ERP smoke. The runner uses an in-memory database and synthetic PDFs. It checks launch URLs without starting Autodesk software. Native acceptance still requires an approved project and its matching full-sheet export. Check a rotated viewport, overlapping elements, an empty location, hidden geometry, a different model and a cropped export. Verify the sheet, view, selection and zoom in Revit.

## Sheet emoji markups

No new migration is required over 0015. Release the Team Worker with the same sketch module and generated emoji-glyphs.mjs index as the viewer. Keep emoji.json and all 16 WebP sprites in matching order. Regenerate them together with cloud/build-emoji.mjs when updating the library. Deploy the Pages Worker with the viewer and layer output changes. Keep the D1 shared markup UPDATE RETURNING check. Older tabs can reload to see emoji artwork.

Use node reaction-smoke.mjs PATH_TO_DIST in cloud with MINIFLARE_PATH pointing to the installed Miniflare package and MGL_SHEET_REVIEWS_RELEASE=1. It exercises two Edge contexts and synthetic local Workers. Repeat the production ERP smoke and check the published viewer with markup-smoke.mjs and layer-smoke.mjs in --live mode.


## ERP My Tasks — 2026-12-14

Preserve the ReviewTasks named RPC export on mgl-review-team alongside ReviewRoom and the scheduled retry handler. Deploy the provider before attaching its ERP binding. Verify both the private RPC with synthetic D1 records and the ERP My Tasks surface. The public Team fetch handler stays closed.

## Correction numbering — 2026-12-14

Apply additive Review D1 migration 0017_correction_numbers.sql before the Pages Worker that reads correction_number. Keep the table and trigger on rollback so assignments by older clients continue the same sequence. Verify that a left join from issues to correction_numbers on issue and document has no missing rows. Publish the Worker, workspace.js, workspace.css and layer-output.mjs together. Run cloud/correction-numbers.test.mjs, the local API tests and the staged layer and reaction checks. Repeat the production ERP smoke, layer and markup checks after publishing. No new Team or native binding is required.

## Automatic sheet naming

Apply the additive 0016_sheet_names.sql to Review D1. Release the private PDF Worker with the matching Linux amd64 image including engine/sheet_names.py and cloud/native-render/server.py. Keep the existing service binding, two container limit and minute schedule. Check the active container version and aggregate pending rows in review_prepared_pages. Deploy the Pages Worker, static/workspace.js and static/workspace.css together over the current bundle. Retain the migration on rollback. Older viewers ignore sheet_names and earlier native containers can still serve previews.

Use MGL_RENDER_PYTHON pointing to the Python environment with the renderer requirements. Run node cloud/sheet-naming-smoke.mjs PATH_TO_DIST before publishing and append --live after the production ERP smoke. The test uses a temporary local PDFium server, a packaged Worker, synthetic SQLite and Edge. Its live mode fetches public assets only. Run the prepared-pdf-smoke with MGL_PREPARATION_GATE=1 and MGL_OVERVIEW=measure when both bundles use prepared images.

## Correction chat mentions

Apply 0018_comment_mentions.sql before publishing the Pages Worker and the matching static/workspace.js, static/workspace.css and static/mentions.mjs. Retain the table on rollback. The prior client and Worker can read comments as plain text. No other service or binding changes are required.

Use MGL_MENTIONS_RELEASE=1 with the existing renderer and sheet review flags for node erp-smoke.mjs and node reaction-smoke.mjs PATH_TO_DIST. The latter uses synthetic Miniflare data and two Edge sessions. Use node cloud/work-conversation-smoke.mjs for the local pilot.

## Assigned markup editing

Publish the Pages Worker, index.html and static/workspace.js, static/workspace.css and static/markup-controls.mjs over the current production bundle. The existing schema, Team Worker and renderer assets support this release. Run reaction-smoke.mjs against the staged files with MGL_PAGES_WORKER pointing to the staged Worker, and run markup-smoke.mjs to exercise the draft controls. After deploying, run erp-smoke.mjs with the renderer, sheet review and mentions flags. The two-user editing test uses synthetic drawings in local Miniflare.

For drawing member assignment, ship the Pages Worker and static/workspace.js together. The reaction-smoke fixture includes a creator who does not own the drawing and a separate assignee. It checks that the creator can assign a new revision cloud, the assignee can edit it from the correction link, and the change appears in the creator's My markups list.

## Shared PDF filing

Apply Review D1 migration 0019_catalog_moves.sql before publishing the Pages Worker, index.html, static/workspace.js and static/workspace.css. Preserve the original upload receipts and keep the migration if rolling back. A pre-0019 Worker shows original filing until the new view is used again. No additional worker or binding change is required.

In cloud, set MINIFLARE_PATH to the installed Miniflare package and run node catalog-move-smoke.mjs PATH_TO_DIST with Edge and Python available. Run node pdf-drop-smoke.mjs PATH_TO_DIST for uploads. Repeat the production ERP smoke with renderer, sheet review and mention flags, then node catalog-move-smoke.mjs PATH_TO_DIST --live and node pdf-drop-smoke.mjs --live. The browser tests use published static assets and synthetic API data for writes.

## Revit Smart Sync

Build all three years with revit/Package.ps1 and publish the protected ZIP with the Pages Worker, index.html and static/workspace.js, revit-sync.mjs, revision-check.mjs and smart-sync.css over the current Pages distribution. No schema, ERP, native rendering service or room changes are required. Preserve the add-in route and the existing loopback CSP. Older clients retain manual linking. Roll back these assets together if necessary. Close Revit and reinstall the previous trusted package to roll back the desktop side.

Run EndpointSmoke on net48 and net10.0 while Revit is closed. Then run node cloud/smart-sync-smoke.mjs PATH_TO_DIST with the freshly built Debug net10.0 test executable. This runner starts and stops its own synthetic listener on 47824. Use a separate listener with --serve for revit-pick-smoke.mjs PATH_TO_DIST --listener. MGL_PAGES_DIST sets the exact worker and viewer for layer-smoke.mjs. Run the production ERP smoke with MGL_SMART_SYNC_RELEASE=1 and all existing renderer, sheet review and mention flags. Repeat the browser checks with --live to exercise the hosted client with synthetic API responses.

For a workstation update close Revit, extract the authenticated download and run Install.ps1 -Update as the current user. Open a saved model and choose Add-Ins → MGL Review → Smart Sync. Enter the year and six-digit code in My work → Revit Smart Sync in the full Review tab. Allow local network access when prompted. Keep the panel and tab open. Select a visible element and use Link Revit selection on the correction if no destination is saved. Check the active view and area before capturing. Verify the preview and add a note before sending for review. Disconnect when done. Do not use production drawings for synthetic smoke tests.

## Dark Drawing Mode

Publish index.html, static/workspace.js and static/workspace.css together on the current Pages bundle. Preserve the renderer directories and the protected Revit archive. No service or database changes are required. Refresh open tabs to load the moon control beside Fit sheet.

Run `node cloud/split-view-smoke.mjs PATH_TO_DIST` and set MGL_PAGES_DIST to the same folder for `node cloud/layer-smoke.mjs`. After the ERP smoke with the existing renderer, sheet review, mention and Smart Sync flags, repeat with `node cloud/split-view-smoke.mjs --live` and `node cloud/layer-smoke.mjs --live`. The drawing tests use synthetic data and read only public static assets from Pages.

## Reply with Screenshot

Release the Pages _worker.js, static/workspace.js, static/workspace.css and static/reply-screenshot.mjs together over the current bundle. Preserve the existing renderer assets and private Revit archive. No migration or additional service release is required. A Pages rollback retains the private attachments.

Set MGL_SCREENSHOT_RELEASE=1. Run node cloud/work-conversation-smoke.mjs for FastAPI with MGL_RENDER_PYTHON pointing to the virtual environment Python. From cloud run node reaction-smoke.mjs PATH_TO_DIST with MGL_PAGES_WORKER pointing to that distribution's _worker.js and MINIFLARE_PATH set to the installed package. Keep the existing mention and review flags. After release run node erp-smoke.mjs with the screenshot, renderer, preparation, sheet review, mention and Smart Sync flags. The synthetic conversation tests write only to loopback.

## ChatGPT drawing attachments

Ship index.html and static/chatgpt-review.mjs over the current Pages bundle. Keep static/chatgpt-worker.mjs and the existing renderer assets. Run node cloud/chatgpt-smoke.mjs PATH_TO_DIST before publishing. Run the ERP smoke with all existing release flags and node cloud/chatgpt-smoke.mjs --live after publication. Reload open workspaces and prepare a fresh request to use the updated download format. Prior packet codes remain valid for finding imports.

## Automatic PDF zoom recovery

Ship static/browser-pdf.mjs over the current Pages distribution and preserve the matching versioned PDF.js and PDFium assets. No separate Worker release or schema change is needed. Use the virtual environment Python for MGL_RENDER_PYTHON. From the repository root, set MGL_ZOOM_RETRY=1 and run node cloud/prepared-pdf-smoke.mjs BASELINE_DIST CANDIDATE_DIST. For the first release, node cloud/native-render-smoke.mjs BASELINE_DIST CANDIDATE_DIST with the same flag expects a pre-fix baseline that stops on 503.

After publication run the production ERP smoke with existing flags. Set MGL_ZOOM_RETRY=live and rerun the prepared PDF smoke to check the published viewer with a local synthetic PDF, temporary failures and no production writes. Open tabs pick up the new renderer on reload.

## Folder names

Apply the additive Review D1 migration 0020_folder_renames.sql after 0019. Release _worker.js, index.html, static/workspace.js and static/workspace.css together over the current Pages distribution. Keep the table and trigger on rollback. Previous readers still see the current folder title.

From cloud, set MINIFLARE_PATH to the installed Miniflare package and run node catalog-move-smoke.mjs PATH_TO_DIST and node pdf-drop-smoke.mjs PATH_TO_DIST. After release, run node erp-smoke.mjs with the existing release flags, node catalog-move-smoke.mjs PATH_TO_DIST --live and node pdf-drop-smoke.mjs --live. The catalog tests use synthetic identities and local writes even with published assets.

## PDF sheet rotation

Release index.html, static/workspace.js, static/workspace.css, static/split-view.mjs and static/reply-screenshot.mjs together on the current Pages bundle. No migrations or service changes are needed. Reload existing tabs once. A rollback can leave local rotation preferences in place.

Run `node cloud/split-view-smoke.mjs PATH_TO_DIST` with the candidate viewer. Use the screenshot and sheet review flags with the local reaction smoke. After release run the ERP smoke with existing flags and `node cloud/split-view-smoke.mjs --live`. Drawing data and edits in the latter test stay in the browser fixture.

## PDF versions

Deploy _worker.js, index.html, static/workspace.js, static/workspace.css and static/split-view.mjs together over the current Pages distribution. No migration or separate renderer release is required. Existing revisions receive numbers at read time.

Set MGL_RENDER_PYTHON to the virtual environment Python and MINIFLARE_PATH to the installed Miniflare package. From the repository root run `node cloud/pdf-versions-smoke.mjs PATH_TO_DIST`. After the production ERP smoke, repeat with `--live` appended to verify the published viewer files. Both runs use loopback D1, R2, the staged Pages Worker and local PDFium for all drawing requests.

## Animated sheet turns

Publish static/workspace.js, static/workspace.css, static/split-view.mjs and static/sheet-turn.mjs together over the current Pages bundle. The postbuild copy in cloud/include-revit.mjs and the local allowlist in review/app.py include the new module. Reload open viewers. No migration or separate service release is needed.

Run `node cloud/split-view-smoke.mjs PATH_TO_DIST` before release and `node cloud/split-view-smoke.mjs --live` after the ERP smoke. The test samples the moving SVG, checks an interrupted turn and covers reduced motion. For tests that need settled drawing coordinates, wait for the turning-sheets class to clear from the corresponding frame.

## Review navigation and saved layer views

Publish index.html, static/workspace.css, static/workspace.js and static/layer-panel.mjs together on the latest Pages bundle. Preserve the protected archive, Worker and all renderer assets. Roll back the Pages deployment as a unit if needed. This change requires no migration.

Run `node cloud/workspace-navigation-smoke.mjs PATH_TO_DIST` and set MGL_PAGES_DIST to that directory for `node cloud/layer-smoke.mjs`. After the production ERP smoke, repeat both commands with --live appended. The navigation test intercepts every API request, checks for zero writes and covers search, filters, narrow layouts and pin assignment drafts. The layer test uses local data for both actors.

## Sheet scale — 2026-12-15

Publish the Pages Worker, index.html, static/workspace.js, workspace.css, markup-model.mjs, markup-geometry.mjs, markup-svg.mjs, page-scale.mjs and scale-dialog.mjs together over the current distribution. The postbuild step includes the two new modules. Preserve the versioned renderers and protected Revit download. No database or external service change is required. Refresh open tabs before editing dimensions with separate axis scales. Older viewers only understand the original scalar and millimetres.

Run node cloud/markup-smoke.mjs PATH_TO_DIST and the split view and layer tests on the candidate viewer. From cloud run reaction-smoke.mjs PATH_TO_DIST with MGL_SCALE_RELEASE=1, MGL_PAGES_WORKER set to the staged _worker.js, MINIFLARE_PATH set to the installed package and the screenshot, mentions and sheet review flags. The extra test saves a dimension through local D1 and reads it in another Edge context. After publication run the production ERP smoke with all current flags and repeat markup-smoke.mjs --live. All drawings in the browser scale test use synthetic API responses.

## Assignee name search — 2026-12-15

Publish index.html, static/workspace.js, static/workspace.css and static/assignee-search.mjs over the active Pages distribution. The Pages build and local FastAPI static route include the module. Run `node --test tests/assignee-search.test.mjs` and `node cloud/workspace-navigation-smoke.mjs PATH_TO_DIST`. Repeat the browser test with `--live` after `node cloud/erp-smoke.mjs`. The browser test covers keyboard and pointer selection with synthetic names and checks that searches and draft selection issue zero writes.

The dropdown search opens inside Add people. Keep the four files together. `cloud/markup-smoke.mjs` and the local Miniflare `reaction-smoke.mjs` verify that picking a person through the menu still creates the correction for the selected account.

For the active-staff directory, publish the Review Pages Worker that supports the private ERP `correctionOnly` flag before activating the expanded directory in ERP. Publish the ERP Worker and ERP Pages handoff after that check. When rolling back this change, revert the ERP directory first so an older Review Worker cannot bulk-share new uploads with correction-only accounts.

Publish Management assignment changes to the Review Pages Worker and the two assignee viewer modules together. The exception requires the `management` flag from the ERP directory. Publish Review before enabling that flag in ERP. Run the ERP auth suite and the staged and live workspace navigation smoke. The regression assigns a correction as a drawing member, confirms that only the selected PDF is shared, and checks prior ERP project eligibility.

## Online collaborators — 2026-12-15

Publish the scoped Team Worker first. Preserve the private ReviewTasks entrypoint and retry schedule. Publish index.html, static/workspace.js, static/workspace.css and static/live.mjs together on the latest Pages bundle. No migration is needed. Earlier viewers ignore the actor field.

From cloud, run `node reaction-smoke.mjs PATH_TO_DIST` with MINIFLARE_PATH, MGL_PAGES_WORKER and MGL_TEAM_WORKER pointing at Miniflare and the staged Pages and Team scripts. The three connections use two synthetic accounts. Run `node workspace-navigation-smoke.mjs PATH_TO_DIST` before publication and repeat with `--live` after the ERP smoke. The navigation test supplies synthetic presence frames and intercepts drawing API requests.

## ChatGPT draft pins — 2026-12-15

Ship index.html and static/workspace.js, static/workspace.css and static/chatgpt-review.mjs together over the latest Pages distribution. Preserve the deployed Worker, protected archive, versioned renderers and chatgpt-worker.mjs. No migration or other service release is required. Reload the tab to use the preview controls.

Run node cloud/chatgpt-smoke.mjs PATH_TO_DIST. In cloud, use MGL_CHAT_DRAFTS_RELEASE=1 with reaction-smoke.mjs PATH_TO_DIST, the matching staged Workers and the existing Miniflare and release settings. Verify one chosen pin through local D1 and another browser session. After the production ERP smoke, run node cloud/chatgpt-smoke.mjs --live. The live test loads published viewer files and intercepts drawing data, writes, clipboard and external chat requests.

## ChatGPT markup drafts in Corrections — 2026-12-15

Deploy the same four files as the draft pin release against the current production archive, keeping the deployed Worker, renderers and all other assets intact. No database change is needed. Run `node cloud/chatgpt-smoke.mjs PATH_TO_DIST` and the local two-user `reaction-smoke.mjs` with MGL_CHAT_DRAFTS_RELEASE=1 and the matching Workers. After the ERP smoke, repeat the viewer test with `node cloud/chatgpt-smoke.mjs --live`. It uses synthetic drawing data and intercepts writes and external chat. Check that 29 proposals appear under Corrections, a distant note fits with its target and a single accepted cloud reaches the other account in the local integration test. Existing ChatGPT replies remain usable at approximate grid locations. Use a fresh packet to request tools and more precise bounds.

## Add people for ChatGPT findings — 2026-12-15

Publish `index.html`, `static/workspace.js`, `static/workspace.css`, `static/chatgpt-review.mjs` and `static/assignee-search.mjs` together over the current Pages archive. Run `node cloud/chatgpt-smoke.mjs PATH_TO_DIST` and the loopback `reaction-smoke.mjs` with `MGL_CHAT_DRAFTS_RELEASE=1` and `MGL_CHAT_ASSIGNEES_RELEASE=1`. After the production ERP smoke, repeat the viewer smoke with `node cloud/chatgpt-smoke.mjs --live`. The integration test verifies the assignment and receipt in isolated browser sessions with local D1. The hosted viewer test uses synthetic data and intercepts writes. Reload open workspaces to use the card picker.


## Reading markup drafts — 2026-12-15

Release `index.html`, `static/workspace.js` and `static/workspace.css` together on the current Pages bundle. No migration or other service deployment is needed. Refresh open workspaces. Run `node cloud/markup-smoke.mjs PATH_TO_DIST`, `node cloud/workspace-navigation-smoke.mjs PATH_TO_DIST` and `node cloud/chatgpt-smoke.mjs PATH_TO_DIST`. The markup smoke includes `draft-reader-smoke.mjs`. After the production ERP smoke with the current flags, repeat these three viewer tests with `--live` in place of the path. Each uses synthetic drawings and intercepts the drawing API.

## ChatGPT draft recovery — 2026-12-15

Release `static/workspace.js` and `static/chatgpt-review.mjs` together over the current Pages bundle. No migration is required. Keep the original ChatGPT reply before refreshing an older viewer. Lists that older viewers kept only in memory must be imported once on the new viewer.

Run `node cloud/chatgpt-smoke.mjs PATH_TO_DIST` and the markup and workspace navigation tests. In cloud, run the loopback `reaction-smoke.mjs` against the staged Workers with both ChatGPT flags and the current regression flags. Confirm that reloading the sender leaves the other session free of private drafts and creates no additional markup or assignment. Run the ERP smoke and repeat the three viewer tests with `--live` using synthetic drawing data.


## Legible text markups — 2026-12-15

Release `static/markup-svg.mjs`, `static/workspace.js` and `static/workspace.css` together over the latest Pages distribution. Refresh the viewer after deployment. No migration or other service release is needed.

Run `node cloud/markup-smoke.mjs PATH_TO_DIST` including the synthetic `markup-text-smoke.mjs`, plus the workspace navigation and ChatGPT viewer smokes. Point MGL_PAGES_DIST at the same folder for `node cloud/layer-smoke.mjs`. Run the local two-account reaction smoke with the matching Workers. After the production ERP smoke repeat the four viewer checks with `--live` using intercepted drawing requests. Check the text over dense linework, the page edges, an adjacent arrow on mobile, and the full long comment in the sidebar.

## Calibrating a resized drawing — 2026-12-15

Publish index.html and static/workspace.js, page-scale.mjs, scale-dialog.mjs, browser-pdf.mjs and pdf-dimensions.mjs together. Keep the live PDF.js and PDFium paths, Worker and private Revit package. The postbuild step copies the new reference reader. No migration is needed. Refresh open tabs after release.

Run node cloud/markup-smoke.mjs PATH_TO_DIST including cloud/scale-smoke.mjs, the split view and layer smokes and the local two-account reaction smoke with MGL_SCALE_RELEASE=1. Check that selecting 1:200 preserves the true paper scale, cancel leaves the measurement intact, calibration updates the result and an adjacent labelled span agrees after reload. Run the ERP smoke and repeat the viewer tests with --live and synthetic drawing requests.

## Editing and withdrawing replies — 2026-12-15

Apply the additive D1 migration `0021_comment_changes.sql` after 0020. Deploy `_worker.js`, `static/workspace.js` and `static/workspace.css` together over the latest Pages distribution. Refresh open tabs. The Team Worker already handles comment signals. Keep the migration and the attachment visibility checks if rolling back the viewer. Earlier Workers can expose withdrawn screenshots.

Set MGL_COMMENT_CHANGES_RELEASE=1 and MGL_MENTIONS_RELEASE=1 alongside the existing flags. From cloud, run `node reaction-smoke.mjs PATH_TO_DIST` with MINIFLARE_PATH, MGL_PAGES_WORKER and MGL_TEAM_WORKER pointing to the local package and staged scripts. After publication run `node erp-smoke.mjs`. The first test uses synthetic accounts and local data. The production checks use anonymous requests.

## Revit sheet matching and launch recovery — 2026-12-15

Release `static/workspace.js` and `static/revit-pick.mjs` together on the latest Pages bundle. Keep the existing ZIP, worker and loopback policies. Refresh open tabs. Run `node cloud/sheet-naming-smoke.mjs PATH_TO_DIST` with MGL_RENDER_PYTHON pointing to the repository virtual environment's Python executable. Repeat with `--live` after the ERP smoke. The test intercepts the launcher click and simulates desktop responses. Use the separate EndpointSmoke and revit-pick-smoke checks above with Revit closed.

For native acceptance use a saved test project with a known sheet and another sheet active. In the full Review tab allow local network access, select V, click the PDF page and choose Open in Revit. Verify the actual active sheet in Revit. If the add-in is already installed, use the version link in Review to launch Revit. The standalone launcher takes a fixed year from the registered protocol. Double-clicking its executable supplies no year. Open the matching saved project while the selection remains open. Close the card to cancel a pending wait.

## PDF detail progress — 2026-12-15

The first tab release added the progress elements to index.html. For the determinate bar, publish static/workspace.css, static/workspace.js, static/browser-pdf.mjs and static/split-view.mjs together with the new versioned static/pdfjs directory from cloud/build.mjs. Keep prior PDF.js versions for open tabs and preserve the PDFium worker path. Verify the active PDF.js API and worker hashes. Refresh existing tabs. No service or schema changes are needed.

With MGL_RENDER_PYTHON set to the virtual environment Python, run `node cloud/prepared-pdf-smoke.mjs BASELINE_DIST CANDIDATE_DIST` with MGL_ZOOM_RETRY=1. Set MGL_OVERVIEW, MGL_PREPARATION_GATE and MGL_PREPARED_REVISIT to 1 for the wider local suite. Run `node cloud/split-view-smoke.mjs CANDIDATE_DIST`. After the ERP smoke, repeat the zoom check with MGL_ZOOM_RETRY=live and the split check with --live. Both use synthetic PDFs and intercept drawing requests.

## Printed Revit sheet titles — 2026-12-15

Ship static/workspace.js, static/browser-pdf.mjs, static/revit-pick.mjs and static/revit-title.mjs together. Preserve the active PDF.js and PDFium paths, bridge ZIP and all current service bindings. The new module is copied by cloud/include-revit.mjs and allowed by the local FastAPI static route. Refresh open tabs. No database backfill or installer update is needed.

Run the five-page `node cloud/sheet-naming-smoke.mjs PATH_TO_DIST` test with MGL_RENDER_PYTHON pointing to the virtual environment Python. Repeat with --live after the production ERP smoke. Confirm a unique upper-left heading opens the matching sheet and a different printed floor range waits for one confirmation. Never run the synthetic listener beside an active Revit on the same port.

## Open in Revit setup guide — 2026-12-16

Publish static/workspace.js, static/workspace.css, static/revit-pick.mjs and static/revit-bridge.mjs together over the current distribution. Preserve api/revit/MglReviewBridge.zip, its authentication, the renderer paths, Worker and bindings. No migration or add-in change is required. Refresh existing tabs. A working installation needs no reinstall.

Run the sheet naming smoke above against the staged and live viewer. It serves the candidate ZIP through the local Worker with synthetic sessions and compares the downloaded bytes. The ERP smoke checks that unauthenticated production downloads fail. Run the picker and Smart Sync tests with their separate synthetic listeners while Revit is closed. To verify a new workstation manually, use Open in Revit, download the ZIP, follow the five steps, open the matching saved project and retry. For an existing installation check Add-Ins → MGL Review and the site's local network permission before reinstalling.

## Default assignee from Гүйцэтгэсэн — 2026-12-18

Ship static/workspace.js, static/assignee-search.mjs, static/revit-title.mjs and static/chatgpt-review.mjs together over the active distribution. Preserve the Pages Worker, installer, renderer paths and bindings. No service release, schema change or hosted PDF backfill is needed. Refresh open tabs.

Point MGL_RENDER_PYTHON at the virtual environment Python. Run `node cloud/performer-smoke.mjs PATH_TO_DIST`, the navigation, markup, ChatGPT and sheet naming smokes, and the local multi-user reaction smoke. Repeat the viewer checks after the production ERP smoke with `--live`. The performer smoke keeps the synthetic PDF, directory and assignment writes in the local fixture even when loading public assets.

## Sidebar markup navigation — 2026-12-18

Publish static/workspace.js and static/geometry.mjs together over the active Pages distribution. Preserve the Worker, renderer versions, protected archive, bindings and other viewer changes. No migration or service change is needed. Refresh open tabs.

Run `node cloud/markup-motion-smoke.mjs PATH_TO_DIST`, the workspace navigation, markup and split view smokes on the candidate, then repeat with `--live` after the production ERP smoke. The motion fixture measures displayed positions using synthetic sheets, holds a correction request during travel, interrupts scrolling and verifies rotation, single-page mode and reduced motion. The API calls stay local to the fixture.

## MGL Review Studio — 2026-12-18

Publish index.html, static/workspace.js, static/workspace.css and static/review-preview.png together over the latest verified distribution. Preserve the existing host, ERP paths, bindings, PDF assets and installer. The ERP login and connection screens must also carry the name before running the updated production `node cloud/erp-smoke.mjs`. Keep the Login with System link and test both desktop and mobile redirects. Run workspace-navigation-smoke.mjs and catalog-move-smoke.mjs with the release directory, then repeat with --live. Refresh open tabs. No data migration.

## Multiple markups in one task — 2026-12-18

Publish the Pages Worker with index.html, static/workspace.js, static/workspace.css, static/markup-model.mjs, static/markup-geometry.mjs, static/approval-queue.mjs, static/revision-check.mjs and static/layer-output.mjs. Keep the active renderer paths, bridge archive and bindings. The shape JSON uses the existing issue record. No migration or separate ERP or Team Worker release is needed.

Run `node cloud/task-markups-smoke.mjs PATH_TO_DIST` before release and repeat with `--live` after the production ERP smoke. The fixture uses the packaged Worker and local synthetic data in both runs. Refresh open tabs to see all marks. Preserve support for `shape.additional` during rollback. Older viewers only show the primary mark and an older Worker could discard additional shapes on edit.

## Draft visibility on the sheet — 2026-12-18

Ship index.html, static/workspace.js and static/workspace.css together over the latest verified Pages distribution. Preserve the Worker, bindings, bridge archive and renderer paths. Refresh open tabs. This change requires no migration or service update.

Run the markup, task, ChatGPT, motion and layer browser tests against the candidate. Run reaction-smoke.mjs with the packaged Worker on loopback to check live preview, comment privacy and publication. After the production ERP smoke, run `node cloud/markup-smoke.mjs --live`, `node cloud/task-markups-smoke.mjs PATH_TO_DIST --live` and `node cloud/chatgpt-smoke.mjs --live` with their synthetic drawing fixtures.

## One task across PDF sheets — 2026-12-18

Publish the Pages Worker, index.html and the static files workspace.js, workspace.css, markup-model.mjs, approval-queue.mjs, revision-check.mjs and layer-output.mjs together. Preserve current bindings, renderer paths and the bridge archive. No schema change, Team Worker or ERP deployment is required. Refresh existing tabs. Preserve both the page-aware viewer and the validating Worker when rolling back later releases. A single-sheet viewer can show additional shapes on the wrong page.

Before publication run `node cloud/task-markups-smoke.mjs PATH_TO_DIST` and `node cloud/approval-queue-smoke.mjs PATH_TO_DIST`. Repeat both with `--live` after the production ERP smoke. These fixtures keep API writes local, even with live static assets. Verify one notification, one My work entry, per-sheet navigation, editing, assignment retry, layered export and page-specific approval previews.

## Compact task editor — 2026-12-18

Ship index.html, static/workspace.js and static/workspace.css together on the current Pages bundle. Retain the page-aware Worker and all bindings. Refresh open tabs. Run `node cloud/task-markups-smoke.mjs PATH_TO_DIST` locally and again with `--live` after the ERP smoke. The test checks three default form buttons, short phone layout, option retention, required drawing fields and one assignment across five sheets.

## Individual notes in a PDF task — 2026-12-18

Keep the Pages Worker and the viewer together. The scoped files are _worker.js, index.html and static/{workspace.js,workspace.css,markup-model.mjs,markup-controls.mjs,markup-geometry.mjs}. Older Workers discard the optional note when saving a shape. Retain note validation in future deployments and rollbacks. No schema, bindings, Team Worker or ERP update is needed. Refresh open tabs. Run the task and approval queue browser tests with the candidate distribution and repeat with `--live` after the ERP smoke. Check independent multiline notes, selection, editing, reload, and the list and panel size preferences.

## Removing a published mark — 2026-12-18

Ship _worker.js, index.html, static/workspace.js and static/workspace.css together. Retain the existing schema, bindings, Team Worker and ERP. Run the task browser test on the candidate and on live viewer assets with synthetic requests. Verify the member who assigned a task, the reviewer and the recipient, cancellation, stale selection refusal, a primary mark on another sheet and explicit whole-task withdrawal. Use the packaged Worker locally for all deletion tests. Refresh open tabs.

## PDF list columns and row menu — 2026-12-29

Apply the additive Review D1 migration 0022_document_renames.sql before the Pages release. Give it the next free number if 0022 is taken. The health check and the PDF list read the new table. Ship _worker.js, index.html, static/catalog-actions.mjs, static/workspace.js and static/workspace.css together. Keep the table and trigger on rollback. No ERP or Team Worker change is needed.

From cloud, run node embed-catalog-smoke.mjs PATH_TO_DIST for the ERP tab and node catalog-move-smoke.mjs PATH_TO_DIST for the full workspace, plus pdf-drop-smoke.mjs and pdf-versions-smoke.mjs. Set PLAYWRIGHT_BROWSER_CHANNEL=chrome where Edge is unavailable.
