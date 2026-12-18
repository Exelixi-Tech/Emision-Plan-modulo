/**
 * Archiva el expediente OCR al emitir (RCV y funerario).
 * Fail-open: un error de disco/OCR no debe tumbar la emisión.
 */
const axios = require('axios');
const { requiereFotoFactura } = require('./tarjetaFacturaGuard');

const DOC_KEYS = [
  'cedula',
  'cedula_titular',
  'cedula_beneficiario',
  'licencia',
  'certificado',
  'rif',
  'pasaporte',
  'factura',
  // iTop R-095526: documento de compra-venta (vehículo usado con el certificado aún a nombre de quien vende).
  'compra_venta',
  'embarcacion',
  'renave',
  'navegabilidad',
  'acta_constitutiva',
  'cedula_rep_legal',
  'recibo_servicio',
  'referencia_bancaria',
  'declaracion_islr',
];

function onlyDigits(v) {
  return String(v || '').replace(/\D/g, '');
}

/**
 * Cédula del titular: RCV (asegurado si es distinto) o funerario (1er asegurado).
 * @param {object} state
 * @returns {string}
 */
function resolveTitularCedula(state) {
  const funeral = state?.funeral || {};
  const aseg0 = Array.isArray(funeral.asegurados) ? funeral.asegurados[0] : null;
  if (aseg0?.identificacion) return onlyDigits(aseg0.identificacion);
  if (state?.sameInsured === false && state?.asegurado?.identificacion) {
    return onlyDigits(state.asegurado.identificacion);
  }
  return onlyDigits(state?.tomador?.identificacion);
}

/**
 * Nomenclatura recibo-aa-mes-poliza (ej. 2321234-25-1-1100015737).
 * @param {{ cnrecibo?: unknown, cnpoliza?: unknown, fanopol?: unknown, fmespol?: unknown }} emission
 * @returns {string}
 */
function buildNomenclatura(emission) {
  const recibo = onlyDigits(emission?.cnrecibo);
  const poliza = onlyDigits(emission?.cnpoliza);
  const now = new Date();
  const year = Number(emission?.fanopol);
  const month = Number(emission?.fmespol);
  const yy = Number.isFinite(year) && year > 0
    ? String(year).slice(-2)
    : String(now.getFullYear()).slice(-2);
  const mes = Number.isFinite(month) && month > 0
    ? String(month)
    : String(now.getMonth() + 1);
  return [recibo || 'sRecibo', yy, mes, poliza || 'sPoliza'].join('-');
}

/**
 * @param {object} [secondArg] metadataCanal (tarjeta: xfoto_factura) o recaudosAdicionales
 * @param {object} [thirdArg] recaudosAdicionales cuando metadataCanal viene en secondArg
 * @returns {Array<{ url: string, docType: string, name?: string }>}
 */
function filesFromDocuments(documents, secondArg, thirdArg) {
  const docs = documents && typeof documents === 'object' ? documents : {};
  const second = secondArg && typeof secondArg === 'object' ? secondArg : {};
  const third = thirdArg && typeof thirdArg === 'object' ? thirdArg : null;
  const metadataCanal = second;
  const extra = third || second;
  const out = [];
  const seen = new Set();
  for (const key of DOC_KEYS) {
    const docUrl = docs[key]?.file?.url;
    if (docUrl) {
      out.push({
        url: docUrl,
        docType: key,
        name: docs[key]?.file?.name,
      });
      seen.add(key);
      continue;
    }
    const extraUrl = extra[key]?.url;
    if (extraUrl && !seen.has(key)) {
      out.push({
        url: extraUrl,
        docType: key,
        name: extra[key]?.name,
      });
      seen.add(key);
    }
  }
  // La factura subida antes de leer la cédula queda en _inbox (no en pendiente/):
  // sin el link explícito OCR no la encuentra al archivar.
  const xfoto = String(metadataCanal?.xfoto_factura || '').trim();
  if (xfoto && !seen.has('factura')) {
    out.push({ url: xfoto, docType: 'factura' });
  }
  return out;
}

