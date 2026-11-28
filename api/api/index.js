'use strict';
const { createApp } = require('../lib/app');
const { createTurso } = require('../lib/db-turso');
const { nodeHandler } = require('../lib/http');

let handler;
module.exports = async (req, res) => {
  if (!handler) {
    const { TURSO_URL, TURSO_TOKEN, SESSION_SECRET } = process.env;
    if (!TURSO_URL || !TURSO_TOKEN || !SESSION_SECRET) {
      res.statusCode = 500; res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ error: 'Server is not configured (TURSO_URL, TURSO_TOKEN, SESSION_SECRET)' }));
    }
    handler = nodeHandler(createApp(createTurso(TURSO_URL, TURSO_TOKEN), { secret: SESSION_SECRET }));
  }
  return handler(req, res);
};
