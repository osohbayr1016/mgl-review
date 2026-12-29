# MGL Review architecture

Standalone private engineering drawing review platform. ERP owns identity, project access and delivery through its notification inbox.

## Current system design — 2026-12-21

This section describes the system as it runs today. Later sections are a dated history and may describe removed parts.

**Sizing.** Production serves one company: a few dozen ERP accounts, a handful of daily users, and a few dozen PDFs (under 1 GiB in total; the largest around 200 MiB and 100 sheets), growing by 10–15 PDFs. The design is a single modular monolith on Cloudflare's free tier, with heavy PDF work done on each member's own computer. No queue, container or extra service is needed at this scale.

```
 Member's browser (Edge/Chrome)                     Cloudflare (free tier)
 ┌──────────────────────────────────┐               ┌───────────────────────────────┐
 │ workspace.js  viewer + review UI │── /api ──────▶│ Pages Functions  worker.mjs   │──▶ D1  mgl-review-db
 │ browser-pdf.mjs                  │               │  auth, membership, workflow   │──▶ R2  originals, previews
 │   PDF.js worker  → detail tiles  │◀─ PNG/JSON ───│                               │──▶ ERP_AUTH service binding
 │   PDFium WASM    → complex sheets│               └───────────────────────────────┘
 │   PDFium pool    → overview WebP │── PUT prepared ▲
 │ pdf-cache.mjs  Cache Storage copy│               ┌───────────────────────────────┐
 │ sheet-names.mjs title-block text │◀── WebSocket ─│ team-worker.mjs  Durable Object│ live rooms, ERP retry cron
 └──────────────────────────────────┘               └───────────────────────────────┘
```

**Request flow for a new PDF.**

1. The browser uploads the PDF to R2 in 8 MiB multipart parts, four at a time, whatever the file size. Parts stream straight into R2, so the Worker stays within the Workers Free CPU limit. D1 records the immutable revision, and a trigger creates its `review_preview_jobs` row in state `queued`.
2. During the upload, `web/sheet-publish.mjs` prepares every sheet from the local file. `openPreparation` in `web/browser-pdf.mjs` reads geometry and the sheet number/title with PDF.js, while a pool of PDFium WASM workers renders the 2048 px overviews in parallel. An overview is smaller if the sheet's share of the 256 MiB preview budget requires it; the thumbnail is 192 px. Images are lossless WebP, or PNG where the browser cannot encode it. Once the revision exists they go to R2 through `PUT /api/revisions/:id/prepared/:page`. The Worker checks membership, request protection, PNG headers and exact pixel dimensions. It ignores a sheet that is already published and marks the job `ready` when every sheet exists.
3. Every other member opens the drawing from those prepared images, which their browser caches as private and immutable. Zooming renders sharp tiles locally in a pool of up to 3 PDFium WASM workers, sized by `hardwareConcurrency` and `deviceMemory`. Several tile groups render at once off the main thread, using the stored sheet size, and foreground tiles go first. PDF.js renders custom layer styles and any sheet PDFium declines. The first real read of the PDF stores the original in Cache Storage, so later work needs no network.

**Why this design.**

- *Cost.* The former Cloudflare Containers renderer needed the Workers Paid plan plus usage. Members' desktops already run PDF.js and PDFium WASM for detail rendering, so moving the one-time overview step there removes the only paid component.
- *Speed.* After the first read, detail rendering reads local disk instead of 256 KiB network ranges through the Worker. The PDF.js document is kept for 32 sheets instead of being reopened every 8 sheets or 48 MiB. Tile memory is sized to the device instead of phone-safe constants.
- *Simplicity.* There is one deployable for the app, one for live rooms, and no renderer service, container image, cron preparation queue or Python runtime in production.

**Accepted limits.**

- A new revision is prepared at the speed of its first opener's computer. Others see the same progress screen until it finishes.
- Prepared images are trusted from any document member. The server validates structure and dimensions but cannot verify the pixels against the PDF.
- Sheets beyond both browser renderers' limits (very large embedded scans) are not rendered in detail; members download the original.
- Revisions are immutable, so the local copy never needs invalidation. Sign-out clears it, but a shared Windows profile still holds copies until then.

**Code map (production path).** `cloud/worker.mjs` routes the API. `cloud/review.mjs` handles documents, revisions and the workflow. `cloud/prepared-pages.mjs` stores browser-prepared sheets. `cloud/pdf-uploads.mjs` handles multipart upload. `cloud/team-worker.mjs` runs live rooms and ERP retries. On the browser side, `web/workspace.js` is the viewer and review UI, `web/browser-pdf.mjs` handles rendering, preparation and render scheduling, `web/pdf-cache.mjs` keeps the local PDF copy, and `web/sheet-names.mjs` reads title blocks. `engine/`, `review/` and the root Dockerfile are the earlier local FastAPI pilot. They are not part of production.

## Prepared browser previews — 2026-12-11

Single and multipart publication use the same D1 revision trigger to enqueue preparation. Migration 0006 also queues existing immutable revisions. The private native Worker takes a bounded lease, resumes source staging when possible, and asks the PDFium child to render a lossless fit image and thumbnail. The child uses the native crop and rotation and the source page's PDF user unit. Authenticated workspace snapshots include ready page dimensions, raster scales and the revision's preparation state. R2 serves saved images through the same ERP project and document membership checks as the original.

The hosted workspace shows preparation progress until the selected revision is ready and contains a prepared image entry for every sheet. It then decodes the requested sheet before enabling the viewer and markup tools. Comparison waits for both revisions. A partial preparation shows a retry button that requeues the missing sheets and preserves any prepared images. Navigation cancels the previous browser wait. Fit, thumbnails and comparison use only prepared images. Explicit higher zoom and text search use the existing PDF engine.

## Cloudflare production test

The `cloud/` deployment reuses the workspace and implements its hosted API with a Pages Function. Its application data is in D1 and its immutable PDF and attachment bytes are in a private R2 bucket. D1 compare-and-swap updates, triggers and batch transactions preserve issue versions, history, notification state and replay. A D1 reservation protects storage budgets before an R2 write. A revision or attachment becomes visible only when its metadata is committed and its reservation is marked ready. Failed or interrupted uploads can require operator reconciliation.

`web/browser-pdf.mjs` reads authorized PDFs using HTTP ranges and renders bounded, cancellable detail tiles and previews in the browser. Authenticated bootstrap can include the selected revision snapshot and exact linked correction in one response. Versioned public renderer assets can use immutable browser caching. Private responses use no-store.

ERP authentication uses the company-only `ReviewAuth` Worker entrypoint. The ERP browser confirms a single-use code bound to Review's HttpOnly verifier. Review stores the browser session only as a hash, which also identifies the scoped ERP grant within the private binding. On protected requests the ERP checks the current account, role, login expiry, office access and visible projects. Review additionally checks membership on each drawing, revision, attachment and change feed. ERP admins act as reviewers, and senior, engineer and architect roles act as employees.

The hosted `mgl-review-team` Worker uses one private Durable Object per drawing for presence and immediate journal wake-ups. A socket carries verified collaborator names and normalized cursors. Membership and ERP access are checked when connecting and renewing the short presence lease. Durable issue data is read through the existing authorized D1 journal and replay endpoints. Polling continues if the socket cannot connect. Changes, audit events and the ERP notice outbox commit together. The notice Worker retries undelivered events, and ERP deduplicates by recipient, correction and version.

Large PDFs use immutable R2 multipart uploads. D1 reserves the expected size and records confirmed parts for browser retry. Completion verifies the R2 object length and upload identity, then publishes the drawing in a D1 transaction. The original is never transformed. The viewer reads local `File` slices for validation and authenticated HTTP ranges for published PDFs. A pinned PDF.js build defers eager page-tree traversal for published counts that agree with the PDF catalog. Ingest and damaged cross-reference recovery retain PDF.js validation. Page geometry is resolved for the selected sheet before thumbnails start.

The browser keeps one active revision worker and runs one canvas render at a time for requested source detail. The worker stores received source ranges by offset. Validation can read up to 32 MiB, and a viewer worker can read up to 128 MiB. The viewer renews the worker between sheets after 48 MiB of source reads or eight sheet accesses with distinct page numbers. Decoded images, operator lists and browser graphics allocations are separate from the source-range budget. Requested source detail reads the selected local file when available and the authorized R2 range endpoint otherwise.

Small PDFs and the first multipart part pass a prefix check and stream through a fixed-length R2 write. Small uploads compute the existing source SHA-256 incrementally during transfer. Every part still requires current authorization, and the D1 publication transaction follows the successful R2 write.

The hosted viewer uses software-backed Canvas 2D and leaves the PDF.js hardware and WebGPU modes disabled. PDF.js uses declared canvas limits instead of probing the largest available surface. Common large grayscale and RGB scans are averaged into the display buffer before RGB expansion. Raster detail can be reduced in the viewer while vector geometry, page transforms and the stored PDF are preserved. The active sheet owns the sharp viewport tiles. Neighboring sheets get a preview and the viewport cache can reuse recent tiles at the same scale. Raster decodes are serialized, decoded raster and operator-list growth are checked, and offscreen page resources are released. A resource-limit error identifies the affected sheet and allows navigation to other sheets and the original PDF.

When PDF.js reaches its drawing-operation limit, the viewer records the affected page for the open revision and renders its previews and viewport regions with a dedicated PDFium WebAssembly worker. PDF.js supplies the review geometry and text search. PDFium checks page count, crop bounds, rotation and scale before painting and transfers the pixels to the existing tile cache. The markup layer and exact revision links use the same coordinates with either renderer. PDFium reads the selected file or the authorized original endpoint in 1 MiB ranges, keeps eight ranges and stops after 128 MiB of reads. Its allocator growth is capped at 384 MiB, output regions are at most 2,048 × 2,048 pixels and each request has a 20-second deadline. The viewer terminates obsolete or idle work.

Browser resource failures can request a lossless region from native PDFium. Pages authorizes the revision with the same ERP project and membership checks as the original, validates the canonical page geometry and tile bounds, and forwards the request through a private service binding. The isolated Container stages the immutable source from R2 in 16 MiB ranges and paints the requested region while keeping the native page open for detail requests. The child has a 2.5 GiB address-space limit and a 24-second rendering deadline. Two partitions bound concurrent jobs, each with a small queue, one staged revision and a 48 MiB output cache. Containers have no Internet access and sleep after inactivity. PNGs may be reused for 30 minutes within the same Cloudflare location through a named Cache API namespace. The outward response remains private and each lookup follows authorization. D1 records only the revision and page that successfully used native rendering so the next viewer can skip browser rasterization for that sheet.

