/**
 * iTop R-095690: el anexo del plan (ej. Vida CAPRE) va adjunto en el correo «Pago confirmado».
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { urlsDescarga, descargarAnexosPdf, nombreAdjunto } = require('../src/services/anexosCorreo');

const PUB = 'https://nexusqa.exelixitech.com/nest-api-docs/api/v1/documents/pdf/anexo_902f9525.pdf';
const ANEXO = { codigo: 'BENEF_PREF', titulo: 'Beneficiario Preferencial', url: PUB };
const PDF = Buffer.from('%PDF-1.4\n%prueba\n');

function withEnv(vars, fn) {
  const backup = {};
  for (const k of Object.keys(vars)) {
    backup[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const k of Object.keys(vars)) {
      if (backup[k] === undefined) delete process.env[k];
      else process.env[k] = backup[k];
    }
  });
}

test('urlsDescarga: primero nest-api interno, luego la pública solo en *.exelixitech.com', async () => {
  await withEnv({ NEST_API_URL: 'http://127.0.0.1:3002/' }, () => {
    assert.deepEqual(urlsDescarga(PUB), [
      'http://127.0.0.1:3002/api/v1/documents/pdf/anexo_902f9525.pdf',
      PUB,
    ]);
    // Host ajeno: solo la ruta interna, nunca se descarga del host ajeno.
    assert.deepEqual(urlsDescarga('https://malo.example.com/api/v1/documents/pdf/x.pdf'), [
      'http://127.0.0.1:3002/api/v1/documents/pdf/x.pdf',
    ]);
    // Rutas que no son un PDF de nest-api o con recorrido de carpetas: nada.
    assert.deepEqual(urlsDescarga('https://nexusqa.exelixitech.com/otra/ruta.pdf'), []);
    assert.deepEqual(urlsDescarga('https://nexusqa.exelixitech.com/api/v1/documents/pdf/../secreto.pdf'), []);
    assert.deepEqual(urlsDescarga('https://nexusqa.exelixitech.com/api/v1/documents/pdf/a/b.pdf'), []);
    assert.deepEqual(urlsDescarga('no es url'), []);
  });
});

test('descargarAnexosPdf: adjunta el PDF y usa la pública si la interna falla', async () => {
  const llamadas = [];
  const httpGet = async (url) => {
    llamadas.push(url);
    if (url.startsWith('http://127.0.0.1')) throw new Error('ECONNREFUSED');
    return { data: PDF };
  };
  const r = await withEnv({ NEST_API_URL: 'http://127.0.0.1:3002' }, () =>
    descargarAnexosPdf([ANEXO], { cnpoliza: '1-19-190001491', httpGet, log: { warn() {} } }));
  assert.equal(llamadas.length, 2);
  assert.equal(r.adjuntos.length, 1);
  assert.equal(r.adjuntos[0].type, 'application/pdf');
  assert.equal(r.adjuntos[0].disposition, 'attachment');
  assert.equal(r.adjuntos[0].filename, 'Beneficiario Preferencial - 1-19-190001491.pdf');
  assert.equal(Buffer.from(r.adjuntos[0].content, 'base64').toString('latin1'), PDF.toString('latin1'));
  assert.deepEqual(r.fallidos, []);
});

test('descargarAnexosPdf: si no es PDF no se adjunta y no lanza', async () => {
  const r = await descargarAnexosPdf([ANEXO, { url: 'ftp://x/y.pdf' }, null], {
    httpGet: async () => ({ data: Buffer.from('<html>error</html>') }),
    log: { warn() {} },
  });
  assert.equal(r.anexos.length, 1);
  assert.equal(r.adjuntos.length, 0);
  assert.deepEqual(r.fallidos, [PUB]);
});

test('nombreAdjunto: sin acentos ni caracteres raros', () => {
  assert.equal(nombreAdjunto({ titulo: 'Anexo «Beneficiario» Preferencial/CAPRE' }, 0, '1-19-1'), 'Anexo Beneficiario PreferencialCAPRE - 1-19-1.pdf');
  assert.equal(nombreAdjunto({}, 1, ''), 'Anexo 2.pdf');
});
