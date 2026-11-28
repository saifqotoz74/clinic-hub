'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const SCHEMA = require('./schema');
const pbkdf2 = promisify(crypto.pbkdf2);

const ITER = 120000;
const SESSION_HOURS = 12;
const ROLES = ['admin', 'doctor', 'reception'];
const METHODS = ['cash', 'card', 'transfer'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);

// ---------- helpers ----------
const nowIso = () => new Date().toISOString();
function b64u(buf) { return Buffer.from(buf).toString('base64url'); }

async function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  const h = await pbkdf2(pw, salt, ITER, 32, 'sha256');
  return ['pbkdf2', ITER, salt.toString('base64'), h.toString('base64')].join('$');
}
async function checkPw(pw, stored) {
  const [kind, it, salt, hash] = String(stored).split('$');
  if (kind !== 'pbkdf2') return false;
  const h = await pbkdf2(pw, Buffer.from(salt, 'base64'), Number(it), 32, 'sha256');
  const a = Buffer.from(hash, 'base64');
  return a.length === h.length && crypto.timingSafeEqual(a, h);
}
function sign(secret, payload) {
  const body = b64u(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return body + '.' + mac;
}
function verify(secret, token) {
  if (typeof token !== 'string') return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch { return null; }
}

function str(v, name, { max = 200, required = false } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(name + ' must be text');
  v = v.trim();
  if (required && !v) throw bad(name + ' is required');
  if (v.length > max) throw bad(name + ' is too long');
  return v;
}
function int(v, name, { min = 0, max = 1e9, required = true } = {}) {
  if (v === undefined || v === null || v === '') { if (required) throw bad(name + ' is required'); return null; }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(name + ' is invalid');
  return n;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function date(v, name, required = true) {
  if (!v && !required) return '';
  if (typeof v !== 'string' || !DATE_RE.test(v) || isNaN(Date.parse(v + 'T00:00:00Z'))) throw bad(name + ' must be YYYY-MM-DD');
  return v;
}
function addMinutes(local, minutes) {
  const d = new Date(local + ':00Z');
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d.toISOString().slice(0, 16);
}
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // block spreadsheet formula injection
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(cols, rows) {
  return '\ufeff' + [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
}
const money = (c) => (c / 100).toFixed(2);

function need(user, roles) {
  if (!user) throw new HttpError(401, 'Sign in required');
  if (!roles.includes(user.role)) throw new HttpError(403, 'Your role cannot do this');
}

// ---------- app ----------
function createApp(db, { secret }) {
  if (!secret || secret.length < 16) throw new Error('SESSION_SECRET must be at least 16 characters');
  let ready = null;
  const init = () => (ready ||= (async () => { for (const s of SCHEMA) await db.query(s); })().catch((e) => { ready = null; throw e; }));

  async function audit(user, action, entity, entityId, detail = '') {
    try { await db.query('INSERT INTO audit(ts,user_id,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)', [nowIso(), user ? user.id : null, action, entity, entityId, detail]); } catch { /* audit must not break the request */ }
  }
  const one = async (sql, args) => (await db.query(sql, args)).rows[0] || null;

  async function authenticate(headers) {
    const h = headers.authorization || headers.Authorization || '';
    const m = /^Bearer (.+)$/.exec(h);
    if (!m) return null;
    const p = verify(secret, m[1]);
    if (!p) return null;
    const u = await one('SELECT id, username, name, role, active FROM users WHERE id = ?', [p.uid]);
    if (!u || !u.active) return null;
    return u;
  }
  const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, active: !!u.active });
  const sessionFor = (u) => ({ token: sign(secret, { uid: u.id, exp: Date.now() + SESSION_HOURS * 3600e3 }), user: publicUser(u) });

  function validatePassword(pw) {
    if (typeof pw !== 'string' || pw.length < 8) throw bad('Password must be at least 8 characters');
    if (pw.length > 200) throw bad('Password is too long');
  }
  function validateUsername(u) {
    u = str(u, 'username', { required: true, max: 40 }).toLowerCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(u)) throw bad('Username: 3 to 40 letters, numbers, dot, dash or underscore');
    return u;
  }

  const routes = [];
  const route = (method, pattern, roles, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), roles, fn });

  // ----- public -----
  route('GET', '/health', null, async () => ({ ok: true }));
  route('GET', '/setup-status', null, async () => {
    const r = await one('SELECT COUNT(*) AS n FROM users');
    return { needs_setup: r.n === 0 };
  });
  route('POST', '/setup', null, async ({ body }) => {
    const name = str(body.name, 'name', { required: true, max: 80 });
    const username = validateUsername(body.username);
    validatePassword(body.password);
    const pw = await hashPw(body.password);
    const r = await db.query(
      "INSERT INTO users(username,name,role,pw,active,created_at) SELECT ?,?,'admin',?,1,? WHERE NOT EXISTS (SELECT 1 FROM users)",
      [username, name, pw, nowIso()]);
    if (!r.changes) throw new HttpError(409, 'Setup is already done');
    const u = await one('SELECT * FROM users WHERE username = ?', [username]);
    await audit(u, 'setup', 'user', u.id);
    return sessionFor(u);
  });
  route('POST', '/login', null, async ({ body }) => {
    const username = str(body.username, 'username', { required: true, max: 40 }).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const att = await one('SELECT * FROM login_attempts WHERE username = ?', [username]);
    if (att && att.locked_until && att.locked_until > nowIso()) throw new HttpError(429, 'Too many failed attempts. Try again in a few minutes.');
    const u = await one('SELECT * FROM users WHERE username = ?', [username]);
    // run the hash even for unknown users so timing does not reveal them
    const ok = u ? await checkPw(password, u.pw) : (await checkPw(password, 'pbkdf2$1000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), false);
    if (!ok || !u.active) {
      const fails = (att ? att.fails : 0) + 1;
      const lock = fails >= 5 ? new Date(Date.now() + 10 * 60e3).toISOString() : '';
      await db.query('INSERT INTO login_attempts(username,fails,locked_until) VALUES (?,?,?) ON CONFLICT(username) DO UPDATE SET fails=excluded.fails, locked_until=excluded.locked_until', [username, lock ? 0 : fails, lock]);
      throw new HttpError(401, 'Wrong username or password');
    }
    await db.query('DELETE FROM login_attempts WHERE username = ?', [username]);
    await audit(u, 'login', 'user', u.id);
    return sessionFor(u);
  });

  // ----- any signed in user -----
  const ALL = ROLES;
  route('GET', '/me', ALL, async ({ user }) => publicUser(user));
  route('POST', '/password', ALL, async ({ user, body }) => {
    validatePassword(body.new_password);
    const u = await one('SELECT * FROM users WHERE id = ?', [user.id]);
    if (!(await checkPw(String(body.current_password || ''), u.pw))) throw new HttpError(403, 'Current password is wrong');
    await db.query('UPDATE users SET pw = ? WHERE id = ?', [await hashPw(body.new_password), user.id]);
    await audit(user, 'password_change', 'user', user.id);
    return { ok: true };
  });
  route('GET', '/doctors', ALL, async () => ({ doctors: (await db.query("SELECT id, name FROM users WHERE role='doctor' AND active=1 ORDER BY name")).rows }));

  // ----- users (admin) -----
  route('GET', '/users', ['admin'], async () => ({ users: (await db.query('SELECT id, username, name, role, active, created_at FROM users ORDER BY name')).rows }));
  route('POST', '/users', ['admin'], async ({ user, body }) => {
    const username = validateUsername(body.username);
    const name = str(body.name, 'name', { required: true, max: 80 });
    if (!ROLES.includes(body.role)) throw bad('role is invalid');
    validatePassword(body.password);
    try {
      const r = await db.query('INSERT INTO users(username,name,role,pw,active,created_at) VALUES (?,?,?,?,1,?)', [username, name, body.role, await hashPw(body.password), nowIso()]);
      await audit(user, 'create', 'user', r.lastId, username + ' as ' + body.role);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'That username is taken'); throw e; }
  });
  route('PATCH', '/users/:id', ['admin'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const target = await one('SELECT * FROM users WHERE id = ?', [id]);
    if (!target) throw new HttpError(404, 'User not found');
    const sets = [], args = [];
    if (body.name !== undefined) { sets.push('name = ?'); args.push(str(body.name, 'name', { required: true, max: 80 })); }
    if (body.role !== undefined) { if (!ROLES.includes(body.role)) throw bad('role is invalid'); sets.push('role = ?'); args.push(body.role); }
    if (body.active !== undefined) { sets.push('active = ?'); args.push(body.active ? 1 : 0); }
    if (body.password !== undefined) { validatePassword(body.password); sets.push('pw = ?'); args.push(await hashPw(body.password)); }
    if (!sets.length) throw bad('Nothing to change');
    // never lock the clinic out: keep at least one active admin
    const demotes = (body.role !== undefined && body.role !== 'admin') || body.active === false || body.active === 0;
    if (target.role === 'admin' && target.active && demotes) {
      const r = await one("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND active=1 AND id <> ?", [id]);
      if (r.n === 0) throw new HttpError(409, 'There must be at least one active admin');
    }
    await db.query('UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?', [...args, id]);
    await audit(user, 'update', 'user', id, Object.keys(body).filter((k) => k !== 'password').join(',') + (body.password ? ',password' : ''));
    return { ok: true };
  });

  // ----- patients -----
  const PATIENT_STAFF = ALL;
  route('GET', '/patients', PATIENT_STAFF, async ({ query }) => {
    const q = str(query.q || '', 'q', { max: 80 });
    const like = '%' + q.replace(/[%_\\]/g, (c) => '\\' + c) + '%';
    const r = q
      ? await db.query("SELECT * FROM patients WHERE name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' ORDER BY name LIMIT 100", [like, like])
      : await db.query('SELECT * FROM patients ORDER BY id DESC LIMIT 100');
    return { patients: r.rows };
  });
  function patientFields(b) {
    return {
      name: str(b.name, 'name', { required: true, max: 100 }),
      phone: str(b.phone, 'phone', { max: 30 }),
      dob: date(b.dob || '', 'dob', false),
      sex: ['', 'female', 'male'].includes(b.sex || '') ? (b.sex || '') : (() => { throw bad('sex is invalid'); })(),
      allergies: str(b.allergies, 'allergies', { max: 300 })
    };
  }
  route('POST', '/patients', ['admin', 'reception'], async ({ user, body }) => {
    const f = patientFields(body);
    const r = await db.query('INSERT INTO patients(name,phone,dob,sex,allergies,created_at,created_by) VALUES (?,?,?,?,?,?,?)', [f.name, f.phone, f.dob, f.sex, f.allergies, nowIso(), user.id]);
    await audit(user, 'create', 'patient', r.lastId);
    return { id: r.lastId };
  });
  route('GET', '/patients/:id', PATIENT_STAFF, async ({ user, params }) => {
    const id = int(params.id, 'id', { min: 1 });
    const p = await one('SELECT * FROM patients WHERE id = ?', [id]);
    if (!p) throw new HttpError(404, 'Patient not found');
    const out = { patient: p };
    out.appointments = (await db.query('SELECT a.*, u.name AS doctor_name FROM appointments a JOIN users u ON u.id=a.doctor_id WHERE a.patient_id = ? ORDER BY a.starts_at DESC LIMIT 50', [id])).rows;
    if (user.role !== 'doctor') {
      out.invoices = (await db.query(`SELECT i.id, i.total, i.status, i.created_at,
        COALESCE((SELECT SUM(amount) FROM payments WHERE invoice_id=i.id),0) AS paid FROM invoices i WHERE patient_id = ? ORDER BY i.id DESC LIMIT 50`, [id])).rows;
    }
    if (user.role !== 'reception') {
      out.visits = (await db.query('SELECT v.*, u.name AS doctor_name FROM visits v JOIN users u ON u.id=v.doctor_id WHERE v.patient_id = ? ORDER BY v.id DESC LIMIT 50', [id])).rows;
    }
    return out;
  });
  route('PATCH', '/patients/:id', ['admin', 'reception'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const f = patientFields(body);
    const r = await db.query('UPDATE patients SET name=?, phone=?, dob=?, sex=?, allergies=? WHERE id=?', [f.name, f.phone, f.dob, f.sex, f.allergies, id]);
    if (!r.changes) throw new HttpError(404, 'Patient not found');
    await audit(user, 'update', 'patient', id);
    return { ok: true };
  });

  // ----- appointments -----
  const APPT_SQL = `SELECT a.*, p.name AS patient_name, p.phone AS patient_phone, u.name AS doctor_name
    FROM appointments a JOIN patients p ON p.id=a.patient_id JOIN users u ON u.id=a.doctor_id`;
  route('GET', '/appointments', ALL, async ({ user, query }) => {
    const where = [], args = [];
    if (query.date) { where.push('a.starts_at >= ? AND a.starts_at < ?'); const d = date(query.date, 'date'); args.push(d + 'T00:00', addMinutes(d + 'T00:00', 1440)); }
    if (query.patient) { where.push('a.patient_id = ?'); args.push(int(query.patient, 'patient', { min: 1 })); }
    if (user.role === 'doctor') { where.push('a.doctor_id = ?'); args.push(user.id); }
    else if (query.doctor) { where.push('a.doctor_id = ?'); args.push(int(query.doctor, 'doctor', { min: 1 })); }
    const r = await db.query(APPT_SQL + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY a.starts_at LIMIT 300', args);
    return { appointments: r.rows };
  });
  route('POST', '/appointments', ['admin', 'reception'], async ({ user, body }) => {
    const patient = int(body.patient_id, 'patient_id', { min: 1 });
    const doctor = int(body.doctor_id, 'doctor_id', { min: 1 });
    const d = date(body.date, 'date');
    if (!TIME_RE.test(body.time || '')) throw bad('time must be HH:MM');
    const minutes = int(body.minutes || 20, 'minutes', { min: 5, max: 240 });
    const reason = str(body.reason, 'reason', { max: 200 });
    if (!(await one('SELECT 1 AS x FROM patients WHERE id = ?', [patient]))) throw new HttpError(404, 'Patient not found');
    if (!(await one("SELECT 1 AS x FROM users WHERE id = ? AND role='doctor' AND active=1", [doctor]))) throw new HttpError(404, 'Doctor not found');
    const start = d + 'T' + body.time, end = addMinutes(start, minutes);
    const r = await db.query(`INSERT INTO appointments(patient_id,doctor_id,starts_at,ends_at,status,reason,created_at,created_by)
      SELECT ?,?,?,?,'scheduled',?,?,? WHERE
        NOT EXISTS (SELECT 1 FROM appointments WHERE doctor_id=? AND status IN ('scheduled','checked_in') AND starts_at < ? AND ends_at > ?)
        AND NOT EXISTS (SELECT 1 FROM appointments WHERE patient_id=? AND status IN ('scheduled','checked_in') AND starts_at < ? AND ends_at > ?)`,
      [patient, doctor, start, end, reason, nowIso(), user.id, doctor, end, start, patient, end, start]);
    if (!r.changes) throw new HttpError(409, 'That time overlaps another appointment for this doctor or patient');
    await audit(user, 'create', 'appointment', r.lastId, start);
    return { id: r.lastId };
  });
  const NEXT = { scheduled: ['checked_in', 'cancelled', 'no_show', 'done'], checked_in: ['done', 'cancelled'], done: [], cancelled: [], no_show: [] };
  const STATUS_BY_ROLE = { admin: ['checked_in', 'cancelled', 'no_show', 'done'], reception: ['checked_in', 'cancelled', 'no_show'], doctor: ['checked_in', 'done'] };
  route('PATCH', '/appointments/:id', ALL, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const a = await one('SELECT * FROM appointments WHERE id = ?', [id]);
    if (!a) throw new HttpError(404, 'Appointment not found');
    if (user.role === 'doctor' && a.doctor_id !== user.id) throw new HttpError(403, 'Not your appointment');
    if (body.status !== undefined) {
      if (!STATUS_BY_ROLE[user.role].includes(body.status)) throw new HttpError(403, 'Your role cannot set that status');
      if (!NEXT[a.status].includes(body.status)) throw new HttpError(409, 'Cannot go from ' + a.status + ' to ' + body.status);
      await db.query('UPDATE appointments SET status = ? WHERE id = ?', [body.status, id]);
      await audit(user, 'status', 'appointment', id, a.status + '->' + body.status);
      return { ok: true };
    }
    if (user.role === 'doctor') throw new HttpError(403, 'Your role cannot reschedule');
    if (!['scheduled', 'checked_in'].includes(a.status)) throw new HttpError(409, 'Only open appointments can be changed');
    const d = date(body.date, 'date');
    if (!TIME_RE.test(body.time || '')) throw bad('time must be HH:MM');
    const minutes = int(body.minutes || 20, 'minutes', { min: 5, max: 240 });
    const start = d + 'T' + body.time, end = addMinutes(start, minutes);
    const r = await db.query(`UPDATE appointments SET starts_at=?, ends_at=?, reason=? WHERE id=?
      AND NOT EXISTS (SELECT 1 FROM appointments WHERE id<>? AND doctor_id=? AND status IN ('scheduled','checked_in') AND starts_at < ? AND ends_at > ?)
      AND NOT EXISTS (SELECT 1 FROM appointments WHERE id<>? AND patient_id=? AND status IN ('scheduled','checked_in') AND starts_at < ? AND ends_at > ?)`,
      [start, end, str(body.reason, 'reason', { max: 200 }), id, id, a.doctor_id, end, start, id, a.patient_id, end, start]);
    if (!r.changes) throw new HttpError(409, 'That time overlaps another appointment for this doctor or patient');
    await audit(user, 'reschedule', 'appointment', id, start);
    return { ok: true };
  });

  // ----- visits (clinical notes: doctor and admin only) -----
  route('POST', '/visits', ['admin', 'doctor'], async ({ user, body }) => {
    const apptId = int(body.appointment_id, 'appointment_id', { min: 1 });
    const a = await one('SELECT * FROM appointments WHERE id = ?', [apptId]);
    if (!a) throw new HttpError(404, 'Appointment not found');
    if (user.role === 'doctor' && a.doctor_id !== user.id) throw new HttpError(403, 'Not your appointment');
    if (!['scheduled', 'checked_in'].includes(a.status)) throw new HttpError(409, 'This appointment is already closed');
    const diagnosis = str(body.diagnosis, 'diagnosis', { max: 500 });
    const notes = str(body.notes, 'notes', { max: 4000 });
    try {
      const r = await db.query('INSERT INTO visits(appointment_id,patient_id,doctor_id,diagnosis,notes,created_at) VALUES (?,?,?,?,?,?)', [apptId, a.patient_id, a.doctor_id, diagnosis, notes, nowIso()]);
      await db.query("UPDATE appointments SET status='done' WHERE id = ?", [apptId]);
      await audit(user, 'create', 'visit', r.lastId);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'A visit is already recorded'); throw e; }
  });

  // ----- invoices and payments (reception and admin) -----
  const BILLING = ['admin', 'reception'];
  const INV_SQL = `SELECT i.id, i.patient_id, i.appointment_id, i.total, i.note, i.status, i.created_at, p.name AS patient_name,
    COALESCE((SELECT SUM(amount) FROM payments WHERE invoice_id=i.id),0) AS paid
    FROM invoices i JOIN patients p ON p.id=i.patient_id`;
  route('GET', '/invoices', BILLING, async ({ query }) => {
    const where = [], args = [];
    if (query.patient) { where.push('i.patient_id = ?'); args.push(int(query.patient, 'patient', { min: 1 })); }
    const r = await db.query(INV_SQL + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY i.id DESC LIMIT 200', args);
    let rows = r.rows;
    if (query.state === 'unpaid') rows = rows.filter((x) => x.status === 'open' && x.paid < x.total);
    return { invoices: rows };
  });
  route('POST', '/invoices', BILLING, async ({ user, body }) => {
    const patient = int(body.patient_id, 'patient_id', { min: 1 });
    if (!(await one('SELECT 1 AS x FROM patients WHERE id = ?', [patient]))) throw new HttpError(404, 'Patient not found');
    const appt = int(body.appointment_id, 'appointment_id', { min: 1, required: false });
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 30) throw bad('Add between 1 and 30 line items');
    let total = 0;
    const items = body.items.map((it) => {
      const description = str(it.description, 'description', { required: true, max: 120 });
      const qty = int(it.qty ?? 1, 'qty', { min: 1, max: 999 });
      const unit = Math.round(Number(it.unit) * 100);
      if (!Number.isFinite(unit) || unit < 0 || unit > 1e9) throw bad('unit price is invalid');
      total += qty * unit;
      return { description, qty, unit };
    });
    if (total > 1e10) throw bad('Total is too large');
    const r = await db.query('INSERT INTO invoices(patient_id,appointment_id,items,total,note,status,created_at,created_by) VALUES (?,?,?,?,?,?,?,?)',
      [patient, appt, JSON.stringify(items), total, str(body.note, 'note', { max: 200 }), 'open', nowIso(), user.id]);
    await audit(user, 'create', 'invoice', r.lastId, money(total));
    return { id: r.lastId };
  });
  route('GET', '/invoices/:id', BILLING, async ({ params }) => {
    const id = int(params.id, 'id', { min: 1 });
    const inv = await one(INV_SQL + ' WHERE i.id = ?', [id]);
    if (!inv) throw new HttpError(404, 'Invoice not found');
    const full = await one('SELECT items FROM invoices WHERE id = ?', [id]);
    inv.items = JSON.parse(full.items);
    inv.payments = (await db.query('SELECT p.*, u.name AS by_name FROM payments p LEFT JOIN users u ON u.id=p.created_by WHERE invoice_id = ? ORDER BY p.id', [id])).rows;
    return inv;
  });
  route('POST', '/invoices/:id/payments', BILLING, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const amount = Math.round(Number(body.amount) * 100);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e10) throw bad('amount is invalid');
    if (!METHODS.includes(body.method)) throw bad('method is invalid');
    if (!(await one('SELECT 1 AS x FROM invoices WHERE id = ?', [id]))) throw new HttpError(404, 'Invoice not found');
    const r = await db.query(`INSERT INTO payments(invoice_id,amount,method,created_at,created_by)
      SELECT ?,?,?,?,? WHERE (SELECT status FROM invoices WHERE id=?) = 'open'
      AND (SELECT total FROM invoices WHERE id=?) - COALESCE((SELECT SUM(amount) FROM payments WHERE invoice_id=?),0) >= ?`,
      [id, amount, body.method, nowIso(), user.id, id, id, id, amount]);
    if (!r.changes) throw new HttpError(409, 'Invoice is void or the payment is more than the balance');
    await audit(user, 'payment', 'invoice', id, money(amount) + ' ' + body.method);
    return { id: r.lastId };
  });
  route('POST', '/invoices/:id/void', ['admin'], async ({ user, params }) => {
    const id = int(params.id, 'id', { min: 1 });
    const paid = await one('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE invoice_id = ?', [id]);
    if (paid.s > 0) throw new HttpError(409, 'An invoice with payments cannot be voided');
    const r = await db.query("UPDATE invoices SET status='void' WHERE id = ?", [id]);
    if (!r.changes) throw new HttpError(404, 'Invoice not found');
    await audit(user, 'void', 'invoice', id);
    return { ok: true };
  });

  // ----- dashboard, audit, export -----
  route('GET', '/dashboard', ALL, async ({ user, query }) => {
    const d = date(query.date || new Date().toISOString().slice(0, 10), 'date');
    const args = [d + 'T00:00', addMinutes(d + 'T00:00', 1440)];
    let sql = 'SELECT status, COUNT(*) AS n FROM appointments WHERE starts_at >= ? AND starts_at < ?';
    if (user.role === 'doctor') { sql += ' AND doctor_id = ?'; args.push(user.id); }
    const out = { date: d, by_status: Object.fromEntries((await db.query(sql + ' GROUP BY status', args)).rows.map((r) => [r.status, r.n])) };
    out.patients = (await one('SELECT COUNT(*) AS n FROM patients')).n;
    if (user.role !== 'doctor') {
      out.collected_today = (await one('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE created_at >= ? AND created_at < ?', [d + 'T00:00:00', addMinutes(d + 'T00:00', 1440) + ':00'])).s;
      out.outstanding = (await one("SELECT COALESCE(SUM(i.total - COALESCE((SELECT SUM(amount) FROM payments WHERE invoice_id=i.id),0)),0) AS s FROM invoices i WHERE i.status='open'")).s;
    }
    return out;
  });
  route('GET', '/audit', ['admin'], async () => ({ audit: (await db.query('SELECT a.*, u.username FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 200')).rows }));
  const EXPORTS = {
    patients: { roles: ['admin', 'reception'], cols: ['id', 'name', 'phone', 'dob', 'sex', 'allergies', 'created_at'], sql: 'SELECT id,name,phone,dob,sex,allergies,created_at FROM patients ORDER BY id' },
    appointments: { roles: ['admin', 'reception'], cols: ['id', 'starts_at', 'ends_at', 'status', 'patient_name', 'doctor_name', 'reason'], sql: APPT_SQL + ' ORDER BY a.starts_at' },
    invoices: { roles: ['admin', 'reception'], cols: ['id', 'created_at', 'patient_name', 'total', 'paid', 'status', 'note'], sql: INV_SQL + ' ORDER BY i.id', money: ['total', 'paid'] },
    payments: { roles: ['admin', 'reception'], cols: ['id', 'created_at', 'invoice_id', 'amount', 'method'], sql: 'SELECT id,created_at,invoice_id,amount,method FROM payments ORDER BY id', money: ['amount'] }
  };
  route('GET', '/export/:kind', ['admin', 'reception'], async ({ user, params }) => {
    const e = EXPORTS[params.kind];
    if (!e) throw new HttpError(404, 'Unknown export');
    need(user, e.roles);
    const rows = (await db.query(e.sql)).rows;
    if (e.money) rows.forEach((r) => e.money.forEach((k) => { r[k] = money(r[k]); }));
    await audit(user, 'export', params.kind, null, rows.length + ' rows');
    return { csv: toCsv(e.cols, rows), filename: 'clinic-' + params.kind + '-' + new Date().toISOString().slice(0, 10) + '.csv' };
  });

  // ----- dispatcher -----
  async function handle({ method, path, query = {}, headers = {}, body }) {
    try {
      await init();
      path = path.replace(/^\/api/, '').replace(/\/+$/, '') || '/';
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.re.exec(path);
        if (!m) continue;
        let user = null;
        if (r.roles) { user = await authenticate(headers); need(user, r.roles); }
        if (method !== 'GET' && (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body))) body = {};
        const out = await r.fn({ user, params: m.groups || {}, query, body: body || {} });
        if (out && out.csv !== undefined) return { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="' + out.filename + '"' }, text: out.csv };
        return { status: 200, json: out };
      }
      return { status: 404, json: { error: 'Not found' } };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, json: { error: e.message } };
      console.error('server error', e && e.message);
      return { status: 500, json: { error: 'Server error' } };
    }
  }
  return { handle };
}

module.exports = { createApp, hashPw, checkPw, addMinutes, toCsv };