The workspace keeps separate markup drafts for each account, revision and sheet in browser-tab storage. A pointer gesture previews its geometry independently of completed drafts. Each completed draft has its own form fields and can be selected on the sheet or in the draft picker. Undo and redo act on local drafts. Assigning a draft creates one issue through the existing authorized API and removes that draft after confirmation. Previously saved single-draft records are readable.

Sheets and tiles use unscaled drawing coordinates. One workspace zoom property updates their layout. Wheel zoom is coalesced to one update per frame. While the viewport moves, existing tiles provide the image and sharp rendering resumes after a 90 ms pause. Background thumbnails wait for idle time. The viewer chooses a detail level within a 16 MiB visible backing-store budget and keeps up to 8 MiB of detached overview tiles and 16 MiB of detached detail tiles. Hiding the tab clears detached canvases and schedules the PDF worker for release. These budgets cover application-managed canvas pixels. Browser and PDF engine memory have separate allocations.

The hosted viewer can paint a small fit view directly at its final resolution in one batch. Larger or clipped views draw a bounded whole-sheet preview. During movement the viewer reuses completed pixels and cancels pending detail outside the current view. When the viewport settles, it keeps the preview visible until all requested sharp tiles are ready and reveals the tiles together. Batch boundaries follow the current viewport so a region that crosses the page's fixed tile groups can still be rendered once. Adjacent sheet previews and thumbnails enter the idle queue behind the selected sheet.

The viewer selects an intermediate raster scale between adjacent pyramid levels when that level better meets the screen density within the 16 MiB detail budget. A full view that fits one 2,048-pixel batch and 12 MiB of detail pixels can paint directly. A thumbnail can reuse complete pixels from the sheet without rasterizing the PDF again. The fallback chain remains PDF.js software Canvas 2D, PDFium WASM and private native PDFium. Bluebeam Revu publicly documents hardware and software rendering, Skia as its software fallback, preview during movement, final or iterative display, and thin-line/anti-aliasing controls. These are desktop behaviors. Our viewer preserves PDF line weights and native antialiasing while improving the density of the final display buffer.

Single-sheet and continuous views use the same canonical page coordinates. Calibration is stored per Review account, revision and sheet in browser storage, separately from the original PDF. The hosted image tool encodes a bounded JPEG preview. It publishes the JPEG as a private R2 attachment in the existing issue publication transaction. The issue stores the rectangle and attachment ID. Drawing membership is checked before serving the embedded JPEG. Erase, undo and redo apply to local drafts.

## Current local prototype
- Native PDFium through Python bindings for preprocessing; temporary choice, not Rust production service. PNG tiles + immutable manifest, no original mutation. Four fixed levels, default first three pages, bounded tile count. Browser requests viewport tiles and adjacent buffer, with low-res layer below higher-res tiles. Plain JS lab, not the production React app. Static local server only; no authentication or private-data hosting.
- Native MuPDF benchmark only. Review AGPL/commercial requirements before distribution or integration; exclude from production dependencies if not appropriately licensed.

## Sheet reviews — 2026-12-14

Review is a viewer-local toggle. The hidden bar also means no sheet outlines, thumbnail badges or colored Review button. Snapshot, journal and save responses still merge into the per-revision cache while browsing. Reopening paints the latest state and restores the note for the active sheet. Only an explicit Start review, Take over, Review again or verdict action writes to the review endpoint. Closing with Review or × returns the viewer to Pan without clearing drafts or changing shared status.

The Pages and FastAPI pilots store a separate append-only stream per revision and page. The current_sheet_reviews view reads the latest version. PUT /api/revisions/{id}/reviews accepts the expected page version, state and optional note. An authorized member starts or explicitly takes over a review. Only the active reviewer can finish it. In D1 a conditional INSERT checks membership, project scope, document visibility, state and version. In SQLite the same checks run within BEGIN IMMEDIATE. A trigger adds the sheet_review journal entry in the same transaction. No issue, notice or PDF asset is modified.

GET /api/revisions/{id}/reviews returns current states. A page parameter selects history in descending batches of 50 with an optional before cursor. Opening a revision reads its states independently of image preparation. Hosted clients opt into sheet_review events with reviews=1 and reconcile the open revision by page version. Old revision responses cannot modify a new session. Catalog counts use the newest published revision only. Any red sheet makes the PDF red, partial progress is yellow and all clear is green.

GET /api/reviewers uses current project and drawing membership and excludes withdrawn documents. The optional revision parameter narrows the scope. Only the most recent completed verdict per reviewer, revision and page contributes to that person's breakdown. A colleague's later decision changes the sheet state and preserves both contributions. Review activity never satisfies the assigned correction approval workflow.

## Target architecture
React/TypeScript/Vite/Tailwind/shadcn workspace; PDFium WASM vs PDF.js vs MuPDF licensing/benchmark decision; WebGL/WebGPU with Canvas fallback; native sandboxed Rust/PDFium and QPDF preprocessing service. Cloudflare Workers/Hono authorize, R2 private originals and content-addressed tile assets, D1 metadata, Queues for processing/notifications, Durable Objects for real-time collaboration, IndexedDB/OPFS for bounded user-scoped cache. Use short-lived scoped asset authorization, range streaming, resumable multipart upload, checksum verification and cache invalidation at logout. Process untrusted PDF in resource-limited isolated workers. High-resolution/vector fallback required for detail beyond prepared tile levels.

## ERP integration boundary (read-only planning)
ERP identity, session validity, employee directory and project authorization remain authoritative. Do not assume an existing OAuth flow is suitable for this application; implement separately scoped SSO with exact redirect validation after review. Use a trusted server-to-server notification bridge with recipient/project validation, idempotency and transactional outbox. Never allow direct browser writes to ERP or share its signing secrets. Actual production integration remains deferred. See ERP_BRIDGE.md for the proposed contract.

## Review data
Document -> immutable revision -> page identity -> markup geometry in canonical PDF coordinates (crop/rotation transform). Issue assignment is separate from geometry, includes stable ERP employee IDs and reviewer; status changes are server-authorized and version checked. Open -> In Progress -> Pending Approval -> Approved or Revision Requested -> In Progress. No self-approval. Evidence links immutable revision IDs. Retain audit and notification outbox atomically with transition; retry with idempotency key. WebSocket presence is ephemeral; durable changes have monotonic server sequence, reconnect replay and permission checks.

## Local pilot implementation
- `review/app.py`: FastAPI loopback application, explicit local account config, same-origin protected mutations, scoped document membership and file access. Not ERP SSO or production authentication.
- `review/service.py`: document/revision metadata, assignment geometry, priorities, deadlines, comments, attachments, evidence ownership, activity, notifications; SQLite persists local data. Status changes reuse `review/workflow.py` and atomic outbox in `review/store.py`.
- `engine/tiles.py`: native PDFium tiles and bounded text extraction; private local revision folder. PDFium use serialized inside app because native library thread safety is limited.
- `web/workspace.*` and `web/geometry.mjs`: interactive local viewer; normalized page coordinates transformed for rotations; tile culling and low-res layer; same-tab drafts; notification navigation; correction workflow UI.
- `tests/test_api.py`: local end-to-end HTTP behavior, not browser or deployment certification. `scripts/browser_smoke.py`: browser test not yet executed successfully.

## P4/P5 implemented local architecture

ERP bridge mode uses one-use SSO code + state cookie, server-to-server exchange, hashed random local session cookie and current identity/project revalidation. `review/erp.py` defines the adapter and notification runner. `ERP_BRIDGE.md` defines the missing ERP-side contract. No ERP token sharing or direct ERP database writes. Local pilot accounts are disabled in ERP mode. Notifications are transactionally persisted by assignment/status/edit mutations and sent to ERP using dedupe key and exact issue deep links. Acknowledged events marked delivered; failures retained for retry.

`review/live.py` uses SQLite triggers to append document-scoped change events in the same transaction as issue creation/update, comments, attachments and revision insertion. Authenticated same-origin WebSocket sessions check membership, replay after sequence, and fall back to full resync beyond bounded batch size. Presence is ephemeral, document-scoped, rate-limited and validated for page/revision and finite normalized coordinates. `web/live.mjs` reconnects with backoff and advances replay cursor only after reconciliation. `web/workspace.js` applies live changes, updates cursors, follows viewport, uses draft recovery and optimistic status updates with authoritative rollback. Open markup edits require reviewer and expected version; new audit/outbox event stored atomically. Once work starts, changes require normal revision workflow, not silent rewrite.

Local server uses a single process and 100 ms journal polling; presence is in-process only. Production migration should use per-document Durable Objects, durable sequence/replay and D1/R2, queued ERP delivery, bounded messages and retention, short scoped socket tickets or secure same-site cookies, project/role revocation, and conflict/latency tests with sustained presence. Server/browser limits, data isolation and TLS still need full review. Do not expose local pilot to public internet.

## Performance-first quality checkpoint (standalone)

Keep a modular monolith for the pilot: one FastAPI process, one SQLite database in WAL mode, one private file root. The existing `engine`, `review.service`, `review.workflow`, `review.live` and `review.erp` modules are the boundaries; avoid a separate service for every feature. The ERP adapter remains optional. Do not expose this local-auth pilot as a public service. If scaling/deploying to Cloudflare later, migrate storage and coordination behind those boundaries; do not rewrite the working domain rules.

- Upload streams to an immutable original. Native PDFium indexes all accepted pages and writes only page 1's lowest-resolution preview, then atomically publishes the manifest. SHA-256 is checked before/after preprocessing. Text indexing and hashing remain synchronous before publication; a 2 GB upload has not been verified.
- All remaining tiles are lazy. The authenticated tile endpoint validates membership before rendering, validates tile coordinates against the immutable manifest, serializes native PDFium calls, writes a temporary PNG and atomically replaces the final file. Cache hits skip rendering. Old eager manifests still work. Lossless PNG level 3 replaces slower default encoding. Eager processing uses a single raster per level where the 8 million pixel budget permits; otherwise it uses clipped tiles. Per-document maximum: 20,000 potential tiles and 2,000 pages; 100,000 PDF units per dimension. These are pilot resource limits, not a statement of large-file compliance.
- SQLite WAL + indexes; one consistent read transaction and a fixed six SELECTs for the local issue-list snapshot (seven in ERP mode, including project authorization). Detail, audit and evidence records remain authoritative. The versioned workflow and transactional outbox are unchanged.
- The workspace parallelizes independent document reads, guards against stale navigation responses, avoids redrawing markup DOM for cursor-only updates, suppresses duplicate presence messages and avoids fetching revisions for unrelated live events. Browser visual/UX validation is still required.
- Assets use private no-store HTTP responses deliberately. Server-side tile caching is implemented; persistent browser caching is not. Native rendering is not sandboxed, and the shared lock serializes cache misses. Before exposing untrusted files, add isolated bounded processing, per-tenant disk quotas, cancellation/backpressure, observability and real drawing tests. Production auth, ERP and Cloudflare provisioning remain separate tasks.