/** nfactura de la tarjeta (metadata del canal o del wizard). */
function resolveNfactura(state) {
  const raw = state?.metadataCanal?.nfactura ?? state?.tarjeta?.nfactura;
  const s = String(raw ?? '').trim();
  return s || undefined;
}

/**
 * Llama a OCR para mover los documentos a {empresa}/{cedula}/{nomenclatura}/.
 * OCR escribe documentos.json con los links de archivos y de la emisión.
 * Nunca lanza: solo loguea. Devuelve los links o null.
 *
 * @param {{
 *   state: object,
 *   emission: object,
 *   empresaNombre?: string,
 *   empresaId?: number|string,
 *   authToken?: string,
 * }} args
 */
async function archiveExpedienteAfterEmit(args) {
  const ocrBase = String(process.env.OCR_API_URL || 'http://127.0.0.1:4001').replace(/\/$/, '');
  const cedula = resolveTitularCedula(args.state);
  const nomenclatura = buildNomenclatura(args.emission);
  const files = filesFromDocuments(
    args.state?.documents,
    args.state?.metadataCanal,
    args.state?.patrimoniales?.recaudosAdicionales,
  );
  const empresaNombre = String(args.empresaNombre || '').trim();

  if (!cedula) {
    console.warn('[expediente] emit sin cédula de titular — no se archiva');
    return null;
  }
  if (files.length === 0) {
    console.warn(`[expediente] emit ${nomenclatura} sin archivos en wizard — se intenta pendiente`);
  }

  const headers = { 'Content-Type': 'application/json' };
  if (args.authToken) headers.Authorization = `Bearer ${args.authToken}`;
  const internalKey = process.env.EXPEDIENTE_INTERNAL_KEY || '';
  if (internalKey) headers['x-expediente-key'] = internalKey;

  try {
    const res = await axios.post(
      `${ocrBase}/api/documents/commit-expediente`,
      {
        empresaNombre,
        // Sin nombre en el token, OCR guardó en empresa-<id>: mismo criterio al archivar.
        empresaId: args.empresaId,
        cedula,
        nomenclatura,
        cnrecibo: args.emission?.cnrecibo,
        cnpoliza: args.emission?.cnpoliza,
        fanopol: args.emission?.fanopol,
        fmespol: args.emission?.fmespol,
        files,
        nfactura: resolveNfactura(args.state),
        facturaRequerida: requiereFotoFactura(args.state),
        emisionLinks: {
          poliza: args.emission?.urlpoliza,
          conductor_habitual: args.emission?.url_conductor_habitual,
          club_arys: args.emission?.url_club_arys,
          ingreso_caja: args.emission?.url_ingreso_caja,
        },
      },
      { headers, timeout: 15000, validateStatus: () => true },
    );
    if (res.status >= 200 && res.status < 300 && res.data?.success) {
      console.log(
        `[expediente] archivado ${empresaNombre || '?'} / ${cedula} / ${nomenclatura} files=${(res.data.saved || []).length}`
        + (res.data.documentosUrl ? ` json=${res.data.documentosUrl}` : ''),
      );
      return {
        nomenclatura: res.data.nomenclatura || nomenclatura,
        archivos: res.data.archivos || {},
        documentosUrl: res.data.documentosUrl || null,
      };
    }
    console.warn(
      `[expediente] OCR commit ${res.status}:`,
      res.data?.message || res.data?.code || 'sin detalle',
    );
  } catch (err) {
    console.warn('[expediente] no se pudo archivar:', err.message || err);
  }
  return null;
}

/**
 * URL absoluta de la factura archivada (factura.pdf / factura.webp…), o undefined.
 * Solo http(s): una ruta relativa no le sirve a La Mundial (xfoto_factura).
 * @param {{ archivos?: Record<string, string> } | null | undefined} expediente
 * @returns {string|undefined}
 */
function pickFacturaLink(expediente) {
  const archivos = expediente?.archivos || {};
  for (const [name, url] of Object.entries(archivos)) {
    if (/^factura(\.|-)/i.test(name) && /^https?:\/\//i.test(String(url))) return String(url);
  }
  return undefined;
}

module.exports = {
  pickFacturaLink,
  resolveTitularCedula,
  buildNomenclatura,
  filesFromDocuments,
  archiveExpedienteAfterEmit,
};
