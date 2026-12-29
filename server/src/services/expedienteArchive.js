/**
 * Archiva el expediente OCR al emitir (RCV y funerario).
 * Fail-open: un error de disco/OCR no debe tumbar la emisión.
 */
const axios = require('axios');

const DOC_KEYS = [
  'cedula',
  'cedula_titular',
  'cedula_beneficiario',
  'licencia',
  'certificado',
  'rif',
  'pasaporte',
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
 * Con producto 'rcv' no se mira `state.funeral` (puede quedar de un funerario anterior en la
 * misma pestaña); sin producto, igual que antes.
 * @param {object} state
 * @param {string} [producto]
 * @returns {string}
 */
function resolveTitularCedula(state, producto) {
  const funeral = producto === 'rcv' ? {} : state?.funeral || {};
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

function getAllowedOcrOrigins() {
  const origins = new Set();
  const candidates = [
    process.env.OCR_API_URL || 'http://127.0.0.1:4001',
    ...String(process.env.OCR_PUBLIC_ORIGIN || '').split(','),
  ];
  for (const candidate of candidates) {
    const value = String(candidate || '').trim();
    if (!value) continue;
    try {
      const parsed = new URL(value);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignorar orígenes inválidos en variables de entorno.
    }
  }
  return origins;
}

function hasUnsafePathSegments(pathname) {
  return pathname.split('/').some((seg) => seg === '.' || seg === '..');
}

/**
 * Valida y normaliza una URL de archivo OCR al pathname canónico `/files/...`.
 * Rechaza URLs externas, esquemas no permitidos, caracteres de control, backslashes y path traversal.
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
function normalizeOcrFilePathInner(rawUrl, reject) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\x00-\x1f\x7f\\]/.test(trimmed)) return reject('control_o_backslash');

  let parsed;
  let rawPath;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    rawPath = trimmed.split(/[?#]/, 1)[0];
    try {
      parsed = new URL(trimmed, 'http://local.invalid');
    } catch {
      return reject('url_no_parseable');
    }
  } else if (/^https?:\/\//i.test(trimmed)) {
    const match = trimmed.match(/^https?:\/\/[^/?#]+(\/[^?#]*)?/i);
    rawPath = match?.[1] || '';
    try {
      parsed = new URL(trimmed);
    } catch {
      return reject('url_no_parseable');
    }
    if (parsed.username || parsed.password) return reject('credenciales_en_url');
    if (!getAllowedOcrOrigins().has(parsed.origin)) return reject('origen_no_permitido');
  } else {
    return reject('esquema_o_ruta_relativa_no_permitida');
  }

  if (hasUnsafePathSegments(rawPath)) return reject('path_traversal');

  let decodedPathname;
  try {
    decodedPathname = decodeURIComponent(parsed.pathname);
  } catch {
    return reject('path_no_decodificable');
  }
  if (/[\x00-\x1f\x7f\\]/.test(decodedPathname)) return reject('control_o_backslash_decodificado');
  if (hasUnsafePathSegments(decodedPathname)) return reject('path_traversal_decodificado');
  if (!/^\/(?:ocr\/)?files\/.+/.test(parsed.pathname)) return reject('fuera_de_files');
  if (!/^\/(?:ocr\/)?files\/.+/.test(decodedPathname)) return reject('fuera_de_files_decodificado');

  return parsed.pathname.replace(/^\/ocr(?=\/files\/)/, '');
}

/** Fragmento no sensible de la ruta para logs: sin host, query, hash ni caracteres de control. */
function safePathFragment(rawUrl) {
  return String(rawUrl)
    .replace(/^https?:\/\/[^/?#]*/i, '<host>')
    .split(/[?#]/, 1)[0]
    .replace(/[\x00-\x1f\x7f]/g, '?')
    .slice(0, 60);
}

/** Igual que normalizeOcrFilePathInner, pero registra (sin datos personales) cada URL descartada. */
function normalizeOcrFilePath(rawUrl) {
  let motivo = null;
  const result = normalizeOcrFilePathInner(rawUrl, (m) => {
    motivo = m;
    return null;
  });
  if (result === null && motivo && typeof rawUrl === 'string' && rawUrl.trim()) {
    console.warn(`[expediente] URL de archivo OCR descartada (${motivo}): ${safePathFragment(rawUrl)}`);
  }
  return result;
}

/**
 * @param {object} documents
 * @param {object} [recaudosAdicionales]
 * @returns {Array<{ url: string, docType: string, name?: string }>}
 */
function filesFromDocuments(documents, recaudosAdicionales) {
  const docs = documents && typeof documents === 'object' ? documents : {};
  const extra = recaudosAdicionales && typeof recaudosAdicionales === 'object' ? recaudosAdicionales : {};
  const out = [];
  const seen = new Set();
  for (const key of DOC_KEYS) {
    const docUrl = normalizeOcrFilePath(docs[key]?.file?.url);
    if (docUrl) {
      out.push({
        url: docUrl,
        docType: key,
        name: docs[key]?.file?.name,
      });
      seen.add(key);
      continue;
    }
    const extraUrl = normalizeOcrFilePath(extra[key]?.url);
    if (extraUrl && !seen.has(key)) {
      out.push({
        url: extraUrl,
        docType: key,
        name: extra[key]?.name,
      });
      seen.add(key);
    }
  }
  return out;
}

/**
 * Llama a OCR para mover los documentos a {empresa}/{cedula}/{nomenclatura}/.
 * Nunca lanza: solo loguea.
 *
 * @param {{
 *   state: object,
 *   emission: object,
 *   empresaNombre?: string,
 *   authToken?: string,
 *   producto?: 'rcv'|'personas'|'patrimonial',
 * }} args
 */
async function archiveExpedienteAfterEmit(args) {
  const ocrBase = String(process.env.OCR_API_URL || 'http://127.0.0.1:4001').replace(/\/$/, '');
  const cedula = resolveTitularCedula(args.state, args.producto);
  const nomenclatura = buildNomenclatura(args.emission);
  const files = filesFromDocuments(
    args.state?.documents,
    args.state?.patrimoniales?.recaudosAdicionales,
  );
  const empresaNombre = String(args.empresaNombre || '').trim();

  if (!cedula) {
    console.warn('[expediente] emit sin cédula de titular — no se archiva');
    return;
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
        cedula,
        nomenclatura,
        cnrecibo: args.emission?.cnrecibo,
        cnpoliza: args.emission?.cnpoliza,
        fanopol: args.emission?.fanopol,
        fmespol: args.emission?.fmespol,
        files,
      },
      { headers, timeout: 15000, validateStatus: () => true },
    );
    if (res.status >= 200 && res.status < 300 && res.data?.success) {
      console.log(
        `[expediente] archivado ${empresaNombre || '?'} / ${cedula} / ${nomenclatura} files=${(res.data.saved || []).length}`,
      );
      return;
    }
    console.warn(
      `[expediente] OCR commit ${res.status}:`,
      res.data?.message || res.data?.code || 'sin detalle',
    );
  } catch (err) {
    console.warn('[expediente] no se pudo archivar:', err.message || err);
  }
}

module.exports = {
  resolveTitularCedula,
  buildNomenclatura,
  normalizeOcrFilePath,
  filesFromDocuments,
  archiveExpedienteAfterEmit,
};