## Refined P6 implementation

Keep the modular monolith. `engine/tiles.py` provides two authorized whole-sheet preview sizes and detail pyramid levels 4 and 8 for new lazy revisions. Adaptive raster reuse is only enabled for levels with at least 8 tiles and at most 2.5 million pixels, after a first individual tile miss. The LRU decoded RGB pixel budget is 24 MiB; process RSS also includes temporary render/encode buffers and native library allocations. Files remain atomic, immutable-source keyed; cache hits bypass the native lock. Disk cache eviction/quota and process isolation remain required. `engine/export.py` uses pypdf + ReportLab vector overlays mapped through the crop box and page rotation; original remains immutable, annotation notes contain Unicode text, and exports are capped at 100 MiB input and one concurrent generation. No claim of full flattened text fidelity, preservation of digital signatures, or redaction. Client compare is bounded side-by-side previews with explicit matching page numbers; calibration stays session-local, not a persistent shared measurement tool. The local auth session table stores hashed random tokens and revokes them on logout. Change journal cursor reads now use a consistent SQLite transaction. Draft pointer updates no longer reconstruct all persisted SVG markup elements. No ERP changes, production deployment, or new services.

## P7 hardening checkpoint (supersedes in-process PDF parser notes)
The API remains one FastAPI/SQLite/JS process. Native preparation, tile/preview generation and vector export now execute in a bounded two-child reusable pool, with private JSON-line protocol, per-task deadline, Linux resource limits, child recycle and no application secrets inherited. Disk cache hits bypass the worker. This isolates ordinary native crashes from the API but is not an OS sandbox; the worker shares the service account. Storage admission uses a conservative configurable global budget, free-space check and bounded streamed body; small JSON bodies are capped by ASGI middleware. Request origin/host checks, failed-login throttling, security headers and local reviewer metrics are implemented. Offline checksummed backup/restore and a non-root container recipe are added. See DEPLOYMENT.md for operations and unresolved gates. No production deployment or ERP changes.

## Latest P7 operational architecture
Retain one modular API process plus bounded reusable native workers. Global disk reservation governs all assets; a separate identity-based quota counts only immutable original/evidence bytes using indexed author lookups and committed files plus in-flight reservations. Both are conservative application admission, not filesystem hard quotas. Offline cache maintenance prunes only known derived PNGs from lazy-rendered revisions. WebSocket admission is atomic within the event loop, bounded by identity/document/server; slow sends time out. Login failure check and record execute atomically. Offline encrypted backup is an operator tool using GnuPG, not part of the request path. Compose is loopback-only staging and unverified here. No new services or ERP coupling introduced.

## Workflow fast path
`GET /api/bootstrap` combines profile, directory and authorized documents. `GET /api/documents/:id/workspace?revision=:id` returns membership, exact immutable manifest, revision list, issues and journal cursor from one read transaction. Deep links resolve the target issue before opening a drawing; the browser uses the requested revision and sheet rather than opening the default drawing first. The WebSocket client starts at the snapshot cursor to recover any concurrent changes without reloading the initial list. `GET /api/documents/:id/issue-delta?id=...` retrieves only changed issues (max 100 requested IDs, deduplicated, membership and document boundary enforced); full snapshot fallback remains for overflow/reconnect. Successful mutations reconcile from server response instead of another full list request. `GET /api/my-work` uses indexed role/status predicates plus current project membership and priority/deadline ordering. Task counters refresh in the background and live bursts are coalesced. Quick submit uploads an immutable revision then calls the existing version-checked transition; a failed transition does not delete the uploaded evidence. Compare correction selects original/evidence revisions automatically. No change to process topology, storage ownership, authorization or ERP deployment.

## Scrolling through sheets

The viewer uses native vertical scrolling over individual sheet containers at a shared zoom. It requests detail tiles for visible sheets and releases offscreen tiles. The browser renderer obtains exact geometry when a sheet becomes visible or is opened directly. It maintains the viewport anchor as estimated sheet sizes are replaced. The active sheet controls the page indicator and markup drafts. All displayed markup positions use the dimensions and canonical coordinates of their own sheet.

For browser-rendered PDFs, finished offscreen tiles are detached and retained in two in-memory recency caches for the open revision. Overview tiles have a 16 MiB pixel budget and detail tiles have 32 MiB. The viewer reattaches matching tiles before scheduling renders for missing areas. In-flight offscreen renders are cancelled. Changing the mounted revision frees the cached canvases. The renderer gives viewport work priority over thumbnails and retries a transient authorized range failure once.

## Prepared PDF recovery — 2026-12-11

The minute schedule claims one eligible revision at a time under a D1 lease. The cursor rotates through missing sheets and only advances the completed count after both PNGs exist and D1 records their original sheet geometry. Failed writes and renders stay eligible. A run that makes no progress gives other revisions time to run and uses a smaller overview on the next attempt. The renderer reserves storage for every remaining sheet. The Pages viewer waits for a complete manifest and a decoded fit image. Transient HTTP and image failures retry with backoff. Switching documents cancels the browser wait while the server keeps preparing.

## Retaining loaded PDF sheets — 2026-12-11

The prepared full-sheet image stays attached to its sheet while the revision is open. Leaving the viewport cancels unfinished image loads and returns sharp viewport canvases to the existing bounded caches. It preserves completed overview images for scrolling and single-sheet navigation. Temporary image failures retry while the sheet is visible. Switching revisions releases every retained image, including sheets outside the viewport. Offscreen stages continue using browser content visibility.

## ERP admin assignees — 2026-12-11

The correction picker and Pages API allow active ERP admins with project access as assignees. An admin retains the Review reviewer role. The issue's assignee and reviewer IDs authorize their respective transitions, and the D1 constraint requires these IDs to differ. The assignee sees correction work and reviews pending their approval in My work. New membership and the assignment are written together. The existing ERP bridge receives notices for the responsible account.

## My work conversations — 2026-12-11

The cross-drawing work window opens the instruction, drawing reference, priority, deadline and conversation without waiting for the PDF viewer. The drawing action opens the exact revision and sheet. Both the window and the drawing review panel use the same issue comments and timeline. The Work window refreshes its selected thread while open. The Pages journal returns the parent issue ID for comments and attachments so the drawing view can reconcile them through the existing issue-delta API.

Mark done uses the assignee-only version-checked transition and records the completion note in the same audit event as pending review. That event keeps the existing reviewer notification. A text note can submit directly from a new, started or returned correction. Evidence-based submissions keep the existing ownership and revision checks. Only the reviewer can approve or request changes. The assignee can see submissions and approved items in Sent & done. The history view shows the latest 100 authorized submissions.

## My work dialog layout and state — 2026-12-11

My work uses a compact empty view and a split correction list and conversation when work exists. Narrow viewports show the list and conversation in turn. The dialog distinguishes loading, fetch errors and an empty result. It retains completed list snapshots, selected corrections and scroll positions for its two views while open, and revalidates the current view. A newly arrived reply updates the message list in place when the issue version is unchanged, preserving the composer and its focus. Starting and sending work use existing API routes. Review feedback opens on request, and the dialog respects reduced motion.

## Select and delete a published markup — 2026-12-11

Select markup mode opens an existing correction. The author can confirm deletion through the detail action or the Delete key. The server requires current drawing access, reviewer role, authored ownership and the expected issue version. D1 records a deletion time and audit event atomically, skips unsent ERP notices, and preserves source PDFs, issue history and attachments. Deleted corrections are excluded from the drawing, Work, inbox and direct reads. Existing live journal updates return a minimal deletion record for explicit deltas. The local SQLite pilot applies the same rules using its existing issue JSON.

## ERP sign-in screen — 2026-12-11

Review first checks for an existing session. If sign-in is required, the authentication mode selects either the ERP action or the pilot token form. ERP users see one Review mark and a text link labeled Login with System. It starts the existing ERP handoff and carries the issue ID when someone opens Review from a drawing link. An expired handoff shows the error and leaves the login action available.

## Text in the Review inbox — 2026-12-11

The notification dialog requests `GET /api/notifications?details=1`. Both the hosted and local APIs attach the current correction instruction, drawing title and sheet to existing events for the authenticated recipient with current drawing and project access. The notification card shows the event type and retains the recorded completion note or change request reason for that event. Open drawing marks that notification read and opens the existing exact-revision and sheet route. Badge refreshes keep the existing request without correction details. The ERP delivery payload and D1 schema remain unchanged.

## Reopening the Corrections sidebar — 2026-12-11

The labeled Corrections control sits next to the drawing selectors and uses the existing panel state. Opening from the control moves keyboard focus to the panel. Closing from the panel returns focus to the same control. Collapsing preserves the selected correction or draft. Compact layouts show one sidebar at a time. The control is disabled until prepared drawing sheets are available.

## PDF wheel scrolling and zoom — 2026-12-11

The scroll container handles unmodified wheel events natively, including over an existing markup. Control or Meta plus wheel uses the frame-coalesced, pointer-anchored viewer zoom. Shift plus wheel retains its existing vertical-scroll behavior. Continuous view scrolls across sheets. Single-sheet view scrolls within the current sheet when the rendered page extends beyond the viewport.


## PDF catalog and project routes — 2026-12-11

The home route loads the existing authorized document catalog without requesting a drawing workspace. Each catalog entry points to `/projects/<document-id>` and uses the ERP project name for search and context when available. Drawing pages select the requested document and its latest revision. Correction links open the stored revision and sheet. The existing issue-only links resolve to the same project address. Both the Pages ERP handoff and the local bridge retain the document ID through sign-in.


## Review folders and multi-PDF upload — 2026-12-11

Migration `0008_review_folders.sql` adds Review folders and the first-upload association for documents. In ERP mode each folder links to a permitted existing ERP project. Reviewers can create folders and folder owners can upload to them. The owner can see an empty folder. Other users see it when they have access to at least one PDF inside it, and only their authorized PDFs are listed. The folder link survives ERP sign-in. The per-document route, revisions and markup coordinates carry over to PDFs in a folder.

The browser validates and uploads selected PDFs sequentially with individual progress. Large files retain the existing multipart transport. Each PDF publication commits its folder association in the document transaction. A stable per-file upload key lets a retry recover the already published document after a lost response. Successful files remain available when a later file fails. The local FastAPI pilot retains its existing standalone catalog.

