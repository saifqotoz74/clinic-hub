'use strict';
// Glue between Node's req/res and the app. Used by Vercel and by the local server.
async function readBody(req) {
  if (req.body !== undefined && req.body !== null && typeof req.body !== 'string') return Buffer.isBuffer(req.body) ? tryJson(req.body.toString()) : req.body;
  if (typeof req.body === 'string') return tryJson(req.body);
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 100000) return null; chunks.push(c); }
  return tryJson(Buffer.concat(chunks).toString());
}
function tryJson(s) { if (!s) return {}; try { return JSON.parse(s); } catch { return null; } }

function nodeHandler(app) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = req.method === 'GET' ? undefined : await readBody(req);
    let out;
    if (body === null) out = { status: 400, json: { error: 'Body must be valid JSON under 100 KB' } };
    else out = await app.handle({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body });
    const headers = Object.assign({
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer'
    }, out.headers || {});
    if (out.json !== undefined) { headers['content-type'] = 'application/json; charset=utf-8'; res.writeHead(out.status, headers); res.end(JSON.stringify(out.json)); }
    else { res.writeHead(out.status, headers); res.end(out.text || ''); }
  };
}
module.exports = { nodeHandler };
