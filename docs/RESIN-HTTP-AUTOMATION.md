# Automate resin preparation through HTTP

The desktop and an automation client use the same authenticated loopback API.
Paid-ticket import, profile selection/customization, CAD and exact mesh repair,
measurement, slicing, verified download and preparation receipts are available
without desktop clicks. Each request still needs explicit, resolved order
requirements and numeric preparation choices. A confirmation field records that
decision; it does not resolve customer free text or calibrate a resin profile.

## Connect to one workspace

Run one QuickPrint service per data directory. A Node host can call
`startServer({dataDir: ABSOLUTE_PRIVATE_DIRECTORY, port: 0})` from
`src/server.js` and retain the returned `url` and `token` in memory. Call its
`close()` during controlled shutdown. Do not open that same directory in a
second desktop/service process. The desktop's own renderer obtains its process
token from its served HTML; a separate host should use its own server instance
or an explicitly provisioned process token.

Administration binds to `127.0.0.1`. Send `Authorization: Bearer TOKEN` on API
requests. Keep the token out of command arguments, logs and saved recipes.
The optional website intake listener has a separate token and purpose. See
[installation and credential storage](INSTALLATION.md) for workspace protection.

## Order-to-receipt sequence

Use the local IDs returned by the API, with each path component URL-encoded.
All requests below use JSON unless an attachment is identified.

| Step | Request | Required decision or evidence |
| --- | --- | --- |
| Read configuration | `GET /api/state` | Current `settings`, `connectors`, `jobs`, `connectorStatus` and `productionOutbox`; secrets are redacted |
| Set provider paths and slots | `PUT /api/settings` with `{resinEngine:{...}}` | Reviewed Prusa/UVtools paths, provider timeout and complete `slots` array, at most 32; omitted slots are removed when replacing that array |
| Read selected profile | `GET /api/resin/profile?profileSlotId=SLOT_ID` | Safe profile view and current `profileSha256`; omit the selector only for a sole slot or legacy `profilePath` fallback |
| Customize a named slot | `PUT /api/resin/profiles/SLOT_ID` | Constrained editable fields and `expectedProfileSha256` from the preceding read; saving creates managed copies and a new fingerprint |
| Connect paid intake | `POST /api/connectors` | `{type:"layr",apiMode:"production",name,portalUrl,token,enabled:true,autoSyncPreparation:false,pollIntervalMs:60000}`; save returned connector ID |
| Check paid intake now | `POST /api/connectors/CONNECTOR_ID/poll` with `{}` | Deployed, authorized portal API; inspect imported `jobs` and connector errors in state |
| Prepare STEP/STP | `POST /api/jobs/JOB_ID/resin/cad` | `{confirmedEmbeddedUnits:true}` after CAD runtime setup and source review; retain the resulting verified geometry hash |
| Repair eligible mesh issues | `POST /api/jobs/JOB_ID/resin/repair` | `{confirmedExactRepair:true}` after reviewing the exact repair subset; retain the derivative hash |
| Measure and size | `GET /api/jobs/JOB_ID/resin/geometry`, then `POST /api/jobs/JOB_ID/resin/geometry/plan` | Explicit `{sizing:{mode:"original"}}`, uniform scale, or one source-axis dimension |
| Author/review optional hollowing | `POST /api/jobs/JOB_ID/resin/geometry/source`, then `POST /api/jobs/JOB_ID/resin/hollow/review` | Download sized STL; recipe binds its hash and current profile hash, drains, supports and prior resolution/resource policy |
| Capture | `POST /api/jobs/JOB_ID/resin/slice` | Reviewed slot, sizing, requirements confirmations, optional plate and independently confirmed hollow recipe; returns after preparation finishes |
| Observe an active attempt | `GET /api/jobs/JOB_ID/resin/preparation` | Read-only `preparation.active`, `queued` and `cancellationRequested`; see recovery below |
| Request cancellation | `POST /api/jobs/JOB_ID/control` with `{action:"cancel"}` | Explicit cancellation decision; poll until the active preparation settles |
| Download verified artifact | `GET /api/jobs/JOB_ID/resin/slice/download` | Binary attachment after current source/profile/tool/proof validation; compare file bytes and SHA-256 to the stored slice |
| Queue preparation evidence | `POST /api/jobs/JOB_ID/resin/sync` with `{}` | Validated slice; inspect `productionOutbox`, then poll the connector to transmit/reconcile |

