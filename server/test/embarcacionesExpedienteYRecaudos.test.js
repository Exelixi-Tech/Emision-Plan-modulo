/**
 * Embarcaciones (EMB):
 * 1. expedienteArchive incluye documentos de embarcaciones y los 3 recaudosAdicionales de state.patrimoniales.
 * 2. handleEmit para EMB con mprimaext > 200 sin recaudos -> 400 MISSING_REQUIRED_DOCS.
 * 3. handleEmit para EMB con mprimaext > 200 con los 3 recaudos -> 201 y archiva los recaudos.
 * 4. handleEmit para EMB con mprimaext <= 200 sin recaudos -> 201.
 */
process.env.NEST_AUTH_USE_TOKEN = 'false';
process.env.NEST_API_URL = 'http://nest-api.test';
process.env.OCR_API_URL = 'http://ocr-api.test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('stream');
const axios = require('axios');
const patrimonialClient = require('../src/services/patrimonialClient');
const {
  normalizeOcrFilePath,
  filesFromDocuments,
  archiveExpedienteAfterEmit,
} = require('../src/services/expedienteArchive');
const {
  handleEmit,
  handleUploadRecaudo,
  MAX_RECAUDO_BYTES,
} = require('../src/routes/patrimonial');

function fakeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

function buildThreeRecaudos() {
  return {
    recibo_servicio: { name: 'servicio.pdf', url: '/files/123/pendiente/servicio.pdf' },
    referencia_bancaria: { name: 'banco.pdf', url: '/files/123/pendiente/banco.pdf' },
    declaracion_islr: { name: 'islr.pdf', url: '/files/123/pendiente/islr.pdf' },
  };
}

function buildEmbReq(extraState = {}) {
  return {
    nexusMetadata: { origen: 'marketplace', cproductor: '80080', cproducto: 'EMB' },
    query: {},
    body: {
      state: {
        tomador: { tipoDoc: 'V', identificacion: '12345678', nombre: 'Ana', apellido: 'Pérez' },
        selectedPlan: { cplan: 'ER1', name: 'Embarcación Recreo' },
        cramo: 28,
        metadataCanal: { cproducto: 'EMB' },
        ...extraState,
      },
    },
  };
}

test('expedienteArchive incluye documentos de embarcaciones y recaudosAdicionales sin duplicados', async (t) => {
  const documents = {
    cedula: { file: { url: '/files/ced.pdf', name: 'ced.pdf' } },
    embarcacion: { file: { url: '/files/emb.pdf', name: 'emb.pdf' } },
    renave: { file: { url: '/files/renave.pdf', name: 'renave.pdf' } },
    navegabilidad: { file: { url: '/files/nav.pdf', name: 'nav.pdf' } },
    acta_constitutiva: { file: { url: '/files/acta.pdf', name: 'acta.pdf' } },
    cedula_rep_legal: { file: { url: '/files/rep.pdf', name: 'rep.pdf' } },
    recibo_servicio: { file: { url: '/files/servicio-doc.pdf', name: 'servicio-doc.pdf' } },
  };
  const recaudosAdicionales = buildThreeRecaudos();

  const files = filesFromDocuments(documents, recaudosAdicionales);
  assert.deepEqual(
    files.map((f) => f.docType),
    [
      'cedula',
      'embarcacion',
      'renave',
      'navegabilidad',
      'acta_constitutiva',
      'cedula_rep_legal',
      'recibo_servicio',
      'referencia_bancaria',
      'declaracion_islr',
    ],
  );
  // Si recibo_servicio ya vino en documents, no se duplica y se conserva el de documents.
  assert.equal(files.find((f) => f.docType === 'recibo_servicio').url, '/files/servicio-doc.pdf');
  assert.equal(files.find((f) => f.docType === 'referencia_bancaria').url, '/files/123/pendiente/banco.pdf');
  assert.equal(files.find((f) => f.docType === 'declaracion_islr').url, '/files/123/pendiente/islr.pdf');

  let committedPayload = null;
  t.mock.method(axios, 'post', async (url, body) => {
    if (String(url).includes('/api/documents/commit-expediente')) {
      committedPayload = body;
      return { status: 200, data: { success: true, saved: body.files } };
    }
    return { status: 200, data: {} };
  });

  await archiveExpedienteAfterEmit({
    state: {
      tomador: { tipoDoc: 'V', identificacion: '12345678' },
      documents: {
        embarcacion: documents.embarcacion,
        renave: documents.renave,
        navegabilidad: documents.navegabilidad,
        acta_constitutiva: documents.acta_constitutiva,
        cedula_rep_legal: documents.cedula_rep_legal,
      },
      patrimoniales: {
        recaudosAdicionales,
      },
    },
    emission: { cnpoliza: '9001', cnrecibo: '5001', fanopol: 2026, fmespol: 12 },
    empresaNombre: 'La Mundial',
  });

  assert.ok(committedPayload);
  assert.deepEqual(
    committedPayload.files.map((f) => f.docType),
    [
      'embarcacion',
      'renave',
      'navegabilidad',
      'acta_constitutiva',
      'cedula_rep_legal',
      'recibo_servicio',
      'referencia_bancaria',
      'declaracion_islr',
    ],
  );
});