## Continuous PDF batch upload — 2026-12-11

Cloud Review uses the same upload dialog on the global catalog, the ERP project catalog and its embedded view, and inside folders. The dialog selects multiple files, reports each file and the batch total, and stays active until all uploads have been confirmed. The queue uploads sequentially. Temporary failures retry automatically with progressively longer delays up to 30 seconds between rounds. A file that needs replacement pauses only its own progress, and the user can replace it to finish the batch. The upload surface must stay open.

Small files use direct uploads. Large files resume multipart uploads using their confirmed parts. The batch derives a stable key for each file and upload target. Migration `0009_batch_document_uploads.sql` adds scoped receipts for new PDFs outside folders. Folder uploads keep their existing receipts. The API returns an authorized, already committed document after a lost response so retries preserve a single catalog entry.



## Automatic sharing for new PDFs — 2026-12-11

Creating a Review folder under a known ERP project asks for the folder name and opens the batch upload dialog on the new folder route. The global Review catalog asks for the ERP project when several projects are available. The hosted upload dialogs derive sharing on the server from the current eligible ERP directory. The document, scoped membership and revision are written in the same publication transaction for both direct and multipart uploads. ERP access is still checked at read time. Existing memberships and uploads from earlier clients that send an explicit list keep their original semantics.

## Sheet navigation and markup progress — 2026-12-14

The hosted viewer retains the full-revision preparation gate and decodes the first fit image in parallel with loading the renderer module. After a short pause it can request one neighboring prepared image in the reading direction at low priority. The visible sheet reuses that request. Changing direction, hiding the tab or changing revision cancels unused pending work. Failed speculative reads leave the normal visible retry path available. No speculative detail tiles or original PDF reads are scheduled. Native wheel scrolling stays independent from the interruptible 170 ms animation for nearby explicit jumps.

My markups filters the authorized drawing snapshot by reviewer or assignee. Its progress denominator covers that scope across statuses before the optional filters. Only approved items count as complete. The receipt, review action and next task follow the existing server transitions and work queue.


## PDF layer panel — 2026-12-14

The hosted revision manifest carries a versioned markup tree and shared presets when present. Existing issues and drafts resolve to the base layer. The drawing owner manages the tree. Moving issues changes only their layer membership. D1 triggers guard placement, edits and deletion under inherited locks. Changes to the tree and published membership use optimistic concurrency, append history and wake the journal in one transaction. Old clients skip layer events. Personal views are keyed by revision and signed-in account. All layer requests use the existing revision membership and project check.

Opening Layers reads the optional-content catalog via the active PDF.js range worker. The initial fit and thumbnails remain prepared images. A non-default native view invalidates only browser raster tiles, hides the original prepared image, and draws visible regions with the configured PDF.js renderer. Resetting the view reuses the prepared image. Fixed-state PDFium fallbacks cannot show customized layers. Visibility controls do not remove data securely. Export creates a separate PDF with optional content groups for included markup overlays. The ordinary path keeps the source page vectors and adjusts native visibility in the copy. Native appearance overrides require a rendered background. Print renders bounded images from the configured view. No source, preparation or thumbnail objects are rewritten.

## Catalog deletion and Revit destinations — 2026-12-14

The full Review catalog shows Delete to a reviewer who owns the PDF or folder. Embedded ERP tokens retain their existing scope. DELETE on `/api/documents/{id}` checks the current project, membership, ownership and the drawing journal sequence. DELETE on `/api/folders/{id}` uses the latest folder entry as its expected version. New rows in `deleted_documents` and `deleted_folders` record the actor, timestamp and version. The active views exclude withdrawn items. A deleted folder's drawings remain in the project with their permissions unchanged. Historical folder associations remain in storage. Direct access to a deleted PDF, its issues and assets is blocked. The database cancels pending notices, pauses unfinished preview jobs, guards concurrent publication and frees the upload receipt for a new submission. The Team Worker closes room sockets. Previously downloaded files cannot be recalled. The local SQLite pilot supports drawing withdrawal and keeps its flat catalog.

A PDF markup has no reliable native Revit identity. The assigned reviewer or assignee explicitly links the selected element in the active Revit view via `PUT /api/issues/{id}/revit` with the issue version and a target or null. The target belongs to that issue and therefore to its original revision and sheet. The server accepts only a model digest and Revit view and element UniqueIds. Approval freezes this metadata. Changes advance the issue version and record history and journal deltas without generating an assignment or approval notice. Open in Revit revalidates the issue before consulting the bridge.

The Windows add-in listens on loopback for the production origin only by default. It requires a custom header and a bounded ASCII request, validates the host and origin, and accepts only model, selection and open operations. It uses an ExternalEvent for Revit API access. The model key hashes a cloud model GUID, a workshared central path or a saved filename paired with the creation GUID (project information UniqueId in 2021). Local copies or renamed paths can require relinking. Only the active project and visible elements are supported. The bridge cannot open a file path from the web, run a model transaction, or automatically resolve sub-elements in linked models. No credentials, names of models, model paths or PDF content go to the loopback API.

## Drawing and markup tools — 2026-12-14

The workspace shares a flat, bounded shape contract with the Pages API in `web/markup-model.mjs`. The FastAPI equivalent lives in `review/markup.py`. Existing pin, text and two-point objects keep their original JSON. The shape may also carry a short display label, rotation and reflection, an object lock, brush pressure per sample, a destination sheet or HTTP(S) URL, or the calibration factor captured for a dimension. The server validates linked sheets against the same revision. Browser navigation requires an explicit click. Images are authorized issue attachments. PDF export in the local pilot uses the same source layout and adds annotation links and outlines to the copy.

Draft operations are scoped to one account, revision, tab and sheet. Use Select and Shift-click, or drag a selection window. Drag vertices, Alt-drag a copy, use the inspector to group, arrange, transform, change type or edit paths. G repeats the last drawing or edit command. Enter, double-click or Finish completes a variable-length path. Arc takes start, through point and end. Cubic Bézier takes two controls between the endpoints. Group membership and stacking are draft editing aids. Each published correction retains individual ownership, assignment, layer membership and version checks. Open Edit markup to modify an existing open correction. A shape lock prevents accidental changes in the editor. Layer locks remain server enforced.

`web/markup-geometry.mjs` works in physical page coordinates before returning normalized points. Trim and extend use a straight source line and a finite cutting edge. Split and join work on open paths. Offsets are signed PDF points. Closed Boolean operands are rectangles, highlights, triangles, polygons and ellipses. An ellipse is sampled at 96 points for clipping. Positive ring lengths start polygons, negative lengths describe holes. SVG uses even-odd filling. The lazy ESM bundle `web/polygon-clip.mjs` includes polygon-clipping 0.15.7, splaytree 3.2.4 and robust-predicates 3.0.3 with their licenses. It was bundled with esbuild 0.28.1 from the polygon-clipping ESM entry. Source PDFs, drawing preparation and native render workers are unchanged.

## Visible sheet progress — 2026-12-14

The drawing area owns one progressbar for the prepared images intersecting the viewport. A 90 ms delay suppresses flashes for quick cache hits. The bar is indeterminate before the first visible result, then uses the ready fraction. Background lookahead and offscreen thumbnails do not affect the count. Motion respects the browser preference. The complete-revision preparation gate remains separate.

For a projected long edge up to 192 pixels at the viewer's target pixel density, the stage and Sheets panel share a thumbnail request and decode. A small canvas is retained only while visible and during the transition to the fit image. Larger views, custom PDF layers or unavailable thumbnails use the standard fit path. Full prepared images already retained by the viewer take precedence. Closing a revision releases both kinds of preview.

## ChatGPT drawing handoff — 2026-12-14

The workspace loads `chatgpt-review.mjs` on demand. A fresh authorized revision manifest scopes each selection. The browser processes each page in sequence using the prepared fit PNG, the local 1200 px preview, or a requested hosted PDF.js detail render at 3000 px. A custom native layer view forces the detail path for the active drawing. The comparison can use one other revision or a permitted drawing in the same ERP project. Source A and reference B keep their sheet numbers. The browser writes a new raster PDF up to 200 sheets and 64 MiB with an outside 8 by 8 location grid and a random packet code. Visible drawing text and title blocks remain sensitive. The original PDF streams, hidden document metadata, Review overlays, names from the directory, URLs and credentials are excluded. A single sheet also offers PNG.

Opening ChatGPT uses a fixed external destination with no opener or referrer. The browser saves the packet and copies the brief. The reviewer authorizes sharing by attaching the file and sending the prompt in their own ChatGPT workspace. The handoff uses a local copy. The browser profile stores up to 20 exported codes and primary sheet lists per account and exact revision. An open tab migrates earlier session receipts, and tab storage and memory cover unavailable persistent storage. Receipts guide routing. The import reads bounded JSON, displays plain text, highlights the approximate grid cell and allows explicit draft creation through the existing viewer and layer controls. Assignment and approval stay in the existing human workflow. Locations and dimensions require verification against the original.

A valid reply whose receipt is missing asks the reviewer to confirm the displayed drawing and revision before showing findings. The recovery path validates every sheet against that revision and creates no receipt. A known receipt still limits findings to its selected primary sheets. Replies and findings stay in the dialog and any explicitly created pins follow the normal tab-local draft workflow.

## Live previews and reactions — 2026-12-14

The authenticated drawing room carries one active sketch alongside cursor presence. A sketch contains only an allowlisted shape kind, layer, heartbeat counter and at most 48 normalized coordinate pairs. The client samples long strokes, displays the preview on the matching sheet and revision, and expires a stalled preview after about five seconds. Current-session drawing gestures and selected new drafts are eligible. Draft notes, links, attachment contents and recovered session drafts stay private. The actual annotation still uses the normal checked publish path.

Each authorized member can set one emoji per revision or published markup. PUT /api/revisions/:revision/reactions appends an actor-scoped version, including an empty emoji to withdraw it. A trigger publishes a reaction event atomically. A room wakeup prompts reconciliation, and journal replay recovers missed writes. Older hosted clients do not opt into reaction events. The client retains the newest version per actor and target, so a late response cannot resurrect a cleared reaction. No correction version, approval, notification or original PDF changes.

The picker loads the local English search index on demand. The 3,972 options include combinations and skin tones. Render via 16 locally served WebP sheets to avoid OS font gaps. Regenerate with node build-emoji.mjs PATH_TO_NODE_MODULES in cloud using the versions in that file. Retain both licenses. The emitted artwork comes from Noto Color Emoji and four Noto SVGs. No third-party requests from the viewer.

## Shared drawing markups — 2026-12-14

