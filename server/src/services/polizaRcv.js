/**
 * Póliza de RCV emitida aparte (`result.poliza_rcv` de createEmissionAuto): normalización,
 * cobro de su recibo y claves que viajan en el correo de póliza.
 */

const texto = (v) => String(v ?? '').trim();

/** @returns {{ cnpoliza, cnrecibo, urlpoliza, ncuota }|null} null si la emisión no la trae. */
function normalizePolizaRcv(rcv) {
  if (!rcv || typeof rcv !== 'object' || !texto(rcv.cnpoliza)) return null;
  return {
    cnpoliza: texto(rcv.cnpoliza),
    cnrecibo: texto(rcv.cnrecibo),
    urlpoliza: texto(rcv.urlpoliza),
    ncuota: rcv.ncuota ?? null,
  };
}

/**
 * Cobra el recibo de la póliza RCV con el mismo pago que el principal (igual que Auto Casco).
 * Nunca lanza: la emisión y el cobro principal ya quedaron hechos.
 * @param {object} state Wizard state con paymentVerified / paymentCapture
 * @param {object} polizaRcv resultado de normalizePolizaRcv
 * @param {{ mpagoFallback?: number, collect?: Function }} [opts]
 * @returns {Promise<object>} polizaRcv + { cobro: { estado: 'cobrado'|'pendiente', motivo? }, url_ingreso_caja? }
 */
async function collectPolizaRcvReceipt(state, polizaRcv, { mpagoFallback, collect } = {}) {
  const pendiente = (motivo) => ({ ...polizaRcv, cobro: { estado: 'pendiente', motivo } });
  if (!polizaRcv.cnrecibo) return pendiente('sin_cnrecibo');

  const metadata = {};
  try {
    const cobrar = collect || require('./collectionAfterPayment').resolveIngresoCajaAfterPayment;
    const url = await cobrar(state, { cnrecibo: polizaRcv.cnrecibo, mpagoFallback, metadata });
    const motivo = metadata.collectionError || metadata.collectionSkipped;
    if (motivo) return pendiente(motivo);
    return {
      ...polizaRcv,
      cobro: { estado: 'cobrado' },
      ...(url ? { url_ingreso_caja: url } : {}),
    };
  } catch (err) {
    return pendiente(err.message || 'No se pudo activar el recibo');
  }
}

/** Claves de la póliza RCV en el correo de emisión (un solo correo con los dos PDF, como Auto Casco). */
function polizaRcvMailFields(polizaRcv) {
  if (!polizaRcv) return {};
  return {
    cnpoliza_rcv: polizaRcv.cnpoliza,
    cnrecibo_rcv: polizaRcv.cnrecibo || undefined,
    urlpoliza_rcv: polizaRcv.urlpoliza || undefined,
    producto_rcv: 'RCV',
  };
}

module.exports = { normalizePolizaRcv, collectPolizaRcvReceipt, polizaRcvMailFields };
