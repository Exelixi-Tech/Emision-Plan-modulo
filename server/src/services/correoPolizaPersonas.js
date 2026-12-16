'use strict';

/**
 * Correo «póliza emitida» de personas: cuadro de póliza + anexos del plan (p. ej. Beneficiario Preferencial CAPRENELCO)
 * por nest-api POST /api/v1/mail/policy-emission, igual que RCV.
 *
 * Antes solo RCV lo mandaba: una póliza de personas pagada en el momento (Débito OTP, tarjeta…) no recibía ningún
 * correo (iTop R-095690, hallazgo de QA 16-dic). Con emisión pendiente por enlace de pago no se manda aquí
 * (skipPolicyEmissionEmail): el cuadro y el anexo van en el correo «Pago confirmado» cuando el cliente paga.
 *
 * Los anexos se bajan aquí (ruta interna de nest-api primero) y viajan en base64, para no depender de que nest-api
 * pueda leer su propia URL pública.
 */

const { resolveInsuredEmailFromState, normalizeEmail } = require('./sendgridMailService');
const { descargarAnexosPdf } = require('./anexosCorreo');

function nombreTomador(state) {
  const t = state?.tomador || {};
  return [t.nombre, t.apellido].filter(Boolean).join(' ').trim();
}

/** Datos del correo, o null si no corresponde (pendiente por enlace, sin póliza o sin correo válido). */
async function armarCorreoPolizaPersonas({ state, emitted, urlIngresoCaja }, { descargar = descargarAnexosPdf, log = console } = {}) {
  if (!emitted?.cnpoliza || state?.skipPolicyEmissionEmail === true) return null;
  const to = normalizeEmail(resolveInsuredEmailFromState(state, 'personas') || state?.tomador?.email);
  if (!to) return null;
  let attachments = [];
  if (Array.isArray(emitted.url_anexos) && emitted.url_anexos.length) {
    try {
      const { adjuntos, fallidos } = await descargar(emitted.url_anexos, { cnpoliza: emitted.cnpoliza, log });
      attachments = adjuntos.map((a) => ({ filename: a.filename, contentType: 'application/pdf', contentBase64: a.content }));
      if (fallidos?.length) log.warn?.(`[personas/correo] póliza ${emitted.cnpoliza}: ${fallidos.length} anexo(s) sin adjuntar`);
    } catch (err) {
      log.warn?.(`[personas/correo] póliza ${emitted.cnpoliza}: no se pudieron bajar los anexos: ${err?.message || err}`);
    }
  }
  const nombre = nombreTomador(state);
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
    const res = await enviar(payload);
    if (res?.sent) log.log?.(`[personas/correo] enviado a ${payload.to} póliza ${payload.cnpoliza} (${payload.attachments?.length || 0} anexo(s))`);
    else log.warn?.(`[personas/correo] no enviado póliza ${payload.cnpoliza}: ${res?.error || res?.mode || 'sin detalle'}`);
    return res;
  } catch (err) {
    log.warn?.(`[personas/correo] error póliza ${args?.emitted?.cnpoliza}: ${err?.message || err}`);
    return { sent: false, error: err?.message || String(err) };
  }
}

module.exports = { armarCorreoPolizaPersonas, enviarCorreoPolizaPersonas };