Anyone authorized to open a drawing in Review can draw on an unlocked layer and publish a markup. The active document, revision, membership and ERP project checks apply to every request, including image reads. The authenticated author alone can change or withdraw an annotation at the expected version. Drawing owners retain control of the shared layer layout. They may still assign corrections to eligible employees. Correction approval and evidence rules are independent of markup ownership.

Shared markups use a separate table with normalized geometry, immutable revision and sheet, server-owned author and append-only history. POST /api/documents/{doc}/markups and PATCH or DELETE /api/markups/{id} write a version and journal entry together. JPEGs use the existing size, identity quota and private asset controls, served via /api/markups/{id}/image. Workspace snapshots include a markups array. Hosted viewers opt into markup events with markups=1 and reconcile specific IDs via GET /api/documents/{doc}/markups, including deletion tombstones. The list, bookmarks, layer output, print and local PDF export include standalone markups. Approval progress, My work, conversations and assignment notifications remain specific to corrections. The presence channel accepts bounded approximate geometry from all authorized participants.

## Background preparation for ChatGPT — 2026-12-14

Preparation starts only on confirmation. The dialog holds an optional custom brief and selections. One cancellable task per open revision owns its own signal, separately from the dialog's navigation actions. Closing the dialog, changing sheets or checking earlier findings leaves the task and its completed in-memory packet intact. Opening another drawing or revision clears the task. A native layer change interrupts a running job to avoid a mixed packet. Retry uses fresh authorized manifests. A browser reload discards the packet. The existing scoped export receipts still allow importing replies after reload.

Low-priority prepared image requests and queued detail renders pass one Blob at a time to a same-origin module worker. It uses OffscreenCanvas to add margins and encode the image. Browsers without that canvas path encode in the tab. The header advances after each successful encode. Higher detail shares the bounded PDF scheduler with visible tiles and may pause when the tab is hidden. No automatic chat, upload, clipboard or publication runs at completion. Validated findings are selected explicitly and inserted through the existing per-sheet draft, layer and undo controls. Publishing and assignment still use their respective member and owner gates.

## PDF selection and live Revit navigation

Pan scrolls the drawing even when the drag starts over a markup. Touch uses native scrolling. A Pan click leaves the current draft and correction panel alone and never requests a PDF hit test. Select (S) handles on-sheet markup selection, including draft comments, saved corrections and numbered ChatGPT preview pins. A click outside markup in Select or a click with the dedicated Revit selection tool (V) records the canonical sheet point after undoing viewer rotation and zoom.

Hosted Review schedules a bounded read through the active PDF.js range session. It tests displayed paths, text extents and placed images on demand and shows a transient SVG highlight. Complex geometry and flattened scans retain point navigation. The separate FastAPI pilot authorizes the revision and uses PDFium in the existing worker pool to test up to 60,000 top-level bounds. Selection never writes to the original, drafts, issue journal or ERP.

The hosted picker tests each transformed line or curve in a stroke independently. It ranks nearby edges by distance within five display pixels (capped at 24 paper points), keeps up to eight candidates, and offers Next object at overlaps. A straight-line selection sends the projected point on that segment to Locate. Text and filled shapes retain their own geometry. White knockout fills and invisible layers are excluded.

For masks, large scans and tiled image coverage, the hosted picker samples a 513 by 513 patch from visible sheet pixels, excluding the markup overlay. A short preview can appear while PDF geometry loads. A line or small isolated group of pixels is labeled as an estimate. Flat areas retain the sheet point. The range session remembers hard PDF.js limits for selection on that revision and sheet, independently of tile rendering. A transient read failure remains retryable. Pixel estimates cannot identify a BIM element or establish dimensions.

Only an explicit Revit action contacts loopback. The add-in returns the active saved model digest and up to 5,000 sheet choices. A page mapping lives in memory until revision reset. Locate accepts millionths of the displayed page from the top left and the page aspect. The add-in maps this point to ViewSheet.Outline, reverses vertical direction and refuses a ratio mismatch beyond 2.5%. Revit 2024 and 2027 project visible element boxes through the view and viewport transforms. Revit 2021 estimates a centered, unrotated cropped view. Perspective and split regions on modern versions offer view navigation. Bounds are approximate and capped. A user chooses a candidate before the original validated open command rechecks the model, view and element. Full-sheet alignment matters even when the aspect agrees. A flattened PDF carries no reliable mapping to BIM identifiers.

## Sheet emoji markups — 2026-12-14

An emoji placed on a sheet uses a standard single-point pin. Its label is the selected Unicode sequence and its instruction is the optional message. Only a label found in the generated glyph index renders as a stamp. The normalized point, revision, page, layer, version and author follow the shared markup or assigned correction path. The viewer shows a short caption and preserves the complete message in the detail view. Reactions on existing markups remain separate. The viewer ignores old file-level reactions and leaves their records intact.

Presence transports the validated sprite index with transient geometry. Unsent messages stay local. A saved pin uses Unicode so its identity survives sprite reordering. Print and layer output embed a cropped sprite in an inert SVG document and local PDF export uses the same artwork. The source PDF stays unchanged. Hosted shared markup edits and withdrawals use UPDATE RETURNING id to test the optimistic version guard directly because D1 change totals can include trigger writes.


## Split View — 2026-12-14

The primary workspace retains the active revision, editing, personal layer settings, review state, drafts and live session. A read-only pane uses the signed-in catalog, the member-only revision list and the existing authorized manifest and image routes. It starts with the neighboring sheet of the current revision. Selecting another PDF uses its latest available revision and first sheet. The secondary pane displays source content without Review overlays. Its sheet, pan and zoom controls operate independently. Narrow displays stack both panes. Closing Split View restores the prior browsing layout. Changing the primary document or revision discards the reference.

Each selection aborts stale requests and detaches the previous image. Hosted references wait for the existing preparation gate. Explicit zoom can request one 2560-pixel detail render per sheet selection through the bounded PDF scheduler. A failed render leaves the prepared image in place. Local references use 1200-pixel previews. Keep the secondary pane independent of the primary PDF renderer's manifest activation.


## ERP My Tasks — 2026-12-14

The private ReviewTasks Worker entrypoint reads the same myWork query as the viewer using a primary D1 session. A trusted ERP service supplies the current company identity, role and visible project IDs. Drawing membership, active documents and issue status remain enforced in Review. The projection omits geometry, evidence and conversation history.

## Approval queue — 2026-12-14

My work exposes Батлах засварууд when the signed-in reviewer has pending corrections. The viewer snapshots the ordered IDs and drawing titles from /my-work, fetches each authorized issue when visited, and reads the latest submission event. The original and submitted revision use the same page number and normalized crop around the markup. The full sheet toggle provides context when the layout differs. The ring marks the original location on both sides. The viewer does not register revisions or infer moved sheets.

Only the current pair of prepared images (local 1200 px previews) is requested. A failed preview offers retry and blocks approval while allowing a reasoned return. A note or attachment without a revised PDF has an explicit empty state. Decisions use the existing versioned transition API and notification path. Going back fetches current state and completed decisions are read-only. New arrivals appear on reopening the queue.

## Correction numbering — 2026-12-14

The document is the numbering scope across all sheets and revisions. A successful assignment inserts a unique positive correction_number in correction_numbers in the same transaction as the issue. The SQLite and D1 insert triggers use the indexed maximum for the document. Existing rows use insertion order, including withdrawn rows. A failed transaction consumes no number. Changes of geometry, assignee workflow, visibility or layer leave the reference intact. Drafts and standalone markups do not consume numbers. UUIDs still identify resources, authorization, journal events and deep links.

The viewer formats at least two digits and places a screen-sized label near the transformed first point. Layer output uses the same label at paper scale. Local PDF notes and vector overlays use the matching reference. The original PDF is unchanged.

## Automatic sheet naming — 2026-12-14

The local text index and private renderer share engine/sheet_names.py. PDFium glyph bounds are measured in the visible CropBox after page rotation. The reader groups individual glyphs into cells in the bottom corners, recognizes Latin and Cyrillic drawing codes, and ranks nearby titles using field labels and drawing terms. It limits pages to 100,000 characters, 5,000 corner glyphs, 400 rows and a 180-character title. Ambiguous codes, text converted to outlines, scans and unsupported layouts can retain numeric labels. This is heuristic text extraction without OCR.

Prepared preview metadata includes the optional number and title. Reduced retries bypass extraction. On idle minutes the existing native schedule checks older active, ready revisions, one revision and at most 40 pages per invocation. An interrupted attempt becomes eligible after ten minutes. NULL indicates pending, an empty code indicates no match. The names-only operation reuses the private staged source without rewriting previews. Only authorized revision manifests expose the page-keyed sheet_names map. The sidebar uses textContent and searches these labels locally while typing. Numeric page IDs still control review, deep links, PDF search, original order and navigation, including duplicates. Reopen to pick up names added after the manifest loaded.

## Correction chat mentions — 2026-12-14

Both chat surfaces use web/mentions.mjs. GET /api/documents/{doc}/mentionable intersects the current directory and project list with drawing membership, excluding the sender. POST /api/issues/{issue}/comments accepts at most 20 optional references with an ID and UTF-16 start position in the trimmed reply. The server rechecks membership, exact name boundaries and ordered non-overlap. It returns ranges for safe text highlighting. Comments without references continue to work. Selecting among duplicate names binds a stable ID. Editing through a selection clears the binding.

D1 stores one comment_mentions row per recipient and comment with all ranges and recipient-specific read state. The D1 batch includes the existing comment journal trigger. The local service saves ranges and inbox-only outbox rows in its existing write transaction. Neither path creates assignments, changes issue versions or grants access. Mention alerts are limited to Review. The private ERP status delivery contract is unchanged.

## Assigned markup editing — 2026-12-14

The markup draft puts the comment and Add people above the drawing controls. The assignee can edit the markup geometry and its comment while the correction is open, in progress or returned for revision. Priority and due date retain the reviewer's values. The same endpoint checks membership and the expected version, records the previous content in the audit history, and publishes an issue update. Standalone markup edits still require authorship. Revision clouds mark an area of a sheet with a wavy outline.

Any drawing member can assign a new markup to an eligible teammate with drawing access, or share that drawing by assigning it to an eligible ERP Management recipient. The server assigns the drawing owner as the reviewer and checks that the assignee differs from both the creator and owner. Drawing owners acting as reviewers can assign any eligible ERP project member and grant drawing membership. The initial audit event identifies the creator, and My markups uses that event to show the created correction. Older corrections keep their stored reviewer and assignment.

## Shared PDF filing — 2026-12-14