test('handleEmit EMB con mprimaext > 200 sin recaudos responde 400 MISSING_REQUIRED_DOCS sin emitir', async (t) => {
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({
    mprima: 233870.48,
    mprimaext: 250,
    ptasa: 935.4819,
  }));
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({
    status: true,
    cnpoliza: 'P-NEVER',
  }));

  const resSinDocs = fakeRes();
  await handleEmit(buildEmbReq(), resSinDocs);

  assert.equal(resSinDocs.statusCode, 400);
  assert.equal(resSinDocs.body.success, false);
  assert.equal(resSinDocs.body.status, false);
  assert.equal(resSinDocs.body.code, 'MISSING_REQUIRED_DOCS');
  assert.equal(resSinDocs.body.stage, 'emit');
  assert.deepEqual(resSinDocs.body.missing, [
    'recibo_servicio',
    'referencia_bancaria',
    'declaracion_islr',
  ]);
  assert.equal(emit.mock.callCount(), 0);

  const resParcial = fakeRes();
  await handleEmit(
    buildEmbReq({
      patrimoniales: {
        recaudosAdicionales: {
          recibo_servicio: { name: 'servicio.pdf', url: '/files/servicio.pdf' },
        },
      },
    }),
    resParcial,
  );
  assert.equal(resParcial.statusCode, 400);
  assert.equal(resParcial.body.code, 'MISSING_REQUIRED_DOCS');
  assert.deepEqual(resParcial.body.missing, ['referencia_bancaria', 'declaracion_islr']);
  assert.equal(emit.mock.callCount(), 0);
});

test('handleEmit EMB con mprimaext > 200 con los 3 recaudos responde 201 y archiva recaudos', async (t) => {
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({
    mprima: 233870.48,
    mprimaext: 250,
    ptasa: 935.4819,
  }));
  const headUrls = [];
  t.mock.method(axios, 'head', async (url) => {
    headUrls.push(url);
    return { status: 200 };
  });
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({
    status: true,
    cnpoliza: 'EMB-201',
    cnrecibo: 'REC-201',
    lapso: 2026,
    mes: 12,
  }));
  let archivedFiles = null;
  t.mock.method(axios, 'post', async (url, body) => {
    if (String(url).includes('/api/documents/commit-expediente')) {
      archivedFiles = body.files;
      return { status: 200, data: { success: true, saved: body.files } };
    }
    return { status: 200, data: {} };
  });

  const res = fakeRes();
  await handleEmit(
    buildEmbReq({
      patrimoniales: {
        recaudosAdicionales: buildThreeRecaudos(),
      },
    }),
    res,
  );

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.cnpoliza, 'EMB-201');
  assert.equal(emit.mock.callCount(), 1);
  assert.deepEqual(headUrls.sort(), [
    'http://ocr-api.test/files/123/pendiente/banco.pdf',
    'http://ocr-api.test/files/123/pendiente/islr.pdf',
    'http://ocr-api.test/files/123/pendiente/servicio.pdf',
  ]);
  assert.deepEqual(
    archivedFiles.map((f) => f.docType),
    ['recibo_servicio', 'referencia_bancaria', 'declaracion_islr'],
  );
});

