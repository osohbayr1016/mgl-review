# Performance benchmark

Targets: cached opening <300 ms; prepared cold preview <1 s; 60 FPS pan/zoom; markup synchronization <150 ms; 2 GB+ PDFs; 100+ concurrent users; no missing/displaced drawing geometry. Targets not measurements.

Run `python -m engine.benchmark` for deterministic synthetic fixture or `python -m engine.benchmark /path/to/drawing.pdf --repeats 10`. Native page 1 timing only, document reopened each sample, uncontrolled OS cache. Alternating order. Actual measurements in `benchmarks/native.json`. Native PDFium median 77.93 ms; native MuPDF 179.72 ms in initial run. Not evidence of browser performance or broad superiority. No real company drawings accessed for benchmark. No PDF.js/WASM results yet.

Test `python -m unittest discover -s tests -v`: verifies source hash, tile stitching across four resolution levels with tolerance for antialiasing, invalid bounds and immutable output. Synthetic only. Test additional page rotations, CropBox, UserUnit, fonts, transparency, scanned files, broken/encrypted files, forms and CAD line weights before production. Raster layers are previews, not a substitute for vector detail or calibrated measurement.

Next: test PDF.js / PDFium WASM / MuPDF WASM where licensing allows, using same pages/resolution and hardware. Record p50/p95, network bytes, peak memory, upload/preprocess time and first sharp viewport, cold vs warm separately. Use real architecture/structure/MEP corpus (authorized). Compare native desktop Acrobat, Edge, Chrome, Bluebeam on same workstation and separate prepared-cache vs raw-open timings. Browser interaction and concurrent network test not yet run.

## Local integration verification
11 Python tests (including HTTP workflow, PDF byte-range delivery, document access, text search, attachment evidence and concurrent stale-version rejection) and four Node coordinate rotation tests passed. These are correctness checks, not throughput or browser performance measurements. Browser smoke blocked by environment policy. The initial native benchmark remains the only measured speed comparison; no new browser or large-file speed claims.

## P5 local event fan-out

Run `python scripts/benchmark_live.py --clients 100 --rounds 5`. Raw measured result in `benchmarks/live.json`: 100 distinct local authenticated WebSockets, 5 assignment rounds, 500/500 observed event deliveries. Median 77.25 ms, p95 108.27 ms, maximum 112.33 ms. Measurement starts at HTTP assignment request and ends when client receives change journal message; single-process Uvicorn, loopback, synthetic one-page PDF. No browser reconciliation/rendering, live cursor traffic, real ERP, WAN, or Cloudflare. This narrowly meets the 150 ms target in this run; production SLA remains unverified. Repeat with concurrent edits/presence, browser rendering and realistic networks, document sizes and workloads. 

## Quality checkpoint

Same synthetic three-page PDF (396,095 bytes; 12,000 lines/page), three repeated runs against the previous P5 eager implementation. Median preprocessing time to publish: eager 3,908.03 ms, preview-first 101.84 ms (38.37x faster to publish; **different amounts of work**). First on-demand detail tile 37.97 ms, cached tile lookup 0.13 ms (server filesystem only). Initial PNG storage 27,641,412 bytes / 156 tiles versus 146,323 bytes / 1 tile. Final cache size depends on viewed tiles. The benchmark excludes upload, network, browser decode, zoom FPS and real drawings. No claim of total rendering throughput or global competitor superiority. Raw runs: `benchmarks/quality.json`. Reproduce using `python scripts/benchmark_quality.py --baseline-engine /path/to/p5/engine/tiles.py`; omit the baseline to compare current eager vs lazy modes.

New local live fan-out: 100 authenticated clients, 500/500 events, median 70.84 ms, P95 101.65 ms, max 104.05 ms. Raw results: `benchmarks/live-quality.json`. Excludes production WAN, browser reconciliation and simultaneous presence traffic. Prior local P5 baseline retained. Do not interpret small latency differences as statistically established improvements.

Issue-list query count is bounded at six SELECTs for a local user, verified with 12 issues against the individual detail results (old path used 1 member check + 1 list query + 7 per issue). New tests check fractional PDF tile stitching, cache hits, invalid coordinates, authorized lazy generation and stale access denial. Total latest tests: 18 Python + 7 JavaScript.

## Refined quality build — adjacent tile reuse and P6 regressions

`benchmarks/refined.json`: 5 samples, 12 adjacent scale-1 tiles on the same synthetic 12,000-line drawing, cold decoded cache per group, alternating prior/current implementation. Median group time 343.723794 ms prior vs 299.361086 ms refined (12.9% lower). First tile median 36.453633 vs 43.271527 ms (slower by 6.82 ms); adaptive policy avoids rendering whole page on first miss. Median fraction of compared pixels with grayscale difference >15 was 0.000142 (0.0142%), not exact pixel identity. No browser, network or real Revit benchmark. Reproduce using prior quality archive's `engine/tiles.py`: `python scripts/benchmark_refined.py --baseline-engine /path/to/previous/engine/tiles.py --repeats 5`. The prior 38x preparation comparison measures deferred work and must not be combined with these results as total speedup.

`benchmarks/live-refined.json`: 100 distinct signed-in clients, 5 rounds, 500/500 deliveries; median 53.44 ms, P95 101.8 ms, max 129.61 ms. Prior P95 101.65 ms; effectively unchanged. Excludes browser reconciliation, WAN, ERP and presence stress. Export regression verified original PDF SHA-256, text extraction, crop offset and visual pin alignment for 0/90/180/270 degree page rotations, and Unicode note. High-detail tile and full-width thumbnail checked on synthetic wide sheet. 21 Python + 8 Node tests passed; browser smoke again blocked by policy, CI not executed. Remaining: actual CAD corpus, vector browser renderer, memory/RSS profiling and 2 GiB input, export complex documents and all types, cross-browser, offline, production networking.

## P7 hardening measurements
`benchmarks/isolation-oneshot.json` records the discarded one-shot process approach: direct prepare median 100.907 ms, isolated 813.438 ms; direct tile 23.536 ms, isolated 738.066 ms. `benchmarks/isolation-p7.json` records reusable children: direct prepare median 93.472 ms vs isolated 102.847 ms, direct tile 20.905 ms vs isolated 22.170 ms. First isolated preparation was 945.086 ms; first startup is included in five-sample median. Cached file stat median 0.051 ms (not HTTP delivery). Synthetic three-page 12,000 lines/page, uncontrolled OS cache, no browser/network. Reproduce `python scripts/benchmark_isolation.py`. Isolation has a cold-start trade-off and does not demonstrate production browser performance.
Final `benchmarks/live-p7.json`: 100 distinct clients, 5 assignment broadcasts, 500/500 deliveries, median 66.85 ms, p95 126.61 ms, max 152.31 ms. Compared with refined 53.44/101.8 ms, latency increased; p95 remains below target but maximum did not. Local loopback, no browser/WAN/ERP; not sustained mixed rendering and collaboration. Reproduce `python scripts/benchmark_live.py --clients 100 --rounds 5 --output benchmarks/live-p7.json`.

## Latest P7 controls regression — 2026-12-08
`benchmarks/live-p7-final.json`: 100 distinct authenticated connections, five assignment events, 500/500 deliveries, median 57.91 ms, p95 113.38 ms, max 155.26 ms. Previous P7 p95 126.61 ms; run-to-run variability prevents attributing difference to a specific change. The maximum is over the 150 ms target. No browser, WAN, real Revit corpus, concurrent heavy rendering or Cloudflare performance implied. 34 Python and 8 JS tests passed; seven new tests verify storage/login/connection limits, cache regeneration, and encrypted backup. Browser smoke blocked by administrator policy. No fresh PDF render speed measurement in this pass.

## Final workflow optimization (2026-12-08)
Reproduce with `python -m scripts.benchmark_workflow --issues 500 --repeats 20`. Synthetic one-page document, 500 issues, three comments per issue, warm SQLite and OS caches, local ASGI TestClient including HTTP handling and JSON decode. Alternated full list and single-issue delta over 20 runs each. Full reconciliation median 52.56 ms, 794,891 response bytes; delta 2.749 ms, 1,591 bytes (19.1x faster, 99.80% fewer bytes). Raw samples: `benchmarks/workflow.json`. This compares one changed issue against the old all-issues request; not overall browser performance, network latency, rendering performance or full-document opening. Previous renderer and WebSocket benchmarks are historical and were not rerun in this pass.

## Cloudflare production test — 2026-12-09

`node cloud/smoke.mjs` passed against the production hostname in Microsoft Edge using a generated, rotated and cropped one-page PDF. It checked D1/R2 health, access controls and byte ranges, the browser drawing and text search, and the assignment-to-approval workflow. The smoke test does not measure latency, concurrency capacity or CAD fidelity. `node --test tests/geometry.test.mjs tests/live.test.mjs cloud/boundaries.test.mjs` passed all 12 tests. The local Python run passed 36 of 37 tests, with the encrypted-backup test skipped under the default PATH. Retrying with the bundled Windows Git GnuPG failed during temporary test key generation, before the backup code ran.

ERP sign-in verification used `node cloud/erp-smoke.mjs` against production. The browser reached the actual ERP sign-in page, and the production API verified D1, R2 and the company ERP binding, rejected invalid grants and refused pilot tokens. The Review Node suite passed 13 tests, including one-time handoff and live project permission fixtures. The committed ERP release passed 3973 backend tests, the BIM gate, Worker dry run and frontend verify. No live employee credential was used and this pass did not measure sign-in latency.

## Multipart upload and lazy sheet opening — 2026-12-09

`node cloud/large-pdf-smoke.mjs` ran in desktop Edge against local Pages/Workerd with D1 and R2 bindings. It uploaded a 228,985,675-byte, 55-sheet synthetic PDF containing vector sheets and embedded RGB raster images. A forced failure interrupted one multipart part. After reloading and selecting the same file, the browser reused 12 confirmed parts. Full download SHA-256 matched the input. The first visible viewport was a cropped rotated sheet. It appeared 382 ms after the multipart completion response with 396,107 requested PDF bytes. The browser also opened a sheet containing a large image. The timing is a local sample from one document, excluding Internet latency and the upload itself. It does not certify the 2 GiB file ceiling, real Revit rendering fidelity or production throughput.

Local `node cloud/smoke.mjs` passed the previous two-user access, range, rendering, search, comparison and review workflow. Thirteen Node regression tests passed.

## Bounded browser PDF preparation and streamed transfer — 2026-12-09

Windows Edge and local Pages/Workerd, two alternating uninterrupted runs per build with `MGL_REVIEW_PDF_UNINTERRUPTED=1 node cloud/large-pdf-smoke.mjs`. The baseline also sets `MGL_REVIEW_PDF_BASELINE=1`. The 228,985,675-byte synthetic file has 55 sheets. Working set is the sum for renderer processes in the test browser, sampled at first visible sheet. The timer starts before selecting the file and ends at the publish response for upload, then continues to the first visible sheet.

| Metric | Previous samples | Updated samples |
|---|---:|---:|
| File selection to published revision, ms | 6624, 6279 | 6504, 6143 |
| Publish response to first visible drawing, ms | 340, 340 | 265, 261 |
| First-view PDF bytes requested over HTTP | 396107, 396107 | 0, 0 |
| Renderer working set at first visible drawing, bytes | 275103744, 274944000 | 206966784, 202653696 |

Reload requested 396,107 PDF bytes for the first viewport. The interruption run reused 12 confirmed parts, reopened the saved drawing, rendered a raster-heavy sheet and verified the whole original by SHA-256. The previous PDF.js worker allocated a contiguous byte array matching the PDF length. The updated range store allocates backing arrays for requested regions. The working set samples are point-in-time measurements and exclude peak RAM, actual large Revit files, the 2 GiB ceiling and WAN throughput.

## Continuous scrolling — 2026-12-09

Local `node cloud/large-pdf-smoke.mjs` in Edge and Workerd reused 8 confirmed parts after interruption, verified all 228,985,675 original bytes by SHA-256, and opened the first and raster-heavy third sheets of a 55-sheet PDF. The first viewport appeared 267 ms after multipart completion with 396,107 PDF bytes requested. This is one local sample. It measures opening the first viewport and does not measure frame rate while scrolling or performance on real CAD drawings.

Local `node cloud/smoke.mjs` passed four mixed-size sheets, including a rotated crop, with wheel scrolling, Home and End, preserved zoom, unloaded offscreen tiles, and assignment and approval from the second sheet. An Edge touch-emulation check passed a swipe to the next sheet. Node passed 13 regressions and Python passed 36, with the GnuPG-dependent backup test skipped.

## PDF opening and full viewport detail — 2026-12-09

Edge at 1440 × 900 and 2× device pixel ratio, local Workerd/D1/R2, with 70 ms added to each authorized PDF range request. Both five-pair runs alternated fresh browser contexts. The 10,244,936-byte fixture contains a rotated, cropped 30,000-stroke first sheet and a raster second sheet. First and sharp times start with the workspace viewport available. Sharp means the requested highest-resolution viewport tiles finished. These timings exclude simulated delay on static assets, WAN variability and real CAD fidelity.

| Variants compared | First visible, ms | Entire viewport sharp, ms |
|---|---:|---:|
| `ec98ea8e` to `bc52f556` | 519 → 330 | 1,543 → 402 |
| `92f163bd` to `bc52f556` | 521 → 355 | 614 → 455 |

Raw first-visible and sharp pairs for the first run were 531/1579, 502/1543, 519/1534, 552/1557, 481/1514 before and 333/412, 325/399, 312/384, 330/402, 332/410 after. The second run recorded 521/601, 509/587, 509/631, 578/670, 522/614 before and 346/422, 333/412, 355/455, 382/494, 374/502 after. In the second run the warm raster sheet measured 124 → 141 ms to first visibility and 140 → 158 ms to sharp. Its ranges could start while the first sheet was finishing, so this is a navigation sample with overlap.

The final multipart regression used a 228,985,675-byte, 55-sheet fixture. Edge reused 12 confirmed parts after interruption and verified the full original SHA-256. The first viewport appeared 204 ms after completion, with zero remote PDF bytes while the selected file was available. Reopening requested 396,107 bytes by range. This was one local sample. An interrupted last-chunk prefetch was requested again and displayed both sheets. All 15 Node regressions and the two-user browser smoke passed.

## Returning to a rendered PDF sheet — 2026-12-09

Five paired runs of `bc52f556` and the deployed `a4c98c7d` bundle in Edge at 1440 × 900 and 2× device pixel ratio, with fresh browser contexts, local Workerd/D1/R2 and 70 ms of added delay per authorized PDF range request. The 10,245,169-byte synthetic PDF contained a cropped and rotated 30,000-stroke sheet, a raster sheet and a third sheet used to move the first completely offscreen. Initial timings start when the workspace viewport is visible. Return timings start when the first sheet is selected again at the same zoom. Sharp timings require every requested detail tile in the viewport.

| Median, ms | Previous | Updated |
|---|---:|---:|
| Initial sheet visible | 394 | 366 |
| Initial sheet sharp | 472 | 442 |
| Previously rendered sheet visible | 85 | 16 |
| Previously rendered sheet sharp | 162 | 16 |
| Raster sheet visible on first visit | 126 | 126 |
| Raster sheet sharp on first visit | 140 | 160 |

Return samples for first-visible and sharp were 97/186, 87/162, 85/166, 85/157 and 58/137 ms before, and 17/17, 16/16, 16/16, 11/11 and 2/2 ms after. Neither variant issued a PDF range during the measured return. The browser smoke verified that the updated viewer reattached the same overview and detail canvases. These samples exclude real Revit files and signed-in WAN traffic.

## Large scan rendering with a software canvas budget — 2026-12-09

`node cloud/pdf-render-smoke.mjs` opens a synthetic 7,200 × 5,400 grayscale scan with a vector overlay, renders a fit tile and zooms in using desktop Edge. The same fixture runs against the saved previous build with `MGL_PDF_RENDER_BASELINE=1`. An identical 96 MiB test guard blocks large canvas allocations before they can affect the workstation. The peak is the sampled working set of the isolated test browser renderers during inspection, first view and zoom.

| Measurement | Guarded previous build | Updated build |
|---|---:|---:|
| Largest requested worker canvas, bytes | 1,212,014,596 | 17,280,000 |
| Peak sampled renderer working set, bytes | 660,267,008 | 225,738,752 |
| Validation and first visible tile, ms | 664 | 277 |

The synthetic PDF confirmed grayscale and vector pixels at fit, grayscale at zoom, explicit rejection of a 50,000 × 50,000 raster, and recovery by opening an adjacent vector sheet. The baseline memory figure includes only allocations under the guard. The larger request was observed and prevented. This single local comparison measures neither GPU VRAM nor the reported 12.2 GB case on the user's actual drawing.

## PDF interaction frame time and canvas footprint — 2026-12-09

`node cloud/pdf-interaction-smoke.mjs BASELINE_DIST UPDATED_DIST` compares Pages `a4c98c7d` and `4abe5629` in three alternating Edge runs at 1440 × 900 and 2× device pixel ratio. A loopback server supplies a 200-sheet synthetic PDF with a rotated and cropped 18,000-stroke sheet. The viewer receives 44 scripted control-wheel events per run. The test verifies page geometry and backing-store size after sharp rendering settles.

| Median across the three runs | Previous | Updated |
|---|---:|---:|
| p95 frame interval during wheel zoom, ms | 66.7 | 16.8 |
| p95 synchronous wheel handler, ms | 5.1 | 0.1 |
| Raster starts during wheel zoom | 22 | 1 |
| Visible detail canvas backing store, MiB | 42.0 | 15.1 |

Frame interval samples were 83.3, 66.7 and 50.0 ms before and 16.7, 16.8 and 16.8 ms after. Visible detail backing store was 44,040,192 bytes before and 15,859,712 bytes after in all three pairs. The detached overview and detail cache budgets moved from a combined 48 MiB to 24 MiB. Backing-store estimates count canvas pixels. The benchmark does not measure total browser RAM, WAN opening or the original customer drawing.

## ERP employee assignment verification — 2026-12-09

Before the fix, the focused ERP test reproduced HTTP 400 for an eligible employee missing from the drawing's membership. After the fix, `npm --prefix cloud test` passed 10 tests, including denied assignments, membership rollback, duplicate membership prevention and account revocation. `node --test tests/*.test.mjs` passed nine tests, the workspace syntax check passed, and `python -m unittest discover -s tests -v` passed 36 with one GnuPG-dependent skip. Local Edge with Workerd passed the ERP fixture assignment and two-user pilot workflow. `node cloud/erp-smoke.mjs` passed against `cb8acebb`. No assignment latency or authenticated production assignment was measured.

## Multiple markup drafts — 2026-12-09

Edge/Workerd reproduced one visible draft after drawing a cloud followed by an arrow. The same sequence displayed both drafts in the release package. The browser checks exercised distinct instructions, clicking a markup to select it, undo and redo, navigation and reload, and keeping the remaining cloud after publishing the arrow. The expanded `node cloud/smoke.mjs` local flow passed, as did 20 Node tests, workspace syntax and 36 Python tests. The Python GnuPG case was skipped. Production `node cloud/erp-smoke.mjs` and asset hashes passed for `448d215d`. The interactive checks used synthetic drawings and test identities.

## Sheets scrolling and resizing verification — 2026-12-09

The Edge smoke regression reproduced the resize handle's overlap with the scroll area. With the fixed CSS, the native scrollbar and wheel scrolled the four-sheet fixture independently of panel resizing. The successful run also checked width persistence and a touch swipe near the right edge of the list at 390 px. The scoped release changed one of 417 build files. The two Node suites passed 20 tests in total, Python passed 36 with one GnuPG-dependent skip, and both JavaScript syntax checks passed. The production ERP smoke passed against `b8fa4dac`. These checks did not measure scrolling performance or use a signed-in production drawing.

## Bootstrap and collaboration — 2026-12-09

Three paired cold Edge runs compared the previous Review snapshot flow with the combined bootstrap in `4abe5629`. Each variant used its own bundled Worker with shared local fixture data and the same 10,244,936-byte vector/raster PDF. The test added 90 ms per bootstrap or workspace request and 70 ms per PDF range. The control used two opening API requests. The new flow used one. Median navigation-to-first-pixels was 646 → 598 ms and navigation-to-sharp was 733 → 684 ms. Raw first-visible and sharp pairs in ms were 810/907, 646/733 and 618/700 before, and 598/684, 772/853 and 497/567 after. The production versioned worker asset advertised immutable caching. This run measured cold fixtures with simulated delay.

