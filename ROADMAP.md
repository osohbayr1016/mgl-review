# V1 implementation checkpoint — 2026-12-08

Product goal: fast, accurate, easy-to-use standalone PDF review and closed-loop ERP correction workflow; no full Bluebeam clone. Repository https://github.com/osohbayr1016/mgl-review; proposed review.mglenc.com.

- [ ] P0: production repository + engine decision. Native PDFium/MuPDF comparison executed on synthetic data. PDF.js and WASM comparisons, real Revit files and licensing decision outstanding.
- [ ] P1: streaming engine. Native tile prototype and local JS viewport lab implemented; synthetic tile alignment test passed. Production native Rust worker, HTTP range/auth, browser vector detail, asynchronous/resumable uploads, caching, GPU, 2 GB validation outstanding.
- [ ] P2: PDF workspace: all markup tools, page navigation, undo/redo, search, rotation, fullscreen, autosave, filtering, export.
- [ ] P3: issue assignment, deadlines, priorities, evidence, comments, review transitions and audit.
- [ ] P4: ERP integration. Auth/OAuth and notification sources inspected; dedicated scoped SSO, employee/project directory and notification bridge outstanding.
- [ ] P5: real-time collaboration: presence, cursor, viewport follow, instant updates, offline recovery, conflict handling.
- [ ] P6: revision comparison, PDF export and calibrated measurement.
- [ ] P7: security, multilingual accessible UI, backups, monitoring, stress and visual regression testing, deployment.

Previous blocker: connected GitHub API returns 404 for mgl-review; installed repository search no match. No commits or ERP mutations. Starter delivered locally. Next: grant repository access, inspect existing tree/instructions before adding files, commit verified prototype, implement browser PDF.js/PDFium WASM benchmark before engine commitment. No V1 release until all gates verified.

## Latest checkpoint — 2026-12-08
- Repository now publicly readable, main initialized with README. GitHub create-tree write returned 403 Resource not accessible by integration; no commit landed. Grant GitHub app access to mgl-review.
- P3 local workflow domain and transactional SQLite store implemented: assignment, evidence-based submission, reviewer-only approval/rejection, stale version rejection, audit event and outbox atomicity. Not yet connected to UI, HTTP, D1 or ERP. Canonical page rotation/crop transforms and evidence ownership authorization still outstanding.
- Seven Python tests passed; JavaScript syntax check passed. Browser end-to-end, real drawings, 2 GB, concurrency and production deployment not verified.
- Next: push this checkpoint; implement real browser engine benchmark and React viewer, then integrate authenticated API with D1/R2. No ERP mutations.

## Checkpoint — P0–P3 local pilot, 2026-12-08

**P0: partial.** Native PDFium/MuPDF synthetic benchmark available. PDF.js/PDFium WASM browser comparisons and real Revit corpus still missing. No worldwide performance claim.

**P1: partial.** Native tile generation, multi-resolution viewport, low-resolution backing layer, private original and tile endpoints, HTTP byte range support, immutable revisions, source integrity, bounded upload streaming, native text extraction. Full-document preprocessing still blocks publication until ready, and caps tile count; no validated 2 GB processing, resumable multipart uploads, cloud queues, GPU benchmark, persistent cache, or native Rust production worker.

**P2: local workspace implemented, not browser-certified.** Page selection, PDF original access, zoom/pan, rotation, fullscreen, pin/arrow/rect/ellipse/cloud/pen/highlight/text tools, normalized positions, draft undo/redo, same-tab draft recovery, text search, status/employee/priority filters and keyboard shortcuts. Existing markup editing, fully rendered thumbnails, robust accessibility, vector detail, calibrated measurement, export and browser interaction verification remain. React/Tailwind migration blocked by npm network DNS failure. The existing plain JS interface is a deliberate temporary pilot.

**P3: local domain and HTTP flow implemented and tested.** Authenticated local reviewer/employee identities, document membership, assignments, due dates, priorities, comments, attachments, evidence-based revision or supporting file submission, immutable PDF revisions, reviewer approval/rejection, repeat correction, version conflicts, status audit and activity records, transactional outbox, internal notification inbox and deep links. API tests exercise complete rejection/resubmission/approval, unauthorized access, attachment ownership and concurrency. Browser smoke test was authored but blocked by Chromium navigation policy. ERP identity and notification delivery belong to P4; the local notification inbox is not ERP integration. No claim of production P3 completion.

**Verification:** 11 Python tests passed and 4 Node rotation tests passed; JS syntax validated. Chromium browser smoke blocked. GitHub create-tree retried and returned 403 (public read permission did not grant integration write access); no changes committed. Existing ERP untouched. Next: grant connector write access, import this archive, execute browser smoke locally, correct remaining browser issues, benchmark real drawings and port validated P0–P3 behavior to Cloudflare/React. Do not skip these gates before V1.

## Checkpoint — P4/P5 local implementation, 2026-12-08

**P0 (40%)** Native benchmark completed; real Revit corpus and browser engines pending. **P1 (45%)** local tiles/range/search/immutable revisions work; native production worker, GPU, cache, async multipart and 2 GB validation remain. **P2 (80%)** workspace including versioned editing of open markups, geometry tools, local draft, text search, navigation, filters and preview; browser and React production migration pending. **P3 (90%)** tested local API and domain closed-loop, concurrent version handling and audit; full browser/deployed workflow not verified. **P4 (65%)** secure bridge contract/client, one-time SSO code exchange, state and deep-link preservation, ERP-backed identity/project scope and access revocation, local session cookie, employee directory, project membership, notification outbox delivery with ERP dedupe key and retry runner. Contract exercised against HTTP MockTransport; actual ERP counterpart not installed or deployed, real employee mapping/profile images/permission policy and notification UI integration remain. **P5 (80%)** SQLite transactional change journal, authorized WebSocket rooms, cursor replay, reconnection, ephemeral cursor/viewport presence, viewport follow, live issue/comment/revision refresh, versioned markup editing, optimistic status changes with rollback, local draft recovery, conflict detection. Local single-process implementation; no shared multi-instance presence, Durable Objects, full offline operation queue, or browser certification. **P6 (10%)** immutable revisions and evidence access; visual comparison, export, calibration remain. **P7 (25%)** regression/security checks and benchmark; production auth audit, backups, monitoring, accessibility, localization, load and deployment remain. Percentages are judgment-based, not test coverage.

Verification: 16 Python + 6 Node tests pass. Synthetic local 100 distinct authenticated clients, 5 assignment broadcasts, 500 deliveries: median 77.25 ms, p95 108.27 ms, maximum 112.33 ms. Scope limited to HTTP request start -> WebSocket change journal reception; no browser reconciliation, presence load, WAN, ERP or Cloudflare. Raw output: benchmarks/live.json. Browser smoke rerun blocked by Chromium ERR_BLOCKED_BY_ADMINISTRATOR. GitHub repository readable, but Git tree creation still 403; branch head unchanged. No production ERP changes or deployment. All current code packaged locally. 

Next: grant GitHub write access and import this checkpoint; implement and test ERP-side contract from ERP_BRIDGE.md in an isolated staging branch, run two-browser workflow/follow tests on workstation, benchmark real documents and browser engines, move rendering and collaboration to production architecture; do not mark P0–P5 complete before these gates pass. Continue P6/P7 after verified gates. Do not publish company drawings, credentials or private ERP implementation in public repository.

## Standalone quality checkpoint — latest continuation

Implemented: preview-first upload publication; authenticated atomic on-demand tile cache; bounded eager rendering optimization; streaming upload disk writes; indexed WAL-backed batched issue snapshots; guarded parallel document navigation; lower cursor traffic; CI recipe and reproducible preprocessing benchmark. 18 Python and 7 JS tests passed locally; 100-client fan-out benchmark passed. Do not describe P0–P5 as fully production-ready.

Next coding milestones, in order: (1) real engineering PDF corpus and page-box/rotation/annotation rendering fidelity tests; (2) isolated renderer with bounded queue, storage limits and cancellation; (3) true full-page thumbnails, vector/high-DPI detail, browser GPU/FPS and cache benchmark; (4) browser E2E review and concurrency tests; (5) revision side-by-side comparison, markup export and calibrated measurements (P6); (6) production auth/tenant security, backup and restore, CI results and deployment (P7). Actual ERP integration is deliberately deferred at the user's request. Keep single-process modular monolith until measurements justify additional services. No GitHub write in this checkpoint.

## Refined quality checkpoint — latest

P0 ~50%: same native benchmark; browser engines/real corpus pending. P1 ~75%: full-sheet previews, lazy 4x/8x levels, bounded adaptive raster reuse; no native process isolation, GPU/vector browser, disk quota, resumable upload or 2 GiB verification. P2 ~88%: full thumbnails, lower draft repaint overhead, navigation guard and export UI; browser smoke blocked, React migration not done. P3 ~90%: existing tested workflow retained. P4 ~65%: staged adapter only, real ERP explicitly deferred. P5 ~85%: durable snapshot consistency and 100-client benchmark with revocable sessions; no deployed or offline full collaboration certification. P6 ~65%: vector shape export with Unicode popup notes (100 MiB cap), same-page side-by-side bounded previews and session-only calibrated distance UI; automatic diff, synchronized deep zoom, durable calibrated annotations, complete flattened text, and actual browser verification pending. P7 ~45%: randomized revocable local sessions, new access/rotation/fidelity tests, CI browser smoke recipe; no public deployment, renderer process isolation, quota, backups, security review, full accessibility/localization. All percentages are rough engineering estimates, not test coverage.

Verification: 21 Python + 8 Node tests pass; syntax check. Browser smoke blocked (ERR_BLOCKED_BY_ADMINISTRATOR); CI not run. 100 local signed-in clients received 500/500 events; median 53.44 ms, p95 101.8 ms. Adjacent tile group 12.9% faster, first tile 6.82 ms slower; raw benchmarks retained. No GitHub write attempted in this local-only pass. No ERP mutation. Next: isolated renderer process and bounded disk/queue resource budgets, browser smoke and real drawing fidelity benchmark, persistent calibrated measurement and synchronized detail comparison, final production gates. Existing local FastAPI/SQLite/JS single-process deployment remains intentional.

## Developer handoff checkpoint — 2026-12-08
AGENTS.md and PROJECT_SPEC.md now provide durable continuation instructions, complete product acceptance scope, priorities, target architecture, current implementation boundaries and measured-vs-target distinctions. This is a documentation-only update to the refined source snapshot; no feature progress claimed. GitHub main was checked and contained only README.md; attempted creation of AGENTS.md returned HTTP 403 (integration write access). No remote commit confirmed. Import the complete handoff tree after resolving repository write access, then execute the next coding milestone described in AGENTS.md. Production ERP integration remains deferred.

## P7 hardening checkpoint — latest continuation
P0 ~50%, P1 ~80%, P2 ~88%, P3 ~90%, P4 ~65%, P5 ~85%, P6 ~65%, P7 ~75% (judgment, not coverage). New P7: reusable isolated renderer with timeout/recycle and Linux resource limits, bounded queue, request/stream/storage limits, failed-login throttle, origin/host/security header checks, health/local reviewer metrics, offline checksummed portable backup/restore with session invalidation, non-root Docker recipe, retry of transient tile errors, improved dialog labels. Rejected one-shot worker design after measuring startup overhead. 27 Python + 8 JS tests passed; JS syntax check passed. Latest local 100-client test 500/500 events, p95 126.61 ms, max 152.31 ms. Browser smoke still blocked by admin policy; Docker unavailable, recipe unbuilt. No live ERP or remote GitHub changes. See DEPLOYMENT.md for explicit release gates and backup/restore commands. Remaining P7: OS-level renderer sandbox, real filesystem/per-user quota and cache eviction, dependency audit and pinned production dependencies, full localization/accessibility, actual Docker/CI/browser verification, sustained mixed workload/real Revit/2 GiB, automated offsite backups/monitoring and external security review. Next developer: import this tree, run CI and browser tests on permitted host, build container, test authorized real files, isolate native service privileges, then close production gates. Do not deploy local-token auth publicly.

## P7 release candidate hardening — latest checkpoint
P0 ~50%, P1 ~80%, P2 ~88%, P3 ~90%, P4 ~65%, P5 ~85%, P6 ~65%, P7 ~85% (engineering estimate; not coverage or release certification). New: persistent per-employee original/evidence quotas with concurrent reservations; atomic login failure throttle; loopback Host restrictions; total/per-user/per-document WebSocket admission and bounded slow sends; offline dry-run cache eviction preserving originals/initial previews; GnuPG encrypted portable snapshot and bounded recovery; hardened local Compose recipe. 34 Python + 8 Node tests passed; JavaScript syntax passed. Seven new tests cover concurrent throttle, quota persistence and isolation, eviction/regeneration fidelity, live caps, slow sends, Host guard and encrypted backup/corruption/budget. Actual 100-client/500-event loopback test median 57.91 ms, p95 113.38 ms, max 155.26 ms; maximum exceeds 150 ms target. Browser retry blocked by administrator policy. Docker absent; Compose unexecuted; no production/ERP changes, no GitHub commit attempted in this pass. Remaining: OS-level native sandbox and filesystem quotas, safe automatic cache eviction, scheduled encrypted offsite transfer/retention, dependency audit, complete Mongolian and accessibility, real Revit/2 GiB and mixed workload, browser/container verification, external security review and deployed monitoring. Next: import tree and run CI/browser/Compose on permitted host; run real document fidelity/performance matrix; close sandbox and operations gates. Do not publish local-token pilot.

## Latest checkpoint — final workflow speed pass
- Added bootstrap and transactional exact-revision workspace snapshot with replay cursor; removed redundant default-document navigation and initial snapshot reload.
- Added bounded changed-issue delta API and background counter refresh; use mutation responses immediately.
- Added role-specific cross-document My work queue, Next task, direct markup focus, Upload & submit, and Compare correction. Employee defaults to assigned-to-me filter.
- 37 Python + 9 JS automated tests passed (46 total); browser smoke updated but blocked by Chromium navigation policy. Benchmark: 52.56 -> 2.749 ms, 794891 -> 1591 bytes for single-issue reconciliation on a 500-issue fixture.
- No production release claim; initial full snapshot still transfers all histories. Remaining: real browser UX/frame timing, large Revit corpus, 2 GiB stress, production ERP, deployment and sandbox audit. No remote commit.

