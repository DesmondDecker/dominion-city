// Local API server: loads each function once, so the MongoDB connection is reused.
// Development only. Restart after editing a function (npm script uses --watch).
const http = require('http');
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '../netlify/functions');
require(path.join(dir, 'lib/env')); // loads .env

// Say which database holds your data. Credentials are never printed.
const uri = process.env.MONGODB_URI;
console.log(uri ? `Database: ${uri.replace(/\/\/[^@]*@/, '//').split('?')[0]}` : 'MONGODB_URI is not set');

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const name = url.pathname.match(/^\/api\/([a-z0-9-]+)$/)?.[1];
  const file = name && path.join(dir, `${name}.js`);
  if (!file || !fs.existsSync(file)) return res.writeHead(404).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const started = Date.now();
  try {
    const out = await require(file).handler({
      httpMethod: req.method,
      headers: req.headers,
      queryStringParameters: Object.fromEntries(url.searchParams),
      body: chunks.length ? Buffer.concat(chunks).toString() : null,
    });
    res.writeHead(out.statusCode, { 'Content-Type': 'application/json', ...out.headers }).end(out.body);
  } catch (err) {
    console.error(err);
    res.writeHead(500).end();
  }
  console.log(req.method, req.url, res.statusCode, `${Date.now() - started}ms`);
}).listen(9999, '127.0.0.1', () => console.log('API on http://localhost:9999'));
