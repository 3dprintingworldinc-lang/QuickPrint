# PrintByLayr production API source and tests

QuickPrint's `production` connector targets the scoped `/api/production`
integration in the private `3dprintingworldinc-lang/printbylayr` repository. The
reviewable source is [draft PR #15](https://github.com/3dprintingworldinc-lang/printbylayr/pull/15).
The pushed portal branch is
`codex/quickprint-production-api`, commit
`abca40f9318d28f74d50d2fa6d364996b571528c`, incorporating main commit
`e7f7c3474a2fe2faa37f12eb560bd4de58aaefb2`.

No portal migration or production deployment has been performed. The private
portal checkout and local patch remain ignored workstation evidence under
`integrations/`; they are not distributed with QuickPrint. Do not add the nested
repository as a gitlink or copy private portal source into a public repository.

To run the actual-server contract tests, authenticate Git with the private portal
repository and materialize the reviewed commit in a separate private directory:

```powershell
git clone https://github.com/3dprintingworldinc-lang/printbylayr.git <private-checkout>
git -C <private-checkout> fetch origin codex/quickprint-production-api
git -C <private-checkout> switch --detach abca40f9318d28f74d50d2fa6d364996b571528c
git -C <private-checkout> diff --check
$env:QUICKPRINT_PORTAL_SOURCE = '<absolute-private-checkout>'
node --test tests/layr-production-client.test.js tests/layr-production-flow.test.js tests/layr-cad-intake-flow.test.js tests/layr-plate-production-flow.test.js tests/layr-repair-production-flow.test.js
```

Verify the checked-out SHA with `git -C <private-checkout> rev-parse HEAD` and
review the private PR before running it. No production secret is needed for these
tests: SQLite, model storage and notification paths use local test fixtures.
The v2 run/quantity contract adds `0006_production_quantities.sql` after
`0005_production.sql`; the actual-server test fixtures apply both locally.
Deployment requires reviewed application of both migrations in the target
environment, not only updating the server code.

The same reviewed commit adds preparation withdrawal and explicit studio QC
replacement targets. These use the existing production tables and immutable
operation ledger; they add no migration beyond 0005 and 0006. Each replacement
cycle has its own bounded print allowance and progress, with lifetime totals
kept separately. See [the production workflow](RESIN-PRODUCTION.md).

Customer resin intake accepts STL, OBJ, STEP and STP. CAD uploads receive an
explicit conversion-review message and remain eligible for the studio's manual
quote workflow. Actual intake-to-payment tests cover STEP/STP with declared
mm/in/m units, original model downloads and unqualified preparation receipts.
Both portal clients preserve these source formats and their receipt hashes
during import. Local measurement and slicing support STL and triangulated
OBJ; STEP/STP use the separately verified [CAD transfer and tessellation
workflow](RESIN-CAD.md). Intake itself preserves the original geometry for review.

Without a materialized private source, the production-client suite clearly
skips its actual-server tests and continues running its standalone transport
contract tests. With `QUICKPRINT_PORTAL_SOURCE`, or the default local
`integrations/printbylayr` checkout, those tests run the actual server handlers,
D1 SQL transactions and private model download path. The standalone tests
always cover allowed actions, fingerprints, credentials, bounded downloads,
unchanged retry bodies, lost-response ambiguity and receipt reconciliation.
The plate flow also exercises 20 units as 6 + 6 + 6 + 2 against these actual
handlers. A confirmed smaller remainder reopens preparation for a new plate and
receipt; it cannot reuse the larger artifact or grant QC acceptance.
The repair flow preserves the original damaged model through exact repair,
uniform sizing and a verified two-copy plate. It exercises original-source
receipt binding, qualification and identified simulated completion against the
actual handlers; the portal records printed units while local QC stays zero.

The private portal branch's `docs/PRODUCTION-API.md` contains the complete request
and response contract, migration, dedicated token setup, qualification bindings and
deployment review steps. Its
[activation runbook](https://github.com/3dprintingworldinc-lang/printbylayr/blob/codex/quickprint-production-api/docs/QUICKPRINT-ACTIVATION.md)
provides target-specific migration/deployment checks and rollback commands for
review before live changes. Qualified engine/profile/printer/material bindings
must be configured by the studio after physical validation. Capturing a slice
or a clean software-analysis report does not establish that qualification.

Current portal intake accepts up to ten model files per quote. Machine production
supports one frozen source model, including the newer `files: [oneModel]` intake
shape. Multi-model orders retain their manual studio workflow: their single
quote quantity supplies no per-model counts or assembly meaning, and the current
workflow ticket freezes only the first storage model. The machine API excludes
these collections before pagination and rejects direct reads/writeback. It
cannot issue a preparation receipt for only the first file of that order.

Slice-receipt metadata accepts artifacts up to 512 MiB, including the locally
validated 218,451,945-byte native GOO export. This stores only hashes and size
evidence; raw-model limits remain 100 MiB in QuickPrint and 200 MiB at intake.

The opt-in [controlled hollow portal flow](../tests/layr-hollow-production-flow.test.js)
also passed against the actual private handlers and SQLite with real PrusaSlicer
2.9.7 and UVtools 7.1.2 processes. Authenticated local HTTP routes imported a paid
frozen STL, reviewed its numeric size and intended hollow/drain recipe, captured
and verified its artifact, and queued source/profile/tool/artifact evidence. A
lost reply after `record_slice` committed was reconciled after local restart by
replaying the exact persisted operation UUID, version and body. A second explicit
capture proved a two-copy hollow plate, ran native analysis on the repeated file,
and recorded `partsPerRun:2` while preserving the earlier `partsPerRun:1` receipt.
Both receipts remained unqualified with `printReady:false`; the original ticket
and model bytes were preserved, the order stayed `preparing`, and printed units,
QC credit and printer control calls remained zero. The
[hollow workflow](RESIN-HOLLOW-WORKFLOW.md#observed-local-order-to-receipt-flow)
records the observed artifact/proof hashes and limits.

Run this additional check only with the reviewed private checkout and configured
Windows native providers; ordinary CI skips it explicitly:

```powershell
$env:QUICKPRINT_HOLLOW_PORTAL_NATIVE = '1'
node --test tests/layr-hollow-production-flow.test.js
```

Its portal, storage and read-only printer identity are local fixtures. Native
slicing, complete raster verification and final issue analysis use the real
controlled provider path; no public portal or physical printer is contacted.
