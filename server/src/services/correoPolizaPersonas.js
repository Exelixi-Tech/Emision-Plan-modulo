'use strict';

/**
 * Correo «póliza emitida» para planes de personas con anexo (iTop R-095690, ej. Beneficiario Preferencial
 * CAPRENELCO de Vida CAPRE): cuadro de póliza + anexos por nest-api POST /api/v1/mail/policy-emission, igual que RCV.
 *
 * Solo se manda si la emisión trae `url_anexos` y el pago está verificado: los demás planes de personas y las
 * pólizas sin pagar siguen igual. Los anexos se bajan aquí (ruta interna de nest-api primero) y viajan en base64.
 */

const { descargarAnexosPdf } = require('./anexosCorreo');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Correo del titular; si no tiene uno válido, el del tomador. */
function correoDestino(state) {
  const asegurados = Array.isArray(state?.funeral?.asegurados) ? state.funeral.asegurados : [];
  const titular = asegurados.find((p) => String(p?.parentesco) === '1') || asegurados[0];
  return [titular?.email, state?.tomador?.email]
    .map((v) => String(v || '').trim().toLowerCase())
    .find((v) => EMAIL_RE.test(v)) || '';
}

/** Datos del correo, o null si no corresponde (plan sin anexo, sin pagar, sin póliza o sin correo válido). */
async function armarCorreoPolizaPersonas({ state, emitted, urlIngresoCaja }, { descargar = descargarAnexosPdf, log = console } = {}) {
  if (!emitted?.cnpoliza || !Array.isArray(emitted.url_anexos) || !emitted.url_anexos.length) return null;
  if (state?.paymentVerified !== true || state?.skipPolicyEmissionEmail === true) return null;
  const to = correoDestino(state);
  if (!to) return null;
  let attachments = [];
  try {
    const { adjuntos, fallidos } = await descargar(emitted.url_anexos, { cnpoliza: emitted.cnpoliza, log });
    attachments = adjuntos.map((a) => ({ filename: a.filename, contentType: 'application/pdf', contentBase64: a.content }));
    if (fallidos?.length) log.warn?.(`[personas/correo] póliza ${emitted.cnpoliza}: ${fallidos.length} anexo(s) sin adjuntar`);
  } catch (err) {
    log.warn?.(`[personas/correo] póliza ${emitted.cnpoliza}: no se pudieron bajar los anexos: ${err?.message || err}`);
  }
  const nombre = [state?.tomador?.nombre, state?.tomador?.apellido].filter(Boolean).join(' ').trim();
  return {
    to,
    ...(nombre ? { name: nombre } : {}),
    cnpoliza: emitted.cnpoliza,
    ...(emitted.cnrecibo ? { cnrecibo: emitted.cnrecibo } : {}),
    ...(emitted.fanopol ? { fanopol: Number(emitted.fanopol) } : {}),
    ...(emitted.fmespol ? { fmespol: Number(emitted.fmespol) } : {}),
    ...(emitted.urlpoliza ? { urlpoliza: emitted.urlpoliza } : {}),
    ...(urlIngresoCaja ? { url_ingreso_caja: urlIngresoCaja } : {}),
    ...(attachments.length ? { attachments } : {}),
  };
}

/** Arma y envía sin bloquear la respuesta de la emisión; nunca lanza. */
async function enviarCorreoPolizaPersonas(args, { send, descargar, log = console } = {}) {
  try {
    const payload = await armarCorreoPolizaPersonas(args, { descargar, log });
    if (!payload) return { sent: false, skipped: true };
    const enviar = send || require('./nestApiClient').sendPolicyEmailViaNestApi;
    const raw = await enviar(payload);
    // nest-api puede responder con o sin envoltorio { status, data }.
    const res = { ...(raw || {}), ...(raw?.data && typeof raw.data === 'object' ? raw.data : {}) };
    if (res.sent) log.log?.(`[personas/correo] enviado póliza ${payload.cnpoliza} (${payload.attachments?.length || 0} anexo(s))`);
    else log.warn?.(`[personas/correo] no enviado póliza ${payload.cnpoliza}: ${res.error || res.mode || 'sin detalle'}`);
    return res;
  } catch (err) {
    log.warn?.(`[personas/correo] error póliza ${args?.emitted?.cnpoliza}: ${err?.message || err}`);
    return { sent: false, error: err?.message || String(err) };
  }
}

module.exports = { armarCorreoPolizaPersonas, enviarCorreoPolizaPersonas };