test('handleEmit EMB con mprimaext <= 200 sin recaudos responde 201', async (t) => {
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({
    mprima: 187096.38,
    mprimaext: 200,
    ptasa: 935.4819,
  }));
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({
    status: true,
    cnpoliza: 'EMB-200',
    lapso: 2026,
    mes: 12,
  }));
  t.mock.method(axios, 'post', async () => ({ status: 200, data: { success: true, saved: [] } }));

  const res = fakeRes();
  await handleEmit(buildEmbReq(), res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.cnpoliza, 'EMB-200');
  assert.equal(emit.mock.callCount(), 1);
});

test('handleUploadRecaudo rechaza content-type no multipart con 400', async (t) => {
  const postMock = t.mock.method(axios, 'post', async () => ({ status: 200, data: {} }));
  const req = {
    headers: { 'content-type': 'application/json' },
    empresa: { id: 1, nombre: 'La Mundial' },
  };
  const res = fakeRes();

  await handleUploadRecaudo(req, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, 'INVALID_CONTENT_TYPE');
  assert.equal(postMock.mock.callCount(), 0);
});

test('handleUploadRecaudo reenvía multipart/form-data a upload-internal con headers internos y devuelve 200', async (t) => {
  const prevKey = process.env.EXPEDIENTE_INTERNAL_KEY;
  process.env.EXPEDIENTE_INTERNAL_KEY = 'secret-expediente-key';
  t.after(() => {
    if (prevKey === undefined) delete process.env.EXPEDIENTE_INTERNAL_KEY;
    else process.env.EXPEDIENTE_INTERNAL_KEY = prevKey;
  });

  let capturedUrl = null;
  let capturedBody = null;
  let capturedOpts = null;
  t.mock.method(axios, 'post', async (url, body, opts) => {
    capturedUrl = url;
    capturedBody = body;
    capturedOpts = opts;
    return {
      status: 200,
      data: {
        success: true,
        file: { id: 'doc-1', name: 'servicio.pdf', url: '/files/1/pendiente/servicio.pdf' },
      },
    };
  });

  const req = {
    headers: {
      'content-type': 'multipart/form-data; boundary=----Boundary123',
      'content-length': '512',
    },
    empresa: { id: 42, nombre: 'La Mundial de Seguros' },
  };
  const res = fakeRes();

  await handleUploadRecaudo(req, res);

  assert.equal(capturedUrl, 'http://ocr-api.test/api/documents/upload-internal');
  assert.equal(capturedBody, req);
  assert.equal(capturedOpts.headers['content-type'], 'multipart/form-data; boundary=----Boundary123');
  assert.equal(capturedOpts.headers['content-length'], '512');
  assert.equal(capturedOpts.headers['x-expediente-key'], 'secret-expediente-key');
  assert.equal(capturedOpts.headers['x-empresa-id'], '42');
  assert.equal(capturedOpts.headers['x-empresa-nombre'], 'La Mundial de Seguros');
  assert.equal(capturedOpts.maxBodyLength, 26 * 1024 * 1024);
  assert.equal(capturedOpts.maxContentLength, 26 * 1024 * 1024);
  assert.equal(capturedOpts.timeout, 30000);
  assert.equal(typeof capturedOpts.validateStatus, 'function');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.file.url, '/files/1/pendiente/servicio.pdf');
});

test('handleUploadRecaudo responde 502 OCR_UPLOAD_UNAVAILABLE si falla la comunicación con OCR', async (t) => {
  t.mock.method(axios, 'post', async () => {
    throw new Error('connect ECONNREFUSED');
  });

  const req = {
    headers: { 'content-type': 'multipart/form-data; boundary=----Boundary123' },
    empresa: { id: 1, nombre: 'La Mundial' },
  };
  const res = fakeRes();

  await handleUploadRecaudo(req, res);

  assert.equal(res.statusCode, 502);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, 'OCR_UPLOAD_UNAVAILABLE');
});