Two local Edge/Workerd runs measured 76 ms and 5 ms from assignment response to the visible markup in the second browser. The tests also checked cursors, denial for nonmembers, exact revision and sheet targeting, and polling/replay compatibility. These samples exclude production employee latency and do not measure general WebSocket capacity.

## PDFium fallback for complex sheets — 2026-12-09

`node cloud/pdf-complexity-smoke.mjs <baseline-dist> <candidate-dist>` compared the `d55fbb46` bundle and the scoped `8f4aadd7` bundle on Edge. The fixture has 125,001 stroked paths and exceeds PDF.js's 750,000-operation limit. The prior renderer returned the complexity error at 712 ms. The updated renderer displayed the full-sheet view at 987 ms and delivered a subsequent pair of adjacent detail tiles in 5 ms with the worker already open. The test checked visible strokes and known pixels on both sides of a tile boundary, a nonzero crop, 90° rotation, UserUnit 2, an authenticated range reader, the local File path, and a thumbnail. These are loopback samples. They do not measure first render on real Revit exports, production WAN latency or end-to-end frame rates.

`MGL_REVIEW_TEST_COMPLEX_PDF=1` with `node cloud/smoke.mjs` exercised an over-limit sheet through local Edge/Workerd. The reviewer annotated and assigned, the employee opened the same sheet and markup, and both completed the correction, comparison and approval. The large-scan regression passed with a maximum observed worker canvas request of 17,280,000 bytes and preserved the oversized-raster rejection. Both Node suites passed 20 tests in total. Python passed 36 with one GnuPG-dependent skip. Production ERP smoke and byte comparisons for 15 live assets passed. Employee-authenticated viewing was verified locally.

## Native raster fallback for browser memory limits — 2026-12-09

`node cloud/native-render-smoke.mjs <baseline-dist> <candidate-dist>` used a 182,032-byte synthetic PDF containing 1,450,000 stroked paths. Edge and the `8f4aadd7` bundle reached the PDFium WASM memory limit at 1,620 ms. The candidate displayed the sheet at 5,207 ms, including the browser attempt, 7 ms staging and the first native page parse. The first native region took 3,673 ms including local transport and staging. A new detail region took 16 ms and the repeated cached region took 4 ms. Known pixels matched at fit and zoom with the nonzero CropBox, 90° rotation and UserUnit 2. Times are single Windows loopback samples.

The local Pages bundle, Workerd, synthetic D1/R2 and actual Python renderer passed search, scroll/zoom, private PNG access, assignment, exact employee deep link, correction comparison and approval. Native region requests returned 401 without a session and 404 to a signed-in nonmember. The employee manifest reported the native page and opened it without repeating the WASM attempt. Both Node suites passed 20 tests. Python passed 36 with one GnuPG-dependent skip. These measurements exclude the reported Revit file.

The live private Cloudflare Container staged the same synthetic PDF in its temporary directory and returned a valid 200 × 300 PNG in 7,487 ms from the Worker call. A repeated call returned byte-identical PNG data from the native cache in 516 ms. The production probe bypassed R2 for the synthetic input. The times include Worker-to-container calls and exclude employee login, browser drawing and R2 source transfer. Pages `41b16799` passed live asset comparison, ERP sign-in and native-route authorization checks.

## First paint and complete sharp viewport — 2026-12-10

`node cloud/pdf-interaction-smoke.mjs BASELINE_DIST CANDIDATE_DIST` ran three pairs in Edge at 1440 × 900, with fresh browser contexts and 70 ms of delay per original PDF request. The synthetic 200-sheet PDF includes an 18,000-stroke sheet with a nonzero crop and 90° rotation. Times are medians from document initialization to the first frame with PDF pixels and to the first frame with all requested detail tiles.

| Metric | Pages `41b16799` | Candidate |
|---|---:|---:|
| First visibility at 1×, ms | 246 | 252 |
| Complete sharp fit at 1×, ms | 279 | 252 |
| Raster passes to sharp at 1× | 2 | 1 |
| First visibility at 2×, ms | 253 | 250 |
| Complete sharp fit at 2×, ms | 337 | 335 |
| Opening runs showing only some sharp tiles at 2× | 3 of 3 | 0 of 3 |
| p95 frame interval during wheel zoom at 2×, ms | 16.8 | 16.8 |

The 1× first-visible and sharp pairs were 528/561, 242/272 and 246/279 ms before, and 254/254, 249/249 and 252/252 ms after. The 2× pairs were 238/328, 257/345 and 253/337 ms before, and 250/335, 259/340 and 233/317 ms after. The 1× fit displayed about 3.05 MiB of detail pixels and the 2× fit about 12.19 MiB in both builds. Samples are synthetic workstation measurements. Timing on authorized Revit drawings and signed-in production WAN viewing remain unmeasured.

Local Edge and Workerd passed authenticated range loading, scroll and zoom, reuse of the exact detail canvases on return, rotated/cropped geometry, text search, private native fallback, review markup and the two-user approval flow. The guarded scan confirmed a maximum worker canvas request of 17,280,000 bytes. Separate PDFium WASM and native smoke tests checked pixels and tile boundaries on complex sheets. The 228,985,675-byte multipart smoke resumed eight confirmed parts, produced a matching full-original SHA-256, displayed the first sheet from the local file without requesting remote PDF bytes, and requested 396,107 bytes on reopening. The large-file check was one functional sample without a paired timing comparison.

The loopback FastAPI fixture passed upload, PNG display, page geometry and zoom in Edge. Pages `33b02de8` passed `MGL_NATIVE_RELEASE=1 node cloud/erp-smoke.mjs` and byte comparison of 11 live entry, viewer and renderer assets.

## Detail density and thumbnail reuse — 2026-12-10

`MGL_PDF_WIDE_FIXTURE=1 node cloud/pdf-interaction-smoke.mjs BASELINE_DIST CANDIDATE_DIST` compared `33b02de8` with the new viewer in three paired Edge runs. The fixture had 200 sheets, a rotated 1,340 × 968 pt drawing with 18,000 synthetic strokes and 70 ms of artificial delay on each original PDF request. The display was 1440 × 900. Both builds completed the fit view in one paint.

| Metric | Previous | Updated |
|---|---:|---:|
| Sharp fit at 1×, median ms | 299 | 268 |
| Sharp fit at 2×, median ms | 282 | 301 |
| Detail buffer at 2×, pixels | 1,297,120 | 2,595,624 |
| Additional PDF draws for the active sheet thumbnail | 1 | 0 |
| Wheel zoom frame interval p95, median ms | 16.8 | 16.7 |

The 1× samples were 586, 299 and 296 ms before, and 266, 271 and 268 ms after. The 2× samples were 282, 274 and 291 ms before, and 384, 299 and 301 ms after. The 2× fit used a 1.414× raster scale instead of 1× and took 19 ms longer at the median. The detail backing store after wheel zoom was 15,859,712 bytes for both builds. These timings cover local synthetic input. Real Revit and signed-in WAN timing are unmeasured.

Local Edge/Workerd checked sheet layout switching, first and last sheet navigation, exact sheet and zoom entry, calibrated measurements, callout drafts, draft erase and undo/redo, and assignment with a private image. The recipient opened the exact image markup from a correction link. Anonymous and nonmember image requests were denied. The image header test confirmed that the server enforces decoded dimensions independently of the byte limit. The guarded scan, private native raster and local FastAPI viewer regressions also passed.

## Prepared PDF pages — 2026-12-11

`node cloud/prepared-pdf-smoke.mjs BASELINE_DIST CANDIDATE_DIST` used three paired Edge runs in fresh 1440 × 900 contexts at 2× device pixel ratio. The two-page synthetic PDF included a cropped, 90° rotated sheet with `UserUnit=2`. The fixture added 70 ms of delay to each original-PDF range request. Baseline Pages `b9195a4b` showed first pixels in 456, 166 and 188 ms. The candidate showed first pixels in 85, 81 and 73 ms. The medians were 188 and 81 ms. The baseline requested the original once before first paint. The prepared viewer opened both sheets with zero original requests. A 300% zoom triggered source-backed detail as expected. The first page measured 800 × 1,200 pt, and Edge verified the red region at the expected position.

The isolated Python process staged and prepared both fixture pages in 362 ms in that run. The fit images and thumbnails used 13,628 and 12,685 bytes per page. These measurements cover synthetic local input and the configured delay. Production latency and signed-in viewing of company PDFs were outside this measurement.

The Pages build, 23 Node tests, and 44 Python cases ran successfully with one GnuPG-dependent skip. Production ERP smoke, prepared image authorization, both healthy renderer instances, zero pending D1 migrations and SHA-256 comparison of seven served assets passed.

## Wait for the complete PDF — 2026-12-11

`MGL_PREPARATION_GATE=1 node cloud/prepared-pdf-smoke.mjs BASELINE_DIST CANDIDATE_DIST` checked the hosted viewer in Edge with a real two-sheet native render. The drawing and markup controls stayed hidden at 1/2 prepared sheets, 2/2 sheets while the job was still queued, and while the first prepared image response was held. The browser requested neither source bytes nor prepared images before the job declared readiness. It opened the drawing after the image decoded and accepted a new arrow markup. Comparison stayed hidden until both revisions were ready. A partial job showed the retry path and opened only after readiness. The D1/API regression checked that retry rendered only the missing sheet and kept its authorization checks.

With the preparation already complete, the three candidate first-paint samples were 88, 76 and 92 ms. There were zero source requests in fit view. Explicit 300% zoom used the source-backed detail path. The build, 23 Node tests, and 44 Python cases ran with one GnuPG-dependent skip. Signed-in production documents were outside the browser fixture.

## Automatic prepared PDF retry — 2026-12-11

The SQLite/D1 fixture starts a legacy partial revision at 86/92 sheets and injects alternating HTTP 422 and 503 responses, a render exception, and a temporary R2 thumbnail failure. The previous queue stayed at 86/92 when invoked by the schedule. The new queue reaches 92/92, writes only six new pairs, keeps the exact stored byte count, and retries beyond the old three-attempt limit. The document needs no browser request to resume. Edge with the local native renderer verifies queued counts, comparison, markup, legacy partial-job recovery after a failed POST, a temporary manifest failure and eventual PNG decode after a failed image request. The reduced-render case preserves the same rotated 800 × 1,200 pt geometry.

Verification used 24 Node tests, the Pages build, Worker dry runs, and 44 Python cases with one GnuPG-dependent skip. The ERP production smoke passed, and seven live Pages assets matched their build byte for byte.

## Reopening visited PDF sheets — 2026-12-11

`MGL_PREPARED_REVISIT=baseline node cloud/prepared-pdf-smoke.mjs BASELINE_DIST CANDIDATE_DIST` reproduced the loss in production Pages `aae479f0`: 3 of 92 loaded sheet images were left attached after scrolling through the synthetic revision. With `MGL_PREPARED_REVISIT=1`, all 92 remained. After warming the sheets the fixture rejected every new fit-image request. Edge made zero such requests on 10 continuous-scroll returns and 5 single-sheet returns, and the original prepared drawing pixel matched. The test also verified automatic retry of a later sheet after HTTP 503 and that switching revisions disconnected and released the old sheet image. The preparation, comparison, markup and high-zoom smoke and 24 Node tests passed. This is a synthetic navigation test, with no browser memory benchmark or signed-in production document test.

## ERP admin assignment verification — 2026-12-11

`MGL_ADMIN_ASSIGNMENT=baseline node cloud/prepared-pdf-smoke.mjs LIVE_DIST CANDIDATE_DIST` showed the missing admin option on the previous Pages build, and the pre-change API returned HTTP 400 for a second admin. With `MGL_ADMIN_ASSIGNMENT=1`, Edge selected an eligible admin and sent the expected ERP ID, while the owner and out-of-project account were absent. The API regression passed atomic drawing access, My work, start and submit by the admin, approval by the separate reviewer, and the three notice payloads. It rejected self-assignment, approval by the assignee and access after project removal. The 92-sheet revisit Edge smoke and 25 Node tests passed. The local Python suite passed 43 cases with one GnuPG-dependent skip.

## Work conversation verification — 2026-12-11

`node cloud/work-conversation-smoke.mjs` used an isolated FastAPI service with two synthetic users. The 390 × 840 employee view opened a correction from My work, exchanged replies with the reviewer and retained the typed draft while a reply arrived. It submitted a note, received a change request, submitted a revised note, showed approval in Sent & done, and opened the exact sheet 2 markup. Review Pages D1 tests confirmed comment journal references, role checks, row version changes, completion history and the reviewer notification payload. The build, 26 Node tests, 44 Python passes with one GnuPG-dependent skip, and the Edge PDF preparation, administrator assignment and 92-sheet revisit checks passed. Production asset comparisons and anonymous denial checks passed.

## My work dialog polish verification — 2026-12-11

Edge inspection covered the 480 × 365 desktop empty state, desktop conversation and 390 × 840 mobile viewport. The two-user smoke held the history response to check loading, switched back to cached results during a second held request, checked Escape focus and reduced motion, and proved that the live reply retained the same composer node. Completion, review feedback, approval, history and drawing navigation passed. The admin assignment and 92-sheet return checks and 26 Node tests passed. Production HTML, CSS and viewer JavaScript matched the tested build byte for byte. Signed-in production use was outside the test.

## Reply keyboard verification — 2026-12-11

The existing two-user Edge smoke verifies Enter on the Work and drawing composers, Shift+Enter, simulated IME composition, empty input, and a second Enter during a held request. The D1 fixture fixed two replies to the same millisecond with reverse-sorting IDs and verified insertion order. All 26 Node tests, the live viewer byte comparison, comment authorization and the ERP production smoke passed.

## Published markup deletion verification — 2026-12-11

Two Edge users opened the same drawing. The author selected the approved markup, canceled once, confirmed the Delete key action, and saw it leave both live overlays. The assignee did not receive a delete control. The unaffected markup and drawing remained available. The D1 test checked creator authorization, stale versions, deletion replay, original/attachment retention, hidden Work and inbox results, rejected late comments, and skipped ERP notices. The 27 Node tests, 45 Python passes with one GnuPG-dependent skip, and PDF revisit/admin assignment Edge checks passed. The production check verified the deployed assets and rejected anonymous deletion.

## ERP sign-in verification — 2026-12-11

Edge reproduced two visible icons on the previous Pages bundle and verified the new single action at viewport widths of 320, 390 and 1380 px. The synthetic test held authentication configuration, verified keyboard navigation and the issue handoff, then checked existing sessions, successful and expired return codes, and the pilot token form. The Pages build, 27 Node tests and 45 Python passes with one GnuPG-dependent skip completed. Production `cloud/erp-smoke.mjs` verified the single action, desktop click, mobile Tab and Enter, the issue ID in the handoff cookie, and the real ERP login page. It also verified D1/R2/private ERP health and PDF access denials. The three live viewer assets matched their build bytes. No company credentials were used.

## Review notification text verification — 2026-12-11

The previous production bundle in Edge displayed only the sender name as visible notification text. The two-user FastAPI browser smoke verified the temporary loading state, assignment instruction with preserved line breaks, sender, drawing/sheet, navigation to the exact markup, read state, completion note, Mongolian change-request reason, approval, and exclusion of deleted markups. A concurrent run hit a transient Shift+Enter assertion in the existing composer sequence. The final isolated run passed the complete sequence. Cloud fixture tests confirmed existing rows gain details on request, read state is recipient-specific, and project removal hides notifications. The build, 27 Node tests and 45 Python passes with one GnuPG-dependent skip completed. Production Edge verified synthetic multiline Mongolian text at 320, 390 and 1280 px on the deployed assets. The ERP smoke blocked anonymous notification details and passed PDF authorization and ERP login checks.

## Corrections sidebar verification — 2026-12-11

The prior viewer returned focus to an icon without visible text in the bottom viewer bar after closing the sidebar. The two-user Edge smoke confirmed the labeled header control, keyboard focus after close and reopen, selected-correction preservation, and Sheets/Corrections switching at 320 px. The hosted prepared-PDF smoke confirmed the toggle is enabled after the first prepared sheet decodes, plus 92-sheet revisit, preparation retry and admin assignment coverage. All 27 Node tests passed. Live Pages assets matched the build, and Edge closed and reopened the sidebar on a synthetic PDF at 320, 390 and 1440 px. ERP authentication and access checks passed. No private production drawings were opened.

## PDF wheel verification — 2026-12-11

Edge recorded a change from 62% to 48% on a single +100 wheel input over a sheet in the prior production bundle. The new build kept zoom fixed while scrolling from sheet 1 to 2 and back, increased and decreased zoom under Control-wheel without shifting the pointer anchor, and scrolled within a zoomed single sheet. The prepared-PDF smoke also verified 92 loaded sheets, 15 revisits without fit-image fetches, preparation retries, markup, comparison and ERP admin assignment. The Pages build and 27 Node tests passed. The full pilot-only cloud smoke was syntax-checked. Production smoke confirmed ERP and access checks, exact viewer bytes and the new wheel behavior in Edge with a synthetic PDF and no private drawing access.


## PDF catalog and project routes — 2026-12-11

The Pages build, 28 Node tests and 45 Python tests passed. The GnuPG-dependent case was skipped. Loopback Edge verified upload from the catalog, two authorized PDFs and one private PDF, zero drawing and revision requests on home, search, direct open, refresh, Back, notification routing and the existing review workflow. Prepared-PDF Edge checks covered markup, comparison, wheel navigation and automatic recovery. The standalone Python browser runner requires Playwright for Python, which was unavailable. The Node Edge runner exercised the upload flow.

Production Pages `a719f15a` served the expected HTML at both routes. Seven live page and asset checks matched the release bytes. The worker health, anonymous access denial and desktop and mobile ERP sign-in smoke passed. Edge verified catalog, project-name search, PDF rendering and return navigation at 390 and 1440 px on the live host with synthetic API responses. Opening company documents with an authenticated production account remains untested.


## Review folders and multi-PDF upload — 2026-12-11

The Pages build, 29 Node tests and 45 Python tests passed. The GnuPG-dependent case was skipped. Edge and loopback Workerd verified migration 0008, folder creation, a ten-file batch with a 26 MiB multipart PDF, retry after a lost successful response, ten unique documents, folder membership, and a markup assigned from an opened folder PDF. The browser smoke used local D1 and R2 with a synthetic prepared page in place of the native container. Run `cloud/folder-smoke.mjs` with `MGL_FOLDER_SMOKE_URL` set to a loopback Pages pilot initialized with the migrations and pilot accounts.

Production Pages `870469dc` passed the ERP and protected-asset smoke, seven asset and route byte comparisons, and D1 migration verification. Edge verified the live folder interface and multiple-file picker at 390 and 1440 px with synthetic catalog data. No company PDF was uploaded for verification.


## ERP project detail integration — 2026-12-11

The clean ERP commit passed frontend verify. Review passed 31 Node tests including project-scoped bearer use, code replay, revoked project access, framing headers and the project sign-in destination. The existing local Review workflow passed. Edge ran the two published bundles with synthetic API responses and verified the ERP tab, project and folder navigation, PDF inspection and upload in both directions, and 390 px layout. Production smoke verified anonymous protection, ERP login, the iframe response and the same-origin worker policy. Ten production HTML and JavaScript comparisons matched. An authenticated company PDF upload on production was not exercised.

## Continuous PDF batch verification — 2026-12-11

The Pages build and 31 Node tests passed. Edge with loopback Workerd, D1 and R2 confirmed 10 folder PDFs and 10 ungrouped PDFs. The test included a 26 MiB multipart upload, four interrupted attempts on one part, two temporary 503 responses, lost successful responses, and an invalid PDF replaced without restarting the batch. The catalog had ten unique entries in each flow. Folder access and markup passed.

