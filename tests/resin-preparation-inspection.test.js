'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { startServer } = require('../src/server');
const { QuickPrintService } = require('../src/core/service');
const { MODEL, CONFIRMED, createProfile, makeSlice, importTicket, deferred } = require('./helpers/resin-slice');

const inactive = { active: false, queued: false, cancellationRequested: false };
async function fixture(t, prepareResin = makeSlice) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'quickprint-preparation-inspection-'))), settings = await createProfile(root);
  let calls = 0;
  const app = await startServer({ dataDir: path.join(root, 'data'), port: 0, resinEngine: { prepareResin: options => { calls++; return prepareResin(options); } } });
  await app.service.updateSettings({ resinEngine: settings });
  t.after(async () => {
    await app.close();
    const actual = await fs.realpath(root);
    assert.equal(path.dirname(actual).toLowerCase(), (await fs.realpath(os.tmpdir())).toLowerCase());
    assert.match(path.basename(actual), /^quickprint-preparation-inspection-/);
    await fs.rm(actual, { recursive: true, force: true });
  });
  const request = async (route, { authorized = true, ...options } = {}) => {
    const response = await fetch(app.url + route, { signal: AbortSignal.timeout(2500), ...options, headers: { ...(authorized ? { Authorization: 'Bearer ' + app.token } : {}), ...options.headers } });
    return { status: response.status, value: await response.json() };
  };
  return { ...app, root, settings, request, statePath: path.join(root, 'data', 'state.json'), calls: () => calls };
}

async function inspectReadOnly(f, job, status, preparation) {
  const before = f.service.snapshot(), bytes = await fs.readFile(f.statePath), current = f.service.getJob(job.id);
  const expected = { jobId: job.id, status, updatedAt: current.updatedAt, preparation };
  const direct = f.service.inspectResinPreparation(job.id);
  assert.equal(direct instanceof Promise, false, 'inspection must be synchronous and bypass the job lock');
  assert.deepEqual(direct, expected);
  const result = await f.request(`/api/jobs/${job.id}/resin/preparation`);
  assert.equal(result.status, 200); assert.deepEqual(result.value, expected);
  assert.ok(!JSON.stringify(result.value).includes(f.root));
  assert.deepEqual(f.service.snapshot(), before); assert.deepEqual(await fs.readFile(f.statePath), bytes);
  return result.value;
}

test('idle resin preparation inspection returns a detached, read-only service and HTTP view without native work', async t => {
  const f = await fixture(t), job = await importTicket(f.service), saved = t.mock.method(f.service.store, 'save');
  const result = await inspectReadOnly(f, job, 'review', inactive);
  result.preparation.active = true; result.status = 'preparing';
  await inspectReadOnly(f, job, 'review', inactive);
  assert.equal(saved.mock.callCount(), 0); assert.equal(f.calls(), 0);
});

test('HTTP inspection stays responsive behind engine and job locks even when a queued retry retains an older slice', { timeout: 15000 }, async t => {
  const entered = deferred(), release = deferred(); let calls = 0;
  const f = await fixture(t, async options => { if (++calls === 2) { entered.resolve(); await release.promise; } return makeSlice(options); });
  const job = await importTicket(f.service);
  await f.service.sliceResinJob(job.id, CONFIRMED);
  const oldSlice = f.service.getJob(job.id).resinSlice;
  const engineEntered = deferred(), engineRelease = deferred();
  const engine = f.service._withLocks(['resin:engine'], () => { engineEntered.resolve(); return engineRelease.promise; });
  await engineEntered.promise;
  const operation = f.service.sliceResinJob(job.id, CONFIRMED);
  try {
    await inspectReadOnly(f, job, 'review', { active: true, queued: true, cancellationRequested: false });
    assert.deepEqual(f.service.getJob(job.id).resinSlice, oldSlice); assert.equal(f.calls(), 1);
    engineRelease.resolve(); await entered.promise;
    await inspectReadOnly(f, job, 'preparing', { active: true, queued: false, cancellationRequested: false });
    assert.equal(f.service.getJob(job.id).resinSlice, undefined);
  } finally { engineRelease.resolve(); release.resolve(); await Promise.allSettled([engine, operation]); }
  await operation;
  await inspectReadOnly(f, job, 'review', inactive); assert.equal(f.calls(), 2);
});