test('normalizeOcrFilePath y filesFromDocuments aceptan solo rutas OCR válidas y filtran URLs externas o traversal', (t) => {
  const prevPublic = process.env.OCR_PUBLIC_ORIGIN;
  process.env.OCR_PUBLIC_ORIGIN = 'https://cierrelmds.exelixitech.com, https://nexusqa.exelixitech.com/';
  t.after(() => {
    if (prevPublic === undefined) delete process.env.OCR_PUBLIC_ORIGIN;
    else process.env.OCR_PUBLIC_ORIGIN = prevPublic;
  });

  // Válidas
  assert.equal(normalizeOcrFilePath('/files/LM/123/doc.pdf'), '/files/LM/123/doc.pdf');
  assert.equal(normalizeOcrFilePath('/ocr/files/LM/123/doc.pdf'), '/files/LM/123/doc.pdf');
  assert.equal(
    normalizeOcrFilePath('http://ocr-api.test/ocr/files/123/pendiente/doc.pdf'),
    '/files/123/pendiente/doc.pdf',
  );
  assert.equal(
    normalizeOcrFilePath('https://nexusqa.exelixitech.com/ocr/files/123/doc.pdf?v=1'),
    '/files/123/doc.pdf',
  );

  // Inválidas / externas / path traversal / esquemas peligrosos
  const invalidUrls = [
    '',
    '   ',
    null,
    undefined,
    123,
    'foo',
    'javascript:alert(1)',
    'https://evil.example/files/123/doc.pdf',
    '//ocr-api.test/files/123/doc.pdf',
    '/files/../etc/passwd',
    '/files/a/../b.pdf',
    '/files/%2e%2e/etc/passwd',
    '/files/%2e%2e%2fetc/passwd',
    '/files/./doc.pdf',
    '/files/a\\b.pdf',
    '/files/a%5cb.pdf',
    '/files/a\nb.pdf',
    '/files/',
    '/api/documents/upload',
    'http://user:pass@ocr-api.test/files/doc.pdf',
  ];
  for (const url of invalidUrls) {
    assert.equal(normalizeOcrFilePath(url), null, `debió rechazar: ${String(url)}`);
  }

  const files = filesFromDocuments(
    {
      cedula: { file: { url: '/ocr/files/123/ced.pdf', name: 'ced.pdf' } },
      rif: { file: { url: 'https://evil.example/files/rif.pdf', name: 'rif.pdf' } },
      renave: { file: { url: '/files/../etc/passwd', name: 'passwd' } },
    },
    {
      recibo_servicio: { url: 'http://ocr-api.test/files/123/serv.pdf', name: 'serv.pdf' },
      referencia_bancaria: { url: 'foo', name: 'banco.pdf' },
      declaracion_islr: { url: '/files/%2e%2e/islr.pdf', name: 'islr.pdf' },
    },
  );
  assert.deepEqual(files, [
    { url: '/files/123/ced.pdf', docType: 'cedula', name: 'ced.pdf' },
    { url: '/files/123/serv.pdf', docType: 'recibo_servicio', name: 'serv.pdf' },
  ]);
});

test('normalizeOcrFilePath registra console.warn con motivo y fragmento sin host/query al descartar URLs', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});

  assert.equal(normalizeOcrFilePath('./files/x.pdf'), null);
  assert.equal(normalizeOcrFilePath('https://evil.example/files/rif.pdf?token=SECRETO'), null);
  assert.equal(normalizeOcrFilePath('/files/../etc/passwd'), null);
  // Entradas vacías o no string no generan ruido.
  assert.equal(normalizeOcrFilePath(''), null);
  assert.equal(normalizeOcrFilePath(undefined), null);
  // Válidas no avisan.
  assert.equal(normalizeOcrFilePath('/files/123/ok.pdf'), '/files/123/ok.pdf');

  const msgs = warn.mock.calls.map((c) => String(c.arguments[0]));
  assert.equal(msgs.length, 3);
    assert.match(msgs[0], /descartada \(esquema_o_ruta_relativa_no_permitida\): \.\/files\/x\.pdf/);
    assert.match(msgs[1], /descartada \(origen_no_permitido\): <host>\/files\/rif\.pdf$/);
    assert.doesNotMatch(msgs[1], /SECRETO|evil\.example/);
    assert.match(msgs[2], /descartada \(path_traversal\)/);
});