## Cloudflare production test checkpoint — 2026-12-09

- Direct-uploaded Pages deployment `bf154a07` to `mgl-review.pages.dev` in the MGL E&C account. Applied the production D1 schema to `mgl-review-db` and bound the private `mgl-review-files` R2 bucket. Created expiring reviewer, architect and observer test accounts.
- Production Microsoft Edge smoke passed a synthetic cropped and rotated PDF, authorized range reads, search, markup assignment, employee deep link, revised PDF submission, two-user journal reconciliation, visual comparison, reviewer approval, inbox, audit, scoped attachment access and session revocation. Unauthorized file reads and stale-version approvals were rejected.
- The production pilot uses PDF.js and journal polling. Native PDFium, annotated PDF export, live cursors and ERP integration are outside this deploy. Use synthetic PDFs within 25 MiB and 200 pages. Real Revit fidelity, 2 GiB ingestion, load, backup/recovery and full production release review remain open. The local implementation still has its own verification path. No Git commit or push was requested.

## ERP staff sign-in — 2026-12-09

- Review Pages `473ac45b` uses the MGL E&C ERP browser login. Company ERP `cd42a4d1`, Worker `d5a898f2`, and Pages `6289aa2c` provide the private entrypoint and consent screen. Additive migrations ERP `0510` and Review `0002` are applied.
- ERP admins act as reviewers. Senior, engineer and architect roles act as employees. ERP checks account, session, office access and project visibility. Review additionally requires drawing membership. Old pilot tokens are disabled on the hosted site and pilot drawings remain separate from ERP drawings.
- Production Edge smoke confirmed the existing ERP login redirect, private binding and storage health, unauthorized access denial and rejection of invalid handoff codes. Fixtures verified valid exchange, replay protection, logout revocation and project permission removal. A live employee sign-in was outside this verification. ERP notifications remain outside this release.

## Large PDF upload and sheet loading — 2026-12-09

- Review Pages `b7efac53` and additive D1 migration `0003` enable PDF uploads up to 2 GiB through private R2 multipart upload. Uploads can resume confirmed parts in the same browser tab. A published file retains its original bytes.
- The browser reads the selected sheet through HTTP ranges and resolves geometry lazily. The isolated release used the previous production workspace as its UI baseline during concurrent local UI work.
- Local Edge/Workerd passed a 228,985,675-byte, 55-sheet synthetic PDF with forced interruption, resume, full SHA-256 equality, cropped/rotated first sheet and a raster-heavy later sheet. The first viewport requested 396,107 PDF bytes and appeared 382 ms after completion. Local two-user smoke and 13 Node tests passed. A real Revit or 2 GiB PDF and a signed-in WAN upload remain unverified.

## Icon controls and neutral viewer canvas — 2026-12-09

- Pages deployment `c309efae` updates the workspace HTML, CSS and JavaScript on the `b7efac53` production baseline. The neutral canvas is `#e5e5e5` with white PDF sheets. Action and status icons retain accessible names and tooltips. Drawing names, instructions, comments and measurement values stay visible.
- Edge passed the local FastAPI and Pages/Workerd two-user review flows. The native-browser check exercised the file chooser, toolbar at 320 px, assignment, editing, submission, comparison and approval. Node passed 13 tests. Python passed 36 tests and skipped one because GnuPG was unavailable.
- Production returned matching hashes for the three updated assets. Edge confirmed the sign-in icon and canvas color, and `node cloud/erp-smoke.mjs` verified storage health, access denials and navigation into ERP. Signed-in review was exercised on the local fixtures.

## Continuous PDF scrolling — 2026-12-09

- Pages deployment `0846ae97` stacks the sheets in the viewer. Scrolling updates the page indicator and thumbnail selection. Sheet buttons, text search and correction links jump to the corresponding sheet. The previous Pages deployment is `c309efae`.
- Local Edge passed mixed-size PDF scrolling in both directions, keyboard navigation, touch emulation, exact-sheet correction links and the two-user review flow. FastAPI/PDFium also passed scrolling and the review flow. The 55-sheet multipart regression passed.
- Production served matching SHA-256 hashes for the three updated viewer assets. The production ERP smoke passed. Signed-in document scrolling was checked locally with synthetic drawings. Employee-session and real Revit verification remain open.

## Resizable Sheets panel — 2026-12-09

- Pages deployment `ec98ea8e` adds a drag handle and keyboard adjustment to the Sheets panel. Width is stored in the browser and constrained by the viewport. The previous Pages deployment is `0846ae97`.
- Local Edge passed mouse resizing in both directions, keyboard adjustment, persistence after reload, compact touch and viewport limits, continuous scrolling, and two-user review. The three deployed viewer assets matched the tested bundle. Production storage and ERP sign-in smoke passed. Signed-in resizing was verified on synthetic local drawings.

## Bounded browser PDF preparation and streamed transfer — 2026-12-09

- Pages deployment `92f163bd` replaces whole-file PDF.js backing arrays with sparse range storage, limits the active worker's source reads, serializes canvas rendering and releases workers across revision changes. The uploader opens the published revision from the selected local file. Other sessions read authenticated byte ranges.
- Small PDFs and the first part of large uploads stream into R2 after a signature check. The small-file SHA-256, resumable parts, source bytes and all publication checks remain available.
- The Windows Edge loopback benchmark on a 228,985,675-byte, 55-sheet PDF recorded median first-visible latency of 340 to 263 ms and renderer working set at that point of 262 to 195 MiB. Median file selection to publication was 6.45 to 6.32 seconds. An interrupted upload reused 12 parts and the complete SHA-256 matched. See BENCHMARK.md for raw samples and method.
- Local Edge two-user smoke passed. Node passed 15 tests. Python passed 36 tests and skipped the encrypted-backup test because GnuPG was unavailable. Production ERP, authorization and storage smoke passed and all six changed script assets matched the tested build. The previous deployment was `ec98ea8e`. No D1 migration was pending. Verify real Revit files, peak browser memory, the 2 GiB ceiling and signed-in WAN uploads next.

## Faster PDF opening — 2026-12-09

- Pages deployment `bc52f556` builds on `92f163bd`, which batches neighboring tiles. The PDF worker starts alongside the initial read. Authorized remote reads start the first and last chunks together, and a failed last-chunk prefetch falls back to the ordinary range read.
- Local Edge passed exact pixel comparison of batched and individual tiles on a cropped, rotated sheet, a forced range interruption, the two-user review flow, and multipart resume with a matching original SHA-256. The 55-sheet fixture reused 12 parts. Its first viewport appeared 204 ms after publication from the selected file.
- Production PDF assets matched the tested build and the ERP smoke passed. Timings and the second-sheet trade-off are recorded in BENCHMARK.md. Real Revit and signed-in WAN opening remain open.

## Software rendering and large scan limits — 2026-12-09

- Pages deployment `a4c98c7d` uses software Canvas 2D, fixed raster and canvas limits, a direct grayscale/RGB downsampling path for large scans, and bounded viewport raster caches. It renders sharp tiles on the active sheet and previews on neighboring visible sheets. The deployed package retains the Pages API and bindings from `bc52f556`.
- The guarded Edge scan test measured a 1,212,014,596-byte baseline canvas request and a 17,280,000-byte maximum request in the new renderer. It measured 660,267,008 to 225,738,752 bytes sampled peak renderer working set and 664 to 277 ms to first visibility. The test verified scan and vector pixels, explicit oversized-raster handling, zoom, and recovery on the next sheet.
- The scoped package passed the Edge two-user review smoke and exact original SHA-256 after a 229 MB interrupted upload that reused 13 parts. Seventeen Node tests passed. Python passed 36 tests and skipped the GnuPG backup case. The five production script assets matched the local package, and ERP sign-in and access smoke checks passed. Peak workstation RAM, GPU VRAM and real Revit corpus performance remain to be measured.

## Restore previously rendered PDF sheets — 2026-12-09

- Pages deployment `a4c98c7d` introduced the sheet cache and range retry. Confirmed that `cb8acebb` carries these changes, matched the live assets to the release bundle, and passed `node cloud/erp-smoke.mjs`.
- The browser retains completed overview and detail canvases for the open revision in 16 MiB and 32 MiB caches, respectively. It cancels offscreen work in progress and reuses completed pixels on return. Foreground tiles take priority and transient PDF range failures get one retry.
- Edge/Workerd passed wheel and keyboard navigation, reuse of the exact canvases when returning from sheet 4, PDF text search, and the two-user correction and approval flow on the deployed bundle. The median sharp return fell from 162 ms to 16 ms on the synthetic comparison. Initial and raster-sheet timings are recorded in BENCHMARK.md. Nineteen Node tests and 36 Python tests passed. The GnuPG-dependent case was skipped. Employee-authenticated production PDF viewing and real Revit timing remain unverified.

## Assign corrections to ERP employees — 2026-12-09

- Pages deployment `cb8acebb` shows active ERP employees with access to the drawing's project, including employees who were omitted from the original upload. Assignment creates the issue and drawing membership in one D1 transaction. The release updates the viewer script and Pages Worker from `a4c98c7d` and uses the existing ERP binding and schema.
- Edge/Workerd passed project filtering, saved draft recovery, assignment to a new drawing member, and the employee's correction deep link with an ERP fixture. The two-user local pilot smoke passed. Production asset hashes, D1/R2 health, private ERP binding, access denial and navigation to ERP sign-in passed. Real employee sign-in and assignment on production remain unverified.

## Sheets scrollbar and resize handle — 2026-12-09

- Pages deployment `b8fa4dac` gives the Sheets resize handle its own grid column and adds spacing on touch screens. It updates `workspace.css` on the `cb8acebb` production bundle.
- Edge/Workerd passed scrollbar drag, wheel scrolling, horizontal resizing, keyboard resizing, width persistence, touch scrolling at 390 px and the two-user review workflow. The production CSS and six baseline assets matched the tested package by SHA-256. The production ERP smoke passed. Signed-in production Sheets interaction remains unverified.

## Faster opening, visible markup tools and ERP collaboration — 2026-12-09

- Pages `4abe5629` opens the authorized revision and linked issue from one bootstrap request. Public PDF.js assets use versioned immutable URLs. Previous PDF asset paths were retained for open browser tabs.
- The named Markup menu exposes all tools and shortcuts. The drawing owner assigns corrections using the labeled action. Other members see the permission hint. The new live header shows the connection and lets members follow a collaborator.
- Worker `52ef3402` hosts authenticated WebSocket rooms and the ERP retry schedule. Review D1 `0004` adds a transactional notice queue. ERP Worker `ebf3ac34` from `f0840d09` and ERP Pages `91e69b95` from `33e761f7` deliver notices through the existing inbox with a link to the marked revision and page. The Worker text fix is covered by a UTF-8 regression test.
- Local Edge passed two-user cursor, live assignment, membership denial, revision and sheet targeting, and the correction workflow. Review passed 20 Node tests. ERP passed 3,974 backend tests, BIM and frontend verify. Production asset/cache checks, ERP RPC health, no pending Review migrations and the notification URL redirect through sign-in all passed. Actual staff delivery and signed-in production PDF timing were outside verification.

## Responsive PDF navigation — 2026-12-09

- Pages `4abe5629` batches wheel zoom by frame and scales existing tiles in drawing coordinates. Sharp work waits for the viewport to settle and thumbnail work waits for idle time. The visible detail budget is 16 MiB and the detached tile budgets total 24 MiB. Hiding the tab releases detached canvases and schedules worker teardown.
- The 200-sheet Edge interaction comparison on the deployed artifact measured a median p95 frame interval of 66.7 to 16.8 ms and 42.0 to 15.1 MiB of visible detail canvas backing store. Local Pages smoke verified navigation, reuse, markup and two-user review. The interrupted large PDF reopened locally and all 228,985,675 original bytes matched by SHA-256 using authorized byte ranges. The local emulator ended the initial full-body download during verification.
- The live viewer and worker assets matched the benchmark build by SHA-256 and the ERP smoke passed. The smoke also checks the versioned software renderer limits to catch future release regressions. Browser-wide peak RAM on the reported file and signed-in WAN interaction remain unmeasured.

## Independent markup drafts — 2026-12-09

- Pages `448d215d` retains multiple markup drafts on a sheet. Each draft can be selected on the sheet in Pan mode or from the draft picker. The browser remembers draft geometry and assignment fields in the same tab across navigation and reload. Assigning one draft publishes that correction while other drafts remain available.
- Edge/Workerd confirmed the Cloud and Arrow regression, independent instructions, undo and redo, a cancelled drag, draft recovery and assignment. The release changes the workspace HTML and JavaScript on `4abe5629`. Production asset and ERP smoke checks passed. Signed-in production drawing interaction remains unverified.
- Production `448d215d` carries the responsive PDF navigation changes. The deployed viewer modules matched the release artifact. The final Edge repeat measured a 16.8 ms p95 frame interval and 15.1 MiB of visible detail canvas backing store. The local PDFium browser smoke and the live versioned PDF worker check passed.

## Pointer-based PDF wheel navigation — 2026-12-09

- Pages `3694c235` zooms around the pointer when the wheel is over a drawing sheet. The surrounding viewer area scrolls through sheets. Shift+wheel scrolls vertically even over the paper.
- Edge/Workerd passed wheel zoom in both directions, gutter and Shift scrolling, keyboard navigation, tile reuse, and the two-user review smoke. Twenty Node tests passed. The production viewer matched the tested bundle, and the production ERP smoke passed. Signed-in production drawing interaction remains unverified.

## Assignee name display — 2026-12-09

- Pages `d55fbb46` sorts the assignment picker by the first name component (surname) using Mongolian collation. It displays the remaining name and the surname initial as `Билгүүн .Б`. Single-component names display in full. The option still submits the original employee ID.
- Edge/Workerd verified Mongolian surname order, same-surname ties, Latin and single-component names, draft recovery, markup editing and two-user assignment. Twenty Node tests and 36 Python tests passed, with one GnuPG-dependent skip. The release updates `workspace.js` on `3694c235` and passed production asset and ERP smoke checks. The picker was tested with synthetic accounts.