Production Pages `b44774c3` matched six HTML, stylesheet and script responses to the release bytes. The published ERP and Review bundles completed separate 10-file batches in Edge with synthetic API data, including automatic recovery after two 503 responses in ERP and the 390 px ERP layout. Review D1 had no pending migration and the ERP authentication and protected asset smoke passed. No company PDF was uploaded in production. The legacy 229 MiB performance smoke was syntax-checked only.



## Name-only folder creation and automatic sharing verification — 2026-12-11

The Pages build and 32 Node tests passed. The SQLite permission test covered a project with 42 other eligible users, including an administrator, and verified exclusion of an out-of-project account and enforcement of revoked ERP project access. Workerd with local D1 and R2 verified automatic sharing to two active pilot accounts, name-only folder creation, immediate upload, ten PDFs including a multipart recovery, folder markup, and ten ungrouped PDFs with invalid-file replacement and no duplicates.

Production Pages `b4c71560` matched five HTML, stylesheet and script responses to the tested build. The published ERP and Review tabs passed name-only folder creation, immediate PDF selection and separate ten-file batches in Edge with synthetic API data, including automatic retry in ERP. The test activated the tab before interacting with its cross-origin frame. The 390 px layout, ERP sign-in and protected URL checks passed. No company PDFs were uploaded. The older full cloud smoke was syntax-checked.


## Review logo and metadata verification — 2026-12-14

- `npm ci`, `npm test` and `npm run build` on isolated copies passed for the deployment baseline (21 tests) and concurrent source snapshot (24 tests). Seven baseline HTML, CSS and JS responses matched production before staging the branding changes. The source build produced the same five brand assets. `node --test tests/*.test.mjs` passed 11 tests and the workspace module syntax check passed. `python -m unittest discover -s tests -v` ran 48 tests, with 47 passing and the GnuPG test skipped because GnuPG was unavailable. FastAPI TestClient verified both pages, all five assets and rejection of an unknown SVG. All three ICO sizes decoded.
- Pages `8fafb30d` matched 12 live responses byte for byte. Edge verified the rendered mark, canonical and share URLs and viewport fit at 1440, 390 and 320 px. `node cloud/erp-smoke.mjs` with native, prepared and preparation gate flags passed including desktop and mobile ERP handoff, protected routes, embedding, keyboard controls and brand assets. No authenticated employee session, physical iOS device or external social crawler was tested.

## Loading, sheet navigation and markup verification — 2026-12-14

- `python -m unittest discover -s tests -v` ran 48 tests with 47 passing and one skipped. `node --test tests/*.test.mjs` passed 11 tests. The isolated Pages build passed `npm run build`, 21 tests with `npm test` and the viewer module syntax check.
- `node cloud/prepared-pdf-smoke.mjs BASELINE_DIST CANDIDATE_DIST` with MGL_PREPARED_REVISIT, MGL_PREPARATION_GATE and MGL_ADMIN_ASSIGNMENT set to 1 passed in Edge. A held adjacent fit image used one request across prefetch, Page Down, reduced-motion Page Up and return. The 92-sheet fixture used 93 fit requests including an injected failure, then zero new requests on 15 returns. The test also covered revision cleanup, automatic retry, wheel navigation, Control-wheel zoom, markup and comparison.
- `node cloud/work-conversation-smoke.mjs` passed on the local FastAPI pilot using synthetic users. It covered a held bootstrap, 320 px markup list, 390 px completion flow, note validation, submission, return, approval, progress and Next task. Run this test with the local HTML renderer, as the hosted HTML opens a different upload dialog.
- Pages `14d268f1-57db-49c5-9237-d0d33a689751` matched the staged HTML, viewer script, CSS and browser renderer byte for byte. Only three of 842 files changed. `node cloud/erp-smoke.mjs` passed with native, prepared and preparation gate release flags. No signed-in company data, real Revit fidelity, memory or frame rate measurements were used.

## PDF layers — 2026-12-14

The `2c84adbb` release on `14d268f1` passed 24 cloud Node cases, 11 geometry/live cases, module syntax and the Pages build. The concurrent local Python run had 47 passes and one GnuPG skip (48 cases). Local and remote D1 applied migration 0010. The initial build passed the 92-sheet prepared navigation smoke with 15 revisits and zero new fit requests, preparation recovery and the assignment check. The final build retained the newer navigation release and passed the layer smoke again.

`node layer-smoke.mjs` and `node layer-smoke.mjs --live` used a synthetic pre-migration issue on a one-sheet cropped PDF rotated 90° with UserUnit 2, one initially hidden OCG and one visible OCG. Fit opened with zero original requests. Import, hide, isolate, vector color and opacity, and reset used one original range and no extra fit fetch. The synthetic file fits in one range. Full original downloads occurred on explicit layered export. Edge checked drag ordering, new drafts, group locks, a move, rename, saved views, a 390px employee session, reload, print pixels via an intercepted print call, export exclusion, and toggling a layer after reopening the output PDF. The issue returned to the default layer on layer deletion. Neither a physical printer nor large Revit files were tested.

The production ERP smoke passed with native, preparation and gate flags, login branding and project and folder deep links. Anonymous layer GET and PUT returned 401. Twenty public assets matched the isolated release bytes over IPv4 after initial Node fetch timeouts. The live layer smoke exercised the published client with synthetic local API data. No private documents or authenticated production writes were used.

The subsequent concurrent production release `2fbfd99a` changed the three workspace assets. The published UI passed the full synthetic layer smoke again. All other 17 checked files still matched the layer release, the two anonymous layer requests returned 401 and the health check was OK. The shared checkout separately passed 19 root and 26 cloud Node tests.

## Markup tools — 2026-12-14

- The scoped build passed `npm.cmd run build`, `npm.cmd test` (26 cloud tests), `node --test tests/*.test.mjs` (19 tests) and module syntax checking for workspace.js. `python -m unittest discover -s tests -v` ran 50 tests, with 49 passes and one GnuPG skip. The new FastAPI test created and edited each tool type, checked recipient reads, rejected stale writes and out-of-scope images, verified PDF links, outline and original vector text, and compared the original bytes. Node tests cover compound polygon holes, disconnected results, path edits, pressure interpolation, transforms on a non-square page and invalid data. The Pages D1 fixture exercised a pressure stroke, a region edit, stale version and actor checks.
- `node cloud/markup-smoke.mjs DIST` and `node cloud/markup-smoke.mjs --live` passed in Edge with synthetic API responses. All 35 tools produced drafts with accepted geometry. The run checked Shift and window selection, trim, offset, repeat, similar selection, groups, Alt-drag, undo and redo, union, vertex drag and insertion/removal, lock/unlock, reload, assignment and the tool picker at 320 and 390 pixels. The local two-user work conversation smoke passed. Windows logged a connection reset during shutdown. A prepared PDF regression also passed assignment and the 92-sheet revisit case on the initial isolated candidate.
- Production `1ef2ea37` passed ERP authentication, protected URLs and PDF smoke with native, prepared and preparation gate flags. All 14 compared public assets matched the release. An initial layer smoke using the shared cloud/dist worker encountered a 409 on unlock. The isolated layer smoke with the exact released Worker hash and live assets passed group locks, views, layer moves, mobile, print pixels, export exclusion, reopening and deletion. No authenticated production document writes, real client sheets, physical pen or physical printer were used. These are functional tests, with no latency or throughput claims.

## Catalog withdrawal and Revit bridge checks — 2026-12-14

- The isolated release on the PDF layers baseline passed 25 Node tests. On the shared checkout, `npm.cmd run build` and `npm.cmd test` in cloud passed (28 tests), as did `node --test tests/*.test.mjs` (19 tests) and the module syntax check. The last `.venv\Scripts\python.exe -m unittest discover -s tests -v` ran 51 tests with 50 passes and one GnuPG skip. Shared counts include parallel changes.
- Edge on local Pages with D1 and R2 confirmed owner-only buttons, cancellation, 390 px layout, removal of a nonempty folder without losing its PDF, and denial of the withdrawn original, issue and workspace to both accounts. A stale update fails. The first browser run exposed a false conflict from counting D1 trigger writes. Accepting the specific RETURNING row fixed this. Retries deduplicate, and intentionally re-uploading a deleted file returns a new document ID. `node folder-smoke.mjs` also passed 10 folder and 10 standalone uploads with multipart interruption, retry, markup and file replacement.
- `dotnet build revit/MglReview.csproj -c Release -p:RevitYear=YEAR` succeeded against the installed APIs for 2021, 2024 and 2027. The 2027 build reports two MSB3277 reference warnings for System.Drawing and Microsoft.VisualBasic. The package contains no Autodesk DLLs. Installed per-user manifests and DLL hashes were checked. EndpointSmoke verified allowed preflight, invalid origins, missing header, bad payload, oversize denial and exact target forwarding on .NET Framework 4.8 and .NET 10. `node bridge-smoke.mjs` connected two test accounts through the browser to the real HTTP boundary with simulated Revit selection and opening.
- Production `2fbfd99a` matched 10 viewer responses and had zero pending scoped migrations. The production ERP smoke passed including protected delete, link, add-in, raster and prepared PDF routes. Live HTTPS Edge with local network permission and synthetic API responses reached the real .NET endpoint from My work. These checks also passed on `1ef2ea37`. A layer smoke with an outdated local Worker failed when unlocking a group. Rebuilding from current source and rerunning `node layer-smoke.mjs --live` passed. No private drawing or production account was used. In-process Revit UI interaction, actual model matching, zoom and the Autodesk trust prompt remain unverified.


## Visible sheet progress — 2026-12-14

- Edge with `MGL_OVERVIEW=measure node cloud/prepared-pdf-smoke.mjs BASELINE_DIST CANDIDATE_DIST`, 1440 × 900, 5% zoom on a 92-sheet synthetic manifest. After 12 visible sheets were ready and 500 ms of settling time, prepared image response bodies totaled 154,326 bytes (12 fit, 7 thumb) on `1ef2ea37` and 21,440 bytes (1 fit, 12 thumb) on `0d1a69a8`. The 86.1% reduction measures prepared image bytes only. No elapsed-time improvement or real Revit result inferred.
- The same runner with MGL_OVERVIEW, MGL_PREPARED_REVISIT and MGL_PREPARATION_GATE set to 1 passed the two delayed thumbnails (83%, 91%, completion), shared decode, zoom upgrade, retries, 92-sheet revisit, wheel, markup and comparison scenarios. `node cloud/markup-smoke.mjs DIST` passed all 35 drawing tools and mobile layouts. The shared checkout passed 19 root and 28 cloud Node tests and 50 Python tests with one skip.
- Pages `0d1a69a8-1a88-4345-822a-a4a439307a2e` matched the staged HTML, CSS, JS and renderer bytes. Edge with live public assets and synthetic API data showed one 4 px bar at 90% during the held request, no generated sheet text and no bar after completion. The production ERP smoke passed with native, prepared and preparation gate flags. No private documents or authenticated production writes were used.

## ChatGPT drawing handoff — 2026-12-14

- `node --test tests/*.test.mjs` passed 25 tests including six new packet, parser and bounds cases. The viewer module syntax check passed. `.venv/Scripts/python.exe -m unittest discover -s tests -v` ran 51 tests with 50 passes and one GnuPG skip. FastAPI TestClient served the new module byte for byte and rejected an unknown module. The isolated cloud snapshot passed 28 tests and `npm.cmd run build`. A subsequent shared-tree run hit a missing shared_markups table during concurrent migration work. The shared suite passed 28/28 when rerun after the fixture update.
- `node cloud/chatgpt-smoke.mjs .wrangler/chatgpt-1214/release1/cloud/dist` and `node cloud/chatgpt-smoke.mjs --live` passed in Edge. Synthetic responses verified selection, a second PDF, recipient URL and empty referrer, packet code and grid checks, reload, untrusted text, draft coordinates, no issue writes, employee controls, read denial, cancellation and widths from 320 to 1440 px. The live UI run saved a three-page 115372-byte PDF and a 130877-byte high-detail single sheet. Bytes vary with the random packet code. PDFium reopened all six pages of the three local sample packets. Clipboard writes and the external chat destination were intercepted. No company PDF, real model response, OCR accuracy, 200-sheet throughput or physical device was tested.
- Scoped Pages `cab7e4b5` changed four assets against `0d1a69a8`. All eight compared production responses matched. `node cloud/erp-smoke.mjs` passed with native, prepared and preparation gate flags enabled.

## Reaction and drawing presence verification — 2026-12-14

