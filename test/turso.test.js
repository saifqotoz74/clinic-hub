'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTurso } = require('../lib/db-turso');

test('turso adapter sends typed args and maps rows back to objects', async () => {
  let sent;
  const fake = async (url, opts) => {
    sent = { url, opts, body: JSON.parse(opts.body) };
    return { ok: true, json: async () => ({ results: [{ type: 'ok', response: { type: 'execute', result: { cols: [{ name: 'id' }, { name: 'name' }, { name: 'x' }], rows: [[{ type: 'integer', value: '7' }, { type: 'text', value: 'Mona' }, { type: 'null' }]], affected_row_count: 0, last_insert_rowid: null } } }, { type: 'ok', response: { type: 'close' } }] }) };
  };
  const db = createTurso('libsql://demo-user.aws-eu-central-1.turso.io', 'tok', fake);
  const r = await db.query('SELECT * FROM t WHERE a=? AND b=? AND c=? AND d=?', [1, 'x', null, 2.5]);
  assert.equal(sent.url, 'https://demo-user.aws-eu-central-1.turso.io/v2/pipeline');
  assert.equal(sent.opts.headers.authorization, 'Bearer tok');
  assert.deepEqual(sent.body.requests[0].stmt.args, [{ type: 'integer', value: '1' }, { type: 'text', value: 'x' }, { type: 'null' }, { type: 'float', value: 2.5 }]);
  assert.deepEqual(r.rows, [{ id: 7, name: 'Mona', x: null }]);
});

test('turso adapter flags unique errors and throws on http failure', async () => {
  const uniq = async () => ({ ok: true, json: async () => ({ results: [{ type: 'error', error: { message: 'UNIQUE constraint failed: users.username' } }] }) });
  await assert.rejects(createTurso('libsql://a.turso.io', 't', uniq).query('x'), (e) => e.unique === true);
  const down = async () => ({ ok: false, status: 502 });
  await assert.rejects(createTurso('libsql://a.turso.io', 't', down).query('x'), /http 502/);
});