## PDFium fallback for complex sheets — 2026-12-09

- Pages `8f4aadd7` adds a bounded, on-demand PDFium WASM worker for sheets that reach the PDF.js drawing complexity limit. The release is based on `d55fbb46` and retains the prior versioned rendering assets for open tabs. Source tree base is `597fafd` with local changes.
- Edge rendered the synthetic sheet that previously stopped at the operator limit. Local Workerd verified assignment, the employee's exact markup link, comparison and approval on the complex drawing. The production asset and ERP smoke checks passed. See BENCHMARK.md for measurements.
- Next, profile the reported Revit PDF and an authorized architecture, structure and MEP corpus. Measure first preview, first sharp viewport, scrolling frame times and peak memory on office workstations. Use the results to decide whether any sheets need server-side tile preparation.

## Native server fallback for browser memory limits — 2026-12-09

- Pages `41b16799`, based on `8f4aadd7`, routes browser-limited sheets through a private Cloudflare Container running native PDFium. D1 migration `0005` records successful native pages and subsequent opens can use them directly. Both revision permissions and PDF geometry are checked before painting an authorized region. The source tree remains based on `597fafd` with local changes.
- Edge reproduced the previous WASM memory rejection on 1.45 million synthetic paths. The local candidate rendered the page, and Workerd passed markup, employee deep links, comparison and approval. The live Container rendered the fixture with byte-identical warm output from its raster cache. Production asset matching and ERP smoke passed. See BENCHMARK.md for the separate browser and native service timings.
- Next, measure an authorized original Revit PDF on production. Observe cold source transfer, native parse duration, warm visible-tile latency and peak worker memory. Use those measurements to decide when to prepare previews after upload and whether native range reads are necessary for large revisions.

## Complete PDF viewport painting — 2026-12-10

- Pages `33b02de8` updates `workspace.js` and `browser-pdf.mjs` on `41b16799`. Small fit views can appear in one sharp raster pass. For larger views, a whole-sheet preview stays on screen until the requested sharp tiles are ready. Batches follow the viewport and the selected sheet takes priority over adjacent previews.
- In three paired Edge runs, the 1× sharp fit median improved from 279 to 252 ms and the first-pixel median moved from 246 to 252 ms. The 2× render times were similar. The candidate showed zero partially sharp openings where the baseline showed three. BENCHMARK.md records all samples and the fixture scope.
- The Pages build, 20 Node tests, 36 Python tests and the synthetic Edge workflows passed. The GnuPG-dependent Python case was skipped. The 229 MB resume/download test verified the original SHA-256. PDFium and native fallback tests passed. Production ERP, asset hash, D1/R2 and unauthorized raster smoke checks passed. Measure authorized Revit files and signed-in production opening next.

## PDF navigation, markup tools and display density — 2026-12-10

- Pages `b9195a4b` adds single/continuous display, first/last navigation, numeric sheet and zoom controls and direct access to draft history and scale calibration. The rail exposes the main markup tools, callouts, private image placement and draft erasing. Calibration is saved per account, revision and sheet in the browser. Image placement uses JPEG attachments and server-side byte and dimension limits.
- The viewer selects intermediate scales and reuses complete sheet pixels for the thumbnail. BENCHMARK.md records paired Edge results, including twice the fit pixels and a 19 ms higher sharp-fit median at 2×. The wheel-zoom p95 stayed near one 60 Hz frame.
- The Pages build, 22 Node tests, 36 Python tests and Edge/Workerd regression suite passed. The GnuPG case was skipped. Tests verified restricted image serving, explicit native fallback, the guarded scan and the local FastAPI viewer. The production pilot accepts up to 200 sheets. The next fidelity milestone is a same-workstation comparison on authorized Revit exports.
- The production ERP smoke, unauthorized inline image and raster checks, and byte comparison of 11 public assets passed on `b9195a4b`.

## Prepared PDF pages — 2026-12-11

- Production Pages `fba11316` and native Worker `d95fa4f8` use D1 migration `0006` and the private Linux image `prepared-v1-4b40622b8d23`. The release is based on the live Pages `b9195a4b` bundle and the verified local Review overlay on `79f70c4`. No Git commit or push was made for this release.
- The server prepares full-sheet images and thumbnails after upload. Existing revisions enter the same background queue. Opening, switching sheets and comparing revisions use the private saved images when available. Large zoom, search, and unavailable previews use the existing PDF paths.
- Edge measured a median first paint of 81 ms over three synthetic prepared opens, compared with 188 ms for the previous Pages build with the fixture's original-range delay. See BENCHMARK.md for native timing, geometry and request counts. Signed-in production viewing and real Revit performance are still unmeasured.

## Wait for the complete PDF — 2026-12-11

- The owner clarified that the workspace should show a loading screen until the entire selected PDF is prepared. Pages `b0d58235` and native Worker `c0ac2529` enforce this behavior. The existing D1 schema and image `prepared-v1-4b40622b8d23` support the release.
- Before any drawing or markup controls appear, the revision must be ready and the selected prepared image must decode. Revision comparison waits for both complete PDFs. Partial work remains on the error screen, and retry preserves ready sheets while the renderer processes the missing sheets.
- Edge with the native renderer and the D1/API tests passed the loading, markup, comparison and retry cases. The production ERP and anonymous authorization smoke checks and the live viewer asset hashes passed. The production release is the local Review overlay on `79f70c4`. No Git commit or push was made. Signed-in production document viewing was not exercised.

## Automatic PDF preparation retries — 2026-12-11

- The owner reported that a 92-sheet PDF stopped at 86 ready sheets and asked for preparation to keep retrying without intervention. The minute schedule now resumes legacy partial jobs and rotates through missing sheets. Published images stay ready. The renderer reserves space for remaining sheets and can retry at a lower lossless overview resolution while preserving original geometry. The viewer automatically retries status and PNG loading while keeping the workspace covered until the complete drawing is ready.
- DEPLOYED — Pages `aae479f0-34df-4e8b-bb46-a28cee3846e9`, native Worker `a1827dd7-a963-4507-ba31-1af7b7a59647` at 100%, image `prepared-retry-af51cd4788cc` (`sha256:5b16ec94e4ee7c190b632de9e634f1b678ac3652dcbb5ac7bb91a5fdcbd63191`). Source overlay on `main` at `79f70c4`. Review D1 stays at `0006` with zero pending migrations. No commit or Git push.
- Production D1 confirmed the remaining sheet 50 was published and the 92-sheet revision reached `ready` at 15:10:12 Ulaanbaatar time without a manual retry. The signed-in production viewer and the source PDF’s pixels were not inspected. See BENCHMARK.md for the synthetic recovery and Edge checks.

## Retain visited sheets while scrolling — 2026-12-11

- The owner reported blank drawing sheets after scrolling away and returning. The viewer now keeps each successfully loaded prepared image attached for the open revision, including when navigating in single-sheet mode. It retries temporary image failures automatically. Switching revisions clears the previous revision’s images and cancels pending work.
- DEPLOYED — production Pages `c0414a33-e33d-40f7-aef9-1f99281d71b1`, overlay on `79f70c4`. Only `workspace.js` changed among 837 build files, including an identical Pages API bundle. Live `workspace.js` SHA-256 `5750bf54d78aa6171d5f13273234205feffc2f0ddfd4889eb4cb464d45c9e3ba`. Edge kept all 92 synthetic sheet images and returned to loaded sheets 15 times without any new fit-image request. Production ERP sign-in navigation, asset denial and seven asset byte comparisons passed. The signed-in company document and browser memory use were not tested. No commit or Git push.

## Assign corrections to ERP admins — 2026-12-11

- The owner asked to include admin-role staff in the markup assignee picker. Active ERP admin users with project access can receive corrections as assignees. Assignment grants drawing membership in the same transaction. The assignee can start work and submit corrected evidence, with the original reviewer handling approval. Both types of work appear in My work.
- DEPLOYED — Pages `a15c58ed-c645-4d5d-a333-fec1fa667c56` from the local Review overlay on `79f70c4`. The Pages API bundle and viewer script are the two changed build files. The existing ERP auth and notifications bindings support the admin account directly. No D1 migration, Git commit, or Git push.
- The Edge picker and SQLite/D1 workflow passed. Production checks passed for seven public assets, anonymous assignment denial, private ERP integration and Edge sign-in navigation. Assignment to an actual production employee and production notification delivery were outside the test.

## My work conversations and completion notes — 2026-12-11

- The owner reported that employees could not tell how to handle their assigned corrections or mark completed work. My work now shows the original instructions, drawing and sheet, priority, deadline, and a conversation with the reviewer. The drawing button opens the exact markup. The assignee can send replies, mark a correction done with an explanation, and find submissions and approved items in Sent & done. The reviewer can reply, request changes, or approve. Existing PDF and attachment evidence paths are supported.
- DEPLOYED — Pages `bd46a598-2dcc-4199-b3c4-7bfa73c6d846` from the local Review overlay on `79f70c4`. No D1 migration, Git commit, or Git push. The Pages bundle changes the API, viewer script, HTML, and stylesheet.
- Two-user Edge verified mobile and desktop conversation, draft retention during a reply, completion, changes requested, resubmission, approval and the exact drawing. Production checks passed for the tested asset bytes, ERP sign-in, PDF access and session requirements on replies, Work history and completion. Signed-in production changes and real employee notices were outside the tests.

## My work dialog polish — 2026-12-11

- The owner asked for a smoother My work dialog. The empty view is compact, with a visible heading and an action to open Sent & done. Populated work uses a split list and conversation on desktop and one view at a time on mobile. Loading and empty results are distinct. Tab switches reuse their lists while refreshing. Incoming replies update the transcript without replacing the composer. Reviewers expand the reason field when they request changes.
- DEPLOYED — Pages `f27050ff-7b6c-405d-8e21-9e30a75b7412` from the local Review overlay on `79f70c4`. Three viewer assets changed across 837 release files. No database migration, Git commit, or Git push. Exact live asset matches, ERP sign-in and access checks passed.

## Send replies with Enter — 2026-12-11

- Enter sends a reply from both My work and the drawing review panel. Shift+Enter adds a line. The shared submit action handles empty input, duplicate sends and IME composition. Replies created in the same millisecond follow database insertion order.
- DEPLOYED — Pages `0a3f2427-6421-4850-98cd-46baf626468a` on the local Review overlay at `79f70c4`. The viewer and Pages API bundles changed. No D1 migration, Git commit, or Git push.

## Select and delete a published markup — 2026-12-11

- The owner asked to select and delete a created markup. Select markup opens the chosen correction. The author can use Delete markup or the Delete key, then confirm. The markup leaves the drawing, My work and the Review inbox. The source PDF, stored files and audit event remain in storage.
- DEPLOYED — Pages `9d4b51db-b946-4f20-bd96-794b08f32320` from the local Review overlay on `79f70c4`, Review D1 through `0007` with zero pending migrations. The Pages API, HTML, CSS and viewer script changed. Production asset validation, anonymous deletion denial, ERP sign-in and PDF protection passed. No production markup was deleted in verification. No Git commit or push.

## Single ERP sign-in action — 2026-12-11

- The owner asked to replace the two visible icons with one icon and a Login with System button. The page shows the Review mark, the product name, an instruction to use the MGL ERP account, and one sign-in action. The same ERP handoff returns users to Review and preserves drawing links.
- DEPLOYED — Pages `463e0ccd-dc1e-4073-830a-f4f4fc826cbb` from the local Review overlay on `79f70c4`. Three of 837 build files changed, with identical Pages API bytes. No D1 migration, Git commit, or push. Desktop and mobile Edge followed the actual production link into ERP. Successful sign-in and issue return used synthetic fixtures.

## Text in Review notifications — 2026-12-11

- The owner asked to show the text in the notification dialog, which previously displayed the sender and a status icon. Notifications now show the current correction instruction, the drawing and sheet, the sender and a readable event label. Review and rework notices also show the saved completion note or request reason. Opening a drawing from its notice marks the notice read. Existing notices receive the same drawing context.
- DEPLOYED — Pages `dec20c80-d9be-4151-8b56-bc9ecc4e8de2` from the local Review overlay on `79f70c4`. Three viewer files and the Pages API bundle changed among 837 build files. No D1 migration, Git commit, or Git push. Live asset comparisons and ERP/PDF/access checks passed. The live notification UI used synthetic data and private production notifications were not read.

## Reopen the right sidebar — 2026-12-11

- The owner reported the Corrections sidebar was difficult to reopen after closing it. The existing toggle now appears as a labeled Corrections button in the drawing header. It keeps the current selection when the sidebar is reopened.
- DEPLOYED — Pages `9dbce3de-23ac-4fb1-9a76-44737871c94f` from the local overlay on `79f70c4`. Three viewer assets changed among 837 build files. The Pages API bundle matched the prior build. No D1 migration, Git commit, or Git push. Production asset checks and synthetic PDF navigation passed.

## Plain wheel scrolls the PDF — 2026-12-11

- The owner asked for unmodified wheel scrolling and Control-wheel zoom. Ordinary wheel input scrolls up or down even while the pointer is on the sheet. Control-wheel zooms around the pointer. Both continuous view and scrolling within a zoomed single sheet were verified.
- DEPLOYED — Pages `21840db1-a952-4ccb-863f-3570af3a755e` on the local overlay at `79f70c4`. Only `static/workspace.js` changed among 837 release files. No D1 migration, Git commit, or push. Live browser verification used a synthetic PDF.


## PDF catalog and project routes — 2026-12-11

- The owner asked for a home page listing the PDFs individually and a separate viewer path for each project. The catalog lists the PDFs accessible to the current account, supports search by PDF or ERP project name, and opens each document at a stable ID-based path. Uploading a PDF from the catalog opens the new address. All PDFs returns to the list.
- DEPLOYED — Pages `a719f15a-b03f-4a44-b71b-397b88e0e21c` from the local overlay on `79f70c4`. The release updates the Pages API bundle, HTML, stylesheet and viewer script. It uses the existing D1 schema, R2 data and service bindings. The release used the local overlay without a Git commit or push.


## Review folders and multi-PDF upload — 2026-12-11