test('queued cancellation remains active and requested until its blocked engine gate settles', { timeout: 10000 }, async t => {
  const f = await fixture(t), job = await importTicket(f.service), entered = deferred(), release = deferred();
  const engine = f.service._withLocks(['resin:engine'], () => { entered.resolve(); return release.promise; });
  await entered.promise;
  const operation = f.service.sliceResinJob(job.id, CONFIRMED), rejected = assert.rejects(operation, { code: 'PREPARATION_CANCELLED' });
  try {
    await inspectReadOnly(f, job, 'review', { active: true, queued: true, cancellationRequested: false });
    const cancel = await f.request(`/api/jobs/${job.id}/control`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel' }) });
    assert.equal(cancel.status, 200);
    await inspectReadOnly(f, job, 'cancelled', { active: true, queued: true, cancellationRequested: true });
    assert.equal(f.calls(), 0);
  } finally { release.resolve(); await Promise.allSettled([engine, rejected]); }
  await rejected;
  await inspectReadOnly(f, job, 'cancelled', inactive); assert.equal(f.calls(), 0);
});

test('running cancellation is observable while the provider and cancellation request have not settled', { timeout: 10000 }, async t => {
  const entered = deferred(), release = deferred(), aborted = deferred();
  const f = await fixture(t, async options => {
    options.signal.addEventListener('abort', () => aborted.resolve(), { once: true });
    entered.resolve(); await release.promise; options.signal.throwIfAborted();
    throw new Error('The cancelled provider must not produce a slice.');
  });
  const job = await importTicket(f.service), operation = f.service.sliceResinJob(job.id, CONFIRMED), rejected = assert.rejects(operation, { code: 'PREPARATION_CANCELLED' });
  let cancel;
  try {
    await entered.promise;
    await inspectReadOnly(f, job, 'preparing', { active: true, queued: false, cancellationRequested: false });
    cancel = f.service.controlJob(job.id, 'cancel'); await aborted.promise;
    await inspectReadOnly(f, job, 'preparing', { active: true, queued: false, cancellationRequested: true });
  } finally { release.resolve(); await Promise.allSettled([rejected, cancel]); }
  await rejected; assert.equal((await cancel).status, 'cancelled');
  await inspectReadOnly(f, job, 'cancelled', inactive); assert.equal(f.service.getJob(job.id).resinSlice, undefined);
});

test('settled success, native failure and pre-provider rejection all leave preparation inactive', async t => {
  let fail = false;
  const f = await fixture(t, async options => { if (fail) throw Object.assign(new Error('Fixture failed'), { code: 'FIXTURE_FAILED' }); return makeSlice(options); });
  const job = await importTicket(f.service);
  await f.service.sliceResinJob(job.id, CONFIRMED);
  await inspectReadOnly(f, job, 'review', inactive); assert.ok(f.service.getJob(job.id).resinSlice);
  fail = true;
  await assert.rejects(f.service.sliceResinJob(job.id, CONFIRMED), { code: 'FIXTURE_FAILED' });
  await inspectReadOnly(f, job, 'review', inactive); assert.equal(f.service.getJob(job.id).resinSlice, undefined);
  await f.service.updateSettings({ resinEngine: { profilePath: '' } });
  await assert.rejects(f.service.sliceResinJob(job.id, CONFIRMED), { code: 'RESIN_ENGINE_CONFIGURATION' });
  await inspectReadOnly(f, job, 'review', inactive); assert.equal(f.calls(), 2);
});

test('restart reports inactive for saved slices and interrupted work without resuming native preparation', { timeout: 15000 }, async t => {
  const entered = deferred(); let calls = 0;
  const f = await fixture(t, options => {
    if (++calls === 1) return makeSlice(options);
    entered.resolve();
    return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
  });
  const finished = await importTicket(f.service), interrupted = await importTicket(f.service);
  await f.service.sliceResinJob(finished.id, CONFIRMED);
  const operation = f.service.sliceResinJob(interrupted.id, CONFIRMED), rejected = assert.rejects(operation, { code: 'PREPARATION_SHUTDOWN' });
  await entered.promise; await f.close(); await rejected;
  const restarted = await startServer({ dataDir: path.join(f.root, 'data'), port: 0, resinEngine: { prepareResin() { throw new Error('Restart must not resume preparation.'); } } });
  try {
    for (const job of [finished, interrupted]) {
      const response = await fetch(`${restarted.url}/api/jobs/${job.id}/resin/preparation`, { headers: { Authorization: 'Bearer ' + restarted.token } });
      assert.equal(response.status, 200); assert.deepEqual((await response.json()).preparation, inactive);
      assert.deepEqual(restarted.service.inspectResinPreparation(job.id).preparation, inactive);
    }
    assert.ok(restarted.service.getJob(finished.id).resinSlice);
    assert.equal(restarted.service.getJob(interrupted.id).status, 'review'); assert.equal(restarted.service.getJob(interrupted.id).resinSlice, undefined);
    assert.equal(f.calls(), 2);
  } finally { await restarted.close(); }
});

function rawGet(f, route, body, contentType, chunked = false) {
  return new Promise((resolve, reject) => {
    const request = http.request(new URL(route, f.url), { method: 'GET', headers: { Authorization: 'Bearer ' + f.token, 'Content-Type': contentType, ...(chunked ? { 'Transfer-Encoding': 'chunked' } : { 'Content-Length': Buffer.byteLength(body) }) } }, response => {
      let bytes = ''; response.setEncoding('utf8'); response.on('data', data => { bytes += data; }); response.on('end', () => resolve({ status: response.statusCode, value: JSON.parse(bytes) }));
    });
    request.on('error', reject); request.end(body);
  });
}

test('inspection requires authentication and rejects query controls and JSON, text or chunked GET bodies without writing state', async t => {
  const f = await fixture(t), job = await importTicket(f.service), route = `/api/jobs/${job.id}/resin/preparation`;
  const before = f.service.snapshot(), bytes = await fs.readFile(f.statePath), saved = t.mock.method(f.service.store, 'save');
  const unauthorized = await f.request(route, { authorized: false });
  assert.equal(unauthorized.status, 401); assert.equal(unauthorized.value.error, 'UNAUTHORIZED');
  for (const query of ['?active=true', '?unknown=', '?queued=true&queued=false', '?preparation[active]=true', '?profileSlotId=ignored']) {
    const result = await f.request(route + query); assert.equal(result.status, 400, query); assert.equal(result.value.error, 'INVALID_RESIN_PREPARATION_REQUEST');
  }
  for (const [body, type, chunked] of [['{}', 'application/json'], ['{"active":true}', 'application/json'], ['ignored', 'text/plain'], ['{}', 'application/json', true], ['', 'text/plain', true]]) {
    const result = await rawGet(f, route, body, type, chunked); assert.equal(result.status, 400); assert.equal(result.value.error, 'INVALID_RESIN_PREPARATION_REQUEST');
  }
  assert.deepEqual(f.service.snapshot(), before); assert.deepEqual(await fs.readFile(f.statePath), bytes); assert.equal(saved.mock.callCount(), 0); assert.equal(f.calls(), 0);
});

test('inspection enforces unknown job, resin ticket and service readiness boundaries', async t => {
  const f = await fixture(t), job = await importTicket(f.service), manual = (await f.service.submit({ files: [{ name: 'manual.stl', data: MODEL }] })).jobs[0];
  assert.throws(() => f.service.inspectResinPreparation('missing'), { code: 'JOB_NOT_FOUND', status: 404 });
  assert.throws(() => f.service.inspectResinPreparation(manual.id), { code: 'RESIN_TICKET_REQUIRED', status: 409 });
  for (const [id, status, code] of [['missing', 404, 'JOB_NOT_FOUND'], [manual.id, 409, 'RESIN_TICKET_REQUIRED']]) {
    const result = await f.request(`/api/jobs/${id}/resin/preparation`); assert.equal(result.status, status); assert.equal(result.value.error, code);
  }
  const uninitialized = new QuickPrintService({ dataDir: path.join(f.root, 'uninitialized') });
  assert.throws(() => uninitialized.inspectResinPreparation(job.id), { code: 'NOT_READY', status: 503 });
  await f.service.close();
  assert.throws(() => f.service.inspectResinPreparation(job.id), { code: 'NOT_READY', status: 503 });
  const closed = await f.request(`/api/jobs/${job.id}/resin/preparation`); assert.equal(closed.status, 503); assert.equal(closed.value.error, 'NOT_READY');
  assert.equal(f.calls(), 0);
});