In the full hosted catalog, reviewers can organize PDFs they can access in their own folders in the same project. A reviewer may move an unfiled PDF uploaded by a teammate. Only the current folder owner can take a PDF out of that folder. The destination must be the main list or another folder owned by the actor. Placement is shared with existing drawing members. The original PDF creator retains the sole right to withdraw the PDF as a reviewer. Folder ownership gives no additional PDF permissions. The embedded ERP tab can move PDFs under the same rules since 2026-12-29.

POST /api/documents/move accepts a target folder ID or null and up to 100 unique document IDs with current source and version. A single conditional SQL insert checks membership, ERP scope, source, destination and versions for the entire selection before appending the moves. The catalog_locations view overlays the latest move on the original upload receipt. A null destination or a deleted folder returns the PDF to the main list. The drawing catalog version adds the last move sequence to the journal sequence. Folder versions include the latest incoming and outgoing sequences. No drawing journal entries, revisions or memberships change during filing.

## Revit Smart Sync — 2026-12-14

An explicit pairing connects one Review tab to one Revit process. The modeless WPF window under Add-Ins creates a six-digit code, rotated after five failures. The tab selects a fixed year port and supplies a random 128-bit session key. Only the pairing and synchronization protocol uses X-MGL-Revit 2. Version 1 keeps the 200-byte limit and existing manual navigation. Both protocols check the loopback host, request path and allowed origin. The browser never sends a Review cookie or ERP token to the desktop. The local machine and add-in installation must be trusted.

GET /api/revit/corrections checks identity, active membership and project access. It pages by issue ID in groups of 200 and excludes withdrawn items. The projection contains the correction ID and number, version, page, status, assignment flag, unlink indicator, drawing title, short instruction and native target if present. The browser renews or replaces the in-memory list about every 25 seconds, up to 5,000 rows and 12 MiB per snapshot. The first snapshot must arrive within 30 seconds. Renewed data expires after 120 seconds without a new sync or renewal. Timer throttling can require pairing again. Stop, page exit and closing the desktop panel end the session. Visibility of an already displayed list can lag revocation until refresh or expiry.

Revit checks the active model and selection during Idling with a 350 ms minimum interval. The assigned list excludes approved rows. A single selected element shows all authorized links with that model digest and element UniqueId, including other views and completed work. Rendering checks up to 40 rows per page. The stored view is used for navigation and evidence. Opening a PDF correction in the paired tab rechecks the authorized issue and target before sending the navigation command. Opening a PDF from Revit returns to the original issue in that tab without bouncing back to the model.

Only the assignee's explicit desktop capture action can export evidence. Revit requires the matching saved model, active view and selected visible element. It frames the element and exports VisibleRegionOfCurrentView to a temporary PNG with an 8 MiB limit, then clears the temporary files. The local queue holds one action. Review checks the actor, issue version and link before displaying the image and again before submission. Confirmation uses the normal authorized attachment route. A separate versioned transition with a completion note can request approval. A failed submission can leave a valid attachment. No model transaction or automatic approval is performed.

Revision uploads and the comparison dialog offer a sweep across earlier assigned corrections, including completed ones. The viewer uses unique sheet codes, warns on page-position fallback, and allows manual selection when codes are missing or ambiguous. It uses normalized regions around the original markup and decoded sheet previews, with a maximum crop dimension of 560 pixels. A channel delta of at least 32 flags a visible difference. An aspect ratio mismatch above one percent requires inspection. Results are temporary. Scale, relocated geometry, renderer variation, compression and unrelated edits can change these results. No BIM identity, correct resolution of an instruction, or change of approval state is inferred from pixel differences.

## Dark Drawing Mode — 2026-12-14

The viewer restores `mgl-review:dark-drawing:<account id>` after bootstrap and before opening the sheet. A blocked browser store leaves the toggle usable in the current tab. The root class selects screen-only styles for the drawing area. The inline sRGB color matrix darkens paper, brightens black ink and keeps red and blue lines distinct. Photographs and colored source artwork also change appearance. Use the default view for color checks.

Only displayed PDF images and canvases receive the filter. Prepared images, local PNG tiles, zoom canvases, miniature sheets and comparisons use the same transform. The sibling SVG marks, review frames, selection highlights and evidence are outside its scope. PDF extraction, raster picking, comparison calculations, print and export still read the original pixels.

## Reply with Screenshot — 2026-12-14

Both correction composers use web/reply-screenshot.mjs. My work opens the assigned revision if needed. Dragging selects the visible part of one primary sheet. The viewer composites loaded tiles in display order with the sheet rotation and visible published SVG marks. It uses original paper colors and excludes drafts, cursors, reactions and other UI. It rejects gaps in tile coverage. The temporary JPEG stays in tab memory by issue until removal, replacement, successful send or page exit.

POST /api/issues/{issue}/screenshots takes a base64 JPEG with optional text and the same mention ranges as a reply. Limits are 768 KiB for the JSON request, 512 KiB for the JPEG and 1600 px per edge. A single server-generated ID pairs rows in comments and attachments. The issue and author must also match. Both pilots publish the pair and mentions together using existing storage reservations and journal triggers. The issue version and workflow state are unchanged. The private attachment route serves a paired image inline on request. Ordinary uploads stay downloads even if named Screenshot.jpg. Older viewers can still download the attachment.

## ChatGPT drawing attachments — 2026-12-15

The single-sheet handoff downloads the framed PNG or falls back to the framed JPEG if the PNG exceeds 20,000,000 bytes. Multiple sheets default to one PDF. Every packet retains a PDF download and access to its sheet images. Multi-sheet JPEGs reuse the compressed blobs in the PDF without another fetch or render. The image filename includes the packet code, A or B and the original sheet number. The prompt asks for matching images if the code differs or the drawing is inaccessible. Prompt checks are advisory. The existing receipt, revision and sheet checks still govern imports.

Each PDF page has a visible selectable heading with the same generated ASCII label as the image, a shared standard font and a maximum long side of 1080 points. The drawing keeps its original framed pixel dimensions and aspect ratio. Only the title strip is repainted. There is no OCR, original text layer, source metadata or automatic transfer to ChatGPT.

## Automatic PDF zoom recovery — 2026-12-15

In web/browser-pdf.mjs, a temporary native raster failure keeps the viewport batch pending over the prepared drawing. HTTP 408, 429, 5xx, transport failures and request timeouts share one retry deadline per open revision. The delay doubles from one to thirty seconds, respects a longer Retry-After value and adds up to 250 ms of jitter. A successful response clears the delay. A new zoom shares the deadline. Authorization denials, invalid input and invalid PNGs bypass the retry loop.

The wait releases the serial rendering queue. After the wait, the batch goes through normal priority and tab visibility checks, uses the stored native geometry and recomputes its clip from the remaining tiles. Removing the last requested tile cancels the wait or the fetch. Native retries avoid repeating browser resource failures. Custom layer rendering, pixel budgets and the complete-viewport reveal rule are unchanged.

## Folder names — 2026-12-15

In the full Review catalog, a reviewer can rename a folder they own from its row or from inside the folder. PATCH /api/folders/{id} takes a title and the current folder version. A conditional insert checks the active folder, owner, ERP project and version. The folder_renames record holds both names, the actor, time and prior version. Its trigger updates the title atomically. Each rename increments the catalog version by one, so older rename and delete requests conflict. Moves and uploads refresh the open folder version.

Folder links use the same ID throughout. PDF revisions, upload receipts, placement, sharing and project membership are unchanged. The embedded ERP tab can rename folders since 2026-12-29.

## PDF sheet rotation — 2026-12-15

The main viewer stores quarter turns per sheet in localStorage under `mgl-review:sheet-rotations:<account>:<revision>`. Missing or invalid values use the original view. A blocked store still allows rotation in the mounted revision. The reference pane starts from the selected sheet's angle and keeps independent changes until it closes. Following a peer changes the displayed angle without saving their preference.

Each stage and thumbnail turns relative to the PDF's native orientation. The paper and SVG share the same transform. Tile clipping, pointer conversion, correction focus, badges, live cursors and screenshot crops use their own sheet's angle. The renderer, annotation coordinates, calibration, print, export and original PDF keep the source geometry.

## PDF versions — 2026-12-15

The catalog exposes `pdf_version` as the number of published revisions per drawing. Each workspace and revision list numbers the same rows from 1 in insertion order and returns newest first. The append-only revisions table supplies that order through SQLite rowid, including tied timestamps. Preserve insertion order on database rebuilds. Hosted queries include only ready assets. The catalog's existing `version` still guards moves and deletes. Comments, reviews and filing never advance the PDF number.

Replace PDF targets a document ID even when viewing an older version. Direct and multipart uploads create a fresh revision with its own original, preparation job, thumbnails, sheet names and reviews. The viewer opens the returned revision and clears any previous correction query. Saved correction links continue to select the original revision. Correction-specific upload actions keep the correction open. Catalog uploads retain the existing new-document and batch retry behavior. Filenames do not identify replacement targets.

## Animated sheet turns — 2026-12-15

Both panes use web/sheet-turn.mjs. A turn records the visible center, scale and remaining angle, applies the final layout and fits the sheet once. Web Animations moves the drawing from the recorded position into its new bounds over 300 ms for a quarter turn. The scale follows the rotated rectangle through the diagonal. The stage keeps its final dimensions for tile calculations. The inner surface carries the original raster, SVG and review outline together. Adjacent sheets can move into place without rotating.

Rapid turns use the current transform and animation progress. Direct manipulation, zoom and navigation can end the motion early. A reduced motion preference applies the final layout immediately. No intermediate angle enters storage, live presence or the PDF renderer.

## Review navigation and saved layer views — 2026-12-15

Catalog filters run against the authorized bootstrap list and current revision summaries. Review incomplete includes PDFs with fewer final verdicts than sheets. Issues found includes any PDF with a red sheet, even during review. No issues requires every sheet to be clear. Filtering includes nested PDFs within the active project or folder. Clearing the filters restores the normal folder listing.

The Corrections panel uses the existing pin tool and draft submission path. Compact layouts close the sidebar to expose the sheet. Clicking a point reopens the draft editor. A layer view's save scope belongs to the open panel instance. It survives re-rendering and returns to private after a successful save or when the panel reopens.

## Sheet scale and dimensions — 2026-12-15

The viewer stores scales per account and immutable revision in the browser. Each sheet can have its own settings and up to 32 non-overlapping rectangular viewports in normalized sheet coordinates. A range update writes the revision once and preserves each sheet's viewports. Legacy per-sheet factors are read until replaced or cleared. Saved presets belong to the account on this browser. Storage failure leaves the mounted revision usable with an explicit warning.