- The owner planned to upload ten PDFs in one project or folder and clarified that each PDF should have the existing markup tools. New folder on the catalog creates a Review folder linked to an ERP project. Upload PDFs selects multiple files, assigns their sharing together and gives each PDF its own viewer link. The viewer returns to the parent folder.
- DEPLOYED — Pages `870469dc-7a25-4f85-9b83-05171bc232ce` from the local overlay on `79f70c4`, based on `a719f15a`. The five changed bundle files include the Pages API, catalog and upload script. Applied D1 migration `0008` with no pending migrations. This release used the local overlay without a Git commit or push.


## ERP project detail integration — 2026-12-11

- The owner requested a Review tab in ERP project detail with the project's review link and PDF upload from either app. The ERP tab displays the scoped Review catalog, including folders, and uploads to that project's Review storage. The standalone Review catalog offers the ERP project selector and upload.
- DEPLOYED — Review Pages `1d755ffa-7cb3-448e-b445-38af9c0eb56f` from the local overlay on `79f70c4`, based on `870469dc`. ERP Pages `3860532d-13ea-44d9-a11e-9d4d47bf9a19` from `da624ee1`. Review D1 stays on `0008`. The ERP release uses the existing Worker and D1 schema. No Review source commit or Git push was made.

## Continuous PDF batch upload — 2026-12-11

- The owner asked to upload ten PDFs at once and keep the upload running until every PDF succeeds. Review and ERP now show a shared batch dialog with per-file progress, automatic retry and replacement for invalid PDFs. The dialog signals completion when all ten have been stored.
- DEPLOYED — Review Pages `b44774c3-941d-4c70-a558-b3d6e7a4f4c0` from the local overlay on `79f70c4`, based on `1d755ffa`. Review D1 migration `0009` applied with no pending migrations. The ERP tab loads the released Review bundle. The release used the local overlay without a Git commit or push.



## Name-only folder creation and default sharing — 2026-12-11

- The owner asked to create a Review folder by name and start adding PDFs immediately, with project employees selected automatically. Hosted upload dialogs omit the employee checkbox list. ERP and the standalone project page open the batch picker as soon as the folder is created. The global catalog preserves the choice of ERP project when more than one is available.
- DEPLOYED — Review Pages `b4c71560-45a9-487b-9d4d-9aa815647c58` from the local overlay on `79f70c4`, based on `b44774c3`. Review D1 remains at `0009` and has no pending migrations. ERP loads the released Review Pages code through the existing tab. The release used the local overlay without a Git commit or push.


## MGL Review identity and link previews — 2026-12-14

- Pages `8fafb30d-8ebb-4900-99a1-d87c9995ce3b` shipped seven static changes on top of `b4c71560` from the local overlay on `79f70c4`. The viewer, API, ERP and database were unchanged. No commit or push.
- Use `web/mgl-review.svg` for the login mark, home link and SVG favicon. Its `mark` group is referenced by the login SVG. Keep the ICO, Apple touch icon and sharing image in sync. The floor plan is original decorative linework. Public metadata always points at the Review root with no project details. Keep the authenticated workspace out of search results.
- For subsequent scoped releases preserve these five assets, the workspace head, logo markup and login styles. Recheck the logo and metadata with the production ERP smoke.

## Sheet navigation and My markups — 2026-12-14

- Review Pages `14d268f1` on `8fafb30d`, local overlay on `79f70c4`. Changed only index.html, static/workspace.css and static/workspace.js. No database, ERP, commit or push changes. Preserve the matching three viewer files on further releases. The scoped distribution is in `.wrangler/smooth-1214/release/cloud/dist` on the release machine.
- The catalog, preparation view and waiting sheets have loading placeholders. Nearby jumps ease into place with reduced motion support. Page Up and Page Down navigate sheets. My markups includes created and assigned work. Only reviewer approval fills the progress meter. A note with Mark done submits for review and the conversation offers Next task when another item is available.

## PDF layers — 2026-12-14

- Production Pages `2c84adbb-020b-4d6e-b932-460e74414745` on `14d268f1`, D1 `0010_review_layers.sql`, local overlay at `79f70c4`. The scoped source and tested distribution are in `cloud/.wrangler/layers-20261214-v1/` and its `cloud/dist`. Preserve the Layers UI, layer modules, PDF writer and license, versioned PDF.js paint integration, live client, worker routes and issue layer IDs in subsequent releases. The shared checkout also contains concurrent work outside this release. No ERP, native worker, Git commit or push.
- Users open Layers from a drawing. Markups are owner-managed per revision. Native optional content is read only on demand. A named view can be private to an account or shared with the drawing. Existing PDFs need no upload or preparation. Next verify large, authorized Revit exports with optional content and mixed transparency.

## Owner deletion and Revit Live Bridge — 2026-12-14

- Review Pages `2fbfd99a` deployed on `2c84adbb`, Team Worker `6ff79bde-1ecd-48b9-91dd-c55ddf0d9ca8`, D1 through `0012_issue_revit.sql`. Local overlay at `79f70c4`. The tested distribution is `.wrangler/bridge-layers/cloud/dist`. Subsequent releases must preserve `api/revit/MglReviewBridge.zip`, the active document and folder views, Revit API routes, CSP, and workspace controls. The zip contains only our three DLLs and the per-user installer. Run `revit/Package.ps1` after the Pages build or carry over the tested archive. No Git commit or push.
- Full Review owners can confirm deletion from the catalog. Folder deletion leaves every drawing in the project. PDF deletion withdraws the drawing for all users, retaining originals, storage usage and history. Corrections and My work offer Link Revit selection, Open in Revit and link management. Revit must already have the correct model active. Next verify selection, view activation and zoom with an authorized project inside Revit.

## Drawing and Markup Tools P1 — 2026-12-14

- Production Pages `1ef2ea37-dec3-4c52-b9d0-b93a44ae2cdf` on `2fbfd99a`, local overlay at `79f70c4`. Nine files changed out of 1,058. The tested distribution is in `.wrangler/markup-20261214/release/cloud/dist` on the release machine. Preserve its workspace HTML, JS, CSS, five new modules and Worker shape validation. The live PDF assets, layer support, brand files and protected Revit bridge archive were retained. No migration, ERP change, Team or native Worker release, Git commit or push for this task.
- The searchable Markup menu contains 35 drawing tools including the existing Pin and six modification commands. Select & edit opens the draft inspector. Multi-selection, group, stacking, alignment, duplication, transforms, vertices, path editing, Boolean operations, type conversion and keyboard repeat use the existing per-sheet drafts. Publication remains one correction at a time. Revision-bound bookmarks and links use the Markup menu and inspector. Text review marks are drawn over the sheet. They do not infer glyphs from the PDF.
- Next validate physical pen pressure on a supported digitizer and large authorized Revit sheets, compare native and hosted text and print output visually and evaluate persistent cross-issue grouping separately.

## Visible sheet progress — 2026-12-14

- Production Pages `0d1a69a8` on `1ef2ea37`, local overlay at `79f70c4`. The distribution in `.wrangler/progress-1214/cloud/dist` changes only index.html, static/workspace.js and static/workspace.css among 1,058 files. Preserve all three files in subsequent releases. No ERP, migration, Git commit or push.
- A single progress bar at the top of the drawing replaces repeated loading text. Small sheets reuse sidebar thumbnails and switch to the prepared fit image on zoom. Next measure larger authorized mixed-size Revit sets on high-DPI screens.

## ChatGPT drawing handoff — 2026-12-14

- Production Pages `cab7e4b5` on `0d1a69a8`, local overlay at `79f70c4`. The scoped distribution in `.wrangler/chatgpt-1214/release1/cloud/dist` adds `static/chatgpt-review.mjs` and changes only index.html, static/workspace.js and static/workspace.css. Preserve all four along with the previous assets, private bridge archive and Worker. No migrations, ERP, dedicated Workers, commit or push.
- From a drawing use ChatGPT, choose current, All or individual sheets, and optionally compare an earlier revision or another authorized drawing from that project. Open ChatGPT downloads a review copy and copies the brief. Attach the file and paste in the approved account. Paste the JSON into Review findings in the same tab. View area highlights the estimated cell and the owner can make an editable draft. Next measure review quality for legible vs dense sheets using an approved dataset and an authorized ChatGPT account.

## Live markup previews and emoji reactions — 2026-12-14

- Released Pages `6921a5e4-8eac-4206-bc9f-c8cf6d4a0750` on `cab7e4b5`, Team Worker `ef3e7066-b698-4258-8874-c30c91ded2d9`, Review D1 `0013_reactions.sql`. Local overlay at `79f70c4`. No commit, push, ERP or native changes. The tested complete bundle is `cloud/.wrangler/reactions-1214/cloud/release-images`. Use that bundle as the baseline, including workspace JS/CSS, live.mjs, reactions.mjs, sketch.mjs, emoji.json, both licenses, 16 WebP sheets and the Worker.
- PDF reactions are per immutable revision. Published corrections have separate reactions in the detail panel with a badge on the sheet. Members can change or remove their own reaction. While the drawing owner draws, peers see an approximate preview labeled Draft. No draft text, links or images are sent. Keep reactions and previews integrated when standalone markups are released. Next verify on the company network with authorized employee sessions.

## Shared markups for every drawing member — 2026-12-14

- Released Pages 69e8778a-66f0-4c78-9aba-c2874c3108ad on 6921a5e4, Team Worker 4d4368eb-0df9-474a-9b9d-fcaf6a22601e, Review D1 0014_shared_markups.sql. Local overlay at 79f70c4. The complete distribution is .wrangler/open-markup-1214/release/cloud/dist. The five differences among 1,080 files are _worker.js, index.html, static/workspace.js, static/live.mjs and static/markup-controls.mjs. Keep the earlier PDF assets, emoji sprites, private Revit archive and ChatGPT handoff. No ERP or native changes, Git commit or push.
- Any member with access to the PDF can use the Markup menu and Save markup with an optional note. Standalone markups appear in the team's drawing, layer output and the author's My markups. Only the author can edit or remove them. Owners may select an employee to assign a correction. Unassigned markups do not enter correction progress, approval or work notifications. Live previews and reactions support members. Refresh older open tabs.
- Next verify on an authorized company drawing with two real employee sessions. Keep the D1 migration and separate markup delta stream in subsequent sheet-review deployments.

## Per-sheet review and reviewer totals — 2026-12-14

- Released Pages `e559becf` on `69e8778a`, Review D1 `0015_sheet_reviews.sql`, local overlay at `79f70c4`. Complete distribution at `cloud/.wrangler/sheet-review-1214/r1/cloud/dist`. Preserve the six changes among 1,081 files including _worker.js, index.html, static/workspace.css, static/workspace.js, static/live.mjs and static/sheet-reviews.mjs. No Team, native, ERP, Git commit or push.
- Review starts the current unreviewed sheet. Members can add a markup, record the outcome with an optional note, move to the next unreviewed sheet, inspect history, or explicitly take over or review again. Reviewers ranks distinct completed sheets per reviewer and revision, across accessible drawings or on one revision. Catalog colors cover only the latest revision. Assigned corrections keep their existing authorization.
- Next verify the workflow with two authorized employees on a real multi-sheet drawing and measure catalog and ranking query costs as histories grow.

## Background preparation for ChatGPT — 2026-12-14

- Production Pages `524ade52` on `e559becf`, local overlay at `79f70c4`. The release in `.wrangler/chatgpt-background-1214/release1/cloud/dist` adds static/chatgpt-worker.mjs and changes index.html, static/workspace.js, static/workspace.css, static/chatgpt-review.mjs and static/browser-pdf.mjs. Preserve all six and the sheet review, markup, reaction and bridge files. Unchanged files are hard-linked to the prior staged assets. Copy the bundle to an independent destination for future changes. No ERP, migration, dedicated Workers, Git commit or push.
- The user specifies the checks and presses Prepare in background. The drawing stays usable and the ChatGPT button shows completed sheets or Ready. Keep the original revision open. After the handoff, paste the JSON in Review findings, select verified items and create editable draft pins across sheets. The person chooses which to publish. Next measure sustained preparation and viewport responsiveness on an authorized dense set.

## PDF object selection and Revit launch — 2026-12-14

- Released Pages `83602945` on `524ade52` with the local overlay at `79f70c4`. Full independent bundle at `.wrangler/pick/r2/cloud/dist` with 1,084 files. Preserve index.html, static/workspace.js, static/workspace.css, static/browser-pdf.mjs, static/pdf-pick.mjs, static/revit-pick.mjs and api/revit/MglReviewBridge.zip. Keep the ChatGPT preparation worker, sheet reviews, shared markups and earlier assets. No migration, ERP edits, Team Worker release, commit or push.
- Click a PDF object or use V, then Open in Revit. Start the installed version if needed, open the matching project, retry, confirm the sheet and choose a view or candidate element. The browser remembers a confirmed sheet for that revision and page while open. Scans support image or point selection. Model elements are estimated from paper positions. Keep manual issue links for exact navigation.
- Next verify the end-to-end Windows launch and real Revit selection with an approved RVT and its exported PDF. Measure busy-view latency and matching accuracy. Consider an export-time ID map for exact object identity.

## Sheet emoji markups — 2026-12-14

- Released Pages `408f3c2f` on `83602945` and Team Worker `98d616d3` on `4d4368eb`. Local overlay at `79f70c4`. The complete scoped bundle is in `.wrangler/emoji-sheet-1214/cloud/release` with 1,085 files. Preserve the Pages Worker, static/workspace.js, static/workspace.css, static/emoji-glyphs.mjs, static/layer-output.mjs, static/reactions.mjs and static/sketch.mjs. The earlier Revit, ChatGPT and per-sheet review assets are retained. No D1 migration, ERP change, native Worker change, commit or push.
- Choose Emoji on the drawing or in Markup, select a glyph, click or drag it onto the sheet, enter a message and save without an assignment. The creator can edit or withdraw it. Preview positions are shared while the message stays private until save. Earlier file-level reactions remain in storage and no longer appear in the viewer. Existing reactions on individual markups still work.
- Next check two authorized employee sessions on different machines and a real multi-sheet drawing, including a crowded sheet at several zoom levels.

## Optional sheet review mode — 2026-12-14