test('handleEmit EMB > 200: URL inválida/externa responde 400 MISSING_REQUIRED_DOCS sin llamar HEAD ni emitir', async (t) => {
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({
    mprima: 233870.48,
    mprimaext: 250,
    ptasa: 935.4819,
  }));
  const headMock = t.mock.method(axios, 'head', async () => ({ status: 200 }));
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({ cnpoliza: 'P-NEVER' }));

  const res = fakeRes();
  await handleEmit(
    buildEmbReq({
      patrimoniales: {
        recaudosAdicionales: {
          recibo_servicio: { name: 'servicio.pdf', url: 'https://evil.example/files/servicio.pdf' },
          referencia_bancaria: { name: 'banco.pdf', url: '/files/../etc/passwd' },
          declaracion_islr: { name: 'islr.pdf', url: '/files/123/pendiente/islr.pdf' },
        },
      },
    }),
    res,
  );

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'MISSING_REQUIRED_DOCS');
  assert.deepEqual(res.body.missing, ['recibo_servicio', 'referencia_bancaria']);
  assert.equal(headMock.mock.callCount(), 0);
  assert.equal(emit.mock.callCount(), 0);
});

test('handleEmit EMB > 200: HEAD 404 en OCR responde 400 MISSING_REQUIRED_DOCS sin emitir', async (t) => {
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({
    mprima: 233870.48,
    mprimaext: 250,
    ptasa: 935.4819,
  }));
  t.mock.method(axios, 'head', async (url) => {
    if (String(url).includes('banco.pdf')) return { status: 404 };
    return { status: 200 };
  });
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({ cnpoliza: 'P-NEVER' }));

  const res = fakeRes();
  await handleEmit(
    buildEmbReq({
      patrimoniales: {
        recaudosAdicionales: buildThreeRecaudos(),
      },
    }),
    res,
  );

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'MISSING_REQUIRED_DOCS');
  assert.deepEqual(res.body.missing, ['referencia_bancaria']);
  assert.equal(emit.mock.callCount(), 0);
});

test('handleEmit EMB > 200: HEAD 500 o error de red responde 503 OCR_VERIFY_UNAVAILABLE sin emitir', async (t) => {
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({
    mprima: 233870.48,
    mprimaext: 250,
    ptasa: 935.4819,
  }));
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({ cnpoliza: 'P-NEVER' }));

  for (const mode of ['500', 'network']) {
    t.mock.method(axios, 'head', async () => {
      if (mode === '500') return { status: 500 };
      throw new Error('ECONNREFUSED');
    });
    const res = fakeRes();
    await handleEmit(
      buildEmbReq({
        patrimoniales: {
          recaudosAdicionales: buildThreeRecaudos(),
        },
      }),
      res,
    );
    assert.equal(res.statusCode, 503, mode);
    assert.equal(res.body.success, false, mode);
    assert.equal(res.body.status, false, mode);
    assert.equal(res.body.code, 'OCR_VERIFY_UNAVAILABLE', mode);
    assert.equal(res.body.stage, 'emit', mode);
  }
  assert.equal(emit.mock.callCount(), 0);
});

test('handleUploadRecaudo rechaza Content-Length > 26MB o inválido con 413 PAYLOAD_TOO_LARGE sin llamar a OCR', async (t) => {
  const postMock = t.mock.method(axios, 'post', async () => ({ status: 200, data: {} }));
  for (const cl of [String(MAX_RECAUDO_BYTES + 1), 'abc', '-5']) {
    const req = {
      headers: {
        'content-type': 'multipart/form-data; boundary=----Boundary123',
        'content-length': cl,
      },
      empresa: { id: 1, nombre: 'La Mundial' },
    };
    const res = fakeRes();
    await handleUploadRecaudo(req, res);
    assert.equal(res.statusCode, 413, cl);
    assert.equal(res.body.success, false, cl);
    assert.equal(res.body.code, 'PAYLOAD_TOO_LARGE', cl);
  }
  assert.equal(postMock.mock.callCount(), 0);
});

