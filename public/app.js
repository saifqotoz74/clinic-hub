'use strict';
(function () {
  // ---------- tiny helpers ----------
  const $app = document.getElementById('app');
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v === false || v === null || v === undefined) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) { if (kid === null || kid === undefined || kid === false) continue; el.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
    return el;
  }
  const money = (c) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const today = () => new Date().toLocaleDateString('en-CA');
  const STATUS = { scheduled: ['Booked', ''], checked_in: ['Checked in', 'warn'], done: ['Done', 'ok'], cancelled: ['Cancelled', 'bad'], no_show: ['No show', 'bad'] };
  const badge = (s) => h('span', { class: 'badge ' + (STATUS[s] ? STATUS[s][1] : '') }, STATUS[s] ? STATUS[s][0] : s);

  let session = null;
  try { session = JSON.parse(sessionStorage.getItem('clinic-session') || 'null'); } catch { session = null; }
  const save = (s) => { session = s; if (s) sessionStorage.setItem('clinic-session', JSON.stringify(s)); else sessionStorage.removeItem('clinic-session'); };

  async function api(method, path, body, raw) {
    const res = await fetch('/api' + path, {
      method, headers: Object.assign({ 'content-type': 'application/json' }, session ? { authorization: 'Bearer ' + session.token } : {}),
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (raw && res.ok) return res;
    let j = {};
    try { j = await res.json(); } catch { /* not json */ }
    if (res.status === 401 && session) { save(null); render(); throw new Error('Session ended. Please sign in again.'); }
    if (!res.ok) throw new Error(j.error || 'Request failed (' + res.status + ')');
    return j;
  }
  function toast(msg) { const t = h('div', { class: 'toast', role: 'status' }, msg); document.body.append(t); setTimeout(() => t.remove(), 2600); }

  function modal(title, body) {
    const dlg = h('dialog', {}, h('h1', {}, title), body);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg); dlg.showModal();
    return dlg;
  }
  function errBox() { return h('div', { class: 'err', role: 'alert', hidden: true }); }
  function showErr(box, e) { box.textContent = e.message || String(e); box.hidden = false; }
  // wrap a submit handler: disables the button, shows errors
  function form(fields, onSubmit, label, extra) {
    const err = errBox();
    const btn = h('button', { class: 'btn', type: 'submit' }, label);
    const f = h('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); err.hidden = true; btn.disabled = true;
      try { await onSubmit(Object.fromEntries(new FormData(f).entries())); } catch (x) { showErr(err, x); } finally { btn.disabled = false; }
    } }, err, fields, h('div', { class: 'row' }, btn, extra));
    return f;
  }
  const field = (label, name, opts = {}) => {
    const id = 'f-' + name + Math.random().toString(36).slice(2, 6);
    let input;
    if (opts.options) input = h('select', { id, name }, opts.options.map(([v, t]) => h('option', { value: v, selected: String(opts.value) === String(v) }, t)));
    else if (opts.area) input = h('textarea', { id, name, maxlength: opts.max }, opts.value || '');
    else input = h('input', { id, name, type: opts.type || 'text', value: opts.value, autocomplete: opts.auto || 'off', inputmode: opts.mode, min: opts.min, step: opts.step, maxlength: opts.max, required: opts.required });
    return h('div', { class: 'field' }, h('label', { for: id }, label), input);
  };

  // ---------- auth screens ----------
  async function authScreen() {
    let needs = false;
    try { needs = (await api('GET', '/setup-status')).needs_setup; } catch (e) { $app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'err' }, e.message))); return; }
    const f = needs
      ? form([field('Your name', 'name', { required: true, auto: 'name' }), field('Username', 'username', { required: true, auto: 'username' }), field('Password (8+ characters)', 'password', { type: 'password', auto: 'new-password' })],
        async (v) => { save(await api('POST', '/setup', v)); render(); }, 'Create admin account')
      : form([field('Username', 'username', { required: true, auto: 'username' }), field('Password', 'password', { type: 'password', auto: 'current-password' })],
        async (v) => { save(await api('POST', '/login', v)); location.hash = '#/today'; render(); }, 'Sign in');
    $app.replaceChildren(h('div', { class: 'auth' }, h('h1', {}, 'Clinic Hub'),
      h('div', { class: 'card' }, needs ? h('p', { class: 'note' }, 'First run. This account becomes the clinic admin and can add doctors and reception staff.') : null, f)));
  }

  // ---------- shell ----------
  const NAV = [
    ['today', 'Today', ['admin', 'doctor', 'reception']],
    ['patients', 'Patients', ['admin', 'doctor', 'reception']],
    ['billing', 'Billing', ['admin', 'reception']],
    ['team', 'Team', ['admin']],
    ['account', 'Account', ['admin', 'doctor', 'reception']]
  ];
  function shell(active, content) {
    const u = session.user;
    const nav = h('nav', { class: 'nav', 'aria-label': 'Main' }, h('div', { class: 'brand' }, 'Clinic Hub'),
      NAV.filter((n) => n[2].includes(u.role)).map((n) => h('a', { href: '#/' + n[0], class: active === n[0] ? 'on' : '', 'aria-current': active === n[0] ? 'page' : false }, n[1])),
      h('div', { class: 'who' }, u.name, h('br'), u.role));
    $app.replaceChildren(h('div', { class: 'shell' }, nav, h('main', {}, content)));
  }

  // ---------- views ----------
  async function viewToday(date) {
    date = date || today();
    const u = session.user;
    const [d, a] = await Promise.all([api('GET', '/dashboard?date=' + date), api('GET', '/appointments?date=' + date)]);
    const bs = d.by_status;
    const open = (bs.scheduled || 0) + (bs.checked_in || 0);
    const stats = h('div', { class: 'stats' },
      stat(open, 'Still to see'), stat(bs.done || 0, 'Done'),
      u.role !== 'doctor' ? stat(money(d.collected_today || 0), 'Collected') : null,
      u.role !== 'doctor' ? stat(money(d.outstanding || 0), 'Outstanding, all time') : null);
    const dateIn = h('input', { type: 'date', value: date, 'aria-label': 'Date', onchange: (e) => e.target.value && (location.hash = '#/today/' + e.target.value) });
    const list = h('div', { class: 'card' }, a.appointments.length ? a.appointments.map((x) => apptRow(x, u, () => render())) : h('p', { class: 'muted' }, 'No appointments on this day.'));
    const book = u.role !== 'doctor' ? h('button', { class: 'btn', onclick: () => bookDialog(null, date) }, 'Book appointment') : null;
    shell('today', [h('div', { class: 'row sp' }, h('h1', {}, date === today() ? 'Today' : date), h('div', { class: 'row' }, dateIn, book)), stats, list]);
  }
  const stat = (n, label) => h('div', { class: 'stat' }, h('b', {}, n), h('span', {}, label));

  function apptRow(x, u, refresh) {
    const act = [];
    const set = (status) => async () => { try { await api('PATCH', '/appointments/' + x.id, { status }); refresh(); } catch (e) { toast(e.message); } };
    if (['scheduled', 'checked_in'].includes(x.status)) {
      if (x.status === 'scheduled') act.push(h('button', { class: 'btn sm alt', onclick: set('checked_in') }, 'Check in'));
      if (u.role !== 'reception') act.push(h('button', { class: 'btn sm', onclick: () => visitDialog(x, refresh) }, 'Start visit'));
      if (u.role !== 'doctor') {
        act.push(h('button', { class: 'btn sm alt', onclick: () => bookDialog(x, x.starts_at.slice(0, 10), refresh) }, 'Move'));
        act.push(h('button', { class: 'btn sm danger', onclick: () => { if (confirm('Cancel this appointment?')) set('cancelled')(); } }, 'Cancel'));
        if (x.status === 'scheduled') act.push(h('button', { class: 'btn sm danger', onclick: set('no_show') }, 'No show'));
      }
    }
    return h('div', { class: 'item' }, h('div', { class: 'time' }, x.starts_at.slice(11, 16)),
      h('div', { class: 'main' }, h('a', { class: 't', href: '#/patient/' + x.patient_id }, x.patient_name),
        h('div', { class: 'muted small' }, 'Dr ' + x.doctor_name + (x.reason ? ' · ' + x.reason : '') + ' · ' + x.starts_at.slice(0, 10))),
      badge(x.status), h('div', { class: 'actions' }, act));
  }

  async function bookDialog(existing, date, after) {
    const [docs, pats] = await Promise.all([api('GET', '/doctors'), existing ? Promise.resolve({ patients: [] }) : api('GET', '/patients')]);
    let dlg;
    const fields = [];
    let patientSel = null;
    if (!existing) {
      patientSel = field('Patient', 'patient_id', { options: [['', 'Choose patient...']].concat(pats.patients.map((p) => [p.id, p.name + (p.phone ? ' (' + p.phone + ')' : '')])), value: (window.__pickPatient || '') });
      fields.push(patientSel);
      fields.push(field('Doctor', 'doctor_id', { options: [['', 'Choose doctor...']].concat(docs.doctors.map((d) => [d.id, 'Dr ' + d.name])) }));
    }
    fields.push(h('div', { class: 'grid2' }, field('Date', 'date', { type: 'date', value: date || today(), required: true }), field('Time', 'time', { type: 'time', value: existing ? existing.starts_at.slice(11, 16) : '09:00', required: true })));
    fields.push(field('Length (minutes)', 'minutes', { type: 'number', mode: 'numeric', value: existing ? Math.round((new Date(existing.ends_at) - new Date(existing.starts_at)) / 60000) : 20, min: 5 }));
    fields.push(field('Reason', 'reason', { value: existing ? existing.reason : '', max: 200 }));
    const f = form(fields, async (v) => {
      if (existing) await api('PATCH', '/appointments/' + existing.id, { date: v.date, time: v.time, minutes: Number(v.minutes), reason: v.reason });
      else await api('POST', '/appointments', { patient_id: Number(v.patient_id), doctor_id: Number(v.doctor_id), date: v.date, time: v.time, minutes: Number(v.minutes), reason: v.reason });
      dlg.close(); toast(existing ? 'Appointment moved' : 'Appointment booked'); (after || render)();
    }, existing ? 'Save' : 'Book', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal(existing ? 'Move appointment' : 'Book appointment', f);
    window.__pickPatient = '';
  }

  function visitDialog(x, refresh) {
    let dlg;
    const f = form([h('p', { class: 'muted small' }, x.patient_name + ' · ' + x.starts_at.slice(0, 10) + ' ' + x.starts_at.slice(11, 16)),
      field('Diagnosis', 'diagnosis', { max: 500 }), field('Notes', 'notes', { area: true, max: 4000 })],
    async (v) => { await api('POST', '/visits', { appointment_id: x.id, diagnosis: v.diagnosis, notes: v.notes }); dlg.close(); toast('Visit saved'); refresh(); }, 'Save and finish', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal('Visit notes', f);
  }

  async function viewPatients() {
    const u = session.user;
    const input = h('input', { type: 'search', placeholder: 'Search name or phone', 'aria-label': 'Search patients', class: 'grow' });
    const list = h('div', { class: 'card' });
    async function load() {
      const r = await api('GET', '/patients?q=' + encodeURIComponent(input.value.trim()));
      list.replaceChildren(...(r.patients.length ? r.patients.map((p) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/patient/' + p.id }, p.name), h('div', { class: 'muted small' }, [p.phone, p.dob].filter(Boolean).join(' · ') || 'No details')), p.allergies ? h('span', { class: 'badge warn' }, 'Allergy') : null)) : [h('p', { class: 'muted' }, 'No patients found.')]));
    }
    let t; input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => load().catch((e) => toast(e.message)), 250); });
    shell('patients', [h('div', { class: 'row sp' }, h('h1', {}, 'Patients'), u.role !== 'doctor' ? h('button', { class: 'btn', onclick: () => patientDialog() }, 'New patient') : null), h('div', { class: 'row', style: 'margin-bottom:12px' }, input), list]);
    await load();
  }
  function patientDialog(p) {
    let dlg;
    const f = form([field('Full name', 'name', { value: p && p.name, required: true, max: 100 }),
      h('div', { class: 'grid2' }, field('Phone', 'phone', { value: p && p.phone, type: 'tel', mode: 'tel', max: 30 }), field('Date of birth', 'dob', { value: p && p.dob, type: 'date' })),
      field('Sex', 'sex', { options: [['', 'Not set'], ['female', 'Female'], ['male', 'Male']], value: p ? p.sex : '' }),
      field('Allergies', 'allergies', { value: p && p.allergies, max: 300 })],
    async (v) => {
      if (p) await api('PATCH', '/patients/' + p.id, v); else { const r = await api('POST', '/patients', v); location.hash = '#/patient/' + r.id; }
      dlg.close(); toast('Saved'); render();
    }, 'Save', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal(p ? 'Edit patient' : 'New patient', f);
  }

  async function viewPatient(id) {
    const u = session.user;
    const r = await api('GET', '/patients/' + id);
    const p = r.patient;
    const info = h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('div', {}, h('h1', { style: 'margin-bottom:4px' }, p.name), h('div', { class: 'muted' }, [p.phone, p.dob && 'Born ' + p.dob, p.sex].filter(Boolean).join(' · ') || 'No details')),
      u.role !== 'doctor' ? h('div', { class: 'actions' }, h('button', { class: 'btn sm alt', onclick: () => patientDialog(p) }, 'Edit'), h('button', { class: 'btn sm', onclick: () => { window.__pickPatient = String(p.id); bookDialog(null, today()); } }, 'Book')) : null),
      p.allergies ? h('p', { style: 'margin:10px 0 0' }, h('span', { class: 'badge warn' }, 'Allergies'), ' ' + p.allergies) : null);
    const appts = h('div', { class: 'card' }, h('h2', {}, 'Appointments'), r.appointments.length ? r.appointments.map((x) => apptRow(x, u, () => render())) : h('p', { class: 'muted' }, 'None yet.'));
    const blocks = [info, appts];
    if (r.invoices) blocks.push(h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('h2', {}, 'Invoices'), h('button', { class: 'btn sm', onclick: () => invoiceDialog(p) }, 'New invoice')),
      r.invoices.length ? r.invoices.map((i) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/invoice/' + i.id }, 'Invoice #' + i.id), h('div', { class: 'muted small' }, i.created_at.slice(0, 10))), invBadge(i), h('div', { class: 'num' }, money(i.total)))) : h('p', { class: 'muted' }, 'None yet.')));
    if (r.visits) blocks.push(h('div', { class: 'card' }, h('h2', {}, 'Clinical notes'), r.visits.length ? r.visits.map((v) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('div', { class: 't' }, v.diagnosis || 'No diagnosis'), h('div', { class: 'small', style: 'white-space:pre-wrap' }, v.notes), h('div', { class: 'muted small' }, v.created_at.slice(0, 10) + ' · Dr ' + v.doctor_name)))) : h('p', { class: 'muted' }, 'No visits recorded.')));
    shell('patients', [h('p', {}, h('a', { href: '#/patients' }, 'All patients')), blocks]);
  }
  function invBadge(i) {
    if (i.status === 'void') return h('span', { class: 'badge bad' }, 'Void');
    if (i.paid >= i.total) return h('span', { class: 'badge ok' }, 'Paid');
    return h('span', { class: 'badge warn' }, i.paid ? 'Part paid' : 'Unpaid');
  }

  async function viewBilling() {
    const r = await api('GET', '/invoices');
    let only = false;
    const list = h('div', { class: 'card' });
    const chk = h('input', { type: 'checkbox', id: 'unp', style: 'width:auto;min-height:0', onchange: (e) => { only = e.target.checked; draw(); } });
    function draw() {
      const rows = r.invoices.filter((i) => !only || (i.status === 'open' && i.paid < i.total));
      list.replaceChildren(...(rows.length ? rows.map((i) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/invoice/' + i.id }, '#' + i.id + ' · ' + i.patient_name), h('div', { class: 'muted small' }, i.created_at.slice(0, 10) + ' · paid ' + money(i.paid))), invBadge(i), h('div', { class: 'num' }, money(i.total)))) : [h('p', { class: 'muted' }, 'No invoices.')]));
    }
    draw();
    shell('billing', [h('div', { class: 'row sp' }, h('h1', {}, 'Billing'), h('button', { class: 'btn', onclick: async () => { const p = await api('GET', '/patients'); pickPatientDialog(p.patients); } }, 'New invoice')),
      h('div', { class: 'row', style: 'margin-bottom:12px' }, chk, h('label', { for: 'unp', style: 'margin:0' }, 'Only unpaid')), list]);
  }
  function pickPatientDialog(patients) {
    let dlg;
    const f = form([field('Patient', 'patient', { options: [['', 'Choose patient...']].concat(patients.map((p) => [p.id, p.name])) })], async (v) => {
      const p = patients.find((x) => String(x.id) === v.patient); if (!p) throw new Error('Choose a patient'); dlg.close(); invoiceDialog(p);
    }, 'Continue', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal('New invoice', f);
  }
  function invoiceDialog(p) {
    let dlg;
    const rows = h('div', {});
    const addRow = () => rows.append(h('div', { class: 'grid2', style: 'margin-bottom:8px' }, h('input', { name: 'desc', placeholder: 'Service', 'aria-label': 'Service', maxlength: 120 }), h('div', { class: 'grid2' }, h('input', { name: 'qty', type: 'number', mode: 'numeric', value: 1, min: 1, 'aria-label': 'Quantity' }), h('input', { name: 'unit', type: 'number', step: '0.01', min: 0, placeholder: 'Price', 'aria-label': 'Unit price' }))));
    addRow();
    const err = errBox();
    const save = h('button', { class: 'btn', type: 'button', onclick: async () => {
      err.hidden = true;
      const items = [...rows.children].map((r) => ({ description: r.querySelector('[name=desc]').value, qty: Number(r.querySelector('[name=qty]').value), unit: Number(r.querySelector('[name=unit]').value) })).filter((i) => i.description || i.unit);
      save.disabled = true;
      try { const r = await api('POST', '/invoices', { patient_id: p.id, items, note: note.value }); dlg.close(); location.hash = '#/invoice/' + r.id; render(); } catch (e) { showErr(err, e); } finally { save.disabled = false; }
    } }, 'Create invoice');
    const note = h('input', { placeholder: 'Note (optional)', maxlength: 200, 'aria-label': 'Note' });
    dlg = modal('Invoice for ' + p.name, h('div', {}, err, rows, h('div', { class: 'row', style: 'margin:8px 0 12px' }, h('button', { class: 'btn sm alt', type: 'button', onclick: addRow }, 'Add line')), h('div', { class: 'field' }, note), h('div', { class: 'row' }, save, h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'))));
  }
  async function viewInvoice(id) {
    const u = session.user;
    const i = await api('GET', '/invoices/' + id);
    const balance = i.total - i.paid;
    const pay = i.status === 'open' && balance > 0 ? form([h('div', { class: 'grid2' }, field('Amount', 'amount', { type: 'number', step: '0.01', value: (balance / 100).toFixed(2), min: 0 }), field('Method', 'method', { options: [['cash', 'Cash'], ['card', 'Card'], ['transfer', 'Transfer']] }))],
      async (v) => { await api('POST', '/invoices/' + id + '/payments', { amount: Number(v.amount), method: v.method }); toast('Payment recorded'); render(); }, 'Record payment') : null;
    const voidBtn = u.role === 'admin' && i.status === 'open' && i.paid === 0 ? h('button', { class: 'btn sm danger', onclick: async () => { if (confirm('Void this invoice?')) { try { await api('POST', '/invoices/' + id + '/void', {}); render(); } catch (e) { toast(e.message); } } } }, 'Void') : null;
    shell('billing', [h('p', {}, h('a', { href: '#/billing' }, 'All invoices')),
      h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('h1', { style: 'margin:0' }, 'Invoice #' + i.id), invBadge(i)),
        h('p', { class: 'muted' }, h('a', { href: '#/patient/' + i.patient_id }, i.patient_name), ' · ' + i.created_at.slice(0, 10) + (i.note ? ' · ' + i.note : '')),
        i.items.map((x) => h('div', { class: 'item' }, h('div', { class: 'main' }, x.description, h('span', { class: 'muted' }, ' × ' + x.qty)), h('div', { class: 'num' }, money(x.qty * x.unit)))),
        h('div', { class: 'item' }, h('div', { class: 'main t' }, 'Total'), h('div', { class: 'num t' }, money(i.total))),
        h('div', { class: 'item' }, h('div', { class: 'main' }, 'Balance'), h('div', { class: 'num' }, money(balance))), voidBtn),
      h('div', { class: 'card' }, h('h2', {}, 'Payments'), i.payments.length ? i.payments.map((p) => h('div', { class: 'item' }, h('div', { class: 'main' }, p.method, h('div', { class: 'muted small' }, p.created_at.slice(0, 16).replace('T', ' ') + ' UTC' + (p.by_name ? ' · ' + p.by_name : ''))), h('div', { class: 'num' }, money(p.amount)))) : h('p', { class: 'muted' }, 'No payments yet.'), pay ? h('div', { style: 'margin-top:12px' }, pay) : null)]);
  }

  async function viewTeam() {
    const [u, a] = await Promise.all([api('GET', '/users'), api('GET', '/audit')]);
    const me = session.user;
    const rows = u.users.map((x) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('div', { class: 't' }, x.name), h('div', { class: 'muted small' }, x.username + ' · ' + x.role)),
      x.active ? null : h('span', { class: 'badge bad' }, 'Disabled'),
      h('div', { class: 'actions' }, h('button', { class: 'btn sm alt', onclick: () => userDialog(x) }, 'Edit'))));
    const log = h('div', { class: 'card' }, h('h2', {}, 'Recent activity'), a.audit.slice(0, 40).map((e) => h('div', { class: 'item small' }, h('div', { class: 'main' }, (e.username || 'system') + ' ' + e.action + ' ' + e.entity + (e.entity_id ? ' #' + e.entity_id : ''), e.detail ? h('span', { class: 'muted' }, ' · ' + e.detail) : null), h('div', { class: 'muted' }, e.ts.slice(0, 16).replace('T', ' ')))));
    shell('team', [h('div', { class: 'row sp' }, h('h1', {}, 'Team'), h('button', { class: 'btn', onclick: () => userDialog() }, 'Add user')), h('div', { class: 'card' }, rows), log]);
    void me;
  }
  function userDialog(x) {
    let dlg;
    const f = form([field('Name', 'name', { value: x && x.name, required: true, max: 80 }),
      x ? null : field('Username', 'username', { required: true, max: 40 }),
      field('Role', 'role', { options: [['doctor', 'Doctor'], ['reception', 'Reception'], ['admin', 'Admin']], value: x ? x.role : 'reception' }),
      x ? field('Status', 'active', { options: [['1', 'Active'], ['0', 'Disabled']], value: x.active ? '1' : '0' }) : null,
      field(x ? 'New password (leave empty to keep)' : 'Password (8+ characters)', 'password', { type: 'password', auto: 'new-password' })],
    async (v) => {
      if (x) { const body = { name: v.name, role: v.role, active: v.active === '1' }; if (v.password) body.password = v.password; await api('PATCH', '/users/' + x.id, body); }
      else await api('POST', '/users', v);
      dlg.close(); toast('Saved'); render();
    }, 'Save', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal(x ? 'Edit user' : 'Add user', f);
  }

  function viewAccount() {
    const u = session.user;
    const pw = form([field('Current password', 'current_password', { type: 'password', auto: 'current-password' }), field('New password (8+ characters)', 'new_password', { type: 'password', auto: 'new-password' })],
      async (v) => { await api('POST', '/password', v); toast('Password changed'); pw.reset(); }, 'Change password');
    const dl = (kind) => h('button', { class: 'btn alt', onclick: async () => {
      try { const res = await api('GET', '/export/' + kind, undefined, true); const blob = await res.blob(); const a = h('a', { href: URL.createObjectURL(blob), download: 'clinic-' + kind + '.csv' }); document.body.append(a); a.click(); a.remove(); } catch (e) { toast(e.message); }
    } }, kind[0].toUpperCase() + kind.slice(1));
    shell('account', [h('h1', {}, 'Account'), h('div', { class: 'card' }, h('p', {}, u.name + ' · ' + u.role + ' · ' + u.username)),
      h('div', { class: 'card' }, h('h2', {}, 'Change password'), pw),
      ['admin', 'reception'].includes(u.role) ? h('div', { class: 'card' }, h('h2', {}, 'Export CSV'), h('div', { class: 'row' }, dl('patients'), dl('appointments'), dl('invoices'), dl('payments'))) : null,
      h('button', { class: 'btn danger', onclick: () => { save(null); render(); } }, 'Sign out')]);
  }

  // ---------- router ----------
  let busy = 0;
  async function render() {
    const n = ++busy;
    document.querySelectorAll('dialog').forEach((d) => d.close());
    if (!session) return authScreen();
    const parts = (location.hash.replace(/^#\//, '') || 'today').split('/');
    try {
      switch (parts[0]) {
        case 'patients': await viewPatients(); break;
        case 'patient': await viewPatient(parts[1]); break;
        case 'billing': if (session.user.role === 'doctor') throw new Error('Not available for your role'); await viewBilling(); break;
        case 'invoice': await viewInvoice(parts[1]); break;
        case 'team': if (session.user.role !== 'admin') throw new Error('Not available for your role'); await viewTeam(); break;
        case 'account': viewAccount(); break;
        default: await viewToday(parts[1]);
      }
    } catch (e) {
      if (n !== busy || !session) return;
      shell('today', [h('div', { class: 'err' }, e.message), h('a', { href: '#/today' }, 'Back to today')]);
    }
  }
  window.addEventListener('hashchange', render);
  render();
})();
