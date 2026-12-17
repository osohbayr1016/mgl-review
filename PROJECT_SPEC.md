# MGL Review — product specification and acceptance criteria

## Product vision
A standalone, performance-first PDF collaboration application for architecture, construction and engineering, initially MGL's internal drawing review system. Product value is near-instant viewing and precise markups of very large Revit PDFs with a closed-loop correction workflow, not merely a general PDF reader. Future commercialization is optional and depends on measurable quality. Proposed repository `osohbayr1016/mgl-review`; proposed domain `review.mglenc.com`. Independent storage/database/deployment; ERP is authoritative for employee identity and project permissions when connected. No separate production employee accounts or initial Revit plugin dependency.

## Core user journey
The CEO/reviewer manually uploads selected drawings, reviews sheets, marks an issue (e.g., move a door 3000 mm), tags the responsible employee by name and sets instructions, deadline and priority. The employee receives an ERP notification with a deep link opening the exact document revision, page and markup. The assignee can ask questions and discuss the marked location in the correction conversation. They describe what changed and why, then mark the correction done for review. They can still submit an updated drawing or supporting evidence when useful. The CEO is notified, checks the evidence and approves or requests another correction. Approved issues close; rejected issues return to the assignee. No employee self-approval. Retain the complete activity and correction history. A local inbox and local identities are pilot-only substitutes for ERP integration.

## Sheet review in the PDF viewer

Open every PDF in browsing mode. Review toggles the review controls, colored sheet frames and thumbnail indicators for this viewer. Review and the close button both return to Pan when leaving the mode. Entering or leaving the mode must never create a review, cancel a teammate's work or change a verdict. Start review begins an unreviewed sheet. The catalog keeps the shared PDF summary.

Any member who can open a drawing may review a sheet, add shared markups, and record a note and verdict. Show the current state on the drawing, thumbnail and PDF catalog. Unreviewed sheets have no colored border. Yellow indicates review in progress, red indicates issues, and green indicates no issues. A PDF is green only when all sheets of its current revision are green. Record each change with the authenticated reviewer and server time. New revisions start unreviewed. Show completed counts by reviewer across accessible PDFs or within one revision. Repeated checks by the same person count once per revision and sheet. Reviewing a sheet never closes a correction or grants approval permissions.

Drawing members can assign a new markup to an eligible teammate with drawing access. They can also use assignment to share that drawing with an eligible ERP Management member. The drawing owner reviews the correction. The assigned teammate can edit the shape and its comment while the correction is active. A drawing owner with reviewer access can use assignment to share the drawing with any eligible ERP project member.

## Requirements by priority
| Priority | Acceptance scope |
|---|---|
| P0 — Engine decision | Reproducible native and browser PDF.js/PDFium WASM/MuPDF comparison (license permitting); real engineering corpus; baseline accuracy, memory and latency; document engine decision. |
| P1 — Rendering | 2 GiB+ target; range/partial delivery, resumable uploads, progressive full-sheet preview, viewport-only multi-resolution tiles, high-DPI/vector detail, nearby prefetch and bounded persistent caching; multithread/process isolation where appropriate, task cancellation, backpressure, GPU/Canvas fallback, accurate original geometry and immutable PDF revisions. |
| P2 — Workspace | Clean Figma-like layout with sheet thumbnails, main canvas and task inspector; smooth pan/zoom/rotate/fullscreen; search, keyboard shortcuts, pin/pen/arrow/rectangle/ellipse/revision cloud/highlight/text, precise coordinates, undo/redo, autosave/draft recovery, filters, responsive and accessible UI. |
| P3 — Review | Assignee, reviewer, deadline, priority, comments, evidence, attachments and revision ownership; Open → In Progress → Pending Approval → Approved or Revision Requested → In Progress; server-authoritative role checks, optimistic concurrency, audit history, notification outbox and deep links. |
| P4 — ERP | Existing login/scoped SSO, stable tenant-qualified employee IDs/names/profile images, authoritative directory/project/role checks, safe notification bridge, retries and dedupe, exact deep links, revocation; separate Review data. Actual ERP wiring is deferred. |
| P5 — Collaboration | Live cursors/presence, viewport follow, real-time markup/comment/status events, optimistic updates/rollback, conflict handling, automatic reconnect/replay, offline recovery and eventual synchronization; no unnecessary reloads. |
| P6 — Drawing tools | Immutable revision history, synchronized high-resolution side-by-side and change comparison, persistent per-sheet calibrated measurements in mm, export with visible annotations and notes while preserving original vectors and original file. |
| P7 — Production | Strong authentication, private assets, tenant/project isolation, rate/resource limits, upload isolation, backups/restore, observability, automated CI and browser tests, Mongolian/English localization, cross-browser/accessibility, stress/fidelity checks, secure deployment and documented rollback. |

