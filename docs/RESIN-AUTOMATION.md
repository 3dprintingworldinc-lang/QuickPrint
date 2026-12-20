# Resin order automation: implementation and qualification

This branch implements paid resin-ticket intake, local headless preparation,
validated GOO capture, and durable preparation-evidence synchronization with
PrintByLayr. Every captured resin slice remains `printReady: false` and
`printerCompatible: false`; resin production tickets cannot enter the generic
filament preparation or printer dispatch paths.
The separate qualified resin path conditionally authorizes one explicitly
confirmed SDCP run at a time, with current portal qualification and the local
dispatch switch enabled. See the [production steps](RESIN-PRODUCTION.md).

The companion portal changes are available in the private
[PrintByLayr draft PR #15](https://github.com/3dprintingworldinc-lang/printbylayr/pull/15).
They have not been migrated or deployed to the production portal. See
[production API source and setup](PRINTBYLAYR-PRODUCTION-INTEGRATION.md) for the
private-source test setup and deployment boundary.

## Working connection path

For a client without desktop interaction, use the
[HTTP sequence, long-request client and recovery rules](RESIN-HTTP-AUTOMATION.md).

1. Deploy and configure the reviewed portal production API before connecting a
   live studio. In QuickPrint, open **Inputs -> Connect PrintByLayr -> Use machine
   API**, enter the HTTPS portal origin and separately scoped production machine
   token, and choose whether to send validated slice receipts automatically.
2. The production connector pages through paid resin tickets awaiting preparation.
   Downloads recheck the ticket version/fingerprint and record the source hash.
   Original model data, approved specifications, portal identity/version, units, requested
   scale/dimensions, support instructions and part count stay with the local job.
   Imported models are limited to 100 MiB; signed download links are not retained.
3. Configure PrusaSlicer and UVtools paths and reviewed named resin/profile slots
   in **Settings -> Resin model preparation**. Select a slot for each ticket and
   resolve its requirements. For STEP/STP, configure FreeCAD and **Set up CAD
   transfer audit**, then confirm embedded units and **Prepare STEP geometry**.
   Use **Measure model**, then keep its current size,
   choose a uniform numeric factor or set one source-axis dimension in mm.
   Declared mm/in/m units are converted explicitly. Confirm the chosen plan;
   customer free-text sizing is not interpreted automatically.
4. **Slice resin model** evaluates the profile's explicit orientation candidates,
   generates supports/pad according to the preset, exports SL1, converts to GOO,
   applies reviewed target parameters, validates every GOO layer and runs the six
   configured UVtools issue checks. The first candidate with no reported issues
   is retained. If none passes, the candidate with the fewest reports remains
   visible for review. **Plate copies and spacing** optionally requests up to
   500 source instances, bounded by the target's remaining units. The engine
   reports the actual fit and proves every copy's final raster, including native
   supports/pad. All results preserve source/profile/tool/artifact hashes.
5. A validated, issue-free capture can be sent as `record_slice` preparation
   evidence through the durable outbox, manually or automatically on a connector
   poll. This records hashes and target metadata, not raw GOO bytes, approval for
   printing, or a completed order. Requested parts remain separate from file runs.
6. After physical calibration outside the app, use **Review production
   qualification** to confirm the exact studio binding, declare each whole source
   instance as one ordered unit and approve the verified plate plan. Enable qualified resin
   dispatch locally, then confirm readiness for each individual run. Matched
   printer task/file completion and an operator count feed durable portal
   writeback; remaining units require separate starts. A remainder smaller than
   that plate reopens preparation for a smaller capture, fresh receipt and approval.
7. Use **Reopen preparation** to withdraw a queued approval before revising
   sizing/profile settings, once physical evidence is resolved. Counts and run
   history remain. Studio QC can explicitly authorize a separate replacement
   target; use **Review current target -> Prepare replacement target** to adopt
   it locally before revision/new approval. Machine credentials cannot increase
   that allowance.

The legacy OAuth/PKCE MCP input remains available. It uses read tools and the
portal's broad `studio` consent; its newest-100-jobs window remains a limitation
of that legacy API. The new production connector uses a dedicated machine token,
pagination and separate preparation permissions. Credentials use QuickPrint's
protected credential store. Downloads stay on the configured HTTPS portal origin,
refuse redirects and never receive the API bearer token.

## Preparation and synchronization boundaries

The completed local headless pipeline used **PrusaSlicer 2.9.7 + UVtools 7.1.2**.
A small synthetic verification selected 234 layers after rejecting an orientation
with one island. A separate 15120 x 6230 probe produced eight layers with zero
reported issues. The independent GOO reader also validated the actual 1344-layer,
218,451,945-byte native SatelLite export. These are file/software observations;
none was a qualified physical production print. Reproduction commands, profile
schema, unit rules, resource bounds and observed hashes are in the
[headless resin engine guide](HEADLESS-RESIN-ENGINE.md).

The owned STEP cylinder also passed the two-reader CAD audit, preserved its
large-offset assembly coordinates through one shared translation, and resized
from 3 mm to a 6 mm source-Z target. The original verification orientations
remained held on resin-trap reports. A copied profile changing only orientation
to `(45,15,0)` produced 309 layers with zero reports across all six checks.
That file remained unqualified; see the [CAD reproduction/evidence](RESIN-CAD.md#reproduce-a-file-only-verification).

Up to 32 named profile slots keep separate reviewed printer/resin settings while sharing
provider executables and the timeout. Profile customization edits material,
layer height, exposure/motion/PWM, support/pad policy and orientation candidates.
Saving creates validated managed JSON/INI copies and updates only the selected
slot's path; original files and other slots are preserved. **Bound local printer**
selects an existing SDCP printer UUID; printer model, geometry and mirrors remain
in the reviewed profile. Each new
profile fingerprint requires qualification for its actual printer/resin use.

Source bytes remain unchanged while a separate normalized millimetre STL embodies
the numeric sizing plan. The engine and service check its hash, bounds, triangle
count and float32 representation independently. Exact Z -> X -> Y candidate
extents must fit the strict zero-origin rectangular SLA bed and maximum height.
STEP/STP uses a separate clean native transfer audit, per-solid FreeCAD
tessellation and independent closed-mesh/CAD bounds/volume checks before sizing.
Embedded CAD units convert to mm once; source bytes and assembly placements are
preserved. See [CAD preparation](RESIN-CAD.md) and
[model sizing](RESIN-SIZING.md) for the mesh subset, limits and 6 mm reproduction.

Without a plate request, the engine retains its single-source-instance path.
With a plate request, `modelCopiesPerRun` is the actual verified fit, never the
requested upper bound or a disconnected-component count. The operator declares
that each whole source instance represents one order unit. A single native
indexed-3MF reference measures the full support/pad footprint; deterministic
placements use integer-pixel translations. The plate GOO is built directly from
exact reference grayscale images, with matching layer schedules and physical
settings. The layout 3MF is retained as provenance, without a second native
slicing pass. Independent verification reconstructs the whole final file byte
for byte, checks its exact all-layer grayscale union, margins and separate
footprints, then runs all six issue checks on that actual file. No grayscale
tolerance or Prusa `--duplicate` overflow behavior supplies the count. Earlier
packed receipts lacking the current method require preparation again.

Real PrusaSlicer 2.9.7/UVtools 7.1.2 preparation produced 20 of 20 requested
synthetic cubes, 60 layers and zero reports from all six issue checks with
supports/pad explicitly disabled in a copied profile. The unchanged supported
profile produced three of three copies at `(30,15,0)`, 234 layers and zero
reports. The owned STEP cylinder passed the actual CAD-to-slice service flow
with 20 copies, 60 layers and zero reports; core download verification passed
before and after service reload. The source STEP stayed unchanged, embedded
units converted once, dispatch remained disabled and no physical runs existed.
These current-method results replace the earlier native packed-export probes
that were held for non-equivalent rasters. Original files were preserved; all
captures remain unqualified. See
[plate proof and native evidence](RESIN-PLATES.md).

Each approved plate needs a new readiness confirmation. An identified completed
run plus the operator's count can contribute from zero through its approved
number of units; failed/cancelled/not-started runs contribute zero. For a
20-unit target on six-copy plates, confirmed production can proceed as
6 + 6 + 6 + 2. The last two require a smaller capture, fresh device-bound receipt
and approval after the portal confirms the preceding run and releases the old
preparation. Printed counts do not grant QC acceptance.

The outbox durably saves each operation UUID, expected ticket version and exact
body before transmission. Lost responses and restart recovery replay those same
values. New, unsent slice evidence is checked against current local source/output
hashes; attempted operations remain available for exact replay even if local
files later change. Conflicts block later evidence for the same portal job.
Definite conflicts/rejections, and held operations that were never sent, can be
dismissed locally with a recorded reason. An attempted operation with an uncertain
remote outcome requires reconciliation; dismissal is not a rollback of portal
state. The portal separately controls current qualification and preparation
approval. The run manager obtains fresh server authority before transfer and
again after upload, and binds each acknowledged start to its own SDCP task and
filename. A missing/uncertain physical start acknowledgement is held without
hardware retry, including across restart.

Withdrawal clears only the current preparation approval and requires a new
approval operation after review. It preserves the frozen order, payment, current
target, all counts and run ledger. After a completed target fails studio QC,
explicit `replacementQuantity` from zero through the original quantity creates a
new target/cycle. Zero authorizes finishing-only work; positive targets need new
local target review/adoption, approval and individually confirmed runs. Adoption
archives old counters and clears old local plan holds without requiring an
intact previous slice/profile, writing to the portal or qualifying hardware.
Current-target progress and
lifetime machine totals remain separate. Neither withdrawal nor replacement
authorization grants quality acceptance.

SatelLite 1.0.2.18 exposes evaluation, repair and hollowing CLI flags, but no
supported unattended slicing/export CLI was established. Synthetic probes exited
0 without output while a user-owned instance was running; singleton forwarding
remains a possible confounder. The experimental adapter rejects missing output
as `SATELLITE_NO_OUTPUT`. Native DLL command names do not establish a public SDK.
See [SatelLite deconstruction](SATELLITE-DECONSTRUCTION.md).

## End-to-end process map

See [exact mesh repair and source preservation](RESIN-MESH-REPAIR.md) for the
mandatory pre-slice topology gate, its resource bounds and the explicit
source-bound order repair workflow. Native automatic repair cannot establish that
the submitted geometry survived unchanged.

| Stage | Implemented and observed | Remaining work |
| --- | --- | --- |
| Paid intake | Scoped paginated production client; frozen ticket/version identity; private-model hash; deduplication | Live portal deployment/token and actual paid-order verification; larger-model policy |
| Units and sizing | mm/in/m conversion; measured source axes; explicit uniform factor or one-axis target; normalized input hash/bounds | Resolve free text and unsupported nonuniform/complex CAD changes |
| Mesh/solid policy | Mandatory closed-mesh audit; explicit exact duplicate/winding repair with source-face accounting and unit normalization; source-bound STEP audit/tessellation; preserved originals and derivative proof through production | General healing, non-solid/void-shell CAD, self-intersection and cavity/drain-hole/wall certification |
| Hollow/drain requests | [Controlled native workflow, HTTP API and desktop recipe review](RESIN-HOLLOW-WORKFLOW.md); source/profile-bound plans, frozen native commands, body/final raster audits, prior support regions, unmasked drain checks and exact hollow plate replication through existing portal receipts | Physical qualification; general complex-void certification outside the encoded audit contract |
| Orientation/supports | One to four explicit rotations; configurable supports/pad; exact native-reference raster replication, complete-byte rebuild and all six checks on the derived plate | Customer support/finish requirements, physical support strength and qualification; integrity mismatches stop preparation |
| Slice/export | Callable Prusa SLA -> SL1 -> UVtools GOO; full bounded GOO-layer validation; target parameter checks | Printer/firmware/resin calibration, image handedness and dimensional acceptance |
| Profile customization | Up to 32 named slots; managed copies; constrained material/exposure/motion/support/orientation editing | Qualification of each edited profile; no inference of safe resin values |
| Evidence synchronization | Durable slice/approval/start/result operations; exact UUID/body/version replay; optional automatic slice receipts | Deploy portal migration/API, provision scoped token and qualified bindings, verify live reconciliation |
| Printer LAN | Conditional qualified resin run path; current server authority, local opt-in, per-run readiness, owned task/file identity; real read-only V1.5.6 calls | Actual upload/start/control and printer/resin/profile qualification; generic resin dispatch stays blocked |
| Wash/cure/support removal | Requirements and portal production states remain available | Machine/operator evidence for the actual post-processing operations |
| QC/delivery | Studio-authorized bounded replacement targets; distinct current/lifetime print totals; finishing-only zero targets | Actual inspection, post-processing and acceptance/delivery evidence; no automatic QC credit |

Read-only SDCP implementation calls succeeded against the actual printer. No
upload, remote start, pause, resume or stop was performed on that printer.
Protocol fixtures cover those operations but do not qualify hardware. Firmware
reports 218.88 x 128.88 x 220 mm, while the native target/export uses
211.68 x 118.37 x 220 mm. That geometry conflict remains unresolved; see
[SDCP integration](SDCP-INTEGRATION.md#observed-geometry-discrepancy).

## Validation and production readiness

Local checks cover ticket eligibility/metadata, bounded model downloads,
credential protection, receipt deduplication/restart recovery, production paging,
actual private portal server transactions, durable outbox replay/conflicts,
source/output identity, provider failures, profile constraints, cancellation,
conditional resin permits, verified multi-copy plates and partial-remainder
recapture, separate starts and exact physical-evidence
writeback after lost replies. Browser and Windows development-desktop checks cover
the local workflows. Hardware tests use fixtures except for the separately
recorded native slice exports and read-only printer observations.

Use the linked engine and SDCP guides for reproducible checks and evidence.
Successful software tests, clean issue reports and a confirmed portal receipt
remain distinct from physical qualification, printing, post-processing, QC and
customer delivery. Live portal deployment/token setup and qualification of the
specific printer/firmware/resin/profile combination are still required.