Set up profile fields using the [headless engine contract](HEADLESS-RESIN-ENGINE.md#desktop-use-and-order-requirements).
See [sizing](RESIN-SIZING.md), [CAD](RESIN-CAD.md),
[exact repair](RESIN-MESH-REPAIR.md) and
[hollow review](RESIN-HOLLOW-WORKFLOW.md) for full request schemas and bounds.
STEP/STP and repaired inputs also require `expectedGeometrySha256` in the slice
request, matching the reviewed derivative. Read profile hashes again after edits;
stale recipes must be reviewed again with their intended settings.

The production connector needs the reviewed portal deployment and scoped
credential before a live order can be imported. The private
[activation runbook](https://github.com/3dprintingworldinc-lang/printbylayr/blob/codex/quickprint-production-api/docs/QUICKPRINT-ACTIVATION.md)
covers target selection, migration, token setup, verification and rollback.

## Allow enough time for capture

The slice POST sends its JSON response after capture and verification. Native
16K work can exceed 25 minutes, before any queue wait or optional plate work.
Choose an absolute client budget covering the queue and all preparation stages.
The provider timeout in Settings is a separate engine bound.

Node's built-in `fetch` can have a response-header deadline independent of an
`AbortSignal`; for example, the pinned
[Undici 7.30.1 client](https://github.com/nodejs/undici/blob/v7.30.1/docs/docs/api/Client.md)
defaults to 300 seconds. A larger abort-signal budget does not raise that
deadline. The example below uses
[`node:http.request`](https://nodejs.org/api/http.html#httprequesturl-options-callback)
with an explicit total budget. It refuses other origins and redirects, bounds
JSON responses and never retries a mutation.

Save this example as a CommonJS module in the repository root. The caller
supplies a server instance's `url` and `token`; it does not print credentials.

```js
'use strict';
const http = require('node:http');

function createLocalApi(origin, token) {
  const base = new URL(origin);
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' ||
      base.username || base.password || base.pathname !== '/' || base.search || base.hash ||
      typeof token !== 'string' || !token || /[\r\n]/.test(token)) {
    throw new Error('Use the local QuickPrint server URL and process token.');
  }
  return function api(method, route, body, budgetMs = 30_000) {
    const target = new URL(route, base);
    if (target.origin !== base.origin || !target.pathname.startsWith('/api/') ||
        target.username || target.password || target.hash ||
        !Number.isSafeInteger(budgetMs) || budgetMs < 1 || budgetMs > 2_147_483_647) {
      throw new Error('Invalid local API route or total time budget.');
    }
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    if (payload && payload.length > 1024 * 1024) throw new Error('JSON request too large.');
    return new Promise((resolve, reject) => {
      let timer, settled = false;
      function finish(error, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        error ? reject(error) : resolve(value);
      }
      const req = http.request(target, {
        method, agent: false,
        headers: {
          authorization: `Bearer ${token}`, accept: 'application/json',
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {})
        }
      }, res => {
        const chunks = [];
        let bytes = 0;
        res.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > 16 * 1024 * 1024) req.destroy(new Error('JSON response too large.'));
          else chunks.push(chunk);
        });
        res.once('error', error => finish(error));
        res.once('end', () => {
          try {
            if (res.statusCode >= 300 && res.statusCode < 400) throw new Error('Redirect refused.');
            if (!/^application\/json(?:;|$)/i.test(res.headers['content-type'] || '')) {
              throw new Error('Expected a JSON API response.');
            }
            const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (res.statusCode < 200 || res.statusCode >= 300) {
              throw Object.assign(new Error(value.message || 'API request failed.'), {
                status: res.statusCode, code: value.error
              });
            }
            finish(null, value);
          } catch (error) { finish(error); }
        });
      });
      req.once('error', error => finish(error));
      timer = setTimeout(() => req.destroy(Object.assign(
        new Error('Local API total budget expired; check preparation status.'),
        { code: 'QUICKPRINT_CLIENT_TIMEOUT' }
      )), budgetMs);
      req.end(payload);
    });
  };
}
module.exports = { createLocalApi };
```

For a reviewed slice, call `api('POST', '/api/jobs/ENCODED_ID/resin/slice',
reviewedRequest, totalBudgetMs)`. Supply the confirmations and choices from the
reviewed order; do not set them generically for every imported ticket. The helper
handles JSON routes only. Use a separate bounded binary download client for
STL/GOO attachments; slice metadata permits files up to 512 MiB.

## Recover a lost connection

A disconnected client does not cancel a preparation. The server may still be
waiting for the shared engine, running native commands or verifying output.
After a timeout, connection loss or interrupted response:

1. Read the preparation endpoint using a new, short-lived request. While
   `active:true`, do not submit the slice again. `queued:true` means it still
   owns a queued preparation even when the job says `review` and shows an older
   slice. `cancellationRequested:true` means cancellation is awaiting settlement.
2. If cancellation is intended, send the explicit control request and continue
   polling. A cancellation request alone does not prove work has stopped.
3. Once inactive, read the current job from state. Inspect its error/history and
   the stored `resinSlice.operatorReview`, source, sizing, profile, hollow/plate
   and output identities against the intended request. Revalidate the actual
   download before using or synchronizing it. An older slice or `review` status
   alone does not prove this attempt succeeded.
4. After restart, active flags are false because they describe this process's
   in-memory ownership. Recovery state and saved evidence must still be reviewed.
   The endpoint supplies no durable attempt ID or proof that a lost POST was
   never admitted. Coordinate one automation owner per job; if the outcome is
   unresolved, retain the hold instead of automatically retrying.

An active duplicate is rejected as `JOB_BUSY`. A retry after a settled failure
or explicit cancellation is a new preparation decision. No client timeout
increases audit tolerances or changes prior policy. Held diagnostics remain
evidence of failure/inconclusiveness, not a successful preparation.

Receipt delivery has its own durable semantics. Inspect the outbox operation's
confirmed/held state, and retain its exact UUID, expected version and body for
lost-reply reconciliation. A successful connector poll is not proof that every
queued receipt was accepted. See the [production integration](PRINTBYLAYR-PRODUCTION-INTEGRATION.md).
Physical qualification, approval, readiness for each run, printer results,
post-processing and QC use the separate [production workflow](RESIN-PRODUCTION.md).