- Pages `e707019f` on `408f3c2f`, local overlay at `79f70c4`. The complete bundle is in `cloud/.wrangler/review-mode-1214/cloud/dist`. Only static/sheet-reviews.mjs and static/workspace.js changed. Preserve both files and the earlier assets. No ERP, migration, dedicated Worker, commit or push.
- PDFs open in browsing mode. Review toggles the local display and Start review begins work on a sheet. Review again and Take over remain explicit actions. Review or × hides the controls, frame and thumbnail status, and returns to Pan. A late save, page change or another member's review cannot turn the frames back on. Notes in the same open revision, shared history, in-progress work and catalog indicators are retained. Next check team usage with two authorized employees.

## PDF drag and drop — 2026-12-14

- Released Pages `7f6b9248` on `e707019f`, local overlay at `79f70c4`. Preserve the 1,085-file bundle in `.wrangler/drop-pdf-1214/dist`. Only index.html, static/workspace.js and static/workspace.css changed. No ERP, database, Team Worker, Revit, commit or push.
- Dropping PDFs on a writable catalog or folder opens the normal batch dialog. Subsequent drops add to the list until the user confirms. The drawing viewer and local pilot accept one PDF through the existing form, preserving revision controls. The submit button still confirms sharing. Run `node cloud/pdf-drop-smoke.mjs PATH_TO_DIST` or `--live` with synthetic API responses. Next check OS file drags into the embedded ERP tab with an authorized employee.


## Split View — 2026-12-14

- Released Pages `6fdb114f` on `7f6b9248`, local overlay at `79f70c4`. Full 1,086-file bundle at `.wrangler/split-view-1214/cloud/r4`. Preserve index.html, static/workspace.js, static/workspace.css and static/split-view.mjs together. No ERP, database, Team Worker, Revit, commit or push.
- Split View beside the continuous sheet button opens a neighboring page or the same page for single-sheet PDFs. Choose another authorized drawing, revision and sheet in the reference pane. The primary pane remains editable. Run `node cloud/split-view-smoke.mjs PATH_TO_DIST` and `--live` using synthetic APIs. Next measure detail legibility and memory with two approved dense engineering drawings.

## Quick Comments — 2026-12-14

- Released Pages `1efcbe45` on `6fdb114f`, local overlay at `79f70c4`. Preserve the 1,086-file release at `.wrangler/quick-comments-1214/cloud/release`. Only static/workspace.js and static/workspace.css changed. Keep Split View, PDF drops and optional sheet review. No DB, ERP, Team or native Worker changes, commit or push.
- Insert a phrase in a markup, correction instruction, sheet review note, reply or request for changes. The pen edits the list of up to ten phrases per signed-in user in this browser. The defaults cover dimensions, duplication and spelling. Saving the list never submits a correction. Next check phrase choices with reviewers and cross-device needs.


## ERP My Tasks — 2026-12-14

Team Worker 2db70faa on 98d616d3 adds the private ReviewTasks.list entrypoint for ERP My Tasks. Preserve this export in every subsequent Team release. The scoped Team source is in .wrangler/pdf-tasks-1214b/cloud, local overlay on 79f70c4. No Review Pages release or migrations for this change. The existing My work queue determines what needs action. Next verify assignment, rework and approval with two signed-in employees.


## Approval queue — 2026-12-14

- Released Pages `52cecdeb` on `1efcbe45`, local overlay at `79f70c4`. Full 1,088-file bundle at `.wrangler/approval-1214/v3/cloud/dist`. Preserve index.html, static/workspace.js, static/approval-queue.mjs and static/approval-queue.css together. No database, ERP, Team Worker, native renderer, Git commit or push.
- My work → Батлах засварууд opens pending corrections across drawings in the current reviewer's work order. Check the before and after crops or whole sheet, approve or send a reason for rework. Text-only submissions remain valid. Next check with two authorized staff and a real multi-sheet revision, especially reordered sheets.

## Correction chat mentions — 2026-12-14

- Released Pages `f1d090e3` on `52cecdeb`, local overlay at `79f70c4`. Full 1,089-file bundle in `.wrangler/mentions-1214/cloud/r3`. Preserve _worker.js, static/workspace.js, static/workspace.css and static/mentions.mjs. D1 migration 0018_comment_mentions.sql is additive. No ERP, Team Worker, renderer, commit or push.
- Type @ and select a drawing member in either reply box. A unique full name also works when typed. The Review inbox opens the original correction and highlights the message. Next verify with two authorized employees on an actual drawing.

## Automatic sheet naming — 2026-12-14

- Pages d2cd0677 integrates 1b1f140c and f1d090e3 on 52cecdeb. Preserve the 1,089-file bundle at .wrangler/sheet-naming-1214/cloud/r5 including _worker.js, static/workspace.js and static/workspace.css, with mentions and the earlier viewer assets. D1 0016_sheet_names.sql adds optional sheet metadata. Native Worker 9643b598 on a1827dd7 uses Linux image names-9dabcff99e59. Local overlay at 79f70c4. No ERP, Team, Git commit or push.
- PDFium reads positioned corner text when preparing a sheet. The sidebar presents a recognized drawing code and title with the physical page number. Typing A102 or part of the title filters matches before full text search. Uncertain or image-only sheets keep their physical number. The scheduled renderer also checks earlier sheets when idle.

## Automatic correction numbers — 2026-12-14

- Pages ced95f4e on d2cd0677 and Review D1 migration 0017_correction_numbers.sql. Local overlay on 79f70c4. Preserve the four changes in .wrangler/numbering-1214/cloud/release6 among 1,089 files. The Worker, static/workspace.js, static/workspace.css and static/layer-output.mjs carry numbering. Unchanged assets are hard links to r5. Make an independent copy before modifying any asset. No Team, native Worker, ERP, Git commit or push.
- Assignment gives a correction a permanent reference per PDF across revisions. The first is 01. Older assignments are numbered in creation order. The drawing, list, detail, My work, notifications and output share it. Standalone markups and drafts do not take numbers. Withdrawn references are retained. Next check closely spaced labels and legibility on an authorized dense drawing.

## Mention rollout and narrow chat layout — 2026-12-14

- Released Pages `37ff7d4e` on `ced95f4e`, local overlay at `79f70c4`. The 1,089-file bundle in `.wrangler/mentions-1214/cloud/r4` retains sheet names, correction numbers and mentions. Only static/workspace.css changed from ced95f4e. Keep draft history controls after navigation below 361 px so the chat panel leaves Sheets accessible. No additional migration or separate Worker release.

## ChatGPT review receipt recovery — 2026-12-14

- Released Pages `d217ecbf` on `37ff7d4e` from local overlay `79f70c4`. The independent bundle in `.wrangler/chatgpt-receipts-1214/dist` changes `static/chatgpt-review.mjs` among 1,089 files.
- Exported packet receipts are available in new tabs of the same browser profile for the same account and exact revision. For an older reply without a receipt, open the source drawing revision, paste the existing JSON, choose Show findings and confirm Use this drawing revision. Next verify the full handoff on an approved drawing with an authorized ChatGPT account.

## Sheet naming rollout follow-up — 2026-12-14

- Private native worker 022f22f0 on 3051cd0d and f7e89f07. Preserve names-9dabcff99e59, digest sha256:c8bf27763e7e7d2974474900fddf86d5a0ecb16752636f5c7c7d75a23df2ca1d. A 425 on the previous warm instance shortens its idle lifetime. A transient 503 during a names-only read gets one bounded retry. Deferred pages are retried by the minute schedule. Current Pages 37ff7d4e retains both 0016 sheet names and the newer numbering and mention features.
- Next validate title-block variations on authorized exports. Compare actual code and title transcription against a checked sheet register. Do not treat the count of stored labels as an accuracy measurement.

## Assigned markup editing — 2026-12-14

- Released Pages `a98d5b09` on `d217ecbf` from the working tree based on `79f70c4`. The markup draft shows Add people above the drawing controls. Assignees can edit the comment and geometry on an active correction. The revision-cloud draft includes a short explanation.
- The release uses the current schema and existing Team Worker. Local two-user verification and production smoke passed. The next verification is an end-to-end assignment and edit with approved production test accounts and a synthetic sheet.

## Add people on shared drawings — 2026-12-14

- Released Pages `d8d47a51` on `a98d5b09` from the working tree based on `79f70c4`. Add people is available when a drawing member creates a markup. The picker offers eligible teammates with drawing access, and the drawing owner reviews the correction.
- The scoped release changes the Pages Worker and workspace script. The exact non-owner flow passed in browser tests, and the production browser fixture used a non-owner identity. The next verification is a complete correction on an approved production test drawing.

## Shared PDF filing and creator-only trash — 2026-12-14

- Released Pages 1bad0292 on d8d47a51 from the working tree based on 79f70c4. Review D1 is at 0019_catalog_moves.sql. The scoped bundle in .wrangler/catalog-move-1214/dist changes the Worker, index.html, static/workspace.js and static/workspace.css among 1,089 files. No ERP, Team or renderer changes, Git commit or push.
- Reviewers can drag a shared PDF or a checked selection into their own same-project folder. The Move control also returns PDFs to the main list. Only the original creator can withdraw a PDF. Other reviewers see a disabled trash icon. Next verify the signed-in workflow with an approved test drawing and touch hardware.

## PDF line and object selection — 2026-12-14

- Released Pages `dd24905b` over `1bad0292` from the working tree based on `79f70c4`. The verified bundle is in `.wrangler/line-pick/dist`. Only static/browser-pdf.mjs, static/pdf-pick.mjs, static/raster-pick.mjs and static/revit-pick.mjs changed. No Worker source, migration, ERP or Revit installation change. No commit or push.
- A click picks the nearest vector segment. Next object cycles nearby candidates and updates the point used for Open in Revit. Tiled imagery uses the visible drawing to estimate a line or isolated detail. Blank areas keep point navigation. Selection limits are remembered per active revision and page.
- Next compare selected edges with independently labeled targets on authorized exports and verify native navigation using the matching Revit project. Point samples establish the returned selection types only. The local FastAPI pilot still uses PDFium bounds.

## Revit Smart Sync — 2026-12-14

- Released Pages b70a4606 on dd24905b, scoped overlay on 79f70c4. Preserve .wrangler/smart-sync-1214/dist for subsequent releases. The 1,093-file bundle changes _worker.js, index.html, static/workspace.js, static/revit-sync.mjs, static/revision-check.mjs, static/smart-sync.css and api/revit/MglReviewBridge.zip. No D1 migration, ERP, Team or renderer release, commit or push.
- Revit Add-Ins → MGL Review → Smart Sync pairs with My work through a six-digit code. Keep the tab and Revit window open. Linked corrections can follow to Revit, and the modeless window shows assignments and selected element history. The assignee can export the linked area and confirm the evidence in Review. Revision uploads open a visual comparison of earlier corrections.
- Installed and hash-checked the new add-in for 2021, 2024 and 2027 on the packaging workstation. Next verify the actual ribbon, selection events, zoom and PNG framing in each Revit version with an authorized saved model and matching sheets. Test a deleted element, a replaced view, and unrelated model activations. Existing workstations need Install.ps1 -Update with Revit closed.

## Dark Drawing Mode — 2026-12-14

- Released Pages `58adf2b4` over Smart Sync `b70a4606` on the working tree based on `79f70c4`. Preserve the 1,093-file distribution in `.wrangler/dark-drawing-1214/pages/dist`. Only index.html, static/workspace.css and static/workspace.js changed. No migration, ERP, add-in, renderer or separate Worker release, commit or push.
- The moon beside Fit sheet switches drawing colors for the current viewer. The browser remembers each account's choice. The default is the original appearance. The mode also covers thumbnails, Split View and drawing comparisons. Switch it off to judge source colors. Next check fine lines, hatching and scans at high zoom on authorized Revit sheets.

## Reply with Screenshot — 2026-12-14

- Released Pages `5e122677` over `58adf2b4` from the working tree based on `79f70c4`. Preserve the 1,094-file bundle in `.wrangler/reply-shot/pages/dist`. Only _worker.js, static/workspace.js, static/workspace.css and static/reply-screenshot.mjs changed. No migrations, ERP, renderer, Team Worker, Revit, Git commit or push.
- In Corrections or My work, choose Screenshot and drag across the drawing. Preview, remove or replace the crop before sending it alone or with a caption and mentions. Opening the thumbnail enlarges the posted image. The next verification is small-text legibility on an authorized dense drawing and drag selection on physical touch devices.

## ChatGPT drawing attachments — 2026-12-15

- Released Pages `40dc9c01` over `5e122677` from the working tree at `79f70c4`. The full 1,094-file bundle is in `.wrangler/chatgpt-upload-1215/pages/dist`. Only index.html and static/chatgpt-review.mjs changed. No database, ERP, renderer, room, Revit, commit or push changes.
- Reload Review and prepare the sheets again. Open ChatGPT downloads an image for one sheet or a PDF for several. Attach the file with the matching code. If the PDF fails or only headings are visible, save individual images from the same prepared request. The next check is direct attachment acceptance and visual reading with an approved ChatGPT account and a non-sensitive test drawing.

## Automatic PDF zoom recovery — 2026-12-15

- Released Pages `d7913021` over `40dc9c01` from the working tree at `79f70c4`. Preserve the 1,094-file distribution in `.wrangler/zoom-recovery-1215/pages/dist`. Only static/browser-pdf.mjs changed. No database, ERP, native service, room, Revit, Git commit or push changes.
- The viewer keeps the prepared drawing visible and retries busy zoom requests automatically until the requested detail arrives or the view changes. Reload existing tabs once. Next, measure first sharp viewport and retry counts with an authorized dense Revit sheet under real office load.

## Folder rename — 2026-12-15

- Released Pages `d8489f21` over `d7913021` from the working tree at `79f70c4`. Preserve the 1,094-file distribution in `.wrangler/folder-rename-1215/pages/dist`. Changes are limited to _worker.js, index.html, static/workspace.js and static/workspace.css. Applied Review D1 migration 0020_folder_renames.sql. No ERP, Team, renderer, Revit, Git commit or push changes.
- In full Review, folder owners with reviewer access can use Rename in the catalog or Rename folder inside the folder. The link, project, PDFs and sharing stay the same. Next verify the shared name after reload with two authorized production test accounts.

## Rotate PDF sheets — 2026-12-15

