'use strict';
// Local SQLite (node:sqlite). Used by tests and the local dev server only.
const { DatabaseSync } = require('node:sqlite');
function createSqlite(file) {
  const db = new DatabaseSync(file || ':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  async function query(sql, args = []) {
    const st = db.prepare(sql);
    if (/^\s*(select|with|pragma)/i.test(sql)) return { rows: st.all(...args), changes: 0, lastId: null };
    try {
      const r = st.run(...args);
      return { rows: [], changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) e.unique = true;
      throw e;
    }
  }
  return { query };
}
module.exports = { createSqlite };