The page scale is millimetres per physical PDF point. Prepared Pages geometry already accounts for UserUnit, cropping and intrinsic rotation. The local PDFium tile grid uses raw PDF units, so new local manifests carry user_unit when different from one. The viewer applies this multiplier once when calibrating or capturing a dimension. Old local manifests assume one. The two endpoints must belong to the same scale area. Separate X and Y factors follow the source axes through viewer rotation.

Measure draws a temporary length. Dimension captures scale, optional scaleY, unit and decimal precision on the shape. Both APIs validate these properties. Readers still accept old unscaled dimensions and label them as uncalibrated. Changing a sheet scale leaves existing dimensions alone. Recalculate updates the selected editable draft using its current endpoints and participates in undo. Published dimension values travel with the markup independently of the recipient's browser settings. The original PDF remains immutable.

## Assignee name search — 2026-12-15

Add people is a dropdown with a search field inside its menu. Opening it focuses the search field and shows the eligible people. The browser indexes full names and shortened labels using normalized Cyrillic and Latin spellings, then ranks up to 12 suggestions as the user types. The dropdown shows the full given name followed by the surname initial, for example `Өсөхбаяр Б.`. Single-part names display in full. Suggestions with the same displayed label include the account ID to distinguish them. Picking a person stores the original account ID on the draft. Choosing No assignee clears it. The existing server checks still determine whether a correction can be assigned.

The dropdown sorts eligible people by given name using Mongolian collation, with the stored full name breaking ties. The displayed search matches use the same order after the 12 best matches have been selected. Comparing letters in sequence keeps Е and Ё distinct even when later letters differ.

## Online collaborators — 2026-12-15

Presence is scoped to one authorized drawing across its revisions. ReviewRoom includes the authenticated member ID already present in the workspace membership list and orders connections by latest activity. The viewer counts each account once, including the current viewer. Each cursor and sketch still belongs to a connection. FastAPI already supplies the actor field. For older rooms without that field the viewer uses the connection ID.

Selecting a person uses the last received viewport immediately. During a sheet or revision load the viewer retains the newest location. Cursor-only changes skip recentering. Followers relay the same normalized center and zoom to avoid rounding drift across different window sizes. Following ends on local interaction, Escape, explicit stop, a missing target or disconnect. This state stays in the tab.

## ChatGPT draft pins — 2026-12-15

Show drafts on PDF validates the full reply using the existing revision receipt and recovery checks. The dialog keeps the parsed findings in memory and adds numbered buttons to the primary drawing's sheet containers. A button can cycle through findings at the same grid cell. The endpoint of its leader and the saved pin use the same normalized 8 × 8 grid center. Viewer zoom and rotation affect only the projection. The previews stay outside drawing SVG, live sketches, layer output, history and session storage. Hiding them preserves the list. Replacing the reply, changing revision or reloading clears the preview.

Create markup sends one standalone pin to the existing authenticated markup route. The client derives the document, revision and active layer from the workspace. The reply supplies a validated sheet, cell and plain text. The server sets the author. A pending operation blocks a second click. A matching saved pin by this user or an existing matching draft is recognized on reimport. This check uses the current viewer state and does not guarantee idempotency across disconnected tabs. Edit draft and Edit as drafts use the normal editable per-sheet draft and undo path. Assignment remains a separate explicit action.

## ChatGPT markup drafts in Corrections — 2026-12-15

The ChatGPT dialog handles preparation and import. Corrections owns the draft list in the chat view. The list keeps the reply and dismissals in tab memory. Replacing the reply, switching revisions or reloading clears this state. Drafts are ordered by sheet and retain their original finding numbers. The viewer draws the proposals in a separate SVG group per finding on visible sheets. They stay outside layer output, saved drafts, shared sketches and screenshots. Pan ignores them. Select or a list title focuses one finding. Selected only hides the other previews.

The prompt requests one tool, a short label, optional bounds and an optional note or arrow tail in thousandths of the unturned sheet. The parser checks the packet and sheet, limits tool names, validates the numbers and requires the box center to agree with the grid cell. Older replies use the cell center and a tool chosen from the issue text. Both paths are estimates. The renderer and Accept build the same shape from the validated inputs and page dimensions. Focusing includes the leader, note and number. Only Accept sends one markup to the existing authorized endpoint, using the current document, revision and drawable layer. This leaves workflow approval and assignment unchanged. Edit draft moves the proposal into the standard draft editor. Dismiss and Restore only change the local list. Duplicate detection uses the loaded author's marks and local drafts and is limited to the current viewer state.

## Assigning ChatGPT findings — 2026-12-15

Each pending finding uses the standard Add people search and drawing eligibility rules. The selection stays in tab memory until the reviewer uses Assign or moves the finding to the editable draft list. Assign uses the same authenticated correction route as the draft editor. It supplies the selected account ID, validated markup, sheet, current revision and layer. The server applies existing assignment and PDF sharing rules. The viewer detects matching assignments in loaded issues using the actor in the creation event. Imports can supply drawing evidence and suggested markup geometry. The selected recipient comes from the reviewer’s picker interaction.


## Reading markup drafts — 2026-12-15

The draft editor counts editable markup entries for the current account and revision in sheet order, keeping each sheet's drawing order. Each row refers to its original draft in the existing per-sheet state. The list displays the full comment as text, falling back to the shape label or an empty state. The positions change as drafts are added, reordered, removed or saved. Saved corrections keep their permanent numbers and pending ChatGPT findings have a separate count. Navigation reuses sheet activation, selection and viewport focus. It does not submit an edit or assign anyone.

## ChatGPT draft recovery — 2026-12-15

The viewer stores one validated ChatGPT findings list per account, document and immutable revision in this browser. A new valid, nonempty import replaces that list. The stored reply includes the packet code and the supported finding fields. Reviewer choices are stored separately by original finding number. The app rebuilds the proposals from the validated coordinates after loading the authorized drawing. It checks the current directory for saved recipients and consults the drawing snapshot and the tab's editable drafts for prior actions. A linked correction takes priority over resuming a preview. Recovery only displays proposals. Publishing and assigning still require explicit user actions.

The active sheet for the draft editor and its edits stay in session storage. A different tab can restore the original suggestion from Reviewed if the converted draft is absent. Browser storage falls back to the tab when a persistent write fails. If neither write succeeds the preview shows a warning. Clear saved ChatGPT drafts removes that list and leaves editable drafts and published items alone. Review logout clears this account's saved lists. Browser storage is local to a profile, readable on that device, and may be cleared. Concurrent tabs do not merge changes.


## Legible text markups — 2026-12-15

The shared SVG renderer uses dark semibold ink on a light backing for text, sticky notes, callouts, cloud callouts and text boxes. The outline retains the review or layer color. Floating labels measure Cyrillic and other text with the same font, wrap to four lines and show an ellipsis on overflow. Selection exposes the full comment. The viewer recomputes the display transform and leader before positioning the correction badge. At fit, these labels target 15 CSS pixels within the sheet bounds. Text boxes keep their drawn rectangle and may use smaller type in tight spaces. The authored points, stored text and original PDF stay unchanged. The browser layer output calls the same renderer at scale one. The separate FastAPI exporter is unchanged.

## Calibrating a resized drawing — 2026-12-15

A preset represents the scale at the PDF's current physical paper size. The scale dialog displays that size. Printing to smaller paper can leave the original scale text in place. Measure can reuse its endpoints in the calibration dialog, including within an existing viewport. The user confirms the real length and unit before applying. Recompute the temporary line with the new settings. Existing dimensions retain the scale captured on their shapes.

The hosted viewer requests references for the active sheet only when a measurement tool or the scale dialog needs them. The existing authorized PDF.js range session supplies text and vector operators. The bounded scan looks for a horizontal or vertical stroked segment, a perpendicular line ending at each endpoint and one centered positive integer label. Matching ticks attract the pointer within six CSS pixels capped at eight PDF points. Alt bypasses them. Shift projects the cursor onto the nearest 45-degree direction. An asynchronous result can offer a calibration without changing a finished measurement. The number is an editable suggestion in millimetres. Only a confirmed scale affects distances. Scans, complex sheets and the local FastAPI viewer retain manual calibration.

## Editing and withdrawing replies — 2026-12-15

Corrections and My work use the same reply controls. PATCH and DELETE on `/api/issues/{issue}/comments/{comment}` require drawing access, the original author and the expected comment version. Existing replies begin at zero. The editor is independent of the reply draft and survives incoming messages. Changes preserve the original timestamp and ordering. Completion notes, approval events and the issue version stay independent.

D1 uses a conditional insert into `comment_changes` and a trigger to update the current text, mentions and journal atomically. The local service uses a SQLite write transaction. Both retain prior text and mentions for audit and send an issue-scoped comment event. Retained mentions keep their read receipts. Withdrawal removes the message from snapshots, deltas and mention notifications. The attachment view also hides its screenshot from listings and downloads unless it was independently submitted as evidence. Stored image bytes remain private and count toward storage.

## Revit sheet matching in the active project — 2026-12-15

The picker receives the immutable revision's `sheet_names` map and uses the clicked physical page to look up its title block. Open in Revit requests fresh sheet lists. A direct `view` command requires one responding project with sheets, a nonempty drawing number unique among both the known PDF labels and the returned Revit sheets, and matching titles when the PDF has a title. Comparison normalizes Unicode, case, spaces and dash variants. A dot or dash between the letter prefix and the first digit is optional. Leading zeros, internal separators, suffixes and distinct alphabets remain significant. No page ordinal or active view establishes a match.

A successful opening keeps Find elements and Change sheet available. The tab remembers the model digest, sheet ID, port and chosen action per revision and page. Automatic choices are rechecked. A confirmed manual target takes priority while its identity still exists. A missing target or changed model requires a new choice. The bridge still validates the active model and view. No PDF label leaves the viewer for matching. There is no project discovery, file opening, OCR, or new storage.

When the user selects a fixed-year launcher link, the tab retries the sheet list for that year every 2.5 seconds after each reply, for up to four minutes. The same wait applies when only one bridge responds and it has no active saved project. Stop waiting cancels the timer. Clearing the selection or opening a different page cancels the pending request and prevents a later response from triggering a view command. An already dispatched Revit action may finish. The browser distinguishes a denied local network permission when the Permissions API exposes it. The launcher still takes only a year. The manual list filters by number and name and requires an explicit action to open a result.

## PDF detail progress — 2026-12-15

The green bar under the drawing selector tracks the active sheet's target detail tiles. During pan and wheel zoom the viewer projects the destination using the existing clip, scale and pixel budget. This adds no render requests. The count includes reusable pixels and excludes neighbors, prefetch margins and obsolete tiles. The fill starts at the left edge with a numeric value from the first pending frame. Only the separate blue prepared-sheet indicator has a sweep and a 90 ms delay.