- Released Pages `8f60a757` over `d8489f21` from the working tree at `79f70c4`. Preserve the 1,094-file distribution in `.wrangler/sheet-rotation-1215/final/dist`. Only index.html, static/workspace.js, static/workspace.css, static/split-view.mjs and static/reply-screenshot.mjs changed. No database, Worker source, ERP, Revit, commit or push changes.
- Reload Review and use the two arrows beside Fit sheet or the bracket keys to turn the current sheet by 90°. View options rotates all sheets or resets them. The browser remembers each primary sheet by user and revision. Reference pane turns last until Split View closes. Next check dense, mixed-orientation Revit sets on a physical touch device.

## PDF versions — 2026-12-15

- Released Pages `a9e49b47` over `8f60a757` from the working tree at `79f70c4`. Preserve the 1,094-file distribution in `.wrangler/pdf-versions-1215/combined/dist`. Changed only _worker.js, index.html, static/workspace.js, static/workspace.css and static/split-view.mjs. No database migration, ERP, renderer, room, Revit, Git commit or push.
- New PDFs start at V1. Choose Replace PDF in the full catalog or drawing viewer to publish another version on the same drawing. The viewer opens the newly prepared sheets. The version selector reopens prior sheets. A replacement from V1 when V2 already exists produces V3. Reload old tabs to pick up the changes. Next verify replacement and preparation with an authorized large Revit set and concurrent reviewers.

## Animated sheet turns — 2026-12-15

- Released Pages `98807f80` over `a9e49b47` from the working tree at `79f70c4`. Preserve the 1,095-file bundle in `.wrangler/rotate-motion-1215/pages/dist`. Only static/workspace.js, static/workspace.css, static/split-view.mjs and static/sheet-turn.mjs changed on Pages. No migration, ERP, renderer, room, Revit, Git commit or push.
- Reload Review for animated left and right turns in both panes. Rapid reversals continue from the visible position. Reduced motion skips the animation. Next check frame pacing on physical mobile hardware and on dense authorized Revit drawings.

## Review navigation and saved layer views — 2026-12-15

- Released Pages `6ea6d2e7` over `98807f80` from the working tree at `79f70c4`. Preserve the 1,095-file distribution in `.wrangler/demo-1215/final/dist`. Only index.html, static/workspace.js, static/workspace.css and static/layer-panel.mjs changed. No Worker, database, ERP, room, renderer, Revit, commit or push changes.
- Reload Review after saving work. Press / for the catalog or sheet search. Filter across folders by unfinished review, issues, or all sheets clear. Use Corrections → Add pin, click the sheet and select a teammate to assign the correction. The assignment action stays available on short screens. Shared layer views keep the chosen audience through panel updates and default back to Only me after saving.
- Next verify a task and a shared layer view with two authorized ERP accounts on an approved drawing. Measure delivery over the office network separately from loopback results.

## PDF sheet scales — 2026-12-15

- Released Pages `3521786d` over `6ea6d2e7` from the working tree at `79f70c4`. Keep the 1,097-file distribution in `.wrangler/page-scale-1215/pages/dist`. Only _worker.js, index.html, static/workspace.js, static/workspace.css, static/markup-model.mjs, static/markup-geometry.mjs, static/markup-svg.mjs, static/page-scale.mjs and static/scale-dialog.mjs changed. No migration, ERP, Team, native renderer service, Revit, Git commit or push.
- Reload Review. Set scale in the bottom bar or start Measure or Dimension on a sheet without a scale. Choose a preset, enter paper and real lengths or click Calibrate and pick two points on a known length. Hold Shift to snap. Apply to this sheet, a range or all sheets. Once a sheet has a scale, Apply to offers New viewport for a detail. Shared dimensions keep their units and scale. The selected editable dimension can be recalculated explicitly and undone.
- Next verify calibration and viewport boundaries on an authorized multi-scale Revit drawing with known dimensions. Sheet settings and presets remain local to the user's browser. A new revision needs its own scale.

## Assignee name search — 2026-12-15

- Released Pages `0ec49ccd` over `3521786d` from the working tree at `79f70c4`. The 1,098-file distribution is in `.wrangler/people-search-a529cd58/dist`. The release changed index.html, static/workspace.js, static/workspace.css and static/assignee-search.mjs.
- Add people now suggests eligible teammates when searching in Mongolian Cyrillic or Latin spelling. Pick a full name using the keyboard or pointer, then assign the correction. The existing dropdown remains available for browsing the complete eligible list or clearing the selection.

## Assignee display names — 2026-12-15

- Released Pages `7a22d296` over `0ec49ccd` from the working tree at `79f70c4`. Preserve `.wrangler/assignee-labels-1f43a73a/dist`. Only static/workspace.js and static/assignee-search.mjs changed.
- Add people shows `Өсөхбаяр Б.` in the suggestions and dropdown. Both Cyrillic and Latin name searches still resolve to the original employee account. Single-part names display in full and identical labels are distinguished in the suggestions.

## Type after placing a markup — 2026-12-15

- Released Pages `061549e9` over `7a22d296` from the working tree at `79f70c4`. Preserve the 1,098-file distribution in `.wrangler/markup-focus-1215/pages/dist`. Only static/workspace.js changed. No migration, service change, Git commit or push.
- Placing a new Revision cloud, Text or Callout returns to Pan and focuses Markup comment. Clicking the draft outline or text in Pan restores typing for unpublished drafts using the default label. Text and Callout display the comment on the sheet. A cloud keeps its outline and stores the comment in the panel. Redrawing a published markup and repeat drawing with other tools retain their previous behavior.
- Next check the software keyboard and panel visibility on a physical touch device.

## Search within Add people — 2026-12-15

- Released Pages `3d84731b` over `061549e9` from the working tree at `79f70c4`. Preserve `.wrangler/assignee-dropdown-6bedfef2/dist`. The four changed viewer files are index.html, static/workspace.js, static/workspace.css and static/assignee-search.mjs.
- Opening Add people shows the search field and eligible people in the same menu. Selecting a person closes it. Open it again to change the selection or choose No assignee.

## Mongolian alphabetical order in Add people — 2026-12-15

- Released Pages `e35446a4` over `3d84731b` from the working tree at `79f70c4`. Preserve `.wrangler/assignee-order-185da378/dist`. Only static/workspace.js and static/assignee-search.mjs changed.
- The Add people list and displayed search results are in Mongolian alphabetical order by given name. The stored full name breaks ties.

## Delete a selected markup on the sheet — 2026-12-15

- Released Pages `66a57ffb` over `e35446a4` from the working tree at `79f70c4`. Preserve the 1,098-file distribution in `.wrangler/markup-trash-1215/pages/dist`. Only static/workspace.js and static/workspace.css changed. No Worker, ERP, migration, Git commit or push.
- A trash button follows the top right corner of a single selected markup. Deleting an unlocked new draft uses the existing undo history. A saved markup uses the existing permission checks, confirmation dialog and versioned deletion. The button sits outside the SVG and stays out of printed and shared drawing content.
- Next check placement on a physical touch screen with a dense drawing and the software keyboard open.

## Online collaborators and viewport follow — 2026-12-15

- Released Pages `fc76ec85` over `66a57ffb` and Team Worker `78ba73ae` over `2db70faa` from the working tree based on `79f70c4`. Preserve the 1,098-file distribution in `.wrangler/online-1215-75c8/pages/dist` and the scoped Team source in `.wrangler/online-1215-75c8/team/cloud`. Pages changed only index.html, static/workspace.js, static/workspace.css and static/live.mjs. No migration, ERP changes, commit or push.
- Refresh the drawing. The green dot, person icon and count open the list of people in the current PDF. Each account counts once, including the viewer. Choose a name to follow their revision, sheet, rotation, zoom and center. Pan, zoom, press Escape or click the stop button to take control again.
- Next verify the shared view with two authorized employee accounts over the office network on a test drawing.

## Revision cloud comments on the drawing — 2026-12-15

- Released Pages `5cbead21` over `fc76ec85` from the working tree based on `79f70c4`. Preserve the 1,098-file distribution in `.wrangler/cloud-caption-1215/pages/dist`. Only static/workspace.js and static/markup-svg.mjs changed. No server, ERP or schema changes, commit or push.
- Revision clouds show the current Markup comment as the author types. The caption stays upright at a readable size below the outline and moves above it near the bottom of the sheet. The drawing shows up to three lines. The panel retains the full comment. Other viewers see the saved version until the author saves again. A cloud with a callout still uses its existing text box.
- Next check caption placement among closely spaced clouds on a dense engineering sheet and on a physical touch screen.

## Active ERP staff in Add people — 2026-12-15

- Released Review Pages `a037da3b` over `5cbead21`. The distribution in `.wrangler/all-staff-review-1215/review-dist` changes only `_worker.js`. ERP `091b7f52` deployed Worker `8be4bd12` and Pages `4d170155` after the Review protection was live.
- Add people includes active eligible ERP employees, including workers. TV and support accounts, TEST, clients and blocked accounts are excluded. Workers get access through individual assignment by a drawing owner. Bulk project upload keeps its existing staff roster. No database migration was needed.

## ChatGPT draft pins — 2026-12-15

- Released Pages `176b09a5` over `a037da3b` from the working tree at `79f70c4`. Preserve the 1,098-file distribution in `.wrangler/chat-pins-1215/pages/dist`. Changes are confined to index.html, static/workspace.js, static/workspace.css and static/chatgpt-review.mjs. Preserved the staff directory Worker. No ERP, schema, rendering service, Git commit or push changes.
- Refresh Review. Under ChatGPT → Review findings, paste the reply JSON and choose Show drafts on PDF. Check the numbered locations with the arrows, on-sheet buttons or All findings. Create markup shares the selected pin with drawing members. Edit draft opens the normal draft for repositioning, changes and optional assignment. The other findings remain private. Reloading clears unconverted suggestions.
- Next compare the grid locations with the original source on an approved drawing and an authorized ChatGPT account. Test crowded cells on a physical touch screen.

## Pan and Select on the drawing — 2026-12-15

- Released Pages `37703f7c` over `176b09a5` from the working tree based on `79f70c4`. Preserve the 1,098 files in `.wrangler/pan-only-1215/latest/pages/dist`. Only static/workspace.js and static/workspace.css changed. Preserved the staff directory Worker and the ChatGPT draft preview. No ERP, schema, Revit, Git commit or push changes.
- Refresh Review. Pan scrolls when dragging across marks and ignores clicks on PDF objects, comments, saved corrections and preview pins. Select (S) picks a markup or PDF object. Revit (V) remains an explicit PDF picker. New Cloud, Text and Callout drafts still accept immediate typing. To resume typing on the sheet, click the draft with Select. The draft picker and correction list remain available.
- Next check finger and stylus navigation across overlapping marks on a physical touch screen.

## Management recipients in Add people — 2026-12-15

- Released Review Pages `da597294` over `37703f7c`. Preserve `.wrangler/management-picker-1215/review-final`. The Worker and the two Add people JavaScript files changed. ERP Worker `9b07b4b8` at `5660b487` supplies the active `MGMT` membership from the ERP directory.
- Drawing members can select an eligible Management recipient and share that one PDF as part of assigning the correction. Search by name, Management or Менежмент. The drawing owner remains the reviewer.

## ChatGPT markup drafts in Corrections — 2026-12-15

- Released Pages `38594a47` over `da597294` from the working tree based on `79f70c4`. Preserve the 1,098 files in `.wrangler/chat-tools-1215/pages/dist`. Only index.html, static/workspace.js, static/workspace.css and static/chatgpt-review.mjs changed. Kept Management search, Pan and Select, and the deployed Worker. No ERP, Revit, schema, Git commit or push changes for this feature.
- Refresh Review. Use ChatGPT → Review findings → paste JSON → Show drafts in Corrections. Review the numbered cloud, text, arrow or callout on the drawing. Choose another tool in the list or isolate one proposal. Accept shares a single markup with the drawing members. Dismiss can be undone or restored from Reviewed. The pencil and Edit as drafts open normal drafts. Unconverted suggestions and dismissal decisions clear on reload.
- Next verify tool choices, bounds, label legibility and overlap on approved drawings with an authorized ChatGPT account. Test on a physical touch device.

## Add people for ChatGPT findings — 2026-12-15

- Released Pages `5bc50799-cf45-4477-b076-d1eb731d3fae` over `38594a47` from the working tree based on `79f70c4`. Preserve the 1,098-file bundle in `.wrangler/chat-assignees-1215/pages/dist`. The release changes five viewer files and uses the existing assignment and drawing membership APIs.
- Each pending finding offers the standard bilingual Add people picker. Choosing a person changes Accept to Assign. The card shows the PDF sharing notice when the person needs drawing access. Edit draft and Edit as drafts carry the selection into the draft editor. Reload open workspaces for the new controls.
- Next verify tool choices and label placement on approved drawings and exercise the picker on a physical touch device.


## Reading markup drafts — 2026-12-15

- Released Pages `0090971f-f968-4b8b-aa9f-ade78ea81dab` over `5bc50799` from the working tree based on `79f70c4`. The 1,098-file bundle in `.wrangler/markup-reader-1215/pages/dist` changes only index.html, static/workspace.js and static/workspace.css. Preserved the Worker, versioned renderers and Revit archive. No database, ERP, commit or push changes.
- Refresh the viewer. When more than one draft exists, use the arrows next to the position and total or choose All drafts to read every comment across the current revision. Select a numbered entry to see the location and edit its comment. The pencil in Corrections shows the remaining draft count, including drafts on other sheets. Saved markups preserve line breaks in the sidebar.
- Next test on a physical phone with a software keyboard, especially editing a very long comment and switching sheets.

## ChatGPT draft recovery — 2026-12-15

- Released Review Pages `c8c7a444-46fe-46fb-bad3-015a302405a9` over `0090971f` from the working tree based on `79f70c4`. Preserve `.wrangler/chat-recovery-1215/pages/dist`. Only static/workspace.js and static/chatgpt-review.mjs changed in the 1,098-file distribution. Existing Worker, renderers, private bridge archive and draft reader retained. No Git commit, push, ERP or database change.
- The last valid ChatGPT findings list is saved per account, drawing and revision in the browser. Reload reopens the active preview. Use Corrections → ChatGPT drafts when the list was closed. Dismissals, tools, eligible assignees, multi-selection and the active proposal survive reload. The normal draft editor retains edits in the current tab. Reviewed → Restore original recovers a converted proposal if the tab draft is gone. Review logout clears saved ChatGPT lists for that account.
- Reimport an older lost list from its original ChatGPT reply. Browser storage can be cleared. Concurrent edits in separate tabs are not merged. Next check physical mobile devices and shared workstation retention needs before expanding recovery across devices.


