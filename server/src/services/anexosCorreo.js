/**
 * Anexos del plan (iTop R-095690, ej. Vida CAPRE) como adjuntos del correo «Pago confirmado».
 *
 * nest-api devuelve `url_anexos: [{ codigo, titulo, url }]` con URL pública
 * (`…/api/v1/documents/pdf/<archivo>.pdf`). Para no depender de que la plantilla de SendGrid
 * tenga un enlace, se descarga el PDF y se adjunta.
 *
 * Seguridad: solo se descargan rutas `/api/v1/documents/pdf/<archivo>.pdf`; primero desde la
 * URL interna de nest-api (NEST_API_URL) y, si falla, desde la pública solo si es https en
 * *.exelixitech.com. Nunca bloquea el correo: si un anexo falla, se envía sin él.
 */
const axios = require('axios');
const { getBaseUrl } = require('./nestTokenService');

const RUTA_PDF = '/api/v1/documents/pdf/';
const MAX_ANEXOS = 5;
const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 15000;
const ARCHIVO_RE = /^[A-Za-z0-9_.-]+\.pdf$/i;

/** Lista limpia de anexos `{ url, codigo?, titulo? }` (solo http/https). */
function normalizarAnexos(valor) {
  if (!Array.isArray(valor)) return [];
  const out = [];
  for (const item of valor) {
    if (!item || typeof item !== 'object') continue;
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    if (!/^https?:\/\//i.test(url)) continue;
    const codigo = typeof item.codigo === 'string' ? item.codigo.trim() : '';
    const titulo = typeof item.titulo === 'string' ? item.titulo.trim() : '';
    out.push({ url, ...(codigo ? { codigo } : {}), ...(titulo ? { titulo } : {}) });
    if (out.length >= MAX_ANEXOS) break;
  }
  return out;
}

function hostPublicoPermitido(u) {
  return u.protocol === 'https:' && /(^|\.)exelixitech\.com$/i.test(u.hostname);
}

/** URLs desde donde se puede bajar el anexo, en orden (interna primero). [] si no es un PDF de nest-api. */
function urlsDescarga(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return [];
  }
  const i = u.pathname.indexOf(RUTA_PDF);
  if (i < 0) return [];
  const archivo = u.pathname.slice(i + RUTA_PDF.length);
  if (!ARCHIVO_RE.test(archivo)) return [];
  const out = [`${getBaseUrl()}${RUTA_PDF}${archivo}`];
  if (hostPublicoPermitido(u)) out.push(`${u.origin}${u.pathname}`);
  return [...new Set(out)];
}

function nombreAdjunto(anexo, i, cnpoliza) {
  const base = String(anexo.titulo || anexo.codigo || `Anexo ${i + 1}`)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 _-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || `Anexo ${i + 1}`;
  const poliza = String(cnpoliza || '').replace(/[^A-Za-z0-9-]/g, '');
  return `${base}${poliza ? ` - ${poliza}` : ''}.pdf`;
}

/**
 * Descarga los anexos y los devuelve como adjuntos de SendGrid.
 * @returns {Promise<{ anexos: object[], adjuntos: object[], fallidos: string[] }>}
 */
async function descargarAnexosPdf(urlAnexos, { cnpoliza = '', httpGet = axios.get, log = console } = {}) {
  const anexos = normalizarAnexos(urlAnexos);
  const adjuntos = [];
  const fallidos = [];
  for (const [i, anexo] of anexos.entries()) {
    let ok = false;
    for (const url of urlsDescarga(anexo.url)) {
      try {
        const r = await httpGet(url, {
          responseType: 'arraybuffer',
          timeout: TIMEOUT_MS,
          maxContentLength: MAX_BYTES,
          maxRedirects: 0,
          validateStatus: (s) => s >= 200 && s < 300,
        });
        const buf = Buffer.from(r.data || []);
        if (!buf.length || buf.length > MAX_BYTES || buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
          throw new Error('la respuesta no es un PDF');
        }
        adjuntos.push({
          content: buf.toString('base64'),
          filename: nombreAdjunto(anexo, i, cnpoliza),
          type: 'application/pdf',
          disposition: 'attachment',
        });
        ok = true;
        break;
      } catch (err) {
        log.warn?.(`[anexos-correo] póliza ${cnpoliza}: no se pudo bajar ${url}: ${err?.message || err}`);
      }
    }
    if (!ok) fallidos.push(anexo.url);
  }
  return { anexos, adjuntos, fallidos };
}

module.exports = {
  normalizarAnexos,
  urlsDescarga,
  nombreAdjunto,
  descargarAnexosPdf,
};
