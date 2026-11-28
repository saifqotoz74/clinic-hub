'use strict';
// Turso (libSQL) over HTTP. No dependencies, works in any runtime with fetch.
function enc(v) {
  if (v === null || v === undefined) return { type: 'null' };
  if (typeof v === 'number') return Number.isInteger(v) ? { type: 'integer', value: String(v) } : { type: 'float', value: v };
  return { type: 'text', value: String(v) };
}
function dec(c) {
  if (!c || c.type === 'null') return null;
  if (c.type === 'integer') return Number(c.value);
  if (c.type === 'float') return Number(c.value);
  return c.value;
}
function createTurso(url, token, fetchImpl) {
  const f = fetchImpl || fetch;
  const base = url.replace(/^libsql:\/\//, 'https://').replace(/\/$/, '');
  async function query(sql, args = []) {
    const res = await f(base + '/v2/pipeline', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ requests: [{ type: 'execute', stmt: { sql, args: args.map(enc) } }, { type: 'close' }] })
    });
    if (!res.ok) throw new Error('database http ' + res.status);
    const j = await res.json();
    const r = j.results[0];
    if (r.type !== 'ok') {
      const msg = (r.error && r.error.message) || 'database error';
      const e = new Error(msg);
      if (/UNIQUE/i.test(msg)) e.unique = true;
      throw e;
    }
    const out = r.response.result;
    const cols = out.cols.map((c) => c.name);
    const rows = out.rows.map((row) => Object.fromEntries(cols.map((c, i) => [c, dec(row[i])])));
    return { rows, changes: out.affected_row_count, lastId: out.last_insert_rowid ? Number(out.last_insert_rowid) : null };
  }
  return { query };
}
module.exports = { createTurso };