## Legible text markups — 2026-12-15

- Released Review Pages `162f2d98-bca6-46b3-82c5-ade8f9cb5bf7` over `c8c7a444` from the working tree based on `79f70c4`. Preserve `.wrangler/markup-ink-1215/pages/dist`. Only static/markup-svg.mjs, static/workspace.js and static/workspace.css changed in the 1,098-file bundle. No ERP, database, Git commit or push changes.
- Refresh an open viewer. Text annotations now use dark ink and a pale yellow backing. Sticky notes, callouts and text boxes use dark ink too. The border retains the markup color. At fit zoom the viewer keeps text readable and moves floating notes inside the sheet edges. Select a note for the complete comment when the preview ends with an ellipsis.
- Next check an authorized, densely annotated drawing on a physical phone. Close notes can still overlap at small scales and very small fixed boxes limit text size.

## Calibrating a resized drawing — 2026-12-15

- Released Review Pages `93e4a86f-a564-4293-ac77-6598eb4d2cab` over `162f2d98` from the working tree based on `79f70c4`. Preserve the 1,099-file distribution in `.wrangler/measure-1215/pages/dist`. Only index.html, static/workspace.js, static/browser-pdf.mjs, static/page-scale.mjs, static/scale-dialog.mjs and static/pdf-dimensions.mjs changed. No migration, ERP, renderer service, Git commit or push.
- Refresh the viewer. Check the physical sheet size in Set scale. For a resized print, use Measure on a known dimension. The hosted viewer snaps to recognized ticks and offers the printed integer as a suggested length in mm. Alt bypasses the ticks. Use Calibrate from this line to enter a value manually. Check the length, units and sheet or viewport, then Apply scale. Check another known span. The active result updates immediately. The scale remains local to this account, browser, revision and sheet.
- Next test additional drawing producers, dense multi-scale details and physical touch input. The reference reader handles a limited set of horizontal and vertical vector dimensions. Use manual calibration on scans or ambiguous linework.

## Editing and withdrawing replies — 2026-12-15

- Released Pages `7339ef75-acca-4c6f-a868-5cc8219fa01d` over `93e4a86f` from the working tree based on `79f70c4`. Preserve `.wrangler/reply-edits-1215/pages/dist`. Only `_worker.js`, `static/workspace.js` and `static/workspace.css` changed among 1,099 files. Applied the additive D1 migration `0021_comment_changes.sql`. No ERP, Team Worker, Git commit or push changes.
- Refresh the viewer. In Corrections and My work the author can use the pencil or trash icon next to any reply, including an earlier reply. Save shows Edited. Delete requires confirmation and removes the reply for drawing members. The audit retains earlier text. A screenshot submitted as evidence remains available in the approval history.
- Next check the edit dialog with a physical phone keyboard and a long message containing several mentions.

## Revit sheet matching — 2026-12-15 (initial local check)

- The owner requested local implementation only. Keep this out of unrelated releases. The viewer change is scoped to `pickDrawing` in `web/workspace.js` and `web/revit-pick.mjs`. No add-in, database or ERP changes. No deployment, Git commit or push. Working tree based on `79f70c4`.
- With the matching project active, use Revit (V), click a point and choose Open in Revit. A unique drawing number with no conflicting PDF title opens the sheet directly. Change sheet overrides it. Missing and ambiguous labels retain manual selection. The project must already be open. This does not establish the PDF's source project.
- Local PDFium and Edge checks used a simulated bridge. Next verify a real matched export and saved Revit project with the owner's permission, including duplicate numbers, title variations and changing the active model. See BENCHMARK.md for the local results.

## Revit navigation and launch recovery — 2026-12-15

- The owner subsequently authorized publishing the sheet matching and connection fixes to the main Review site. This supersedes the earlier local-only hold. Released Pages `fb93a5fb-6880-4c90-9785-a4f5955b1cb8` over `7339ef75` from `.wrangler/revit-navigation-1215/pages/dist`. Only `static/workspace.js` and `static/revit-pick.mjs` changed. Preserve both and the protected installer. Working tree based on `79f70c4`. No add-in replacement, migration, ERP change, Git commit or push.
- The former viewer requested sheets but left the current sheet active. Confirmed a view change from the published client in the installed Revit 2027 bridge with a copied Autodesk sample. A launcher link waits up to four minutes for a saved project. Search the manual list by name or number if the label is ambiguous or missing. Next check a matching real export in the user's environment and native 2021/2024 navigation. Record the exact browser status and Revit year if connection fails.

## Green PDF tab progress — 2026-12-15

- Published Pages `52debc34-a74e-4171-8ba1-622f3b873147` over `fb93a5fb` from the working tree based on `79f70c4`. Preserve the 1,099-file bundle in `.wrangler/focus-bar-1215/pages/dist`. Changes are confined to index.html, static/workspace.js, static/workspace.css and static/split-view.mjs. Kept the released Revit navigation changes. No Worker, database, ERP, Git commit or push changes.
- Refresh the viewer. After zoom or pan, the green line under the PDF name fills as the visible drawing sharpens. A quick cache hit skips the line. Split View tracks its reference PDF separately.
- Next measure on dense authorized Revit exports and physical high-DPI and touch devices. The bar indicates completed detail tiles, without a time estimate.

## Printed titles for Open in Revit — 2026-12-15

- Published Pages `e45deb33-8bb5-4133-a335-73caf4a18b17` over `52debc34` at local base `79f70c4`. Preserve the 1,100-file distribution in `.wrangler/top-title-1215/pages/dist`. Changed static/workspace.js, static/browser-pdf.mjs and static/revit-pick.mjs and added static/revit-title.mjs. No installer update, migration, Worker service change, ERP edit, commit or push.
- Refresh Review and use Open in Revit on the current PDF page. Prefer a unique full upper-left heading. Validate the printed drawing number when present. The owner wants a single confirmation displaying both values if the identifier and heading disagree. Retain manual choice for ambiguity. Existing hosted PDFs work without re-uploading.
- The installed 2027 bridge activated both requested sheets on an authorized central project. Next test additional title block conventions and native 2021/2024. Keep project tests read-only, with explicit consent before using a running Revit.

## Determinate PDF tab progress — 2026-12-15

- Published Pages `b74ee91d-37cd-4cce-b607-407ec6481eee` over `e45deb33` at local base `79f70c4`. Preserve the 1,305 files in `.wrangler/render-progress-1215/pages/dist`, including PDF.js `445e3c6a6ed171ddb176` and the earlier renderer paths. Updated static/workspace.css, static/workspace.js, static/browser-pdf.mjs and static/split-view.mjs. No Pages Worker source, ERP, database, Git commit or push changes.
- The owner wants a fixed left edge and cumulative progress from the beginning. Keep the green tab free of sweeps and timed fill. Refresh existing tabs. Zoom and pan report measured renderer work within a batch. Split View reports its own progress. Native work without counters holds position until a result arrives.
- Next validate on authorized dense drawings, including image-heavy sheets and nested forms. Keep the operator and stream checks in cloud/build.mjs when upgrading PDF.js.

## Open in Revit setup and project recovery — 2026-12-16

- Published Pages `85a01ec5-c042-4083-abf9-4789973a0be4` over `b74ee91d` at local base `79f70c4`. Preserve the 1,306 files in `.wrangler/bridge-guide-1216/pages/dist`. Added static/revit-bridge.mjs and updated static/workspace.js, static/workspace.css and static/revit-pick.mjs. No installer, Worker source, ERP, migration, Git commit or push changes.
- Refresh existing tabs. The owner wants a guided download at the point of failure. PDF selection and linked corrections now show setup and launch choices when the bridge is unreachable, with separate Mongolian guidance for a project, browser permission or add-in problem. The PDF picker waits up to four minutes for a saved project in the selected year. A linked correction rechecks the target on retry.
- Next validate the five steps on a clean employee Windows profile and a matching authorized PDF and saved project. Check the site's local network permission and installation policy. Get approval before using a running Revit.

## Compact Revit download dialog — 2026-12-16

- Published Pages `5111b5ad-52d1-42f3-836e-10bc1c27e529` over `85a01ec5` at local base `79f70c4`. Preserve the 1,306 files in `.wrangler/bridge-compact-1216/pages/dist`. Only static/revit-bridge.mjs and static/workspace.css changed. The protected installer and Revit protocol are unchanged.
- The owner prefers minimal text and a large centered download button. Keep instructions collapsed on entry. Employees can expand them at any time, and a successful ZIP request expands them automatically. Preserve year selection and retry. Refresh existing tabs.

## GitHub main synchronization — 2026-12-17

- The local drawing QA commit `79f70c45161be5cec583ffa1ee9bfa138cec029e` follows `597fafdd626763ce176828d939897887a25043ce` on origin/main. The next commit collects 31 modified and 186 new files covering the local pilot, cloud services and migrations, viewer, Revit bridge, tests, documentation and synthetic HTML and MP4 demo.
- This checkpoint covers source control only. The last documented Pages release remains `5111b5ad`. Next check the push workflow on GitHub and validate the bridge setup on a clean employee workstation with an authorized project.

## Sheet performer as default assignee — 2026-12-18

- Released Pages `541a8b26-b789-4528-9963-58d788d16f3d` over `5111b5ad` from the working tree based on `619e5cd0a0148fa7ccbccc289343cb4e262df917`. Preserve the 1,306-file distribution in `.wrangler/performer-1218/pages/dist`. Only static/workspace.js, static/assignee-search.mjs, static/revit-title.mjs and static/chatgpt-review.mjs changed. The existing Pages Worker, installer, PDF engines, ERP and database were preserved. No Git commit or push.
- Refresh open tabs. Each new markup and previewed group of imported findings uses the person on that sheet's Гүйцэтгэсэн row when exactly one eligible account matches. The reviewer can change the person or choose No assignee. Only explicit submission assigns a correction. An empty row never falls back to the architect or checker.
- Hosted PDF text is read on demand, including previously uploaded drawings. The local FastAPI pilot indexes new PDFs. Next verify recognition on an authorized drawing set with populated title blocks, including varied Revit font encodings. Scans and outlines still require manual selection.

## Completed cards in Corrections — 2026-12-18

- Released Pages `472e3bf9-0d4c-4e1b-9ee1-53641b1a927b` over `541a8b26` from local base `619e5cd`. Preserve the 1,306 files in `.wrangler/done-cards-1218/pages/dist`. Only static/workspace.js and static/workspace.css changed. No Worker source, schema, ERP, commit or push changes.
- Refresh open tabs. In Corrections, approval moves the entire green Done card below all remaining work and unassigned markups. Both groups keep ascending correction numbers. Mark done still leaves the item awaiting review. Keep the My work queue and drawing colors independent.
- Next verify the order on an authorized multi-employee drawing with a long filtered list.

## Smooth markup navigation — 2026-12-18

- Released Pages `11fa1488-cce0-4e1c-84c7-a4245ecc31a6` over `472e3bf9` from base `619e5cd`. Preserve the 1,306 files in `.wrangler/markup-motion-1218/pages/dist`. Only static/workspace.js and static/geometry.mjs changed. All 15 sampled public asset hashes matched. No Worker source, ERP, migration, Git commit or push changes.
- Refresh open tabs. The right sidebar slides and zooms to marks on the same sheet. On another sheet it scrolls through the stack before closing in. This includes My markups, All markups and the draft list. Wheel or pointer input interrupts the trip. Reduced motion lands immediately.
- Next measure frame times and thumbnail availability on an authorized large drawing set with cold caches. Preserve the shared tree's task bounds logic when combining viewer releases.

## MGL Review Studio — 2026-12-18

- Published Pages `fca067b7-0d30-4df0-afaf-910de54d6998` over `11fa1488` on local base `619e5cd`. The 1,306-file bundle is in `.wrangler/studio-1218/pages/dist`. Only index.html, static/workspace.js, static/workspace.css and static/review-preview.png changed. The Review Worker, bridge ZIP, PDF engines and bindings are unchanged. No Review commit or push. The subsequent Pages release `d76e4a62` retained the branding and passed all 15 production smoke groups again. Use the latest active bundle for future releases.
- Use **MGL Review Studio** throughout Review and its ERP entry points. Keep **Login with System**. The ERP sign-in form shows this product name for a valid Review handoff. The general ERP sign-in page keeps its own heading. The installed Revit Add-Ins panel is still called MGL Review.
- Refresh open tabs. The next employee check is a complete sign-in and return to a permitted drawing, then receipt of a new ERP correction notification. No production employee session was used.

## Multiple markups in one task — 2026-12-18

- Published Pages `d76e4a62-b289-470a-a977-eee22875e5af` over `fca067b7` from local base `619e5cd0a0148fa7ccbccc289343cb4e262df917`. Preserve the 1,306 files in `.wrangler/task-1218/pages/dist`. Eight viewer files and the Pages Worker changed. The bundle retains the Studio name, completed-card ordering, smooth navigation, bridge archive, renderer versions and bindings. No migration, separate Worker, ERP, commit or push changes.
- Refresh open tabs. Corrections → Create task starts with Pin. Change tools or draw repeatedly on the same sheet. Add optional labels, enter one instruction, choose one assignee and use Assign task. Add markups to this task extends a single draft or active correction. Each task has one number, conversation, schedule and approval. Select any member or use Show all. Independent drafts still work.
- The current scope is one revision, sheet and layer, up to 50 marks and one image within existing request limits. Next verify a complete assignment and approval with two authorized employees and a dense real drawing, including the ERP receipt.

## Draft visibility on the sheet — 2026-12-18

