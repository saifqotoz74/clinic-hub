'use strict';
// Local dev: node server.js  (SQLite file ./dev.db, or TURSO_URL + TURSO_TOKEN to use Turso)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('./lib/app');
const { nodeHandler } = require('./lib/http');
const { createSqlite } = require('./lib/db-sqlite');
const { createTurso } = require('./lib/db-turso');

const db = process.env.TURSO_URL ? createTurso(process.env.TURSO_URL, process.env.TURSO_TOKEN) : createSqlite(process.env.DB_FILE || 'dev.db');
const api = nodeHandler(createApp(db, { secret: process.env.SESSION_SECRET || 'local-dev-secret-change-me' }));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/api')) return api(req, res);
  const p = req.url.split('?')[0];
  const file = path.join(__dirname, 'public', p === '/' ? 'index.html' : p);
  if (!file.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});
const port = process.env.PORT || 3000;
if (require.main === module) server.listen(port, () => console.log('http://localhost:' + port));
module.exports = { server };
