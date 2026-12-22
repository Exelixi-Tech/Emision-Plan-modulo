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
const axios = require('axios');
const patrimonialClient = require('../src/services/patrimonialClient');
const { filesFromDocuments, archiveExpedienteAfterEmit } = require('../src/services/expedienteArchive');
const { handleEmit, handleUploadRecaudo } = require('../src/routes/patrimonial');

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