- Released Pages `db088f92-ced9-44b6-af72-ccba790423e4` over `d76e4a62` from base `619e5cd0a0148fa7ccbccc289343cb4e262df917`. Preserve the 1,306 files in `.wrangler/draft-status-1218/pages/dist`. Only index.html, static/workspace.js and static/workspace.css changed. The release excludes concurrent changes to task creation. No Worker source, ERP, migration, Git commit or push changes.
- Refresh open tabs. The amber **Not published** label remains visible when the editor closes. **Unsaved edit** marks a local edit of a published item. The panel identifies the current action to share it. Live viewers can see a temporary sketch. A pending or failed submission keeps its label. Imported suggestions have a Draft prefix on the sheet.
- Next check crowded overlapping marks on an authorized drawing and on a physical touch device.

## One task across PDF sheets — 2026-12-18

- Published Pages `5951be48-196b-4f2c-be8e-3132598ba084` over `db088f92` on local Git base `619e5cd0a0148fa7ccbccc289343cb4e262df917`. The 1,306-file bundle in `.wrangler/pdf-task-1218/pages/dist` changes the Pages Worker and seven viewer files. It preserves the renderer, bridge archive, bindings, draft status labels and Studio branding. No migration, Team Worker, ERP, commit or push changes.
- Refresh open tabs. One PDF task starts with the first mark. Continue drawing across sheets, enter the common instruction, select one person and use Assign task once. Optional labels stay with each shape. The task panel and thumbnails show counts. My work opens a sheet directly. Choosing an individual mark focuses it. Edit task supports removing the original sheet. The task retains one number, discussion, deadline and approval.
- Scope is a single immutable PDF revision and markup layer with a maximum of 500 marks, one image and existing request limits. The browser tab retains the draft. Existing separate tasks stay separate. Separate markups supports independent notes and is selected automatically for members with no eligible recipient.
- Next verify a full round trip with two authorized employees, an ERP notification and a dense real drawing on a touch device.

## Compact task editor — 2026-12-18

- Published Pages `77ab3da5-90e0-4083-80fc-5238f101050a` over `5951be48` from Git base `619e5cd0a0148fa7ccbccc289343cb4e262df917`. Preserve the 1,306 files in `.wrangler/simple-task-1218/pages/dist`. Only index.html, static/workspace.js and static/workspace.css changed in the distribution. No Worker code, bindings, ERP, schema, commit or push changes.
- Refresh open tabs. Draw on any sheet, enter the instruction, choose the recipient and assign once. The New task form has three default buttons. Options opens mark editing, additional pins, quick comments, priority, deadline and discard. Draft status moved to the header. The selected tool can still request drawing text or a link. Existing My work navigation remains unchanged.
- Next check the compact editor on an actual phone with the software keyboard open and confirm the first real assignment with two authorized employees.

## Individual notes in a PDF task — 2026-12-18

- Published Pages `a4212c62-dc45-4c06-891b-5e79069dcd2e` over `77ab3da5` from Git base `619e5cd0a0148fa7ccbccc289343cb4e262df917`. The scoped distribution is in `.wrangler/mark-notes-1218/pages/dist` with 1,306 files. Six public files and the Worker changed. Existing bindings, ERP and schema are unchanged. No commit or push.
- Refresh the drawing tab. Draw a mark or choose it with Select or the picker next to Markup note. The optional note belongs to that mark. Task instructions and the recipient apply to the whole PDF task. The recipient can open a sheet, read the individual notes and click a row to locate its mark. Drag the lower handle to change list height or the left handle to change desktop panel width. Double-click to reset.
- Next verify entry with an actual mobile keyboard and check a dense authorized multi-sheet drawing with two employees.

## Removing a published mark — 2026-12-18

- Published Pages `0b392e4d-97f0-44af-b30d-0542ff8faead` over `a4212c62` from Git base `619e5cd0a0148fa7ccbccc289343cb4e262df917`. Preserve all 1,306 files in `.wrangler/remove-marks-1218/pages/dist`. Only the Pages Worker, index.html, static/workspace.js and static/workspace.css changed. No schema, bindings, ERP, commit or push changes.
- A member who assigned work can withdraw their open assignment. Open a task and use the trash beside a mark to remove just that mark, or use Select and the canvas trash or Delete key. The separate trash on the Corrections card confirms withdrawal of the whole task. No existing customer data was deleted during testing.
- Next check discoverability on a dense drawing and real touch screen with authorized accounts.

## Free-tier rendering and cleanup — 2026-12-21

- **Release.** Pages `e2f84238-…` (https://e2f84238.mgl-review.pages.dev) over `0b392e4d`, staged in `.wrangler/free-tier-1221/pages` (1,515 files: the previous live bundle plus this build; earlier PDF.js versions kept for open tabs). All 5 sampled public hashes matched the build. `/healthz` returned ok. `node cloud/erp-smoke.mjs` with the smart-sync, comment-changes, screenshot, mentions, sheet-reviews, prepared and preparation-gate flags passed all 15 groups. No D1 migration, Team Worker or ERP change. No Git commit or push. With the owner's approval, the `mgl-review-native-render` Worker and its container application were then deleted. `wrangler containers list` reports no containers, and `/healthz` stayed ok.
- **Goal.** Remove the paid server renderer and make zooming and scrolling faster on members' own computers, sized for the real production scale: a few dozen ERP accounts, a handful of active sessions and a few dozen PDFs (under 1 GiB in total, the largest around 200 MiB and 100 sheets).
- **Design.**
  - Sheet overviews, thumbnails and sheet names are now prepared in the browser of a revision's first opener and published through `PUT /api/revisions/:id/prepared/:page`.
  - The `NATIVE_RENDER` binding, `/raster` and `/prepare` routes, the Containers Worker, its Dockerfile and Python server, and the client server-raster fallback were removed.
  - Each member keeps an immutable local copy of a PDF in Cache Storage after first reading it. It is LRU-bounded and cleared on sign-out.
  - The PDF.js document stays open for 32 sheets when read locally.
  - Tile and detail memory budgets follow `navigator.deviceMemory`.
  - Prepared PNGs are private and immutable in the browser cache.
  - Sheet-name reading moved to `web/sheet-names.mjs`, a JS port of `engine/sheet_names.py`.
  - Schema unchanged; no migration.
- **Dependencies.** All latest stable releases: pdfjs-dist 6.4.299 → 6.5.438 (its new `getNoAlphaContext` canvas-factory method is implemented, and one build patch retargeted), esbuild 0.28.1 → 0.28.2, Playwright 1.65.1 → 1.66.1. Wrangler 4.176.0 and Miniflare 5.20261216.0 are now pinned dev dependencies. `npm audit`: 0 vulnerabilities. Three Miniflare smokes use Miniflare 5's `convertV4MiniflareOptions`.
- **Verification.**
  - `npm test` in cloud: 46/46. `node --test tests/*.test.mjs`: 89/89 (4 new sheet-name tests). `npm run build` passed.
  - Python: 73/74; the one error is the GnuPG backup test, because `gpg` cannot create a test key on this workstation.
  - New Edge smoke `browser-prepare-smoke.mjs` passed, as did these Edge or Miniflare smokes: approval-queue, catalog-move, chatgpt, draft-reader, layer, markup, markup-motion, markup-text, pdf-complexity, pdf-drop, pdf-render, pdf-versions, performer, reaction, revit-pick, scale, screenshot, sheet-naming, sheet-review, smart-sync, split-view, task-markups, work-conversation, workspace-navigation and the assignee picker.
  - Results are in BENCHMARK.md.
- **Test changes.**
  - Removed `prepared-pdf-smoke.mjs` and `native-render-smoke.mjs`, which tested the removed server renderer. The former's 92-sheet revisit/zero-refetch scenario has no replacement yet.
  - `sheet-naming-smoke` and `pdf-versions-smoke` no longer start the Python renderer.
  - `pdf-interaction-smoke.mjs` is stale: it also times out against the previous live bundle, because it mocks an unprepared workspace from before prepared overviews.
  - `bridge-smoke`, `folder-smoke` and `large-pdf-smoke` need the local FastAPI pilot or an external server and were not run.
- **CI.** The new `cloud` job runs npm test, viewer tests, the PDF.js-patched build and the production audit. It has not been verified remotely.
- **Limits.**
  - A new revision is prepared at the speed of its first opener's computer.
  - Any member can publish a missing sheet image. The server checks structure and dimensions only.
  - Sheets beyond both browser renderers' budgets need the original download.
  - Single-request uploads (25 MiB and under) still hash SHA-256 in the Worker, which can exceed the Workers Free 10 ms CPU limit. Moving to the $0 plan needs that path changed (for example, multipart-only uploads) and a check of the ERP Worker's own plan needs.
- **Next.**
  - Measure preparation and navigation with an authorized 100+ MiB Revit set on a typical office PC and a slow connection.
  - Replace the 92-sheet revisit smoke.
  - Decide whether to retire the Python pilot (`engine/`, `review/`, root Dockerfile).

## Free-plan uploads and faster processing — 2026-12-21

- **Release.** Pages `b3a82a5d-…` over `e2f84238`, staged in `.wrangler/free-plan-1221/pages` (1,724 files: previous live bundle plus this build). The 5 sampled public hashes matched. `/api/auth/config` reports `pdfPartSize` 8 MiB. `node cloud/erp-smoke.mjs` with all release flags passed 15/15 groups. No migration, Team Worker or ERP change. No Git commit or push. Tabs left open on the previous release fail on PDFs of 25 MiB or less (the single-request route is gone) until refreshed.
- **Uploads.**
  - Every PDF uploads as 8 MiB multipart parts, 4 in flight, that stream straight into R2. The single-request `/api/upload` route and its in-Worker SHA-256 were removed, and `/api/auth/config` now reports `pdfPartSize` instead of `singlePdfLimit`.
  - Attachment streams are no longer hashed, because the checksum was unused.
  - Duplicate corrected PDFs are detected by the R2 multipart ETag, as large uploads already were.
  - Nothing in the request path does per-byte work, so the app fits the Workers Free 10 ms CPU limit.
- **Processing.**
  - Sheets are prepared from the local file while the PDF uploads: single upload, replace, corrected PDF and batch uploads.
  - `openPreparation` (web/browser-pdf.mjs) runs independently of the open drawing. PDF.js reads geometry and title blocks; up to 4 PDFium WASM workers render overviews in parallel, with a PDF.js fallback.
  - `web/sheet-publish.mjs` pipelines rendering, encoding and upload.
  - Overviews are lossless WebP when the browser can encode it, else PNG. `web/image-format.mjs` validates both on the client and the server, and existing PNG sheets keep working at the same URLs.
  - `delayPreparation` now honours its backoff delay.
- **Results.** Upload to open drawing: 26.8 s → 15.1 s in the synthetic 40 MiB / 40 Mbit/s benchmark. Preparation: 359 → 160 ms per heavy A1 sheet. Zoom and scroll unchanged. Details are in BENCHMARK.md.
- **Verification.**
  - cloud `npm test`: 48/48, including new tests for multipart for every size and for WebP acceptance and rejection.
  - `node --test tests/*.test.mjs`: 92/92, including new image-format tests.
  - All 26 runnable Edge and Miniflare smokes passed. The pdf-drop and smart-sync mocks now speak the multipart protocol. The layer fixture's R2 mock returns null for unknown keys, as R2 does.
- **Limits.**
  - The PDFium pool is sized by `hardwareConcurrency` and `deviceMemory`; low-memory devices use one worker.
  - Lossless WebP relies on Chromium; other browsers send PNG.
  - Not yet measured on a real 100+ MiB Revit set or a typical office PC and connection.

## PDFium worker pool for zoom tiles — 2026-12-21

- **Release.** Pages `db4664f6-…` over `b3a82a5d`, staged in `.wrangler/pdfium-tiles-1221/pages` (1,729 files). Production smoke 15/15. Viewer-only change: no Worker logic, migration or ERP change.
- The owner chose PDFium (already in the app as C++ compiled to WASM) over adding Rust or Python. Python needs a paid server (Cloudflare Python Workers are in beta), and Rust WASM would not beat PDFium or the browser's native code on the measured bottleneck.
- Detail tiles render in up to 3 PDFium WASM workers in parallel (`tilePool` in web/browser-pdf.mjs). Foreground tiles go first. Cancelled queued tiles are dropped, while a group already rendering finishes. Workers are recycled every 64 groups or when the local copy arrives, closed after 60 s idle or 4 s hidden, and closed when another drawing opens.
- Tiles use the stored sheet size: `pdfium-worker.mjs` checks geometry against PDFium's own page and the proportion check, without waiting for PDF.js.
- Custom layer styles and pages PDFium declines fall back to PDF.js for the session.
- **Results.** Median zoomed sheet 233 → 150 ms; 24-sheet walk-through 5.9 → 4.1 s cold.
- **Verification.** `npm test` 48/48, viewer tests 92/92, all 26 runnable Edge and Miniflare smokes passed.
- **Limits.** Not yet measured for frame time while panning, or on low-core office PCs (they use 1–2 workers).

## PDF list columns and row menu — 2026-12-29

- **Status.** Source only, from the `feat/catalog-drive-menu` pull request on top of `a0e9b18`. Not released. No production, D1 or ERP change.
- **Added.** Uploader, date and size columns with sorting; a right-click and ⋮ menu; Move, Share and Details dialogs; PDF rename; filing and renaming inside the ERP project tab.
- **Before release.** The live viewer is newer than `main`. On 2026-12-29 the published workspace.js, index.html, browser-pdf.mjs, chatgpt-review.mjs, image-format.mjs and sheet-publish.mjs differed from `a0e9b18`, while 37 other public files matched. Bring that newer source into Git and combine it with this change first. Deploying `main` as it stands would remove the Claude, audit, register and release check features.
- **Expected conflict.** The permission block in `catalogRow`. Use the live `canAddToFolder(record)` for the drop target and `canDeleteFromCatalog(record)` for Delete in `catalogMenuGroups`.
- **Verification.** cloud `npm test` 49/49, viewer tests 92/92, Python 74/74. The new embed smoke covers the ERP handshake in a cross-origin frame. The catalog move, PDF drop, PDF versions and 17 other browser smokes passed in Chrome, and `scripts/browser_smoke.py` passed against the local pilot. The remaining smokes need pilot accounts, Windows or a second build and did not run.
- **Limits.** Not checked against real ERP accounts or the live Worker source, which is not in Git.