## Technology and system design
Current implementation is a deliberate single-process FastAPI/Python + native PDFium + SQLite WAL + plain JavaScript modular monolith with private filesystem and WebSockets. Retain proven modules until benchmarks justify migration. Original target proposal (not deployed): React/TypeScript/Vite/Tailwind/shadcn; benchmark PDF.js/PDFium WASM/MuPDF WASM, GPU WebGL/WebGPU + Canvas fallback; native Rust/PDFium/QPDF isolated renderer; Cloudflare Workers/Hono, R2, D1, Queues, Durable Objects/WebSockets, user-scoped IndexedDB/OPFS. Heavy native processing must not run inside a memory-constrained edge request. Avoid unnecessary microservices; separate heavy untrusted native work for isolation, not architectural fashion. Review owns revisions, annotations and audit; ERP owns identity and authorization. Do not share ERP signing keys or write directly to its database from the browser. See ARCHITECTURE.md for implementation details and ERP_BRIDGE.md for the interface contract.

## Performance gates (targets, not guaranteed results)
| Metric | Target |
|---|---:|
| Warm cached drawing opening | <300 ms |
| Prepared uncached drawing preview | <1 s |
| Pan and zoom | 60 FPS |
| Real-time markup propagation | <150 ms |
| Accepted PDF size | 2 GiB+ |
| Concurrent employees | 100+ |
| Fidelity | No missing or displaced drawing elements |

Measure cold/warm separately, raw upload vs prepared preview, first sharp viewport, p50/p95/p99, peak RSS, frame time, CPU, bytes transferred, disk growth, tile throughput and accuracy. Include varied authorized architecture, structural and MEP Revit PDFs, scans, large and complex vector sheets, fonts/transparency, rotated/cropped pages, extreme and malformed files. Compare equivalent workloads against PDF.js, PDFium, MuPDF (license review), Acrobat, Bluebeam, Chrome and Edge on the same hardware. No real client drawings in the public repository. Keep raw synthetic results and reproducible runners in Git; real confidential corpus stays private. A worldwide/Mongolian fastest claim requires broad independent comparable evidence.

## Latest continuation checkpoint (2026-12-08)
| Priority | Estimated engineering progress | Latest boundary |
|---|---:|---|
| P0 | 50% | Native synthetic comparisons only; browser engines and real corpus missing. |
| P1 | 75% | Lazy tiles, full sheet previews, 4x/8x, bounded raster cache, private range; no isolated renderer, quotas, resumable upload, 2 GiB or GPU certification. |
| P2 | 88% | Local UI/tools/search/drafts/filters; browser smoke not certified; production UI migration pending decision. |
| P3 | 90% | Tested local API lifecycle, evidence, permissions, versions, audit; full browser/deployed test outstanding. |
| P4 | 65% | Adapter tested with mock ERP; actual integration explicitly deferred. |
| P5 | 85% | Local authenticated journal/replay/presence/versioned updates; full offline queue, multi-instance/deployed/browser verification missing. |
| P6 | 65% | Bounded side-by-side preview, session-local calibration, vector export with Unicode notes (100 MiB cap); synchronized detail, persistent measures and broader export validation missing. |
| P7 | 45% | Revocable local sessions and CI recipe; isolation, quotas, backups, monitoring, localization and deployment missing. |

Estimates are judgment-based, not measured coverage. Historical verification: 21 Python + 8 JS tests passed; browser smoke blocked by Chromium policy, remote CI not run. Native synthetic PDFium median 77.93 ms versus MuPDF 179.72 ms. Preview-first preprocessing 3908.03 → 101.84 ms by deferring work (not total rendering throughput). Adjacent tile group 343.72 → 299.36 ms, first tile 36.45 → 43.27 ms (regression). Local 100-client fan-out 500/500, median 53.44 ms, p95 101.8 ms, max 129.61 ms, excludes WAN/browser/ERP. See BENCHMARK.md and raw JSON for methodology. No production V1 certification.
