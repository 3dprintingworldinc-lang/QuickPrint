'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { startServer } = require('../src/server');
const { QuickPrintService } = require('../src/core/service');
const { loadProfile } = require('../src/slicing/resin-engine');
const { createProfile, importTicket, deferred } = require('./helpers/resin-slice');

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'quickprint-profile-inspection-'))), settings = await createProfile(root);
  const presetPath = path.join(root, 'resin-preset.ini');
  await fs.writeFile(presetPath, (await fs.readFile(presetPath, 'utf8')).replace('supports_enable=1', 'supports_enable=0').replace('pad_enable=1', 'pad_enable=0'));
  let nativeCalls = 0;
  const app = await startServer({ dataDir: path.join(root, 'data'), port: 0, resinEngine: { prepareResin() { nativeCalls++; throw new Error('Inspection must not slice.'); }, prepareControlledResinHollow() { nativeCalls++; throw new Error('Inspection must not invoke controlled capture.'); } } });
  await app.service.updateSettings({ resinEngine: settings });
  t.after(async () => { await app.close(); const actual = await fs.realpath(root); assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir())); assert.match(path.basename(actual), /^quickprint-profile-inspection-/); await fs.rm(actual, { recursive: true, force: true }); });
  const request = async (route, { body, method = 'GET', authorized = true } = {}) => {
    const response = await fetch(app.url + route, { method, headers: { ...(authorized ? { Authorization: 'Bearer ' + app.token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, value: await response.json() };
  };
  return { ...app, root, settings, request, nativeCalls: () => nativeCalls };
}
function review(geometrySha256, profileSha256) {
  return { geometrySha256, profileSha256, recipe: { orientation: { x: 0, y: 0, z: 0 }, wallThicknessMm: 1, quality: .5, closingDistanceMm: 0, drains: [{ id: 'bottom', startMm: { x: 1.5, y: 1.5, z: 0 }, direction: { x: 0, y: 0, z: 1 }, radiusMm: .2, lengthMm: 3 }] }, supportRequest: { mode: 'none', clearanceMm: 0, points: [], regions: [] }, resolutionRequest: { maximumUncertaintyMm: .2 }, boundaryPolicy: 'voxel-enclosure' };
}

test('HTTP discovers the legacy profile hash before any slice and enables first hollow review without paths or mutation', async t => {
  const f = await fixture(t), job = await importTicket(f.service), before = await fs.readFile(path.join(f.root, 'data', 'state.json'));
  const result = await f.request('/api/resin/profile'), loaded = await loadProfile(f.settings.profilePath);
  assert.equal(result.status, 200); assert.equal(result.value.profileSha256, loaded.profileSha256); assert.equal(result.value.profileSlot, undefined);
  assert.equal(result.value.profile.material, 'Synthetic fixture'); assert.ok(!JSON.stringify(result.value).includes(f.root));
  assert.equal(result.value.profile.presetPath, undefined); assert.equal(f.service.getJob(job.id).resinSlice, undefined);
  const geometry = await f.request(`/api/jobs/${job.id}/resin/geometry/plan`, { method: 'POST', body: { sizing: { mode: 'original' } } });
  const checked = await f.request(`/api/jobs/${job.id}/resin/hollow/review`, { method: 'POST', body: { hollow: review(geometry.value.geometrySha256, result.value.profileSha256), sizing: { mode: 'original' } } });
  assert.equal(checked.status, 200); assert.equal(checked.value.profileSha256, result.value.profileSha256); assert.equal(checked.value.digitalValidationPending, true);
  assert.deepEqual(await fs.readFile(path.join(f.root, 'data', 'state.json')), before); assert.equal(f.nativeCalls(), 0);
});

test('profile inspection follows sole-slot defaults and requires an explicit valid choice with multiple slots', async t => {
  const f = await fixture(t), first = { id: 'grey', name: 'Reviewed grey', profilePath: f.settings.profilePath };
  await f.service.updateSettings({ resinEngine: { slots: [first] } });
  const automatic = await f.request('/api/resin/profile'), explicit = await f.request('/api/resin/profile?profileSlotId=grey');
  assert.deepEqual(automatic, explicit); assert.deepEqual(automatic.value.profileSlot, { id: first.id, name: first.name }); assert.equal(automatic.value.profileSlot.profilePath, undefined);
  const secondPath = path.join(f.root, 'second.json'), original = JSON.parse(await fs.readFile(f.settings.profilePath));
  await fs.writeFile(secondPath, JSON.stringify({ ...original, material: 'Separate resin' }));
  await f.service.updateSettings({ resinEngine: { slots: [first, { id: 'tough', name: 'Reviewed tough', profilePath: secondPath }] } });
  assert.equal((await f.request('/api/resin/profile')).status, 400);
  for (const id of ['missing', 'removed']) assert.equal((await f.request('/api/resin/profile?profileSlotId=' + id)).status, 400);
  const selected = await f.request('/api/resin/profile?profileSlotId=tough');
  assert.equal(selected.status, 200); assert.equal(selected.value.profile.material, 'Separate resin'); assert.notEqual(selected.value.profileSha256, explicit.value.profileSha256);
  assert.equal((await f.request('/api/resin/profile?profileSlotId=grey')).value.profileSha256, explicit.value.profileSha256); assert.equal(f.nativeCalls(), 0);
});

test('a managed profile edit changes the discoverable hash and leaves the old recipe stale before native work', async t => {
  const f = await fixture(t), slot = { id: 'selected', name: 'Selected resin', profilePath: f.settings.profilePath }, job = await importTicket(f.service);
  await f.service.updateSettings({ resinEngine: { slots: [slot] } });
  const before = await f.request('/api/resin/profile'), source = await fs.readFile(f.settings.profilePath);
  const edited = await f.request('/api/resin/profiles/selected', { method: 'PUT', body: { expectedProfileSha256: before.value.profileSha256, material: 'New reviewed resin' } });
  assert.equal(edited.status, 200);
  const current = await f.request('/api/resin/profile'); assert.equal(current.status, 200); assert.notEqual(current.value.profileSha256, before.value.profileSha256); assert.equal(current.value.profileSha256, edited.value.profileSha256); assert.equal(current.value.profile.material, 'New reviewed resin');
  const geometry = await f.request(`/api/jobs/${job.id}/resin/geometry/plan`, { method: 'POST', body: { sizing: { mode: 'original' } } });
  const stale = await f.request(`/api/jobs/${job.id}/resin/hollow/review`, { method: 'POST', body: { hollow: review(geometry.value.geometrySha256, before.value.profileSha256), sizing: { mode: 'original' }, profileSlotId: slot.id } });
  assert.equal(stale.status, 409); assert.equal(stale.value.error, 'RESIN_HOLLOW_REVIEW_STALE'); assert.deepEqual(await fs.readFile(f.settings.profilePath), source); assert.equal(f.nativeCalls(), 0);
});

test('profile inspection requires local authentication and rejects unknown, repeated or malformed query controls', async t => {
  const f = await fixture(t), before = await fs.readFile(path.join(f.root, 'data', 'state.json'));
  assert.equal((await f.request('/api/resin/profile', { authorized: false })).status, 401);
  for (const query of ['?unknown=1', '?profileSlotId=a&profileSlotId=b', '?profileSlotId=', '?profileSlotId[]=a', '?profileSlotId[x]=a', '?profileSlotId=bad%20id']) {
    const result = await f.request('/api/resin/profile' + query); assert.equal(result.status, 400, query); assert.equal(result.value.error, 'RESIN_PROFILE_SLOT_INVALID', query);
  }
  for (const [body, contentType] of [['{}', 'application/json'], ['{"profileSlotId":"ignored-selector"}', 'application/json'], ['ignored-selector', 'text/plain']]) {
    const status = await new Promise((resolve, reject) => {
      const request = http.request(new URL('/api/resin/profile', f.url), { method: 'GET', headers: { Authorization: 'Bearer ' + f.token, 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body) } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
      request.on('error', reject); request.end(body);
    });
    assert.equal(status, 400, 'GET bodies must not silently select a different default profile');
  }
  for (const request of [null, [], { path: f.settings.profilePath }, { profileSlotId: ['a'] }]) await assert.rejects(f.service.inspectResinProfile(request), { status: 400 });
  assert.deepEqual(await fs.readFile(path.join(f.root, 'data', 'state.json')), before); assert.equal(f.nativeCalls(), 0);
});

test('profile inspection reports the service lifecycle boundary before reading uninitialized or closed state', async t => {
  const f = await fixture(t), uninitialized = new QuickPrintService({ dataDir: path.join(f.root, 'uninitialized') });
  await assert.rejects(uninitialized.inspectResinProfile({}), { code: 'NOT_READY', status: 503 });
  await f.service.close();
  await assert.rejects(f.service.inspectResinProfile({}), { code: 'NOT_READY', status: 503 });
  assert.equal(f.nativeCalls(), 0);
});

for (const change of ['repoint', 'remove']) test(`profile inspection rejects a concurrent slot ${change} while its selected profile is loading`, { timeout: 10000 }, async t => {
  const f = await fixture(t), slot = { id: 'selected', name: 'Selected profile', profilePath: f.settings.profilePath }, replacement = path.join(f.root, 'replacement.json');
  await fs.writeFile(replacement, JSON.stringify({ ...JSON.parse(await fs.readFile(slot.profilePath)), material: 'Replacement profile' }));
  await f.service.updateSettings({ resinEngine: { slots: [slot] } });
  const entered = deferred(), release = deferred(), readFile = fs.readFile;
  let blocked = false;
  const mock = t.mock.method(fs, 'readFile', async function (filename, ...args) {
    const bytes = await readFile.call(this, filename, ...args);
    if (!blocked && path.resolve(String(filename)) === slot.profilePath) { blocked = true; entered.resolve(); await release.promise; }
    return bytes;
  });
  const operation = f.request('/api/resin/profile?profileSlotId=selected');
  try {
    await entered.promise;
    const slots = change === 'remove' ? [] : [{ ...slot, profilePath: replacement }];
    await f.service.updateSettings({ resinEngine: { slots } });
    release.resolve();
    const result = await operation;
    assert.equal(result.status, 409); assert.equal(result.value.error, 'RESIN_PROFILE_SLOT_CHANGED'); assert.deepEqual(f.service.getSettings().resinEngine.slots, slots); assert.equal(f.nativeCalls(), 0); assert.deepEqual(f.service.snapshot().jobs, []);
  } finally { release.resolve(); mock.mock.restore(); }
});