- Release candidate from cab7e4b5 passed npm.cmd run build, npm.cmd test (28), node --check ../web/workspace.js and node markup-smoke.mjs release-images (35 tools and 320/390 px). With MINIFLARE_PATH set to Wrangler's Miniflare, node reaction-smoke.mjs release-images used a local HTTPS Workers runtime with synthetic accounts and two Edge contexts. The peer saw a draft arrow during drag after 109 ms from pointer movement. From opening the picker to seeing the peer heart took 312 ms including UI interactions. Cancellation, assignment, change, removal, independent markup reaction, reload, mobile flag search and unsent draft isolation passed. The local runtime supports compatibility date 2026-08-06. These samples are not WAN measurements or percentiles.
- Generated 3,972 nonempty emoji tiles in 16 WebP files totaling 3,576,910 bytes, requested by visible glyphs. The 320 px screenshot showed missing system characters and a separate blank-font failure in two earlier approaches. The final rendered picker showed color icons including the cracking face. No individual visual audit of every tile.
- Pages 6921a5e4 matched 24 public viewer, emoji and license files byte for byte. Anonymous GET and PUT reactions returned 401. Production node erp-smoke.mjs passed with MGL_NATIVE_RELEASE, MGL_PREPARED_RELEASE and MGL_PREPARATION_GATE_RELEASE enabled. No production employee session was used.
- In the concurrent standalone-markup integration tree, python -m unittest discover -s tests -v passed 51 of 52 with GnuPG unavailable. node --test tests/*.test.mjs passed 25 and npm.cmd test passed 30. The two-context local smoke also passed employee drawing and author reaction for an unassigned markup. That test does not certify a standalone-markup production release.

## Drawing-member markup access — 2026-12-14

- Local .venv Python unittest discovery ran 53 tests in 29.174 s. 52 passed and the encrypted-backup test skipped because GnuPG was unavailable. node --test tests/*.test.mjs passed 25/25. npm.cmd --prefix cloud test passed 32/32 in the shared checkout, including concurrent sheet review work. The isolated deployment source passed 31/31 and npm.cmd run build. Checked workspace.js as an ES module and ran git diff --check on changed tracked code.
- work-conversation-smoke.mjs used two Edge sessions and loopback FastAPI. A 390 px employee session opened 35 tools, saved a pin with empty instruction and no assignment, reloaded, edited and removed it. The owner received changes live and had no edit/delete controls on the employee's markup. Correction assignment, replies, completion, approval and deletion also passed. Windows logged a connection reset on navigation during the run. No assertion or browser error resulted.
- The final synthetic layer and markup Edge runs used the staged Pages bundle. Verified member save/reload/edit/delete and live owner display, layer behavior, print/export, 35 drawing tools, object edits, assignment, 320 and 390 px palette. Unit coverage includes mixed layer movement and locks, author and revision checks, stale versions, image protection, revoked ERP project access, notification isolation, replay and local export.
- The first Miniflare reaction-smoke.mjs run exposed the old owner-only preview gate. With the updated Team Worker, the two Edge sessions passed employee live drawing, standalone reaction, correction assignment, cancellation and reload against local D1, R2 and a Durable Object. All drawings and accounts in these tests were synthetic.

Production verification for Pages 69e8778a and Team 4d4368eb passed. The scoped D1 migration directory through 0014 had no pending migrations. The ERP smoke passed with MGL_NATIVE_RELEASE, MGL_PREPARED_RELEASE and MGL_PREPARATION_GATE_RELEASE enabled. Fourteen served viewer files matched the staged bytes. Anonymous markup list/create/change/delete and image reads returned 401. Both markup-smoke.mjs --live and layer-smoke.mjs --live passed using the published viewer and synthetic API data, including the member test with the matching bundled Worker. No write was made to a real customer's drawing or tested with a real employee account.

## Sheet review verification — 2026-12-14

- On the shared checkout, `node --test tests/*.test.mjs` passed 25 tests and `node --test cloud/*.test.mjs` passed 33. The Python virtual environment ran `python -m unittest discover -s tests -v` with 52 passes and one GnuPG skip in 27.601 s. Module syntax checks passed. The isolated Pages copy passed npm ci, npm test and npm run build. Local D1 applied migrations through 0015. Tests cover employee access, stale writes, takeover, audit, project revocation, withdrawn documents, unchanged correction status, revision separation, distinct reviewer totals and legacy journal filtering.
- `node sheet-review-smoke.mjs` and `node layer-smoke.mjs` in the staged Pages distribution passed in Edge. The two-sheet review test exercised a draft guard, saved markup, note, peer updates, next unreviewed sheet, mixed and all-clear catalog states, re-review, reload, history and both ranking scopes with synthetic users. Layout checks covered widths of 320, 390, 768, 1024, 1280 and 1440 pixels. With MGL_SHEET_REVIEWS_RELEASE=1, `node reaction-smoke.mjs DIST` using local Miniflare D1, R2 and Durable Objects passed two live sessions, four review events, reviewer totals and reopening the latest verdict.
- Review D1 applied only 0015 on production with no pending scoped migrations. Pages `e559becf-cf35-4758-ad57-e8c87cc65255` matched nine public responses byte for byte. `node erp-smoke.mjs` passed with MGL_SHEET_REVIEWS_RELEASE, MGL_NATIVE_RELEASE, MGL_PREPARED_RELEASE and MGL_PREPARATION_GATE_RELEASE enabled. Anonymous review reads, updates and reviewer totals returned 401. `node sheet-review-smoke.mjs --live` passed against the published viewer using synthetic data and the locally packaged Worker. No real employee sessions, private PDFs, authenticated production review writes or high volume performance tests were used.

## Background preparation for ChatGPT — 2026-12-14

- The isolated Pages build passed `npm.cmd run build` and 33 cloud tests. The shared checkout later passed 34 cloud tests, 29 tests via `node --test tests/*.test.mjs` and viewer module syntax. The local Python run initially returned 507 on eight synthetic uploads during low disk space. An unchanged retry of `.venv/Scripts/python.exe -m unittest discover -s tests -v` passed 53 of 54 with the GnuPG skip. FastAPI TestClient served both new module versions and denied an unknown path.
- Edge ran `node cloud/chatgpt-smoke.mjs .wrangler/chatgpt-background-1214/release1/cloud/dist` and `node cloud/chatgpt-smoke.mjs --live`. Before confirmation there were zero manifest requests. With the second sheet held the header showed 1/3 and navigation to sheet 2, dialog close and reopen, and the findings tab worked. One encoder handled all three sheets. Reopening the ready packet held the same code and two total manifest calls. The synthetic brief, high detail, cancellation, retry, denied access, clipboard fallback, mobile layouts, code validation and two selected draft pins across two sheets passed with zero API writes. `node cloud/markup-smoke.mjs .wrangler/chatgpt-background-1214/release1/cloud/dist` passed 35 tools, editing, undo, redo, reload and mobile checks.
- Pages `524ade52` changed six assets on `e559becf`. All ten live asset comparisons and the production ERP smoke with native, prepared and preparation gate flags passed. Clipboard and the external ChatGPT destination were intercepted. Synthetic evidence covers behavior, not model accuracy, frame times or private customer drawings.

## PDF selection and Revit launch — 2026-12-14

- Ran .venv/Scripts/python.exe -m unittest discover -s tests -v. 53 passed, one skipped because GnuPG was unavailable. The initial suite hit the existing disk admission guard. Compressing isolated build copies freed enough space for the rerun. No quotas changed. Node --test tests/*.test.mjs passed 29/29. Node module syntax checks passed for both viewer copies, browser-pdf and the two picker modules. The isolated cloud build and npm.cmd test passed 33/33.
- Package.ps1 built against installed Revit 2021, 2024 and 2027. Two existing MSB3277 references on 2027 remain. EndpointSmoke passed on net48 and net10.0, including origin, request grammar, coordinate bounds and sheet aspect rejection. Install.ps1 -Update verified per-user manifests, DLLs, launcher and fixed commands for all three years. The archive SHA-256 is 9199DBD84D7256F6CBCCD3BB658F8101C1C8B92C835A81933F41B7BAFBE1749F.
- Edge markup-smoke passed 35 drawing tools and narrow layouts. The concurrent ChatGPT updates initially produced version mismatches in the smoke runner. The matching chatgpt-smoke passed after merging the final 524ade52 distribution. Ran cloud/revit-pick-smoke.mjs with the .NET listener on staged files and with --live. Synthetic rotated, cropped UserUnit sheet needed one original range at pick, one fit image and zero full downloads. Verified a line, curve, text, image, blank area, hidden vector layer, drag, zoom-independent paper point coordinates, viewer rotation, sheet selection, stored mapping, open and offline links. No network request to Revit before an explicit action.
- Production Pages 83602945 passed all ten ERP smoke checks with all renderer flags and nine public asset byte comparisons. Earlier synthetic owner-delete and issue-link browser checks passed against the published client with a real loopback HTTP listener. Revit replies used a test model stub. No actual Revit process, Windows protocol activation, private drawings, native view navigation or BIM selection accuracy was tested.

## Sheet emoji markups — 2026-12-14

- `.venv/Scripts/python.exe -m unittest discover -s tests -v` ran 55 tests, 54 passed and one skipped for unavailable GnuPG. `node --test tests/*.test.mjs` passed 29/29, `node --check web/workspace.js` passed and the isolated cloud `npm.cmd test` passed 34/34. The isolated `npm.cmd run build` Worker matched the scoped Worker byte for byte. The test build omitted the optional Revit ZIP and the published package preserved the one from 83602945.
- Ran `node reaction-smoke.mjs release` with the packaged Pages Worker, local D1, R2 and room, and two isolated Edge sessions. Verified 3,972 glyphs via the library test, click placement and a second run using Markup search and drag, live emoji geometry, private text before save, exact pin location, printed heart pixel, message and icon replacement, reload, withdrawal, existing reactions, mobile flag search and sheet reviews. The final local run observed the arrow draft at 42 ms in one sample. This is not a production latency measurement. Fixed a false stale edit response from D1 trigger counts and a detached SVG image policy warning. `node work-conversation-smoke.mjs` initially encountered the local low disk guard. NTFS compression of the isolated test build allowed an unchanged retry to pass.
- Production Pages `408f3c2f-8174-4092-93b1-4a4860a1622a` and Team Worker `98d616d3-9076-4e4d-aba1-d565f4286ca1`. The ERP smoke with all renderer and sheet review flags passed. Ten public assets matched byte for byte, anonymous markup and image requests returned 401 and no migrations were pending. Staged and --live markup and layer smoke tests passed with synthetic APIs, including all prior 35 drawing tools, emoji availability, member edits, layer controls and print/export. No authenticated employee production write or private PDF was used.

## Optional sheet review mode — 2026-12-14

- The new Edge assertion reproduced a visible outline after the second Review click on 408f3c2f. The first change hid the outline but opening the controls could still submit a conflicting review start. The final viewer requires Start review and keeps the toggle local. Only static/sheet-reviews.mjs and static/workspace.js differed among 1,085 staged files.
- The shared checkout passed 29 root and 34 cloud Node tests. Python unittest discovery passed 54 tests with one GnuPG skip. Module syntax checks passed. The staged and published viewer ran the sheet-review-smoke.mjs assertions with synthetic users at 320 to 1440 px. Verified no initial write, both exit buttons, Pan, no frames on either page, retained note, navigation, re-entry, history and reload. The local reaction-smoke.mjs run with Miniflare verified a peer's update stayed hidden until re-entry.
- Pages `e707019f-1fe6-4da8-a821-1719f675e092` matched nine live asset responses. All production erp-smoke.mjs assertions with renderer and sheet-review gates passed. The four Edge runners printed their final PASS messages but hung during teardown. After verifying browser exit, stopped only the four scoped test runners, which returned exit code 1. No authenticated production drawing or real employee write was used.

## PDF drag and drop — 2026-12-14

- At local HEAD 79f70c4 with the working overlay, .venv/Scripts/python.exe -m unittest discover -s tests -v ran 55 tests with 54 passing and one GnuPG skip. node --test tests/*.test.mjs passed 29/29. The workspace module syntax check passed. The shared cloud npm.cmd test initially failed in the concurrent prepared-sheet naming work. A fresh run passed 35/35. Isolated npm.cmd test passed 34/34 and npm.cmd run build reproduced the deployed Worker. The release retained the previous private Revit ZIP and all renderer versions.
- Playwright Edge assertions passed with node cloud/pdf-drop-smoke.mjs .wrangler/drop-pdf-1214/dist and --live. Covered drag cancellation, rejected mixed files, extra drops, manual picker, folder and project selection, two PDF.js validations and exact request bytes, disabled queue, restricted catalogs and employee revision mode. These use synthetic API responses. No employee production upload or manual Explorer drag was tested.
- Pages 7f6b9248 changed three files over e707019f. Four live assets matched staged bytes. All production ERP smoke assertions passed with the native, prepared, preparation gate and sheet review flags. Edge teardown stalled after the assertions and required scoped process cleanup.


## Split View — 2026-12-14

- The final shared checkout run of .venv/Scripts/python.exe -m unittest discover -s tests -v ran 62 tests in 38.838 s, 61 passed and one GnuPG test skipped. The new test verifies authorized and denied access to both PDFs' manifests and local previews, the revision list and serving the module. node --test tests/*.test.mjs passed 34/34. Module syntax checks passed. Isolated npm.cmd ci --offline, npm.cmd test (34/34) and npm.cmd run build passed. The release used the existing renderer and Revit package.
- Compared the scoped release to 7f6b9248. Four files changed. Edge markup-smoke.mjs passed the 35-tool regression on the first candidate. Ran node cloud/split-view-smoke.mjs .wrangler/split-view-1214/cloud/r4 and --live. Both passed assertions for independent pages, two PDFs, older revision, keyboard, zoom to 2560-pixel detail using a range, pan, fit, denied selection and retry, delayed manifest cancellation, close and 320, 390, 768, 1024 and 1440 pixel widths. The test used synthetic API responses and observed no API writes or initial source reads. No employee account, private PDF, cross-browser or large drawing load test.
- Pages 6fdb114f matched seven public assets byte for byte. All 11 production ERP smoke assertions passed with native, prepared, preparation gate and sheet reviews enabled. Edge teardown stalled after the final PASS output. Stopped four scoped test runners including the final staged and live checks and ERP smoke, which then exited with code 1.

## Quick Comments — 2026-12-14

- Ran `.venv/Scripts/python.exe -m unittest discover -s tests -v` with 54 passes and one skip, `node --test tests/*.test.mjs` with 29 passes, and module syntax checks. The first isolated build lacked dependency files and paired the wrong Worker with sheet review tests. After restoring the matching source and dependencies, isolated `npm.cmd run build` and `npm.cmd test` passed 34/34. The Worker matched production. The scoped release retained the existing Revit ZIP and all other assets including the later PDF drop and Split View updates.
- `node markup-smoke.mjs release` passed for the final staged bundle, including three Mongolian phrases, focus, replacing a selection, length refusal, personal list editing, draft recovery, explicit assignment, 35 tools and compact layout checks. `node work-conversation-smoke.mjs` reached the final PASS on the earlier isolated version with mobile replies and request changes. Some Edge and headless Chromium processes stalled on close and were stopped after assertions. One concurrent checkout trial encountered a missing approval stylesheet. Used the matching release assets in isolation.
- Pages `1efcbe45` uploaded two changed files over `6fdb114f`. Seven live responses matched byte for byte. All 11 ERP smoke groups passed with sheet reviews and the three renderer gates enabled. `node markup-smoke.mjs --live` reached the final PASS. Both first live runners required stopping after their last assertion during browser shutdown. The live sheet review runner with a local packaged Worker passed note retention, standalone markup, history, and layout checks from 320 to 1440 px. All drawing and conversation writes were synthetic. No signed-in employee or private PDF used.

- Repeating the production ERP smoke and live markup checks sequentially exited 0 with all groups passing. The subsequent Approval queue deployment retained the Quick Comments handlers. The final isolated two-user run hit a pointer timeout on the Sheets button at 320 px with the Corrections panel open. A scratch rerun using Enter for that control and a bounded browser close exited 0 including the reply, rework and deletion assertions. The loopback server logged Windows connection resets on disconnect. The 320 px Sheets pointer timeout remains separate from the passing phrase checks.


## ERP My Tasks — 2026-12-14

Team Worker 2db70faa-ab9f-4479-8e27-fde9d6f176d0 verified at 100%. npm test passed 31/31 in the scoped provider snapshot on 98d616d3. Miniflare using the bundled Worker, a separate service consumer and synthetic D1 rows returned one correction and then zero after revoking membership. The local runtime supported compatibility date 2026-04-22. The shared cloud suite passed 34/34 after the concurrent sheet-name fixture update. The root Node suite passed 29/29, workspace syntax passed, and Python discovery ran 55 tests with one GnuPG skip. Production node erp-smoke.mjs passed with all renderer and sheet review flags. The published ERP client was tested in Edge with synthetic responses including direct issue navigation, 390 px layout, search, overdue, completed and refresh. Employee-authenticated production task reads and real PDFs were not exercised.

## Approval queue — 2026-12-14

- Ran .venv/Scripts/python.exe -m unittest discover -s tests -v (54 passed, GnuPG skipped), node --test tests/*.test.mjs (32 passed), module syntax check on web/workspace.js, and npm.cmd test in cloud (35 passed). Focused tests covered reviewer filtering, latest completion and edge/rotated crops.
- Ran node cloud/approval-queue-smoke.mjs .wrangler/approval-1214/v3/cloud/dist and --live with the packaged Worker and synthetic local data. Edge verified 1360 and 375 px, different drawing images, a failed corrected preview and retry, fit and crop, note-only submission, approval and automatic advance, read-only previous item, required rework reason, completion, resubmission and stale approval. Initial browser shutdown stalled after assertions. The final Edge runs exited successfully. Chromium headless shell repeated the queue check after a subsequent viewer release.
- Pages 52cecdeb changed four files over 1efcbe45. All four public responses matched the release bytes, anonymous My work and issue reads returned 401 and node erp-smoke.mjs passed all 11 groups with sheet, native and prepared gates. No real employee action, private PDF or performance benchmark.
- The separate work-conversation-smoke.mjs timed out clicking Sheets at 320 px under the Corrections panel. Chromium headless shell reproduced this on both 1efcbe45 and 52cecdeb viewer assets with the local API. The test has also gained checks for numbering and mentions from concurrent work.
- A diagnostic copy with the current shared viewer and Enter on Sheets instead of the blocked pointer click passed the remaining two-user conversation, resubmission, approval and deletion checks. The original pointer regression remains open.

## Automatic correction numbers — 2026-12-14

- .venv/Scripts/python.exe -m unittest discover -s tests -v ran 60 tests in 41.514 s with 59 passes and one GnuPG skip. node --test tests/*.test.mjs passed 34/34 on the final shared tree. npm.cmd --prefix cloud test passed 35/35. The isolated build passed npm ci --offline, npm run build and npm test. Module syntax and scoped diff checks passed. New tests cover simultaneous assignment, legacy rows, scope, withdrawal, snapshots, deltas, workflow, work queues, notes and PDF text.
- The scoped Worker was integrated into the d2cd0677 bundle and passed the number test against the bundled code. Local Miniflare D1, R2 and two Edge sessions verified peer assignment, 01 after reload, reactions, independent unassigned markups and review events. Initial Edge processes stalled at shutdown and were stopped by matching test paths and ports. A group bounding box included the stroke. Measuring the inner rect and allowing the browser to finish page reload resolved the layer check. Chromium passed the layer checks including output and live author updates. The 320 px Sheets click initially hit the Corrections panel. With the concurrent narrow layout adjustment in the shared sources the unmodified pointer action in work-conversation-smoke.mjs passed, including 01 and 02 on separate sheets, inbox text, My work and deletion. Windows logged a browser disconnect on navigation.
- Remote D1 applied only 0017 for this release. No missing number joins or pending scoped migrations. Pages ced95f4e-b34e-4a1f-af12-398c78de8b87 passed all 11 ERP smoke groups with native, prepared, preparation gate and sheet review flags. Three changed public assets and index.html matched release6 exactly. Live markup and layer checks passed with synthetic API responses. A further Chromium check with 100 synthetic issues verified 01 through 100 on the sheet and sidebar, zoom and four rotations. No private PDF, actual employee assignment or load benchmark was used.

## Correction chat mentions — 2026-12-14

- .venv/Scripts/python.exe -m unittest discover -s tests -v ran 61 tests, 60 passed and the GnuPG case skipped. node --test tests/*.test.mjs passed 34/34. node --input-type=module --check on web/workspace.js passed. The isolated npm.cmd ci --offline and npm.cmd run build passed. The first isolated Cloudflare suite passed 34/34, integrated cloud npm.cmd test passed 35/35. Tests covered an additional drawing member, revocation, forged names and IDs, unchanged assignment/version, Unicode offsets, duplicate names, edits and one receipt per recipient.
- Edge with local D1, R2 and rooms passed node reaction-smoke.mjs on the final r4 assets with MGL_MENTIONS_RELEASE=1 and MGL_SHEET_REVIEWS_RELEASE=1. Two sessions verified @Бат, highlighting both occurrences, one notice and opening the exact message. The first run on an older bundle hit a sheet review control mismatch. The combined run needed a return to the full sheet after the mention zoom before the unrelated emoji test.
- node cloud/work-conversation-smoke.mjs passed with local FastAPI and two Edge sessions. A 320 px failure measured a 121 px toolbar beneath an 82 px panel allowance. Reordering draft history on narrow screens restored pointer access and the original Sheets click passed. Mobile selection by name and sending the expected ID through My work passed. Windows logged a connection reset on navigation with no failed assertions in the final run. No real employee message or private PDF was used.
- Production Pages 37ff7d4e-aea1-4d85-9144-829fd7b24b43 passed all 12 ERP smoke checks with mention, sheet review and renderer flags. Seven public assets matched r4 byte for byte, all three anonymous mention checks returned 401 and no D1 migrations were pending. A concurrent rollout briefly superseded the initial f1d090e3 release. The combined version was checked again after rollout.

## Automatic sheet naming — 2026-12-14

- .venv/Scripts/python.exe -m unittest discover -s tests -v ran 59 tests, 58 passed and one GnuPG skip. Four new tests used generated PDFs, Mongolian and English title blocks, split runs, a nonzero CropBox with four rotations, duplicate identifiers, ambiguity and numeric fallback. node --test tests/*.test.mjs passed 34/34 on the shared tree. Module syntax, isolated npm.cmd test 34/34, shared npm.cmd test 35/35 and isolated npm.cmd run build passed. Staged releases retained the Revit ZIP and previous PDF assets.
- node cloud/sheet-naming-smoke.mjs PATH_TO_DIST and --live passed against local native PDFium, a synthetic three-sheet PDF, the packaged Pages Worker with SQLite and Edge. Verified both native extraction paths, two captions, an unnamed sheet, A102 and Roof lookups, selection and zero original requests by the viewer. The test inserts the native result in the synthetic database. The ERP fixture separately tests automatic writes, deferred work, no duplicate extraction and revocation.
- The default prepared-pdf-smoke expected a pre-preparation canvas in the baseline and timed out after the gate tests. With MGL_OVERVIEW=measure and MGL_PREPARATION_GATE=1 the previous and candidate viewers both used 21,440 prepared image bytes at 5% on 92 synthetic pages. Adjacent reuse, markup, comparison and retries passed. Earlier Edge sessions lingered at shutdown, later runs completed. The private registry image was built by appending only server.py and engine/sheet_names.py to the verified deployed Linux amd64 digest. No local Docker daemon. Production ERP smoke passed all 11 groups with renderer and review gates on d2cd0677. The first release 1b1f140c briefly overlapped f1d090e3, so d2cd0677 merged both releases and repeated smoke checks.

## ChatGPT review receipt recovery — 2026-12-14

- `node --test tests/*.test.mjs` and `npm.cmd --prefix cloud test` each passed 35 tests. Workspace and module syntax checks passed. The Python suite ran 63 tests in 39.057 s with 61 passes, one GnuPG skip and one failure. `test_edit_is_versioned_and_live` also failed in isolation because the assignee's edit returned 200 where the test expected 403. The release changes the browser module only.
- `node cloud/chatgpt-smoke.mjs .wrangler/chatgpt-receipts-1214/dist` and `node cloud/chatgpt-smoke.mjs --live` passed in Edge. The synthetic fixtures covered a fresh tab after closing the original tab, migration from tab storage, distinct accounts, explicit confirmation, invalid sheets and local draft pins with zero API writes. The exercise intercepted clipboard and ChatGPT traffic and used synthetic drawings and responses.
- Active Pages `d217ecbf-ab9e-44b9-90a6-b49fac5f5875` passed all 12 ERP smoke groups with renderer, sheet review and mention gates. The production index, workspace script and stylesheet, ChatGPT encoder and receipt module matched staged bytes. The scoped bundle comparison found one changed asset.

## Sheet naming rollout follow-up — 2026-12-14

- On 37ff7d4e the six public asset byte comparisons passed against .wrangler/mentions-1214/cloud/r4. The previous comparison against ced95f4e differed on CSS due to the intervening narrow layout release. All 12 ERP smoke groups with mentions, sheet reviews and renderer gates passed. The --live sheet naming test passed with the matching local Worker. Worker retry coverage passed including the simulated 503, 34 isolated and 35 shared tests.
- Local PDFium text extraction only, single run on a generated 92-sheet 1600 by 1050 pt ReportLab PDF. Each page contained 75 central Detail / S-403 strings at 12 pt and the lower-right First Floor Plan plus A-101 through A-192 at 18 pt. All 92 code/title pairs matched. Median 1.99 ms per page, p95 2.26 ms, summed 187.1 ms measured with perf_counter around sheet_name(page). Excludes file opening, rasterization, transport and database. No OCR, real drawing accuracy or end-to-end latency claim.

- Final shared-tree Python rerun after explicit-field and false-reference coverage ran 64 tests, 63 passed and one GnuPG skip. All five sheet-name tests passed. Matching Worker, workspace JS and CSS retained on subsequent Pages d217ecbf. Initial 425 and intermittent 503 responses slowed backfill. At 09:26 local time 16 of 620 existing pages across two revisions had completed the check, with zero code or title matches and ten deferred attempts. This is an early aggregate sample. No employee PDFs or names were inspected manually. The unattended schedule continues and actual title-block coverage remains unverified.

## Assigned markup editing verification — 2026-12-14

- The shared-tree API runs passed 35 Cloudflare tests and 62 Python tests, with one Python test skipped because GnuPG was unavailable. The final JavaScript suite passed 35 tests. API assertions cover the authorized assignee, an unrelated project member, version conflicts, unchanged deadline and priority, and submission and approval guards.
- `reaction-smoke.mjs` passed in two Edge contexts with the staged Pages Worker, Miniflare D1 and room signals. The assignee edited the markup comment and the reviewer's list updated live. The first D1 run exposed a false conflict after the update because the change count included trigger activity. The final Worker uses `UPDATE … RETURNING id` to detect the actual versioned update.
- Pages `a98d5b09-df10-4b20-8cae-336053e88812` passed all 12 ERP smoke checks and `markup-smoke.mjs --live`, including Add people and the revision-cloud explanation. All four changed public files and the previously deployed ChatGPT receipt module matched the staged bytes. The anonymous correction markup PATCH returned 401. The editing tests used synthetic accounts and drawings.

## Drawing member assignment verification — 2026-12-14

- The Cloudflare suite passed 36 tests, the viewer suite passed 35, and the local Python suite passed 64 with one GnuPG skip. The member assignment tests cover drawing membership, ERP project eligibility, reviewer separation, notices and editing by the assignee.
- `reaction-smoke.mjs` used the staged Worker with Miniflare D1, R2 and three Edge sessions. A member who did not own the drawing selected Add people on a revision cloud. The assignee edited the comment from the correction link, and the author saw it live in My markups. The local static fixture maps the correction link at the root to index.html, matching production Pages.
- Active Pages `d8d47a51-aee4-4e2d-8fe7-f417f456fea9` passed all 12 ERP smoke groups. `MGL_MARKUP_AS_MEMBER=1` with `markup-smoke.mjs --live` confirmed the published non-owner picker and assignment request with synthetic data. The workspace script matched the staged bytes. Anonymous assignment returned 401. Testing used synthetic identities for all assignment writes.

## PDF catalog moves — 2026-12-14

- npm.cmd test in cloud passed 37 tests. node --test tests/*.test.mjs passed 35. The workspace module syntax check passed. python -m unittest discover -s tests -v ran 65 tests with 64 passing and one GnuPG skip.
- The API regression covered a non-creator reviewer, mixed authorization, stale versions, project revocation, folder visibility, preserved receipts and creator-only deletion. An early test tried to change an already moved PDF by altering its initial receipt. The corrected fixture uses a later move to test a source owned by another reviewer.
- node catalog-move-smoke.mjs PATH_TO_DIST passed with the staged and published UI using local Miniflare D1 and three synthetic Edge identities. A single drag and a second 16-PDF drag persisted after navigation. The 390 px controls moved a PDF out and back. Creator cancellation and withdrawal preserved all 17 revision records. The observer retained read access until withdrawal. Both runs of pdf-drop-smoke.mjs passed for external file uploads.
- Pages 1bad0292-0029-4b7f-8bfc-8b2de3fdf554 passed all 12 groups of node erp-smoke.mjs, including anonymous move denial. The three public files matched the staged bytes. Production verification used read-only aggregate checks and synthetic writes locally. No authenticated production move or deletion was performed.

## PDF line and object selection — 2026-12-14

- On the previous viewer a synthetic click selected a later parallel stroke over the closer one. Four empty probes selected white rectangles. The new Edge test checks individual segments, crossing candidates, transformed curves, clipping, hidden layers, white fills, a placed image, a mosaic, a stroke across two canvases, zoom, rotation and a hard worker limit followed by a second click and an adjacent page. The synthetic Revit listener confirmed that switching segments changed the point sent to Locate. No real Revit process was used.
- Ran `.venv/Scripts/python.exe -m unittest discover -s tests -v` with 64 passes and one GnuPG skip, `node --test tests/*.test.mjs` with 38 passes and the workspace module syntax check. The isolated cloud build used `npm.cmd ci --offline --no-audit --no-fund`, `npm.cmd run build` and `npm.cmd test` with 37 passes. The staged bundle retains the deployed PDF.js and PDFium versions.
- An authorized in-memory PDF sample used nine sheets and a fixed 3 by 3 grid per sheet at 55 percent zoom. Six sheets used 150 image placements each. The prior picker returned 33 image rectangles in a Node PDF.js probe. Edge with the staged modules, locally served ranges and PDFium previews returned 30 vector lines, two text selections, 24 estimated image lines and 25 points, with zero image rectangles. These counts measure behavior, not target accuracy. No PDF, page image, labels or identifiers were saved as test data.
- On the sheet exceeding the worker limit the fifth fastest of eight subsequent picks went from 562 ms to 2 ms when reusing the raster fallback. The two full Edge grid runs made 85 and 29 local range requests respectively. First picks in the final run took 82–498 ms after geometry and preview loading. Times exclude production transfer, sign-in and preview preparation.
- Pages `dd24905b-e58b-4810-87fa-aa9fc3fcafda` passed all 12 production ERP smoke groups and seven public asset byte comparisons. Ran `node cloud/revit-pick-smoke.mjs PATH_TO_DIST --listener` before publication and again with `--live`. Both passed. `MGL_MARKUP_AS_MEMBER=1` with `cloud/markup-smoke.mjs` also passed on staged and live assets for 35 tools, window selection and 320 and 390 px layouts. Browser smoke used synthetic identities and intercepted application data. No signed-in production drawing edits or native model selection were performed.

## Revit Smart Sync — 2026-12-14

- Ran .venv/Scripts/python.exe -m unittest discover -s tests -v with 64 passes and one GnuPG skip. node --test tests/*.test.mjs passed 41/41. Node module syntax checks passed on the source and staged workspace. The isolated cloud build used npm.cmd ci --offline --no-audit --no-fund, npm.cmd run build and npm.cmd test (37/37). Tests cover project revocation, membership, link removal, unlinked assignments, cursor handling, unique reordered codes and ambiguous or missing matches.
- Package.ps1 built 2021, 2024 and 2027. The 2027 build retained the two existing MSB3277 warnings for Microsoft.VisualBasic and System.Drawing. ZIP SHA-256 f63bd7a4b329baaeff6d81185b3038d329e60ed9b03e152e059871454df3130f contains three bridge DLLs, the launcher and installer. Confirmed previous installations against the preceding live package, ran Install.ps1 -Update with Revit closed and checked all three installed manifest targets and DLL hashes. EndpointSmoke passed on net48 and net10.0, including origin checks, pairing, data validation, cross-view identity, selection scope, stale requests and expiry.
- Ran cloud/smart-sync-smoke.mjs DIST on staged and published assets with a real .NET loopback server, synthetic model responses and PNG, local in-memory accounts, SQL and a simulated file store. Checked no implicit connection, automatic open after pairing, broken element warning, preview before upload, required note, attachment ownership, pending approval, revision upload handoff, sheet A102 moving from 1 to 2, visible change and unchanged crop, manual sheet choice and 375 px layout. The synthetic PDF publication response and rendered sheets were supplied by the fixture. No authenticated production write was attempted.
- Staged and live revit-pick-smoke.mjs --listener passed, including one range, one fit and no full PDF read in the selection probe. Approval queue, PDF drop, 35 drawing tools and member layer checks passed on staged and published viewer assets. The layer runner initially referenced an older cloud/dist and an obsolete member picker expectation. The revised test targets the staged files, verifies the empty disabled Add people picker and checks the edit button by accessible name. A later concurrent dark-mode test required its own release. Reran the matching layer suite in the isolated Smart Sync build.
- Pages b70a4606-6b28-4dfa-8b4f-5943b83e9a77 passed all 13 ERP smoke groups. Five public responses matched staged bytes. Anonymous requests for the desktop feed and ZIP returned 401. In-process Autodesk UI, real selections and model edits, PNG framing, actual moved-sheet accuracy and large-drawing latency remain unverified.
- After the next release 58adf2b4, repeated smart-sync-smoke.mjs --live and layer-smoke.mjs --live with the dark drawing check. Both passed with synthetic data. The subsequent release bundle retained the matching Smart Sync Worker, ZIP and three new static modules and styles.

## Dark Drawing Mode — 2026-12-14

- Ran `.venv/Scripts/python.exe -m unittest discover -s tests -v` with 64 passes and one GnuPG skip, `node --test tests/*.test.mjs` with 41 passes and `node --input-type=module --check < web/workspace.js`. An isolated Node 24 cloud copy passed `npm.cmd ci --offline --no-audit --no-fund`, `npm.cmd run build` and `npm.cmd test` with 37 passes.
- Edge on the staged and published viewer passed `cloud/split-view-smoke.mjs`. Screenshot samples on white and black changed to RGB (28, 33, 38) and (227, 232, 237). A red markup stayed (220, 38, 38). The test also checked unchanged sheet bounds, colored ink, keyboard toggle, thumbnail, comparison, two panes, 175% PDF detail, white underlying canvas, print styles, reload, restored colors and five widths from 320 to 1440 px. A separate loopback FastAPI check used a two-page synthetic PDF. Image tiles, rotation, sheet change, account isolation, disabled storage and a byte comparison of the downloaded original passed.
- The production baseline advanced during testing. Repeated the viewer checks on the bundle based on `b70a4606`. Pages `58adf2b4-a3b1-4f78-910f-99607424c079` passed all 13 groups of `cloud/erp-smoke.mjs` and eight public response byte comparisons. Staged and live `cloud/layer-smoke.mjs` verified print image pixels and a reopened exported PDF with dark drawing enabled. `cloud/markup-smoke.mjs` with MGL_MARKUP_AS_MEMBER=1 and `cloud/revit-pick-smoke.mjs` without a desktop listener passed on both. Browser drawing tests intercepted API calls with synthetic fixtures. No signed-in production drawing edits, physical printer, real Revit model or large-set performance measurements were involved.

## Reply with Screenshot — 2026-12-14

- Ran `.venv/Scripts/python.exe -m unittest discover -s tests -v` with 65 passes and one GnuPG skip, `node --test tests/*.test.mjs` with 43 passes and the workspace module syntax check. An isolated Node 24 build passed `npm.cmd ci --offline --no-audit --no-fund`, `npm.cmd run build` and `npm.cmd test` with 38 passes. Checked membership revocation, invalid mentions and images, attachment rollback, message replay, normal downloads, crop bounds and incomplete tile coverage.
- With MGL_SCREENSHOT_RELEASE=1, Edge passed `node cloud/work-conversation-smoke.mjs` on loopback FastAPI and `node reaction-smoke.mjs PATH_TO_DIST` in cloud with staged Worker, Miniflare D1, R2 and rooms. A 128 by 84 CSS pixel reverse drag produced a 256 by 168 image. Samples verified the background orientation after rotation and the published mark. Covered preview, cancellation, removal, retry after 503, image-only and mentioned replies, live receipt, enlargement and reload. Early runs exposed the missing local static route, a hidden rotate menu in the test and focus blocking the next live reply after closing the image. Fixed these and increased chat height around the thumbnail at 390 px. Windows logged connection resets on navigation without failed assertions on the final run.
- Active Pages `5e122677-c8d5-4083-983b-cbcb08aa3c49` passed all 14 groups of `node cloud/erp-smoke.mjs`. Nine public responses matched staged bytes. Anonymous screenshot posts and inline attachment reads returned 401. All conversation writes used synthetic local data. No authenticated production writes, real drawing fidelity or physical device tests.

## ChatGPT drawing attachments — 2026-12-15

- Two reported single-sheet downloads opened without repair in PyMuPDF, passed strict pypdf parsing and rendered in PDFium. Each had a JPEG and zero extracted characters. The attachment and prompt referred to different sheets and packet codes. No upload response was available to establish why the chat service rejected the file.
- Ran `.venv/Scripts/python.exe -m unittest discover -s tests -v` with 65 passes and one GnuPG skip in 39.933 s, `node --test tests/*.test.mjs` with 44 passes and module syntax checks. An isolated Node 24 build passed `npm.cmd ci --offline --no-audit --no-fund`, `npm.cmd run build` and `npm.cmd test` with 38 passes.
- Ran `node cloud/chatgpt-smoke.mjs .wrangler/chatgpt-upload-1215/pages/dist` and `node cloud/chatgpt-smoke.mjs --live` in Edge. The published viewer saved single-sheet PNGs at 3126 × 2439 and 1250 × 975, a 115744-byte three-page PDF and three JPEGs. Checked filenames against the prompt, clipboard denial, receipt recovery, cancellation and mobile layout. Three readers extracted matching headings on all six pages across the one-, two- and three-page samples in each run. PyMuPDF and PDFium rendered all pages. The separate JPEGs matched the embedded images byte for byte.
- Active Pages `40dc9c01-c63a-434e-a2bb-b55f0d3d644c` passed all 14 groups of `node cloud/erp-smoke.mjs`. Eleven public responses matched the staged bundle. The Edge tests used synthetic drawings and intercepted clipboard and external chat requests. No real ChatGPT upload or model accuracy test was performed.

## Automatic PDF zoom recovery — 2026-12-15

- In Edge, `MGL_ZOOM_RETRY=1` with `node cloud/prepared-pdf-smoke.mjs BASELINE_DIST CANDIDATE_DIST` reproduced the busy message on Pages `40dc9c01` at 300% zoom. With `d7913021`, the same HTTP 503 and two-second Retry-After kept the prepared image visible. An identical request followed in 2,135 ms and all nine tiles painted without interaction. The published viewer with `MGL_ZOOM_RETRY=live` retried after 2,080 ms. Both runs checked the pixel color, shared cooldown after HTTP 429, cancellation on Fit and a visible HTTP 401 sign-in prompt without retries. The 92-sheet revisit and preparation gate cases also passed.
- With `MGL_ZOOM_RETRY=1`, `node cloud/native-render-smoke.mjs BASELINE_DIST CANDIDATE_DIST` used 1,450,000 synthetic paths. The baseline stopped at the first 503. The candidate recovered after 503 then 502 with retry intervals of 1,187 and 2,088 ms. First pixels took 9,299 ms including both waits. Overview, detail and cached samples matched on the rotated 800 × 1,200 pt crop. Rendering, injected failures and data were local, including when Edge loaded the published viewer. No authenticated production drawing or office concurrency was tested.
- The Python suite ran 66 cases in 34.160 s with 65 passes and one GnuPG skip. `node --test tests/*.test.mjs` passed 44 cases. Workspace and module syntax checks passed. The isolated Node 24 build passed offline npm ci, npm run build and npm test with 39 cloud cases. All 205 PDF.js files matched the existing version byte for byte, so the scoped bundle kept its existing import paths. The production ERP smoke passed 14 groups on `d7913021-c4a6-49d8-8921-2f659fa7cc06`. Eleven public files matched the staged bundle, including static/browser-pdf.mjs with SHA-256 `094f1e89d96bf5366c5be75764d66375409419dbb84f333cb2be441b37209424`.

## Folder rename — 2026-12-15

- Ran `.venv/Scripts/python.exe -m unittest discover -s tests -v` with 65 passes and one skip in 31.816 s, `node --test tests/*.test.mjs` with 44 passes, and the workspace and packaged Worker module syntax checks. The isolated Node 24 build passed `npm.cmd ci --offline --no-audit --no-fund`, `npm.cmd run build` and `npm.cmd test` with 39 passes. The folder API cases cover invalid names and versions, project revocation, unauthorized users, stale rename and delete, history and stable links.
- Ran `node catalog-move-smoke.mjs PATH_TO_DIST` and `node pdf-drop-smoke.mjs PATH_TO_DIST` from cloud, then repeated both with published assets using --live. The initial local upload returned 411 until the test forwarded the actual body length. Edge with local Miniflare then verified cancellation, keyboard save, Cyrillic search, preserved PDF selection, 17 shared PDFs, owner-only controls, renaming from a 390 px folder after moving a PDF, and renaming immediately after a new folder upload and reload.
- Confirmed the production D1 table and trigger after migration 0020. Pages `d8489f21-46ae-46cb-bbaa-86f8add8f5dd` passed 14 groups of `node erp-smoke.mjs` including anonymous PATCH denial. Nine public files matched the staged bytes. All test renames and uploads were local. No authenticated production folder was changed.

## PDF sheet rotation — 2026-12-15

- Ran `.venv/Scripts/python.exe -m unittest discover -s tests -v` with 65 passes and one GnuPG skip in 37.018 s, `node --test tests/*.test.mjs` with 44 passes and module syntax checks. On an isolated copy of the starting release, Node 24 completed offline npm ci, npm run build and npm test with 38 passes. Staging retained the subsequent zoom recovery and folder rename releases. A full file comparison against d8489f21 showed only five viewer files changed.
- Ran `node cloud/split-view-smoke.mjs PATH_TO_DIST` and repeated with `--live`. Edge verified mixed sheet orientations, fit, rotated PDF and pin pixels, thumbnail color, arrow coordinates within 0.004 of normalized targets, keyboard shortcuts, persistence, revision isolation, all-sheet turns, reset and independent reference rotation. Checked controls at 320, 390, 768, 1024 and 1440 px. The first staged reaction smoke exposed a missing argument update in the scoped bundle. After correcting the bundle, the local Miniflare reaction smoke passed rotated screenshot pixels, published marks and live receipt. The staged markup smoke passed 35 tools. A separate loopback FastAPI check verified account isolation, blocked storage, mobile controls and identical downloaded original bytes. Windows logged a socket reset during navigation without failed assertions.
- Pages `8f60a757-355a-471e-81b4-dc9b0a6e3462` passed all 14 groups of `node cloud/erp-smoke.mjs`. Ten public responses matched the staged bytes. Staged and live revit-pick and layer smoke runs passed selection on a cropped and rotated page, print pixels and exported PDF checks. All drawing inputs were synthetic. No authenticated production drawing writes, physical touchscreen, real Revit model or large-set profiling were involved.

## PDF versions — 2026-12-15

- Ran `.venv/Scripts/python.exe -m unittest discover -s tests -v` with 66 passes and one GnuPG skip in 34.363 s. Ran `node --test tests/*.test.mjs` with 44 passes and module syntax checks. The isolated Node 24 build passed offline npm ci, npm run build and 38 tests. The current cloud tree passed all 39 tests including the concurrent folder release. Verified equal timestamps, descending IDs, failed upload, independent sheet verdicts and preservation of the original revision and its correction.
- Ran `node cloud/pdf-versions-smoke.mjs PATH_TO_DIST` and repeated with `--live`. Local Miniflare D1/R2, the packaged Worker, Edge and PDFium processed three same-named files. Checked a one-sheet V1, rejected invalid file, two-sheet V2 from the catalog and multipart V3 over 26 MiB from a V1 correction link. Verified selected sheet RGB, three distinct preparation jobs, original bytes, default V3 after reload and V1 from the original link. The first run found that the first upload into an empty catalog left the list hidden. Fixed the visibility update and reran.
- The prepared PDF smoke with MGL_PREPARATION_GATE=1 and MGL_OVERVIEW=measure passed progress, retry, markup and comparison checks. Both bundles requested one fit and 12 thumbnails totaling 21,440 bytes at 5% zoom. The FastAPI work conversation and staged approval queue passed. Updated the catalog test to verify names and badges separately. Windows reported a connection reset on browser shutdown with no failed assertions. The rotation test initially targeted an older UI and passed against the final combined bundle.
- Production `a9e49b47-bfe6-4c04-b71f-785ffb8e48bf` passed all 14 groups of `node cloud/erp-smoke.mjs`. Nine public responses matched staging byte for byte. Staged and published viewer tests passed PDF drop, catalog move and rename, split view and rotation. The production checks used no authenticated drawing writes. Real Revit drawings, simultaneous production replacements and 2 GiB uploads remain untested.

## Animated sheet turns — 2026-12-15

- Ran `.venv/Scripts/python.exe -m unittest discover -s tests -v` with 66 passes and one GnuPG skip in 35.807 s. Ran `node --test tests/*.test.mjs` with 44 passes, module syntax checks and an isolated Node 24 build with offline npm ci, npm run build and 39 passing cloud tests.
- Ran `node cloud/split-view-smoke.mjs PATH_TO_DIST` in Edge. The first intermediate screenshot showed a clipped top corner. Constraining the scale to the interpolated sheet bounds fixed it. The updated test checks ten intermediate positions, attached SVG pin, reversal, reduced motion, the short path through 270° to 0°, both panes, keyboard and five viewport widths. Local reaction smoke verified rotated screenshot pixels and live receipt. Loopback FastAPI verified mobile controls, storage restrictions, account isolation and original bytes.
- Production `98807f80-b919-40e6-bd61-a915919553d2` passed all 14 groups of `node cloud/erp-smoke.mjs`. Eleven public responses matched staging. The live split view smoke sampled 19 animation frames between 1 and 299 ms in one quarter turn. The pin and immediate reversal deviated by less than 0.001 CSS px in the frozen geometry check. The staged and live revit-pick smoke passed after rotation. All drawing tests used synthetic PDFs without authenticated production writes. No physical device or real Revit frame rate was measured.

## Review navigation and saved layer views — 2026-12-15

- Ran `.venv/Scripts/python.exe -m unittest discover -s tests -v` with 66 passes and one GnuPG skip in 34.334 s. `node --test tests/*.test.mjs` passed 44 tests. An isolated Node 24 build completed offline npm ci, npm run build and npm test with 39 passes. Workspace, layer panel and packaged Worker module syntax checks passed.
- Before the fix, at 768 × 620 the review viewport extended 244 CSS px below the top of the navigation bar. The published viewport ends at the bar and has 378 px usable height. At 320 × 568 the review viewport increased from 105 to 180 px. The layer smoke reproduced a shared audience changing to personal on group collapse on the prior distribution. The corrected client kept the selection, showed the saved view to the second user and reset the next save to personal.
- `scripts/browser_smoke.py` passed with Edge after distinguishing the correction status from its icon and receipt and closing the new revision check dialog. Local FastAPI exercised assignment, revised PDF, comparison, export and approval. The conversation smoke passed with Windows connection reset messages during navigation. Staged tests covered 35 tools, live assignment and edits, screenshots, mentions, reviews, layer export, prepared sheet retry, 92-sheet reuse, object selection and synthetic ChatGPT attachments.
- Production `6ea6d2e7-0659-414b-a9e8-d96e5a0fda80` passed 14 groups of `node cloud/erp-smoke.mjs`. Thirteen public responses matched staging. Edge ran workspace-navigation, layer, approval-queue, split-view, catalog-move, pdf-versions and pdf-drop with --live. Five navigation viewports covered 320–1366 px. Drawing and account data remained synthetic and local. No signed-in production mutations, real model, physical device, external ChatGPT or 2 GiB test.
- Ran `scripts/benchmark_live.py --clients 100` with 5 and 20 rounds on Windows loopback. All 500 and 2,000 WebSocket deliveries arrived. Medians were 211.95 and 193.49 ms, p95 was 2325.01 and 918.80 ms respectively. First round medians were 2280.65 and 1534.48 ms. Both runs missed the 150 ms target. Raw results are in `.wrangler/demo-1215/live.json` and `live20.json`. Measurements cover the local FastAPI pilot only and exclude Pages, the office network, ERP and browser rendering.

## Sheet scale — 2026-12-15

- Ran `.venv/Scripts/python.exe -m unittest discover -s tests -v` in 38.313 s with 68 passes and one GnuPG skip. A 90° dimension exported at 6.000 m and the original bytes matched. A cropped and rotated local PDF with UserUnit 3 retained its raw tile dimensions. Ran `node --test tests/*.test.mjs` with 50 passes, `npm.cmd --prefix cloud test` with 39 passes and module syntax checks. Offline npm ci and an isolated Pages build passed. Verified the nine changed files against the previous bundle and retained the protected ZIP.
- Staged and live `node cloud/markup-smoke.mjs` exercised a two-sheet drawing, invalid and valid ranges, a custom preset, separate axes, dimension recalculation and undo, 125% zoom, Shift snap, reload, viewport boundaries, rotation, mobile scale settings and all 35 drawing tools. The two-point reference returned 3000.0 mm on repeat. The first run exposed a test step that needed to select Preset from an existing custom scale. The mobile review also caught a floating-point display artifact for 1:50. Both were corrected and retested.
- The packaged Worker passed `node reaction-smoke.mjs` with local Miniflare D1, R2 and separate Edge contexts. Another account without a sheet scale read the same 4.233 m dimension after reload. Loopback FastAPI work conversation, staged and live split view, rotation, layer print and export checks passed.
- Production `3521786d-a175-41b3-a397-3eaee55e1f3d` passed all 14 groups of `node cloud/erp-smoke.mjs`. Eleven public assets matched the staged bytes. Published viewer tests used synthetic drawing data. No authenticated production drawing writes, real Revit accuracy check, physical touch hardware or 2 GiB performance test.

## Assignee name search — 2026-12-15

- `node --test tests/*.test.mjs` passed 53 tests. `npm.cmd --prefix cloud test` passed 39. `.venv/Scripts/python.exe -m unittest discover -s tests -v` passed 68 with one GnuPG skip in 38.143 s. Offline npm ci and an isolated Pages build included the search module. A FastAPI request returned the source bytes with a JavaScript content type.
- The staged and production `cloud/workspace-navigation-smoke.mjs` runs covered five Edge viewports from 320 to 1366 CSS px. Cyrillic and Latin prefixes found the same eligible account, and an out-of-project account with a matching name was excluded. Keyboard and pointer selection picked the original ID. Enter on an empty result issued no writes. The first staged run exposed the assignment button below the viewer toolbar at 1024 × 640. The final layout keeps it above the toolbar at all five sizes.
- `scripts/browser_smoke.py` passed on loopback FastAPI with Edge. It found the same employee by Cyrillic and Latin, assigned a correction through the suggestion, and completed the notification, revised PDF, export and approval flow.
- Production `0ec49ccd-e8e9-4212-908a-d7b514a24761` passed all 14 groups of `node cloud/erp-smoke.mjs`. The four changed public files matched the staged bytes. The browser tests used synthetic drawing and employee data. Authenticated production assignment writes were outside this verification.

## Assignee display names — 2026-12-15

- `node --test tests/*.test.mjs` passed 53 tests. `npm.cmd --prefix cloud test` passed 39. `.venv/Scripts/python.exe -m unittest discover -s tests -v` passed 68 with one GnuPG skip in 34.343 s. The local FastAPI browser smoke passed the complete assignment and approval flow using a suggestion.
- `cloud/workspace-navigation-smoke.mjs` passed at five Edge viewports against the staged and live bundles. It verified the given name and trailing surname initial in the suggestions and dropdown, plus single-part names and duplicate labels on desktop. Production Pages `7a22d296-53ed-46bd-beaa-d2502ea67b4d` passed all 14 ERP smoke groups. Both public files matched staging. Live search checks used synthetic employee data.

## Markup comment focus — 2026-12-15

- Edge reproduced the active Cloud button after placement on the earlier scale release. The first fix allowed immediate typing but lost focus on a second click. The final `node cloud/markup-smoke.mjs PATH_TO_DIST` and `--live` runs covered all 35 tools, including Pan, immediate Latin and Cyrillic input, clicking the cloud outline or visible text, one remaining draft and continued typing with the G shortcut key. Staging passed as both owner and drawing member.
- `node --test tests/*.test.mjs` passed 53 tests. The isolated offline install, Pages build, module syntax checks and 39 cloud tests passed. `.venv/Scripts/python.exe -m unittest discover -s tests -v` ran 69 tests in 34.507 s with 68 passes and one GnuPG skip. Loopback FastAPI browser smoke passed. The local Miniflare reaction smoke covered cloud assignment and live edits. Staged workspace navigation passed at five widths.
- Production Pages `061549e9-cdc5-4565-a002-2910ac0fafa9` passed all 14 groups of `node cloud/erp-smoke.mjs`. Seven public assets matched staging. The additional Edge check in `.wrangler/markup-focus-1215/build/cloud/typing-check.mjs` used C, T and Q to create three consecutive drafts and recovered distinct comments after reload at 320, 390 and 1440 CSS px on staged and live viewers. Drawing data was synthetic. No signed-in production writes or physical touch tests.

## Search within Add people — 2026-12-15

- `node --test tests/*.test.mjs` passed 53 tests and `npm.cmd --prefix cloud test` passed 39. `.venv/Scripts/python.exe -m unittest discover -s tests -v` passed 68 with one GnuPG skip in 36.718 s. The FastAPI browser smoke passed the full assignment and approval flow. Staged markup and Miniflare reaction smoke passed owner and non-owner assignment and assignee editing.
- `cloud/workspace-navigation-smoke.mjs` passed on staged and published Edge at five widths. It verified the search field is visible only within the open menu, both scripts find the same person, Escape closes the menu, and selection works by keyboard, mouse and emulated touch. Production `3d84731b-a3e8-47d1-84c1-ac2ac832b374` passed 14 ERP smoke groups and all four changed files matched staging. The browser checks used synthetic accounts and drawings.

## Mongolian alphabetical order in Add people — 2026-12-15

- `node --test tests/*.test.mjs` passed 55 tests including the 35-letter Mongolian alphabet and complete given names. `npm.cmd --prefix cloud test` passed 39. `.venv/Scripts/python.exe -m unittest discover -s tests -v` passed 68 with one GnuPG skip in 54.029 s. The local FastAPI assignment and approval smoke passed.
- Staged and live `cloud/workspace-navigation-smoke.mjs` passed at five Edge widths with synthetic employee names. The first staged run exposed Есүгэн and Ёндон reversing under whole-string collation. The final run verified Е before Ё, О before Ө and У before Ү, as well as alphabetical order in filtered results. Production `e35446a4-fef8-47fe-bee8-6a2fb556dafb` passed 14 ERP smoke groups. Both public files matched staging.

## On-sheet markup deletion — 2026-12-15

- Ran `node --test tests/*.test.mjs` with 55 passes and an isolated offline install, Pages build and `npm.cmd test` with 39 passes. Module syntax checks passed. `.venv/Scripts/python.exe -m unittest discover -s tests -v` ran 69 tests in 44.980 s with one GnuPG skip. The local work conversation smoke initially timed out awaiting a mention. It passed on repeat with and without screenshots, including live deletion. Windows reported connection resets during navigation.
- `node cloud/markup-smoke.mjs PATH_TO_DIST` passed as owner and member. Edge verified the trash button on 35 drawing tools, the Cloud, Text and Callout positions, zoom, rotation, undo with text, keyboard deletion of one of two drafts, lock and multi-selection. Local Miniflare `reaction-smoke.mjs` verified a non-author did not get the control, cancellation kept the saved markup, and confirmation removed it for both people and after reload. Staged navigation passed at five widths.
- Production `66a57ffb-1785-41c9-9715-2040575c4bbd` passed all 14 groups of `node cloud/erp-smoke.mjs` and `node cloud/markup-smoke.mjs --live`. Seven public assets matched staging. The extra Edge check in `.wrangler/markup-trash-1215/build/cloud/trash-viewport.mjs` passed on both bundles for Cloud, Text, Callout and an edge Pin at widths 1440, 390 and 320. The runner now checks that the sheet corner is visible before placing the pin after a panel resize. Emulated touch targets measured 40 CSS px. No physical device or authenticated production drawing writes.

## Online collaborators and viewport follow — 2026-12-15

- `node --test tests/*.test.mjs` passed 58 tests. `npm.cmd --prefix cloud test` and the isolated Pages build passed 39 each. Offline npm ci, build and module syntax checks passed. The scoped Team source passed 31 tests. Its dry-run bundle differed from the prior Team release only in the presence list. `.venv/Scripts/python.exe -m unittest discover -s tests -v` passed 68 tests in 41.809 s with one GnuPG skip. The FastAPI Edge workflow in `scripts/browser_smoke.py` passed with UTF-8 console output.
- The scoped `reaction-smoke.mjs` used the packaged Pages and Team Workers, Miniflare, local D1 and R2. Three connections counted as two accounts. The follower received successive zoom changes and stopped with Escape. Live draft, assignment, member editing, screenshot, reaction, mentions, sheet review and dimension checks passed.
- Staged and published `node cloud/workspace-navigation-smoke.mjs PATH_TO_DIST` runs in Edge covered 320, 390, 768, 1024 and 1366 CSS px. The first screenshots exposed the Corrections panel covering the selected location on small screens. The final runs verified panel dismissal, dot, icon, count, keyboard, touch, a stationary target, movement between sheets and revisions, a reversal during loading, manual stop and departure. The largest center error after a 90° turn at 300% zoom was 0.708 CSS px rounded up. Drawing and socket data in this test were synthetic. No drawing API writes.
- Team Worker `78ba73ae-fb97-48dc-9031-f469a9324840` verified at 100%. Production Pages `fc76ec85-9ed0-4b8f-b529-c287b64ef4ca` passed all 14 groups of `node cloud/erp-smoke.mjs`. Seven public files matched staging. No authenticated production employee sessions or physical touch devices were tested.

## Revision cloud comments on the drawing — 2026-12-15

- `node --test tests/*.test.mjs` passed 58 tests. Module syntax checks, the isolated Pages build and `npm.cmd test` passed with 39 cloud tests. `.venv/Scripts/python.exe -m unittest discover -s tests -v` ran 69 tests in 49.677 s with one GnuPG skip. After the online release, rebuilt against `fc76ec85` and compared all 1,098 files. Only the two viewer modules changed.
- `node cloud/markup-smoke.mjs PATH_TO_DIST` passed for the owner and a member. Edge covered immediate Cyrillic input, clicking the caption, clearing it, zoom, rotation, three-line truncation and full draft recovery. The initial bottom-right test exposed overlap with the trash button. After repositioning the button, the two bounding boxes cleared each other by over 4 CSS px in the test case. The local Miniflare `reaction-smoke.mjs` with both staged Workers verified private draft edits and replacement of the shared comment on both screens after save.
- Production Pages `5cbead21-d05a-407f-a666-77eb05c3cdd5` matched seven staged assets and passed all 14 groups of `node cloud/erp-smoke.mjs`, `node cloud/markup-smoke.mjs --live` and `node cloud/workspace-navigation-smoke.mjs --live` at the five navigation widths. Extra staged and live Edge checks covered quick comments, literal angle brackets, a mirrored cloud, the bottom-right case and a single label on a cloud with a callout. Drawing data was synthetic. No production drawing writes, physical device or PDF export checks.

## Active ERP staff in Add people — 2026-12-15

- The Review cloud suite passed 40 tests and the viewer suite passed 60. The Python suite ran 69 tests with 68 passes and one GnuPG skip. The assignment test verified the worker was excluded from bulk PDF sharing, the non-owner could not introduce a new recipient, and the owner could assign the worker access to one drawing. The worker submitted the correction and could not self-approve.
- The ERP export passed 4,040 backend tests, the BIM check and frontend verify. Staged and live Edge exercised worker login, the Review handoff and selection in Add people with synthetic accounts. The live Review navigation retry passed at all five widths after a prepared-sheet timeout on the first run.
- Review Pages `a037da3b-23f9-4345-a59d-005f676439fb` passed all 14 ERP smoke groups. ERP Worker `8be4bd12-1a5e-4d9e-880d-62e4f5b46a4b` was active at 100% and ERP Pages `4d170155-987d-4e50-a348-0e4d2370d830` served the verified frontend files. The public ERP authorization endpoint rejected an anonymous request and accepted the ERP origin preflight. No live employee account or drawing was changed during testing.

## ChatGPT draft pins — 2026-12-15

- `node --test tests/*.test.mjs` passed 60 tests including 12 ChatGPT tests. `npm.cmd --prefix cloud test` passed 40 tests. The isolated build snapshot passed 39 cloud tests. Offline npm ci, npm run build, module syntax checks and the four-file comparison across 1,098 files passed. `.venv/Scripts/python.exe -m unittest discover -s tests -v` ran 69 tests in 39.543 s with one GnuPG skip.
- Edge ran `node cloud/chatgpt-smoke.mjs PATH_TO_DIST` and `node cloud/chatgpt-smoke.mjs --live`. Three suggestions on two sheets caused zero API writes on preview and batch draft editing. Covered overlapping cells, 90° rotation, switching to a sheet without findings, 320 px layout, safe text, receipt recovery, simulated denial and retry, rapid duplicate clicks, reimport and explicit creation from both the list and preview. The markup smoke initially used a concurrent Pan behavior test against the previous viewer. The matching runner passed 35 drawing tools. The Miniflare reaction smoke with MGL_CHAT_DRAFTS_RELEASE=1 used the staged Worker and local D1. One chosen pin from two suggestions became visible to a second account live and after reload.
- Active Pages `176b09a5-1b66-467a-bef6-70acdef76bf4` matched nine staged responses and passed all 14 groups of `node cloud/erp-smoke.mjs`. The public viewer test intercepted drawing data, writes, clipboard and ChatGPT traffic. No company drawing, external model, authenticated production write, physical device or model accuracy test.

## Pan and Select on the drawing — 2026-12-15

- The new Edge regression reproduced the unwanted PDF card and highlight on the previous viewer. On the staged and published viewer, Pan clicks, touch taps and a two-pixel drag caused zero PDF range reads in the prepared sheet fixture. A drag from a saved pin shifted the sheet by more than 35 CSS pixels. Shift-click in Pan left layer selection unchanged. Select opened the saved pin, changed drafts, focused a comment, cycled overlapping preview pins and picked PDF lines. The dedicated Revit picker still passed the synthetic PDF tests.
- Ran `node --test tests/*.test.mjs` with 60 passes and `npm.cmd --prefix cloud test` with 40 passes. The isolated build used offline npm ci and npm run build. Workspace module syntax passed. `.venv/Scripts/python.exe -m unittest discover -s tests -v` ran 69 tests in 49.171 s with one GnuPG skip. FastAPI Edge `scripts/browser_smoke.py` passed. The local Miniflare `reaction-smoke.mjs` intermittently timed out waiting for the third cursor to leave before the markup steps. A diagnostic run measured 23 ms and the final packaged Worker run passed at the original 8 s timeout. The markup runner now waits for the trash button to reach the selected draft before keyboard deletion.
- Compared all 1,098 files with Pages `176b09a5` and verified the Worker also matched `a037da3b`. Production `37703f7c-6d69-44e8-bb57-d8b1a80bf712` matched eight public assets and passed all 14 groups of `node cloud/erp-smoke.mjs`. Ran `node cloud/revit-pick-smoke.mjs PATH_TO_DIST --live`, `node cloud/markup-smoke.mjs --live` (35 tools), `node cloud/chatgpt-smoke.mjs --live` and `node cloud/workspace-navigation-smoke.mjs --live` (five widths). All passed. Drawing data and touch input were simulated. No employee drawing writes, physical device test or Revit session.

## Management recipients in Add people — 2026-12-15

- The Review cloud suite passed 41 tests, JavaScript passed 64 and Python passed 68 with one GnuPG skip. ERP backend passed 4,061 tests, the BIM check and Worker dry-run on the committed source based on the previously deployed Worker. The initial isolated ERP test export required the committed frontend fixtures. A concurrent ChatGPT viewer edit briefly left its test and module out of step in the shared checkout. The final JavaScript run passed.
- The staged and published Edge checks used five widths and verified that a non-owner could choose Management without showing other unshared staff. Integration tests verified the selected recipient could open and submit work on that drawing, unrelated drawings remained inaccessible, invalid assignment did not create membership, and the server rejected self-approval and a forged Management flag.
- Review Pages `da597294-7acb-4238-8c45-b0df22489e0a` passed the 14 production ERP smoke groups, and the two public assignee modules matched staging. ERP Worker `9b07b4b8-6c67-4a96-83fc-c7c44f977f52` was active at 100%. Verification used synthetic drawing data and staff accounts.

## ChatGPT markup drafts in Corrections — 2026-12-15

- `node --test tests/chatgpt-review.test.mjs` passed 15. `node --test tests/*.test.mjs` passed 64 and `npm.cmd --prefix cloud test` passed 41. Module syntax checks passed. `.venv/Scripts/python.exe -m unittest discover -s tests -v` ran 69 in 47.497 s with one GnuPG skip. An isolated offline npm ci and npm run build verified the four viewer assets. Compared all 1,098 files against `da597294`. The existing Worker, protected archive and Management picker were retained.
- Edge `node cloud/chatgpt-smoke.mjs PATH_TO_DIST` and `node cloud/chatgpt-smoke.mjs --live` passed. Covered five findings on two sheets, tool selection, rotation, isolation, dismissal, restoration, permission failure, retry, duplicate clicks, reimport and mobile. Preview and batch editing made zero writes. A 29-item case exposed a clipped number after switching from a small arrow to a wide callout. Reserving room for the badge fixed it. The full callout now fits and the last card opens the draft editor without publishing.
- `cloud/reaction-smoke.mjs` with MGL_CHAT_DRAFTS_RELEASE=1 and local Miniflare verified the selected cloud in D1 and the same SVG path in the second session live and after reload. The other suggestion stayed private. Two earlier runs exceeded the 8 s third-connection departure wait. A diagnostic copy measured 11.694 s. The full run with the Management Worker passed at the original timeout.
- Active Pages `38594a47-4e2f-46fa-8370-8b2c406d8f64` matched nine public assets and passed all 14 groups of `node cloud/erp-smoke.mjs`. `cloud/markup-smoke.mjs` and `cloud/workspace-navigation-smoke.mjs` passed on the staged and live viewer with 35 tools and five viewport sizes. Browser fixtures intercepted drawing APIs, clipboard and ChatGPT navigation. No private drawing, authenticated production write, physical touch device or live model accuracy check.

## Add people for ChatGPT findings — 2026-12-15

- `node --test tests/*.test.mjs` passed 64 tests, `npm.cmd --prefix cloud test` passed 41 and module syntax checks passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 69 tests in 37.888 s with one GnuPG skip. `scripts/browser_smoke.py` passed in Edge on loopback.
- Staged and live `node cloud/chatgpt-smoke.mjs` covered Management search, Cyrillic and Latin names, clearing the selection, retry, duplicate reimport and retaining the selected person when editing. The local `reaction-smoke.mjs` with both ChatGPT release flags saved a cloud correction through D1 and displayed it live in the recipient’s Edge session. A separate pending finding stayed private.
- Pages `5bc50799` passed all 14 production ERP smoke groups and the staged and live navigation checks at five widths. All five production viewer files matched the staged SHA-256 values. The browser fixtures used synthetic drawing and account data. No authenticated production write or physical touch device test.


## Reading markup drafts — 2026-12-15

- `node --test tests/*.test.mjs` passed 64, `npm.cmd --prefix cloud test` passed 41 and the isolated cloud build also passed 41. Module syntax checks, offline npm ci and npm run build passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 69 in 38.832 s with one GnuPG skip. The loopback `scripts/browser_smoke.py` passed with the staged viewer and the existing Playwright package on PYTHONPATH. The Miniflare `reaction-smoke.mjs` passed with the packaged Workers, two accounts and both ChatGPT flags.
- Edge `cloud/markup-smoke.mjs`, `cloud/workspace-navigation-smoke.mjs` and the matching isolated `cloud/chatgpt-smoke.mjs` passed on the staged and hosted viewer. The ChatGPT runner excluded concurrent recovery work. Tested 35 tools, five viewport sizes, two sheets, multiline Cyrillic text, blank comments, a long unbroken string, keyboard selection, assignee retention, reload and undo/redo. Switching drafts made zero API writes. The 29-draft test verified every index, selected the last and first cards, then saved one and confirmed 28 remained.
- Widening just the editor initially moved the sheet during fast consecutive line gestures. Matching sidebar widths restored the Shift-selection test. Compact toolbar spacing restored 570 px of review canvas height at 1366 × 768 after a temporary drop to 531 px. Short windows kept the assign button in view at 1024 × 640 after reducing the empty field minimum to three lines.
- Compared all 1,098 files with `5bc50799` and verified the three changed files against the isolated build. Pages `0090971f` matched nine hosted SHA-256 values and passed all 14 groups of `node cloud/erp-smoke.mjs`. Drawing tests used synthetic data with no authenticated production writes, private drawings or physical touch devices.

## ChatGPT draft recovery — 2026-12-15

- The new Edge reload test against the pre-fix viewer timed out waiting for the ChatGPT panel on sheet 2. The same check passed with the new viewer. `node --test tests/*.test.mjs` passed 66 tests. `npm.cmd --prefix cloud test` and the isolated build each passed 41. Module syntax, offline npm ci and npm run build passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 69 tests in 39.437 s with one GnuPG skip. The loopback FastAPI Edge test passed.
- `node cloud/chatgpt-smoke.mjs PATH_TO_DIST` and `--live` exercised automatic reload, closed panel recovery, a new tab, manual receipt confirmation, tool changes, dismissals, batch selection, eligible and ineligible recipients, edited drafts, 29 proposals, account and revision isolation, storage failure, explicit clear and logout. Local Miniflare `reaction-smoke.mjs` reloaded the sender after both Accept and Assign. Only those two explicit POSTs occurred. One private proposal survived both reloads and remained absent from the recipient session.
- Compared all 1,098 files with Pages `0090971f`. Both changed scripts matched the isolated build. Production `c8c7a444` matched nine public SHA-256 values and passed the 14 ERP smoke groups. Staged and live markup and navigation tests passed for 35 tools and five viewport sizes. The hosted viewer tests intercepted writing, clipboard and ChatGPT requests and used synthetic accounts and drawings. No authenticated production writes, private drawing or physical phone test.


## Legible text markups — 2026-12-15

- On a synthetic 2200 × 1600 sheet at 36% fit, the initial SVG text measured 4.7–5.1 CSS px and the rightmost label ran off the page. All seven staged samples measured 15 CSS px, including in dark mode. The Edge smoke uses the SVG screen matrix and checks the text and label bounds. A long unbroken Cyrillic line wrapped, truncated with an ellipsis on the fourth line and opened in full in the sidebar. Growing an upper callout upward restored access to a neighboring arrow in the 320 px ChatGPT test.
- `node --test tests/*.test.mjs` passed 66 and `npm.cmd --prefix cloud test` passed 41. The isolated cloud suite passed 41. Module syntax checks, offline npm ci and npm run build passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 69 in 40.793 s with one GnuPG skip. The loopback FastAPI `scripts/browser_smoke.py` passed. Local Miniflare `reaction-smoke.mjs` passed with the packaged Workers, two users and three connections.
- Compared 1,098 files against `c8c7a444` and matched the three changed viewer assets to the isolated build. Production `162f2d98` matched all nine public SHA-256 checks and passed the 14 groups in `node cloud/erp-smoke.mjs`.
- Staged and hosted Edge runs of `cloud/markup-smoke.mjs`, `cloud/chatgpt-smoke.mjs`, `cloud/workspace-navigation-smoke.mjs` and `cloud/layer-smoke.mjs` passed. The published viewer reproduced all seven 15 px results. Coverage included 35 tools, 29 drafts, five viewport sizes, print and PDF layer export. The tests waited for the draft controls to settle and picked Select before clicking stored pins. Tests used synthetic drawings and intercepted drawing requests. No authenticated production writes, private drawings or physical phone test.

## Calibrating a resized drawing — 2026-12-15

- A synthetic cursor offset of 15 mm along the axis and 4 mm across it previously returned 3104.8 mm at 1:200 with Shift. Projection returns 3000.0 mm. The Edge regression in `cloud/scale-smoke.mjs` uses a generated vector PDF. A raw 80 pt span reads 5644.4 mm at 1:200. Confirming the 8000 mm label returns 8000.0 mm and an adjacent 60 pt span reads 6000.0 mm. Checked cancellation, Alt bypass, reload, Dimension, manual viewport calibration and separate axes.
- On one authorized resized sheet, the two original tick positions at the nominal ratio gave a different result from the reported manual reading. The exact reported value was not reproduced. A local Edge session using the source in memory verified the confirmed length in both directions after reload. A separate adjacent label differed by 0.8 mm. No source PDF, private identifiers or screenshots of that drawing were added to the distribution. This check does not establish accuracy across other sheets or scans.
- `node --test tests/*.test.mjs` passed 68. `npm.cmd --prefix cloud test` and the isolated build passed 41 each. Offline npm ci, npm run build, module syntax checks and the loopback FastAPI Edge test passed. The final `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 69 tests in 38.304 s with one GnuPG skip. `cloud/reaction-smoke.mjs` verified the stored 4.233 m value in a second account with local Miniflare, D1 and R2.
- Compared the 1,099-file candidate with `162f2d98`. Six viewer assets changed. The isolated build produced a different PDF.js directory name with identical contents. Kept the existing live path. Pages `93e4a86f` matched 12 public SHA-256 values and passed all 14 groups of `node cloud/erp-smoke.mjs`. Staged and hosted markup, split view, layer and workspace navigation smokes passed. The first hosted layer run used a stale default local Worker and returned 404 for synthetic reviews. Rerunning with MGL_PAGES_DIST set to the release and its matching fixture passed. Hosted browser tests intercepted drawing API calls and made no authenticated production edits.

## Editing and withdrawing replies — 2026-12-15

- `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 70 in 40.790 s with 69 passes and one GnuPG skip. `node --test tests/*.test.mjs` passed 72. `npm.cmd --prefix cloud test` and the isolated cloud suite each passed 42. Workspace module syntax, offline npm ci and npm run build passed. API regressions covered authorship, stale versions, drawing access, cross-issue IDs, read receipts, mention updates, journal replay, screenshot downloads and submitted evidence.
- Edge `cloud/reaction-smoke.mjs` with MGL_COMMENT_CHANGES_RELEASE=1 and MGL_MENTIONS_RELEASE=1 passed against the packaged Workers with local D1 and R2. Both accounts saw edits and withdrawals live. The sidebar retained an unsent draft and rejected a blank edit. Cancel and confirmation worked. The employee edited and withdrew a reply in a 390 px My work dialog. The FastAPI `cloud/work-conversation-smoke.mjs` also passed with screenshots. Windows logged a connection reset on navigation.
- Compared 1,099 files with `93e4a86f` and found three changes. Production `7339ef75` passed all 15 groups of `node cloud/erp-smoke.mjs`, including anonymous PATCH and DELETE denials. Twelve public assets matched their staged SHA-256 hashes. Used synthetic drawings locally and made no authenticated production comment changes. No physical phone test.

## Revit sheet matching — 2026-12-15 (local only)

- `node --test tests/revit-pick.test.mjs` passed all 6 tests. `node --test tests/*.test.mjs` passed 72 and `npm.cmd --prefix cloud test` passed 42. Module syntax checks, isolated offline npm ci and npm run build passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 70 tests in 40.101 s with 69 passes and one GnuPG skip. The loopback FastAPI Edge workflow in `scripts/browser_smoke.py` passed.
- `node cloud/sheet-naming-smoke.mjs .wrangler/revit-match-1215/build/cloud/dist` used a three-page synthetic PDF, PDFium, the local Worker, SQLite and Edge. The simulated bridge recorded only the sheet list and the correct view command for A-102 while A-101 was active. It verified element lookup, manual override and reuse, and no automatic view command on model change, a missing label or a conflicting title after a previous match. `node cloud/revit-pick-smoke.mjs .wrangler/revit-match-1215/build/cloud/dist` also passed. No live Revit, employee drawings or production requests.
- Node 24.18.0, 5,000 synthetic Revit rows in the order A-(1000 + i × 2837 mod 5000), 200 PDF labels, target page 88 (A-1087). After one warm-up, 11 runs gave median parsing and numeric sorting time of 194.97 ms on the previous picker. Parsing and matching without sorting took 3.86 ms, including 2.21 ms for matching alone. The manual selector still sorts. This excludes network, DOM and Revit execution.

## Revit navigation and launch recovery — 2026-12-15

- In an isolated Edge session with the installed 2027 add-in, a copied Autodesk sample with 22 sheets, and a synthetic Review page labelled for A2.1a, the earlier viewer sent only `sheets`. The active sheet stayed A0.0. The local match sent `sheets` and `view` and activated A2.1a. The staged release switched to A2.2a. The published viewer switched back to A2.1a. A fresh list verified the active ID after each command. The test instance closed normally. The Revit 2027 journal recorded view changes without a corresponding ExternalEventExecution entry. Absence of that event alone does not diagnose a failed connection.
- `node --test tests/*.test.mjs` passed 73 tests. `npm.cmd --prefix cloud test` and the isolated suite passed 42 each. Offline npm ci, isolated npm run build and module syntax checks passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 70 in 42.233 s with 69 passes and one skip. EndpointSmoke passed on net48 and net10.0. Staged and live `cloud/revit-pick-smoke.mjs --listener` passed through the .NET test server, including mapping reuse and object selection.
- Staged and live `cloud/sheet-naming-smoke.mjs` passed with synthetic PDFium, local API data and simulated bridge responses. Checked the Cyrillic kitchen title, offline launcher, only the selected year, no active project, cancellation, denial of local network permission, retry, manual search, title conflict and changed model. The first permission fixture retained its existing grant. Clearing permissions before simulating denial corrected the test. The actual Windows protocol launch, the reported project's PDF/RVT pair, original Retry reason, and native 2021/2024 UI remain unverified.
- Compared 1,099 files with `7339ef75`. Only two viewer files changed. Production `fb93a5fb` matched 12 public SHA-256 values and passed all 15 groups of `node cloud/erp-smoke.mjs`. No private project data or authenticated production edits.

## Green PDF tab progress — 2026-12-15

- Edge at 1280 × 800 with `node cloud/prepared-pdf-smoke.mjs BASELINE_DIST CANDIDATE_DIST` and MGL_ZOOM_RETRY=1, then live. At 300% zoom the prepared drawing stayed visible through a synthetic HTTP 503. Retry intervals were 2,155 ms staged and 2,017 ms live with a two-second Retry-After. On a 410 px drag, six of nine tiles were ready. The 192 × 4 px green bar below the PDF name reported 66%. A held pointer deferred completion until all nine canvases were revealed. Returning to cached content caused zero requests and no flash. Fit and a 401 cleared progress without reporting completion.
- MGL_PREPARATION_GATE, MGL_OVERVIEW and MGL_PREPARED_REVISIT enabled locally passed 92-sheet reuse, overview progress, wheel, retry, markup and comparison. Edge split-view and workspace-navigation smokes passed staged and live, including the independent reference bar, Fit during a delayed render, restoring zoom, dark drawing mode and 320–1440 px widths. The staged markup test covered 35 tools. The FastAPI Edge workflow passed. An additional 400% local check held a visible tile and a prefetch tile. The bar showed 88% and finished as soon as the visible tile loaded.
- `node --test tests/*.test.mjs` passed 73, `npm.cmd --prefix cloud test` and the isolated cloud suite passed 42 each. Offline npm ci, npm run build and module syntax passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 70 in 40.523 s with 69 passes and one GnuPG skip.
- Pages `52debc34` matched all 12 checked public SHA-256 hashes and passed the 15 groups in `node cloud/erp-smoke.mjs`. Compared 1,099 files against `fb93a5fb` and confirmed four viewer changes. Browser tests used synthetic data and local raster responses, including when loading published assets. No private production drawing, physical phone or side-by-side Bluebeam comparison.

## Printed titles and Revit navigation — 2026-12-15

- The authorized 25-page PDF had zero indexed sheet numbers. With its original bytes in memory, a local Review API fixture, Edge and the real 2027 bridge, the staged viewer requested the sheet list and activated two requested sheets. Each new list reported the intended active ID. A conflicting page requested only the list. The published reader and matcher rechecked all 25 pages against the open model without further view changes. On 23 pages, matching with only the upper-left title independently agreed with the printed drawing number. Two floor ranges differed and required confirmation. No project save, sync, close, production data edit or private drawing in the release.
- `node --test tests/*.test.mjs` passed 76. `npm.cmd --prefix cloud test` and the isolated cloud suite passed 42 each. Offline npm ci, npm run build and module syntax checks passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 70 in 41.003 s with 69 passes and one skip. `scripts/browser_smoke.py` passed on local FastAPI and Edge. Staged `cloud/revit-pick-smoke.mjs` passed. Staged and live `cloud/sheet-naming-smoke.mjs` exercised synthetic PDFium, the browser, a simulated bridge, unindexed headings, explicit comparison, and the one-click confirmation.
- The isolated release changed three viewer assets and added one. Pages `e45deb33` matched 13 public SHA-256 values and passed all 15 groups of `node cloud/erp-smoke.mjs`. Coverage excludes scanned titles, all other template conventions, and native Revit 2021/2024 UI.

## Determinate PDF tab progress — 2026-12-15

- In Edge, a first attempt using only the final operator count produced 0%, 2%, 100% on a cold 65,000-stroke PDF. Reporting the decoded stream cursor with the operator chunks added 11 intermediate drawing updates on the same fixture. The final `node cloud/prepared-pdf-smoke.mjs BASELINE_DIST CANDIDATE_DIST` uses 120,000 strokes. With MGL_ZOOM_RETRY=1 it observed 22 distinct intermediate values at 300% and 6 at 500% before any tile finished. With MGL_ZOOM_RETRY=live the corresponding counts were 19 and 5. The live 500% sequence was 0, 2, 18, 36, 54, 68, 87, 98 and 100 percent. The measured CSS width matched the reported fraction, with completion after reveal.
- The same checks held a raster response and verified a stationary fill. Splitting the returned PNG in half gave 50% on both builds. Six of nine reusable tiles showed 66% during drag. Native retries, cancellation, a 401, Fit and cached return passed. Staged overview, preparation and 92-sheet revisit tests passed. Split View and layer tests passed staged and live. Staged workspace navigation and 35 markup tools passed. FastAPI Edge passed upload through approval and a separate 400% margin check.
- `node --test tests/*.test.mjs` passed 76. Cloud npm test and the isolated suite passed 42 each. Offline npm ci, npm run build and syntax passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 70 in 43.845 s with 69 passes and one GnuPG skip.
- Over 1,100 files four viewer files changed and 205 versioned assets were added. Only the PDF.js API and worker differed within the renderer directory. The initial live hash check returned the previous browser-pdf.mjs. After propagation all 17 SHA-256 values matched production `b74ee91d`, and `node cloud/erp-smoke.mjs` passed 15 groups. Drawing tests used synthetic PDFs and locally served data with published viewer files. No private drawing or direct Bluebeam comparison. The fractions reflect work completed, with variable cost per operator.

## Revit setup and recovery — 2026-12-16

- `node --test tests/*.test.mjs` passed 76. `npm.cmd --prefix cloud test` and the isolated cloud suite passed 42 each. Offline npm ci, npm run build, module syntax and the local FastAPI Edge workflow passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 70 tests in 44.184 s, 69 passed and one skipped. The browser runner used the existing Playwright package on PYTHONPATH.
- Staged and live `node cloud/sheet-naming-smoke.mjs PATH_TO_DIST` passed all eight groups with synthetic PDFs, a local Worker and simulated desktop replies. Edge downloaded the identical 67,877-byte archive after a session denial. Checked the five steps, 390 px layout, year selection, project wait, cancellation, blocked access, busy, empty sheets, outdated add-in, missing and wrong projects, title conflicts and exact linked target on retry.
- Staged and live `node cloud/revit-pick-smoke.mjs PATH_TO_DIST --listener` and `node cloud/smart-sync-smoke.mjs PATH_TO_DIST` passed with separate .NET 10 synthetic listeners. The older Smart Sync test timed out on both baseline and candidate because Pan ignores saved pins. Selecting the Select tool first restored the check.
- Compared all 1,305 baseline files. Three changed and one module was added. Production `85a01ec5` matched 18 public SHA-256 values. `node cloud/erp-smoke.mjs` passed 15 groups including unauthenticated ZIP denial. The authorized download used a local fixture. No real employee installation, Windows protocol execution, native Revit session or private project was used.

## Compact Revit download dialog — 2026-12-16

- Staged and live Edge runs of `node cloud/sheet-naming-smoke.mjs PATH_TO_DIST` measured a centered 398 × 54 px button in a 448 px dialog and 322.8 × 54 px at a 390 px viewport. The five steps were hidden initially, opened manually and expanded on successful download. A simulated expired session kept them closed. The byte comparison used a local authenticated Worker fixture. The picker smoke passed staged and live. No native installation or project was used.
- `node --test tests/*.test.mjs` passed 76, both Cloud suites passed 42 each, and syntax, offline npm ci, build and local FastAPI Edge passed. Python unittest discovery ran 70 tests in 46.136 s with one skip. Two of 1,306 files changed. Production `5111b5ad` matched 18 public SHA-256 values and passed all 15 ERP smoke groups.


## Employee demo, prepared A-101 sheet (2026-12-16)

Desktop Edge with the local Pages bundle for 5111b5ad, Miniflare and a synthetic one-page 1200 × 760 drawing. Four catalog clicks took 176, 175, 179 and 179 ms to show the prepared image (mean 177.25 ms, rounded to 0.18 s for the demo). Each run used a separate browser context. Timing started at the catalog link click and ended after a visible prepared image had decoded and two animation frames had elapsed. The measurement excludes upload, preparation, WAN latency and the time to sharp detail. It does not establish an opening time for employee PDFs.

Two local browser sessions exercised follow, assignment, mentions, reactions, completion and reviewer approval. The demo uses a sample ChatGPT reply, a local ERP frontend with fixture data and intercepted Live Bridge responses for A-101. No native Revit sheet or employee production session was opened.

## Local checks before GitHub synchronization — 2026-12-17

- On Windows with Python 3.12.10, `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 70 tests in 90.353 s. 69 passed and the encrypted backup test skipped because GnuPG was unavailable on the test PATH.
- With Node 24.18.0, `node --test tests/*.test.mjs` passed 76 of 76 and `npm.cmd --prefix cloud test` passed 42 of 42. `node --input-type=module --check` passed with web/workspace.js on stdin.
- `.venv/Scripts/python.exe -X utf8 scripts/browser_smoke.py` passed on loopback with Playwright on PYTHONPATH and CHROMIUM_PATH set to Edge. The first launch failed inside the sandbox. The retry completed the synthetic upload, markup, assignment, notification, correction and approval workflow.
- `git diff --cached --check origin/main` reported trailing blank lines in cloud/folders.mjs and web/pdf-dimensions.mjs. Source files were preserved for synchronization. No production, native Revit or performance checks ran in this pass.

## Sheet performer as default assignee — 2026-12-18

- `node --test tests/*.test.mjs` passed 80/80, `npm.cmd --prefix cloud test` passed 42/42 and the workspace module syntax check passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 71 in 61.438 s, 70 passed and one GnuPG test skipped on the default PATH. PDFium sometimes grouped an initial's dot into another row. The synthetic stamp regression now covers that case. The isolated npm build succeeded after fetching missing dependencies from the registry.
- `node cloud/performer-smoke.mjs PATH_TO_DIST` used Edge, PDF.js, the packaged Pages Worker, a local SQLite fixture and five synthetic Cyrillic sheets. It observed two range reads across two page loads, no full original request, and one confirmed correction to the expected ID. Checked delayed text, manual choice, No assignee, reload, distinct sheets, an empty row beside two other names, two eligible people with the same initial and name, an excluded person, and multiple imported findings. No production account or real drawing was used.
- Staged navigation, markup, ChatGPT and sheet naming smokes passed, including five screen sizes and 35 drawing tools. `scripts/browser_smoke.py` passed on loopback FastAPI and Edge. With both scale and ChatGPT cases enabled the first `reaction-smoke.mjs` run counted one remote shape on both baseline and candidate. The test now waits for the preceding sketch to clear before importing findings. The combined Miniflare test passed, including the original zero-remote-preview checks, assignment, editing and reload. A diagnostic rerun also hit a transient mobile comment timeout before the complete pass.
- Pages `541a8b26` passed all 15 groups of `node cloud/erp-smoke.mjs`. Thirteen public file hashes matched the candidate. Performer, navigation, markup, ChatGPT and sheet naming smokes passed with `--live` and synthetic API responses. This checks the published viewer with local drawing data. Production employee assignment, OCR and fidelity on private Revit exports remain untested.

## Completed cards in Corrections — 2026-12-18

- `node cloud/approval-queue-smoke.mjs PATH_TO_DIST` reproduced 01, 02, 03 after approving 01 on Pages bundle `541a8b26`. The staged viewer and `--live` on `472e3bf9` showed 02, 03, 01 after one approval and 03, 01, 02 after two. Edge checked the computed green background on selected and unselected Done cards, remaining work, the reviewer at 1360 px and the assignee's My markups, Approved and Assigned to me at 375 px. The packaged Worker and synthetic database handled all drawing requests locally.
- `node --test tests/*.test.mjs` passed 80/80 on the isolated release sources. A concurrent markup-motion test initially lacked its geometry export in the shared tree. The shared rerun passed 83/83 and `npm.cmd --prefix cloud test` passed 44/44. Both workspace module syntax checks passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 71 tests in 63.812 s with 70 passes and one GnuPG skip.
- All 12 sampled public file hashes matched. The release version of `cloud/erp-smoke.mjs` passed 15 groups. `cloud/layer-smoke.mjs` and `cloud/markup-smoke.mjs` passed against staged and public assets, including 35 tools. No employee login or production drawing was used.

## Sidebar markup navigation — 2026-12-18

- `node cloud/markup-motion-smoke.mjs PATH_TO_DIST` and `--live` sampled the viewport every animation frame in Edge at 1440 × 900 with 24 synthetic sheets. On Pages `11fa1488` a same-sheet click reached the pin at 331 ms (20 frames), sheet 1 to 3 at 693 ms (42 frames), and 3 to 24 at 812 ms (46 frames). The captured center error was 0.71 CSS px in each case. The staged times were 325, 691 and 816 ms. These are single observations from click to final viewport position. They exclude time to sharp detail and private drawing or WAN performance.
- Checked intermediate sheets before zoom, a delayed correction read, no new fit requests for distant intermediate pages, wheel interruption, rapid retargeting, a rotated sheet and single-page restoration. Reduced motion reached the pin in the first frame. No API writes. Workspace navigation at five sizes, 35 drawing tools and the split-view smoke passed on candidate and live assets. The prior split-view test counted a performer lookup when selecting Arrow. The same failure occurred on the prior `472e3bf9` bundle. The check now verifies that primary range read separately before requiring zero split-view reads at fit.
- `node --test tests/*.test.mjs` passed 83/83 and `npm.cmd --prefix cloud test` passed 44/44 in the shared tree. The isolated Pages build and 42/42 isolated cloud tests passed. Workspace module syntax passed on both. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 71 in 64.164 s with 70 passes and one GnuPG skip on the default PATH. `scripts/browser_smoke.py` passed the local two-role workflow in Edge. The matching release version of `cloud/erp-smoke.mjs` passed 15 groups on production. No production employee or private drawing was used.

## MGL Review Studio — 2026-12-18

- The shared tree passed `node --test tests/*.test.mjs` (83/83), `npm.cmd --prefix cloud test` (44/44) and the workspace module syntax check. The first shared test run encountered a concurrent unfinished markup motion export. The rerun passed. The isolated source build passed 80/80 JavaScript tests and 42/42 cloud tests. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 71 tests in 64.341 s in the isolated copy after including the performer fixture. 70 passed, GnuPG was unavailable on the default PATH. `scripts/browser_smoke.py` passed in Edge on loopback.
- After two other releases, the final distribution was checked against `11fa1488`. All 16 sampled production hashes matched `fca067b7`. The Edge login check at 320, 390 and 1440 px confirmed a single-line product heading, a 64 px mark and no horizontal overflow. `cloud/erp-smoke.mjs` passed 15 groups including the production desktop and mobile handoff through Login with System to the ERP heading. `workspace-navigation-smoke.mjs` and `catalog-move-smoke.mjs` passed staged and with `--live` using synthetic API data for the catalog, drawing and renamed folder titles. No private drawings or employee credentials were used.

## Multiple markups in one task — 2026-12-18

- `node --test tests/*.test.mjs` passed 83/83 and `npm.cmd --prefix cloud test` passed 44/44. The workspace module syntax checks passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 72 tests in 75.540 s, with 71 passes and one GnuPG skip on the default PATH. The six focused Python markup tests passed including a three-annotation PDF export and an identical original. The isolated npm install and build succeeded. The local FastAPI Edge browser workflow passed.
- `node cloud/task-markups-smoke.mjs PATH_TO_DIST` used Edge, a packaged Pages Worker and a local SQLite fixture. One submission created one issue for a pin, cloud and arrow, all numbered 02. The test verified labels, undo, redo, recovery, a refused request, retry, cancellation, an unrelated draft, a recipient edit and reviewer reload. A 390 px viewport accepted consecutive pins. Worker tests covered one work item and notification, version conflicts, access controls, bad destinations, nested shapes and the 50-mark limit.
- Staged motion, approval queue, layer output and multi-user Miniflare reaction tests passed. The final bundle was based on `fca067b7`. All 17 sampled public file hashes matched `d76e4a62`. The production ERP smoke passed 15 groups. Task, approval queue, performer and 35-tool markup smokes passed with published assets and synthetic drawing data. No production employee assignment, private drawing or real-device touch test was performed.

## Draft visibility on the sheet — 2026-12-18

- `node --test tests/*.test.mjs` passed 83/83, `npm.cmd --prefix cloud test` passed 44/44, and the module syntax check, isolated npm build and local FastAPI Edge workflow passed. `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 72 tests in 59.705 s with 71 passes and one GnuPG skip. A separate attempt using Git for Windows GnuPG failed at test key generation.
- Edge verified all 35 tools, an edge pin, zoom, rotation, a closed editor, print exclusion, undo, cancellation, reload, pending submission, rejection, retry, an unrelated draft and recipient edits. The first 29-finding test clipped a widened Draft label at the viewport edge. Centering it on the anchor fixed the check. Staged layer, motion and multi-user Miniflare tests passed, including the other viewer's temporary sketch, withheld comment, published replacement and screenshot reply.
- All 17 sampled public file hashes matched Pages `db088f92`. The production ERP smoke passed 15 groups. The markup, task and ChatGPT browser tests passed again with `--live` using the scoped build's tests and synthetic local drawing data. No production drawing writes, employee login or physical phone test.

## One task across PDF sheets — 2026-12-18

- `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 73 tests in 50.598 s. 72 passed and one GnuPG check was skipped. `node --test tests/*.test.mjs` passed 84/84 and `npm.cmd --prefix cloud test` passed 45/45. Module syntax from stdin, isolated `npm.cmd run build`, the FastAPI browser workflow and `git diff --check` passed.
- A five-sheet PDF with 2, 1, 1, 5 and 1 marks produced one assignment and one notification. Local export had the expected annotation count on each page and the original PDF remained byte-identical. Edge confirmed direct continuous drawing, one recipient, undo, redo, reload, retry after a failed write, individual labels, thumbnail counts, one My work card, direct sheet and mark navigation, and an edit that moved the first mark to sheet 2. The downloaded layered PDF had one markup overlay on each of five pages. Approval previews switched both PDFs and changed marker counts per sheet.
- The first short-window check found the assignment control below a wrapped toolbar. Sizing the panel with the measured toolbar resolved it. The member test found that a recipient-less account could not save an independent note. Automatic independent mode for those accounts passed the retest. Edge covered 320 to 1,440 px layouts, 35 tools, layer export and print, performer suggestions, motion, independent and imported drafts, and two-user Miniflare collaboration.
- All 17 sampled public hashes matched Pages `5951be48`. `node cloud/erp-smoke.mjs` passed 15 production groups. The task and approval browser tests passed again with `--live` using the published viewer and a local packaged Worker. No production employee assignment, private drawing, physical phone or 500-mark interactive stress test.

## Compact task editor — 2026-12-18

- `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 73 tests in 64.423 s with 72 passes and one skipped GnuPG check. `node --test tests/*.test.mjs` passed 84/84 and `npm.cmd --prefix cloud test` passed 45/45. The source and staged modules passed syntax checks. The FastAPI browser workflow and `git diff --check` passed.
- Edge verified exactly three visible buttons and one text entry in the default task form, including 320 × 568 and 390 × 900 browser viewports without panel overflow. Options preserved labels, deadline and priority after closing and reload. The text and hyperlink tools exposed their input directly. The five-sheet task, assignment retry, export, approval, independent markups, layer, performer, split-view, navigation, ChatGPT import and multi-user Miniflare tests passed.
- All 17 sampled hashes matched Pages `77ab3da5`. The production ERP smoke passed 15 groups. The task and approval tests passed with `--live` against the public viewer with synthetic API requests on the local packaged Worker. No actual employee assignment or physical mobile keyboard test.

## Individual notes in a PDF task — 2026-12-18

- `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 73 cases in 55.930 s with 72 passes and one GnuPG skip. `node --test tests/*.test.mjs` passed 85/85. `npm.cmd --prefix cloud test` passed 45/45. Source and staged workspace modules passed syntax checks. The isolated cloud build, FastAPI browser workflow and `git diff --check` passed.
- Edge ran `node cloud/task-markups-smoke.mjs PATH_TO_DIST` on five synthetic sheets. A single assignment retained ten marks with five distinct Mongolian notes on sheet 4. Verified selection from canvas and picker, notes after draft reload and retry, editing the selected published note, multiline text, an unbroken 720-letter string, independent drawing text, single mark, layered export, and grip dragging, keyboard adjustment and persistence. Initial 320 × 568 overflow of 71 px was resolved. The default editor fitted both 320 × 568 and 390 × 900 with three buttons.
- Candidate checks also covered navigation, movement, performer, the 35-tool markup suite, layers, split view, ChatGPT import and approval. The Miniflare two-user reaction smoke timed out on follow zoom during concurrent browser runs and passed on a separate rerun.
- All 18 sampled file hashes matched Pages `a4212c62`. `node cloud/erp-smoke.mjs` passed 15 groups. Task and approval queue tests repeated with `--live` using public viewer assets and a local packaged Worker with synthetic identities. No production employee assignment, private drawing or physical phone keyboard test.

## Removing a published mark — 2026-12-18

- `.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v` ran 74 cases in 61.553 s with 73 passes and one GnuPG skip. `node --test tests/*.test.mjs` passed 85/85 and `npm.cmd --prefix cloud test` passed 46/46. Source and staged syntax checks, isolated build, second build hash comparison and `git diff --check` passed.
- Edge `node cloud/task-markups-smoke.mjs PATH_TO_DIST` verified a non-owner creator withdrawing one of seven marks, cancellation, scope-specific confirmation, stale selection conflicts, keyboard and canvas targeting, a retained task after reload, recipient visibility and separate whole-task removal. At 390 px, removing the second mark on sheet 4 left the other sheets intact. Cloud and FastAPI tests exercised version checks, permissions and promotion of the next mark.
- Passed the FastAPI browser flow, 35-tool, layer, navigation, approval and Miniflare two-user checks. The local work conversation smoke initially searched for a standalone number in the sheet field. Updating the assertion to the displayed Sheet 2 label allowed the two-user test to complete through screenshots, approval and live withdrawal.
- Pages `0b392e4d` initially returned a different workspace.js hash. The repeat matched all 18 public samples. `node cloud/erp-smoke.mjs` passed 15 groups. The task and approval queue browser tests passed with `--live`. They used published viewer files and a local packaged Worker. No production task or employee data was modified. No physical phone was tested.

## Free-tier browser rendering — 2026-12-21

Workstation: Windows 11, 20 logical processors, 32 GB RAM, Microsoft Edge via Playwright 1.66.1. All data is synthetic; no client drawing was used. The Worker ran in-process (`browser-prepare-smoke.mjs`, `zoom-scroll-bench.mjs`) or in Miniflare 5 workerd (`pdf-versions-smoke.mjs`). Simulated latency is applied per original-PDF read and is not a WAN measurement.

**Browser-side preparation.** `MGL_PREPARE_BENCH=20,30000 node cloud/browser-prepare-smoke.mjs`: 23 sheets (20 A1 sheets with 30,000 vector lines each plus 3 title-block sheets), 6.7 MiB PDF.

| Step | Result |
|---|---:|
| Prepare 23 sheets (2048 px overview, thumbnail and name) and open | 8,260 ms (359 ms per sheet) |
| Sharp detail tiles after 8 zoom steps | 105 ms |
| Reload, zoom 8 steps and change sheet from the local copy | 257 ms, 0 original reads |

**Zoomed navigation A/B.** `node cloud/zoom-scroll-bench.mjs .wrangler/remove-marks-1218/pages/dist cloud/dist SHEETS 30000 LATENCY`. The baseline is the live Pages bundle before this change; the candidate is this build. Both start from identical prepared sheets. Each run opens the drawing, zooms 4 steps and visits every sheet until its first detail tile is painted. "Warm" reloads the same tab.

| Sheets / latency | Build | Cold total | Warm total | Median per sheet | Original requests cold / warm |
|---|---|---:|---:|---:|---:|
| 12 / 40 ms | baseline | 3,829 ms | 3,661 ms | 296 ms | 20 / 20 |
| 12 / 40 ms | candidate | 2,975 ms | 2,821 ms | 229 ms | 4 / 0 |
| 24 / 120 ms | baseline | 10,244 ms | 10,190 ms | 366 ms | 39 / 39 |
| 24 / 120 ms | candidate | 6,035 ms | 5,637 ms | 233 ms | 4 / 0 |

On the candidate, the cold visit's 4 requests include the one-time full download. After that the member reads nothing from the server. The benefit grows with latency and sheet count. Single runs, no p95: treat these as indicative.

**Not measured:** real Revit PDFs over 100 MiB, real office WAN latency, low-memory laptops and phones, GPU or compositor memory. `cloud/pdf-complexity-smoke.mjs` still renders a 125,001-operation sheet through PDFium WASM, with first-visible time 1,036 ms against the baseline's 1,016 ms.

## Free-plan uploads and faster preparation — 2026-12-21

Same workstation (20 logical processors, 32 GB RAM, Edge via Playwright 1.66.1). Data is synthetic. Single runs; treat as indicative.

**Overview renderer** (2048 px overview of a heavy A1 sheet with 20,000 vector lines, scratch probe):

| Renderer | Time per sheet |
|---|---:|
| PDF.js, one at a time (includes PNG encoding) | 207 ms |
| PDFium WASM, one worker (render only) | 87 ms |
| PDFium WASM, four workers in parallel | 26 ms effective |

**Overview encoding.** Edge encodes WebP losslessly at quality 1 (0 differing bytes after decoding).

| Sample | PNG | Lossless WebP |
|---|---:|---:|
| Canvas probe, dense lines | 2,653 KB | 312 KB |
| Canvas probe, drawing with text and colours | 1,945 KB | 616 KB |
| PDFium-rendered heavy A1 sheets (same pixels) | 2,422 KB | 1,232 KB |

**Browser preparation.** `MGL_PREPARE_BENCH=20,30000 node cloud/browser-prepare-smoke.mjs`, 23 sheets, 6.7 MiB PDF:

| Version | Total | Per sheet |
|---|---:|---:|
| Before (PDF.js, serial) | 8,260 ms | 359 ms |
| PDFium pool, PNG | 3,007 ms | 131 ms |
| PDFium pool, lossless WebP | 3,676 ms | 160 ms |

**Upload to open drawing A/B.** `node cloud/upload-bench.mjs .wrangler/free-tier-1221/pages/dist cloud/dist 20 36 40`: 20 heavy A1 sheets, 40.5 MiB PDF, simulated 40 Mbit/s shared uplink with 60 ms per request. Timed from pressing Upload in the batch dialog until the drawing's first sheet is visible. The baseline is the previous live release, which uploads first and then prepares on opening.

| Build | Upload dialog done | Drawing open |
|---|---:|---:|
| Baseline | 9,493 ms | 26,789 ms |
| Overlapped upload and preparation, PDF.js + PNG | 18,974 ms | 19,277 ms |
| Final: overlapped, PDFium pool and lossless WebP | 14,837 ms | 15,054 ms (−44%) |

With fast preparation, the remaining time is mostly the uplink: the PDF plus the overview images.

**Zoomed navigation** (`zoom-scroll-bench.mjs`, 24 sheets, 120 ms latency) is unchanged by this release: 5,849 ms cold and 5,694 ms warm, against 5,906 / 5,594 ms on the previous release and 10,321 / 10,254 ms on the original build.

## PDFium worker pool for zoom tiles — 2026-12-21

Same workstation. Run with `node cloud/zoom-scroll-bench.mjs .wrangler/free-plan-1221/pages/dist cloud/dist SHEETS 30000 LATENCY`. Baseline is the live release `b3a82a5d` (PDF.js detail tiles, one at a time on the main thread); candidate is the PDFium tile pool (3 workers on this machine). Each sheet is timed until its whole zoomed viewport is sharp. Single runs.

| Sheets / latency | Build | Cold total | Warm total | Median per sheet | Original requests cold / warm |
|---|---|---:|---:|---:|---:|
| 24 / 120 ms | baseline | 5,931 ms | 5,570 ms | 233 ms | 4 / 0 |
| 24 / 120 ms | candidate | 4,096 ms | 3,808 ms | 150 ms | 3 / 0 |
| 12 / 40 ms | baseline | 3,174 ms | 2,861 ms | 233 ms | 4 / 0 |
| 12 / 40 ms | candidate | 2,121 ms | 1,953 ms | 150 ms | 3 / 0 |

Zoomed navigation is about a third faster, and the main thread no longer rasterizes tiles. Against the original server-renderer build (10,321 ms cold for 24 sheets) the total gain is about 60%. Not measured: smaller CPUs, real Revit sheets, and frame times during continuous panning.

## PDF list columns and row menu — 2026-12-29

Functional checks only. List load time and D1 cost were not measured. The document list now reads the uploader, size and rename count for each PDF, so measure it on a large project before release.

- `cd cloud && npm test`: 49/49. `node --test ../tests/*.test.mjs`: 92/92. `python -m unittest discover -s tests`: 74/74.
- `node embed-catalog-smoke.mjs dist` and `node catalog-move-smoke.mjs dist` passed in Chrome with synthetic data.
- `python scripts/browser_smoke.py` passed against the local pilot.
