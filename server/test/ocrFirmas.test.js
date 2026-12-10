process.env.EXPEDIENTE_INTERNAL_KEY = 'k-test';
process.env.JWT_SECRET = 'sec-test';
const http = require('http');
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

function listen(app) {
  return new Promise((r) => { const s = http.createServer(app).listen(0, '127.0.0.1', () => r(s)); });
}
const post = (port, path, body, headers = {}) => new Promise((resolve, reject) => {
  const data = JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
    let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b || '{}') }));
  });
  req.on('error', reject); req.end(data);
});

test('refFromUrl extrae y decodifica la ruta', () => {
  const { refFromUrl } = require('../src/services/ocrFirmas');
  assert.equal(refFromUrl('/files/La%20Mundial/1/pendiente/a.pdf'), 'La Mundial/1/pendiente/a.pdf');
  assert.equal(refFromUrl('https://h/ocr/files/x/y.pdf?exp=1&sig=a'), 'x/y.pdf');
  assert.equal(refFromUrl('https://h/otra/cosa.pdf'), null);
});

test('firmar-archivos: exige JWT, firma vía OCR y degrada a {} si el OCR falla', async () => {
  let visto;
  const ocr = express(); ocr.use(express.json());
  ocr.post('/api/internal/expedientes/firmar', (req, res) => {
    visto = { key: req.headers['x-expediente-key'], refs: req.body.refs };
    res.json({ ok: true, items: req.body.refs.map((ref) => ({ ref, url: `/ocr/files/${encodeURIComponent(ref)}?exp=9&sig=ab` })) });
  });
  const ocrSrv = await listen(ocr);
  process.env.OCR_API_URL = `http://127.0.0.1:${ocrSrv.address().port}`;
  const router = require('../src/routes/revisionPanel');
  const app = express(); app.use(express.json()); app.use('/api/revision', router);
  const srv = await listen(app); const port = srv.address().port;
  try {
    const sinToken = await post(port, '/api/revision/firmar-archivos', { urls: ['/files/a/b.pdf'] });
    assert.equal(sinToken.status, 401);
    const bad = await post(port, '/api/revision/firmar-archivos', { urls: ['/files/a/b.pdf'] }, { Authorization: 'Bearer xxx' });
    assert.equal(bad.status, 401);
    const tenant = jwt.sign({ type: 'tenant_access' }, 'sec-test', { expiresIn: 60 });
    assert.equal((await post(port, '/api/revision/firmar-archivos', { urls: ['/files/a/b.pdf'] }, { Authorization: `Bearer ${tenant}` })).status, 403);
    const token = jwt.sign({ scope: 'revision-panel' }, 'sec-test', { expiresIn: 60 });
    const h = { Authorization: `Bearer ${token}` };
    assert.equal((await post(port, '/api/revision/firmar-archivos', { urls: [] }, h)).status, 400);
    const ok = await post(port, '/api/revision/firmar-archivos', { urls: ['/files/a%20b/c.pdf', 'https://x/nada.pdf'] }, h);
    assert.equal(ok.status, 200);
    assert.deepEqual(visto, { key: 'k-test', refs: ['a b/c.pdf'] });
    assert.match(ok.json.urls['/files/a%20b/c.pdf'], /^\/ocr\/files\/.+sig=ab$/);
    assert.equal(ok.json.urls['https://x/nada.pdf'], undefined);
    ocrSrv.close();
    const caido = await post(port, '/api/revision/firmar-archivos', { urls: ['/files/a/b.pdf'] }, h);
    assert.equal(caido.status, 200);
    assert.deepEqual(caido.json.urls, {});
  } finally { srv.close(); ocrSrv.close(); }
});
