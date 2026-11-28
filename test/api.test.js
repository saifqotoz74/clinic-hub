'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp, toCsv, addMinutes } = require('../lib/app');
const { createSqlite } = require('../lib/db-sqlite');

async function setup() {
  const app = createApp(createSqlite(':memory:'), { secret: 'test-secret-test-secret' });
  const call = async (method, path, body, token, query) => {
    const r = await app.handle({ method, path, body, query: query || {}, headers: token ? { authorization: 'Bearer ' + token } : {} });
    return { status: r.status, body: r.json, text: r.text, headers: r.headers };
  };
  const s = await call('POST', '/api/setup', { name: 'Dr Admin', username: 'admin', password: 'admin-pass-1' });
  assert.equal(s.status, 200);
  const admin = s.body.token;
  const mk = async (username, role) => {
    const r = await call('POST', '/api/users', { username, name: username, role, password: 'password-' + username }, admin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const l = await call('POST', '/api/login', { username, password: 'password-' + username });
    return { token: l.body.token, id: r.body.id };
  };
  const doc = await mk('doc1', 'doctor');
  const doc2 = await mk('doc2', 'doctor');
  const rec = await mk('rec1', 'reception');
  const p = await call('POST', '/api/patients', { name: 'Mona Adel', phone: '0100', dob: '1990-05-01', sex: 'female', allergies: 'penicillin' }, rec.token);
  return { call, admin, doc, doc2, rec, patientId: p.body.id };
}

test('setup works once and requires a strong enough password', async () => {
  const app = createApp(createSqlite(':memory:'), { secret: 'test-secret-test-secret' });
  const h = (b) => app.handle({ method: 'POST', path: '/api/setup', body: b, headers: {} });
  assert.equal((await app.handle({ method: 'GET', path: '/api/setup-status', headers: {} })).json.needs_setup, true);
  assert.equal((await h({ name: 'A', username: 'a1', password: 'short' })).status, 400);
  assert.equal((await h({ name: 'A', username: 'admin', password: 'long-enough-1' })).status, 200);
  assert.equal((await h({ name: 'B', username: 'other', password: 'long-enough-2' })).status, 409);
  assert.equal((await app.handle({ method: 'GET', path: '/api/setup-status', headers: {} })).json.needs_setup, false);
});

test('auth: no token, bad token, wrong password, lockout', async () => {
  const { call } = await setup();
  assert.equal((await call('GET', '/api/patients')).status, 401);
  assert.equal((await call('GET', '/api/patients', null, 'x.y')).status, 401);
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/login', { username: 'admin', password: 'nope' + i })).status, 401);
  assert.equal((await call('POST', '/api/login', { username: 'admin', password: 'admin-pass-1' })).status, 429);
});

test('a tampered token is rejected', async () => {
  const { call, admin } = await setup();
  const [body, mac] = admin.split('.');
  const forged = Buffer.from(JSON.stringify({ uid: 1, exp: Date.now() + 1e9 })).toString('base64url') + '.' + mac;
  assert.equal((await call('GET', '/api/me', null, forged)).status, 401);
  assert.equal((await call('GET', '/api/me', null, admin)).status, 200);
  assert.ok(body);
});

test('role rules: reception cannot read clinical notes or manage users; doctor cannot see billing', async () => {
  const { call, doc, rec, patientId } = await setup();
  assert.equal((await call('GET', '/api/users', null, rec.token)).status, 403);
  assert.equal((await call('GET', '/api/invoices', null, doc.token)).status, 403);
  assert.equal((await call('POST', '/api/patients', { name: 'X' }, doc.token)).status, 403);
  const ap = await call('POST', '/api/appointments', { patient_id: patientId, doctor_id: doc.id, date: '2026-12-01', time: '10:00' }, rec.token);
  assert.equal(ap.status, 200);
  assert.equal((await call('POST', '/api/visits', { appointment_id: ap.body.id, diagnosis: 'flu' }, rec.token)).status, 403);
  assert.equal((await call('POST', '/api/visits', { appointment_id: ap.body.id, diagnosis: 'flu', notes: 'rest' }, doc.token)).status, 200);
  const asRec = await call('GET', '/api/patients/' + patientId, null, rec.token);
  assert.equal(asRec.body.visits, undefined);
  const asDoc = await call('GET', '/api/patients/' + patientId, null, doc.token);
  assert.equal(asDoc.body.visits.length, 1);
  assert.equal(asDoc.body.invoices, undefined);
});

test('double booking is blocked for doctor and for patient, adjacent slots are fine', async () => {
  const { call, doc, doc2, rec, patientId } = await setup();
  const book = (d, t, m, doctor) => call('POST', '/api/appointments', { patient_id: patientId, doctor_id: doctor.id, date: d, time: t, minutes: m }, rec.token);
  assert.equal((await book('2026-12-01', '10:00', 30, doc)).status, 200);
  assert.equal((await book('2026-12-01', '10:15', 30, doc)).status, 409);
  assert.equal((await book('2026-12-01', '10:15', 30, doc2)).status, 409, 'same patient, other doctor');
  assert.equal((await book('2026-12-01', '10:30', 30, doc)).status, 200, 'starts when the last one ends');
});

test('cancelled slot can be rebooked; reschedule conflict is detected', async () => {
  const { call, doc, rec, patientId } = await setup();
  const mkp = await call('POST', '/api/patients', { name: 'Omar' }, rec.token);
  const a = await call('POST', '/api/appointments', { patient_id: patientId, doctor_id: doc.id, date: '2026-12-02', time: '09:00' }, rec.token);
  const b = await call('POST', '/api/appointments', { patient_id: mkp.body.id, doctor_id: doc.id, date: '2026-12-02', time: '09:20' }, rec.token);
  assert.equal((await call('PATCH', '/api/appointments/' + b.body.id, { date: '2026-12-02', time: '09:10', minutes: 20 }, rec.token)).status, 409);
  assert.equal((await call('PATCH', '/api/appointments/' + a.body.id, { status: 'cancelled' }, rec.token)).status, 200);
  assert.equal((await call('PATCH', '/api/appointments/' + b.body.id, { date: '2026-12-02', time: '09:00', minutes: 20 }, rec.token)).status, 200);
  assert.equal((await call('PATCH', '/api/appointments/' + a.body.id, { status: 'scheduled' }, rec.token)).status, 403);
});

test('doctor only sees and changes their own appointments', async () => {
  const { call, doc, doc2, rec, patientId } = await setup();
  const a = await call('POST', '/api/appointments', { patient_id: patientId, doctor_id: doc.id, date: '2026-12-03', time: '11:00' }, rec.token);
  assert.equal((await call('GET', '/api/appointments', null, doc2.token, { date: '2026-12-03' })).body.appointments.length, 0);
  assert.equal((await call('GET', '/api/appointments', null, doc.token, { date: '2026-12-03' })).body.appointments.length, 1);
  assert.equal((await call('PATCH', '/api/appointments/' + a.body.id, { status: 'checked_in' }, doc2.token)).status, 403);
  assert.equal((await call('POST', '/api/visits', { appointment_id: a.body.id, diagnosis: 'x' }, doc2.token)).status, 403);
});

test('invoices: totals, payments, overpayment refused, void rules', async () => {
  const { call, rec, admin, patientId } = await setup();
  const inv = await call('POST', '/api/invoices', { patient_id: patientId, items: [{ description: 'Consultation', qty: 1, unit: 250 }, { description: 'Blood test', qty: 2, unit: 80.5 }] }, rec.token);
  assert.equal(inv.status, 200);
  let g = (await call('GET', '/api/invoices/' + inv.body.id, null, rec.token)).body;
  assert.equal(g.total, 41100);
  assert.equal((await call('POST', `/api/invoices/${inv.body.id}/payments`, { amount: 500, method: 'cash' }, rec.token)).status, 409);
  assert.equal((await call('POST', `/api/invoices/${inv.body.id}/payments`, { amount: 100, method: 'bitcoin' }, rec.token)).status, 400);
  assert.equal((await call('POST', `/api/invoices/${inv.body.id}/payments`, { amount: 300, method: 'cash' }, rec.token)).status, 200);
  assert.equal((await call('POST', `/api/invoices/${inv.body.id}/payments`, { amount: 111.01, method: 'card' }, rec.token)).status, 409);
  assert.equal((await call('POST', `/api/invoices/${inv.body.id}/payments`, { amount: 111, method: 'card' }, rec.token)).status, 200);
  g = (await call('GET', '/api/invoices/' + inv.body.id, null, rec.token)).body;
  assert.equal(g.paid, g.total);
  assert.equal((await call('POST', `/api/invoices/${inv.body.id}/void`, {}, admin)).status, 409);
  const inv2 = await call('POST', '/api/invoices', { patient_id: patientId, items: [{ description: 'Dressing', qty: 1, unit: 40 }] }, rec.token);
  assert.equal((await call('POST', `/api/invoices/${inv2.body.id}/void`, {}, rec.token)).status, 403);
  assert.equal((await call('POST', `/api/invoices/${inv2.body.id}/void`, {}, admin)).status, 200);
  assert.equal((await call('POST', `/api/invoices/${inv2.body.id}/payments`, { amount: 10, method: 'cash' }, rec.token)).status, 409);
  const dash = (await call('GET', '/api/dashboard', null, rec.token)).body;
  assert.equal(dash.outstanding, 0);
});

test('invoice validation', async () => {
  const { call, rec, patientId } = await setup();
  const post = (b) => call('POST', '/api/invoices', b, rec.token);
  assert.equal((await post({ patient_id: patientId, items: [] })).status, 400);
  assert.equal((await post({ patient_id: patientId, items: [{ description: 'x', qty: 0, unit: 5 }] })).status, 400);
  assert.equal((await post({ patient_id: patientId, items: [{ description: 'x', qty: 1, unit: -5 }] })).status, 400);
  assert.equal((await post({ patient_id: patientId, items: [{ description: 'x', qty: 1, unit: 'abc' }] })).status, 400);
  assert.equal((await post({ patient_id: 9999, items: [{ description: 'x', qty: 1, unit: 5 }] })).status, 404);
});

test('users: last admin is protected, deactivated user loses access at once, usernames unique', async () => {
  const { call, admin, rec } = await setup();
  const me = (await call('GET', '/api/me', null, admin)).body;
  assert.equal((await call('PATCH', '/api/users/' + me.id, { active: false }, admin)).status, 409);
  assert.equal((await call('PATCH', '/api/users/' + me.id, { role: 'doctor' }, admin)).status, 409);
  assert.equal((await call('GET', '/api/patients', null, rec.token)).status, 200);
  await call('PATCH', '/api/users/' + rec.id, { active: false }, admin);
  assert.equal((await call('GET', '/api/patients', null, rec.token)).status, 401);
  assert.equal((await call('POST', '/api/login', { username: 'rec1', password: 'password-rec1' })).status, 401);
  assert.equal((await call('POST', '/api/users', { username: 'rec1', name: 'x', role: 'doctor', password: 'password-xx' }, admin)).status, 409);
});

test('password change needs the current password', async () => {
  const { call, rec } = await setup();
  assert.equal((await call('POST', '/api/password', { current_password: 'wrong', new_password: 'new-password-1' }, rec.token)).status, 403);
  assert.equal((await call('POST', '/api/password', { current_password: 'password-rec1', new_password: 'new-password-1' }, rec.token)).status, 200);
  assert.equal((await call('POST', '/api/login', { username: 'rec1', password: 'new-password-1' })).status, 200);
  assert.equal((await call('POST', '/api/login', { username: 'rec1', password: 'password-rec1' })).status, 401);
});

test('patient search treats % and _ as plain text', async () => {
  const { call, rec } = await setup();
  await call('POST', '/api/patients', { name: '100% Real' }, rec.token);
  assert.equal((await call('GET', '/api/patients', null, rec.token, { q: '%' })).body.patients.length, 1);
  assert.equal((await call('GET', '/api/patients', null, rec.token, { q: 'mona' })).body.patients.length, 1);
});

test('exports: csv, formula injection neutralised, doctors blocked, audited', async () => {
  const { call, rec, doc, admin } = await setup();
  await call('POST', '/api/patients', { name: '=HYPERLINK("x")' }, rec.token);
  const r = await call('GET', '/api/export/patients', null, rec.token);
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/csv/);
  assert.ok(r.text.includes("'=HYPERLINK"), 'formula prefixed');
  assert.equal((await call('GET', '/api/export/patients', null, doc.token)).status, 403);
  assert.equal((await call('GET', '/api/export/nothing', null, rec.token)).status, 404);
  const log = (await call('GET', '/api/audit', null, admin)).body.audit;
  assert.ok(log.some((x) => x.action === 'export' && x.entity === 'patients'));
});

test('validation: bad dates, times, ids', async () => {
  const { call, rec, doc, patientId } = await setup();
  const b = (o) => call('POST', '/api/appointments', Object.assign({ patient_id: patientId, doctor_id: doc.id, date: '2026-12-05', time: '10:00' }, o), rec.token);
  assert.equal((await b({ date: '2026-13-40' })).status, 400);
  assert.equal((await b({ time: '25:00' })).status, 400);
  assert.equal((await b({ minutes: 1 })).status, 400);
  assert.equal((await b({ doctor_id: patientId + 50 })).status, 404);
  assert.equal((await call('GET', '/api/patients/abc', null, rec.token)).status, 400);
  assert.equal((await call('GET', '/api/patients/999', null, rec.token)).status, 404);
});

test('helpers', () => {
  assert.equal(addMinutes('2026-12-31T23:50', 20), '2027-01-01T00:10');
  assert.equal(toCsv(['a', 'b'], [{ a: 'x,y', b: 'q"r' }]), '\ufeffa,b\r\n"x,y","q""r"\r\n');
});