test('handleUploadRecaudo corta stream > 26MB sin Content-Length, aborta OCR y responde 413 PAYLOAD_TOO_LARGE', async (t) => {
  let abortedSignal = false;
  t.mock.method(axios, 'post', async (_url, body, opts) => {
    assert.ok(opts.signal, 'debe pasar AbortSignal a axios');
    opts.signal.addEventListener('abort', () => { abortedSignal = true; });
    for await (const _chunk of body) {
      // Consumir chunks hasta que el limiter corte el stream.
    }
    return { status: 200, data: { success: true } };
  });

  const chunk = Buffer.alloc(4 * 1024 * 1024, 0x61); // 4 MB
  let remaining = 7; // 28 MB > 26 MB
  const reqStream = new Readable({
    read() {
      if (remaining > 0) {
        remaining -= 1;
        this.push(chunk);
      } else {
        this.push(null);
      }
    },
  });
  reqStream.headers = { 'content-type': 'multipart/form-data; boundary=----Boundary123' };
  reqStream.empresa = { id: 1, nombre: 'La Mundial' };

  const res = fakeRes();
  await handleUploadRecaudo(reqStream, res);

  assert.equal(abortedSignal, true);
  assert.equal(res.statusCode, 413);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, 'PAYLOAD_TOO_LARGE');
});

test('handleEmit EMB valida contradicción uso vs cplan (ER/EC) y permite EMB1/EMB2 con cualquier uso', async (t) => {
  t.mock.method(patrimonialClient, 'fetchCurrentBcvUsdRate', async () => 935.4819);
  t.mock.method(patrimonialClient, 'quoteGeneralRisks', async () => ({
    mprima: 93548.19,
    mprimaext: 100,
    ptasa: 935.4819,
  }));
  const emit = t.mock.method(patrimonialClient, 'createEmissionGeneralRisk', async () => ({
    status: true,
    cnpoliza: 'EMB-OK',
    lapso: 2026,
    mes: 12,
  }));
  t.mock.method(axios, 'post', async () => ({ status: 200, data: { success: true, saved: [] } }));

  // Contradicciones explícitas -> 400 PLAN_USO_MISMATCH sin emitir
  for (const c of [
    { cplan: 'ER1', uso: 'Comercial' },
    { cplan: 'EC1', uso: 'Recreo' },
    { cplan: 'EC2', uso: 'Deportiva' },
    { cplan: 'ER2', uso: 'Transporte de pasajeros' },
  ]) {
    const res = fakeRes();
    await handleEmit(
      buildEmbReq({
        selectedPlan: { cplan: c.cplan },
        patrimoniales: { embarcacion: { uso: c.uso } },
      }),
      res,
    );
    assert.equal(res.statusCode, 400, `${c.cplan}/${c.uso}`);
    assert.equal(res.body.code, 'PLAN_USO_MISMATCH', `${c.cplan}/${c.uso}`);
    assert.equal(res.body.stage, 'emit', `${c.cplan}/${c.uso}`);
  }
  assert.equal(emit.mock.callCount(), 0);

  // EMB1 / EMB2 con cualquier uso siguen pasando (201)
  for (const c of [
    { cplan: 'EMB1', uso: 'Comercial' },
    { cplan: 'EMB2', uso: 'Recreo' },
    { cplan: 'ER1', uso: 'Recreo' },
    { cplan: 'EC1', uso: 'Comercial' },
  ]) {
    const res = fakeRes();
    await handleEmit(
      buildEmbReq({
        selectedPlan: { cplan: c.cplan },
        patrimoniales: { embarcacion: { uso: c.uso } },
      }),
      res,
    );
    assert.equal(res.statusCode, 201, `${c.cplan}/${c.uso}`);
    assert.equal(res.body.cnpoliza, 'EMB-OK', `${c.cplan}/${c.uso}`);
  }
  assert.equal(emit.mock.callCount(), 4);
});
