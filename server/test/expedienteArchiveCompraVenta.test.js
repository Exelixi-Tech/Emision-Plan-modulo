/**
 * iTop R-095526: el documento de compra-venta (vehículo usado con el certificado aún a nombre de quien
 * vende) se archiva en la carpeta de la póliza junto a la cédula, la licencia y el certificado.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { filesFromDocuments } = require('../src/services/expedienteArchive');

const doc = (url, name) => ({ status: 'done', file: { url, name } });

test('el compra-venta se archiva junto a los demás documentos del expediente', () => {
  const files = filesFromDocuments({
    cedula: doc('/files/LM/12345678/pendiente/cedula.webp', 'cedula.jpg'),
    certificado: doc('/files/LM/12345678/pendiente/certificado.webp', 'certificado.jpg'),
    compra_venta: doc('/files/LM/12345678/pendiente/compra_venta.pdf', 'traspaso.pdf'),
  });
  assert.deepEqual(files.map((f) => f.docType), ['cedula', 'certificado', 'compra_venta']);
  const cv = files.find((f) => f.docType === 'compra_venta');
  assert.equal(cv.url, '/files/LM/12345678/pendiente/compra_venta.pdf');
  assert.equal(cv.name, 'traspaso.pdf');
});

test('sin compra-venta el expediente queda igual que antes', () => {
  const files = filesFromDocuments({
    cedula: doc('/files/LM/1/pendiente/cedula.webp'),
    certificado: doc('/files/LM/1/pendiente/certificado.webp'),
    compra_venta: { status: 'idle', progress: 0 },
  });
  assert.deepEqual(files.map((f) => f.docType), ['cedula', 'certificado']);
});