In the versioned PDF.js build each operator chunk includes the decoded page content position when the stream length is already known. While parsing, the viewer estimates progress from that fraction multiplied by executed operations divided by received operations. With the final chunk the denominator is the complete display list. This reuses the existing paint pass. Native PNG transfers use bytes received when the response declares its unencoded length. Opaque work, including a blocking PDFium call, waits at the last measured step.

The viewer reserves 2% at each end for setup and presentation. It applies the renderer fraction to each pending tile in the batch, retains the highest value for that tile across retries and averages the current targets. Only a visible result completes the bar. Fit, cancellation and permanent errors clear pending progress. The indicator measures drawing work, with no prediction of elapsed or remaining time.

The reference selector in Split View has its own bar for the existing single higher-resolution image. It completes on replacement. Both bars respect reduced motion.

## Printed sheet titles in the hosted viewer — 2026-12-15

The earlier indexed-number match remains available. Open in Revit also reads the current physical page's PDF.js text through the existing authorized range session. The tab caches extracted labels for the revision. The title reader uses the PDF viewport transform, clusters near-horizontal text by baseline and size, and tests prominent headings in the upper left. It distinguishes drawing numbers immediately associated with an explicit drawing-number field from nearby project numbers and page indexes. Compound identifiers can contain a plus sign. Comparison normalizes typographic separators, spacing and visually equivalent Latin and Cyrillic basement and block designators in titles. Preserve complete floor ranges and drawing codes.

The viewer can open a single matching title without an indexed number. When printed numbers and headings agree, the number can disambiguate titles. When they disagree and a unique destination is available, show both and require one confirmation before issuing the view command. A model switch, ambiguous destination or missing text can require manual selection. Only the existing model digest and view identifier go to the bridge. No OCR, model transaction, new endpoint or stored PDF metadata changes.

## Revit Live Bridge setup and recovery — 2026-12-16

The PDF picker and correction actions use web/revit-bridge.mjs for the three fixed loopback ports, error codes and setup dialog. A failed connection can mean Revit is closed, the add-in is absent or browser access is restricted. Offer installation and year-specific launch together. A known permission denial gets site settings guidance. An older endpoint rejecting the sheets command gets update instructions. A responding bridge with no saved model, an empty sheet list, a different model or a busy Revit gets action-specific guidance.

The hosted download uses the existing authenticated ZIP route on demand. A session failure or non-ZIP response keeps the guide open for recovery. The local FastAPI pilot serves the module and directs employees to hosted Review for the installer. Neither the PDF nor the model digest supplies an RVT path. Employees select the saved project in Revit. The picker keeps the selected point during the bounded wait, while linked corrections require a retry and a fresh check of the shared target. No background install, automatic model loading or change to Smart Sync pairing.

## Default assignee from Гүйцэтгэсэн — 2026-12-18

On tool selection or finding preview, the hosted viewer reuses the authorized PDF.js label reader for the physical sheet. It looks along the printed Гүйцэтгэсэн baseline in the bottom 30% of the page, allowing for an empty signature column. A printed drawing number is optional. The sheet shares one lookup and caches its result until the revision changes. The local pilot records optional page-keyed `performers` in new manifests during the existing PDFium indexing pass.

Match complete names, given names and given names with a surname initial against the eligible Add people list. Require exactly one account. Keep transliteration and approximate matching in manual search. Empty rows, ambiguity and unreadable text leave the field optional. The draft remembers changes including No assignee. A delayed read cannot replace a manual choice, an edit to a published markup or a different sheet's selection. Imported findings ignore recipient fields from the reply. Only the reviewer's explicit submission can create a correction, notify its recipient or share the drawing.

## Sidebar markup navigation — 2026-12-18

The issue list starts from the authorized shape while the conversation loads. The detail response opens the panel without recentering a second time. Draft list navigation reuses the same path. Deep links, ordinary page controls and following a collaborator keep their existing navigation behavior.

The viewer uses one cancellable animation frame loop for explicit sheet scrolling and markup navigation. On the same sheet it interpolates zoom and the point's remaining screen offset together for 320 ms. A change of sheet can first widen the view for 150 ms. Scroll time increases with sheet distance from 220 to 380 ms, then the close-up takes 260 ms. The drawing and its annotations share one zoom. Offsets come from the rotated stage after layout. In single-page mode the other sheets are visible only during transit.

The destination receives priority for its prepared image. Passing sheets reuse loaded images or thumbnails under normal layer visibility. Detail resumes after motion. Intermediate positions stay out of live presence. Pointer, wheel and viewer keyboard input can stop motion at the visible sheet. Reduced motion bypasses the animation.

## MGL Review Studio — 2026-12-18

The product name is MGL Review Studio. The workspace uses the application-name metadata for catalog, drawing and folder tab titles. The ERP handoff retains its existing link text, Login with System. The review action, stable host, authentication messages, storage keys and API headers keep their original meanings. Instructions referring to Add-Ins → MGL Review identify the actual Revit ribbon panel in the existing installer.

## Multiple markups in one task — 2026-12-18

One PDF task is the default drawing mode when an eligible recipient is available. Drawing with a normal tool starts or continues the current task across sheets. One tab stores one form per task ID, scoped to the signed-in account and immutable revision. The first sheet supplies the optional performer suggestion. Changing sheets preserves that choice. Each sheet retains its own editable objects, labels, selection and undo history. Empty sheets can show the shared form without an editable selection. One task occupies one draft picker entry. Separate markups remains available for independent work, including members who cannot assign a task. Existing assignments and imported suggestions stay separate unless explicitly edited.

The assignment stores a primary shape with a flat `shape.additional` array. Each part carries a one-based `page` in the same PDF revision. Older marks inherit the issue page. A region's `sheet` remains its navigation destination. Both servers validate placement and destination. The issue page and anchor follow the primary mark, including when an edit removes the last mark on the original sheet. An edit reducing a task to one mark retains an explicit empty array. Older clients omitting the task or primary page fields on edit must refresh. A task supports up to 500 marks within the existing request budget and one authorized image as its primary mark. Standalone markups reject nested shapes.

The one issue owns its layer, reviewer, recipient, deadline, number, discussion and workflow. A creation writes one assignment event. Each rendered shape carries that correction number. My work and detailed notifications include per-page counts for grouped marks. Navigation fits the combined rotated bounds of a single sheet or a chosen mark. Approval can switch between affected sheets under the same decision. Revision checks compare one affected sheet at a time. Browser layer output and local vector export place each mark on its own sheet.

## Draft visibility on the sheet — 2026-12-18

Each visible editable draft has a screen label. A new mark reads **Not published**. A local edit of an existing mark reads **Unsaved edit**. The editor names the current save or assignment action. Its status changes to **Saving…** during the request. The sheet keeps the label until the draft leaves the editor's data after confirmation or removal. A refused request preserves the draft.

The label sits alongside the sheet face outside the SVG. It follows the rendered bounds and ignores pointer events. The drawing, layer output, print and screenshot content omit this label. Imported proposals use **Draft** with their finding number in the preview itself. Existing presence rules still allow a temporary sketch and a cursor labelled Draft. Free text and attachments stay local until submission.

## Compact task editor — 2026-12-18

New PDF task drafts show a sheet and markup count, instructions, recipient and one primary action. Options reveals the individual marks, labels, quick comments, schedule, discard and object controls. The same form owns the values in both views. The sheet buttons and individual mark controls are built only while Options is open. Each new task starts collapsed and retains the chosen view while moving between its sheets. Text and destination tools expose their inputs directly. The header shows draft or save state and the form retains the PDF sharing warning when applicable. Independent drafts, imported suggestions and My work use their existing controls.

## Individual notes in a PDF task — 2026-12-18

Each task member, including the first shape, can carry an optional multiline `note` of up to 1,000 characters. The shared assignment and the local API validate the note as part of the existing shape JSON. Drawing text and emoji keep their own `label`. Earlier short labels on ordinary marks are editable as notes. A cloud shows its own note in the drawing preview. Other tools keep their existing appearance. The full text wraps in the active sheet's list. Local PDF export includes the individual note in its annotation contents.

The note field and sheet-local picker follow the selected draft ID. Selection of a published mark on the drawing highlights its row, and Edit task opens that mark. The task retains one shared instruction, assignee, notification and version. Session storage holds unsubmitted notes with the rest of the draft. The live sketch channel still omits free text. Local storage remembers the list height limit and desktop panel width. Drag either handle or use the arrow keys. Double-click restores automatic sizing.

## Removing a published mark — 2026-12-18

An assignment's original creator is the actor on its version-zero event. The PDF owner remains its reviewer. With current drawing access, the creator can withdraw their own open assignment even when someone else owns the drawing. This permission adds no general edit or approval rights. Existing reviewer permissions, standalone markup ownership and layer locks still apply.

`DELETE /api/issues/{id}/task-mark` accepts the expected version and a zero-based index in the stored task. Sheet rows translate their local position to that index. The server removes one unlocked member of an open multi-mark task for its creator or reviewer. It resolves inherited pages before promoting a new primary and records the same versioned edit, history and notification as a markup update. It rejects stale versions and attempts to remove the last mark. The separate whole-task action uses the existing soft deletion endpoint and an explicit confirmation. With multiple marks, the canvas trash and Delete shortcut require a specific selection.

## PDF list columns and row menu — 2026-12-29

`web/catalog-actions.mjs` holds the columns, the menu and the Move, Share and Details dialogs. `workspace.js` decides which actions a member gets. The list shows the uploader, date and size of the newest ready revision. A folder shows its creator and its newest change: creation, rename, move or a visible PDF inside it. The bootstrap, document and move responses carry these fields, so the list needs no extra request.

Right-click and the row's ⋮ button open the same menu. An action that the server would refuse stays visible with the reason. Share copies the normal Review address and grants no access. Delete stays in the full workspace.

The embedded token now also permits `PATCH /api/folders/{id}`, `PATCH /api/documents/{id}` and `POST /api/documents/move`. The existing project, membership, ownership and version checks apply to each. Originals stay outside the frame's scope: Download opens `/projects/{id}?download=1` in a new tab, which uses the member's own Review session. The ERP page doesn't grant the frame clipboard access, so Copy link falls back to the selected field.

The creator of a PDF can rename it. `document_renames` records both names, the actor, time and prior version, and its trigger updates the title in the same write. Each rename increments the PDF's catalog version. A repeated upload compares the file with its first name, so receipts stay valid after a rename. Original downloads use the current title as the file name.
