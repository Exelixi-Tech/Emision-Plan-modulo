/**
 * Aviso por WhatsApp del cobro de una póliza recién emitida (plantilla «pago recibido»).
 * Mismo punto y criterio que el correo post-emisión: no bloquea la emisión ni se espera, y nunca lanza.
 * El envío real (token de Meta, plantilla, validación de teléfono y de hosts) está en nest-api
 * (POST /api/v1/whatsapp/policy-emission); aquí solo se arma el pedido con lo que dejó la emisión.
 *
 * Solo se avisa si el cobro se registró: sin url_ingreso_caja (pago no verificado, sin referencia o
 * cobro fallido) no hay comprobante que mandar.
 */
const { sendPolicyWhatsappViaNestApi } = require('./nestApiClient');
const { esEmisionPorCanal, MOTIVO_SIN_AVISO_CANAL } = require('../lib/emisionPorCanal');

const str = (v) => String(v ?? '').trim();

/**
 * @param {{
 *   telefono?: string, nombre?: string, apellido?: string,
 *   emission: { cnpoliza?: string, cnrecibo?: string, urlpoliza?: string },
 *   urlIngresoCaja?: string,
 *   metadata?: { cobro?: { mpago?: number, fpago?: string } },
 *   flujo?: string,
 *   centidad?: string,   // 'C' (canal o punto de comercialización): no se avisa
 * }} p
 * @param {{ enviar?: Function }} [deps]
 * @returns {Promise<{ sent: boolean, reason?: string }>} nunca rechaza
 */
async function avisarCobroPorWhatsapp(p, deps = {}) {
  const enviar = deps.enviar || sendPolicyWhatsappViaNestApi;
  const flujo = p.flujo || 'emision';
  try {
    if (esEmisionPorCanal(p.centidad)) return { sent: false, reason: MOTIVO_SIN_AVISO_CANAL };
    const { emission = {}, metadata = {} } = p;
    if (!str(p.urlIngresoCaja)) return { sent: false, reason: 'sin ingreso de caja (cobro no registrado)' };
    if (!str(p.telefono)) return { sent: false, reason: 'sin teléfono del tomador' };
    if (!str(emission.cnpoliza) || !str(emission.cnrecibo) || !str(emission.urlpoliza)) {
      return { sent: false, reason: 'emisión sin póliza, recibo o cuadro' };
    }
    const cobro = metadata.cobro || {};
    if (!Number.isFinite(Number(cobro.mpago))) return { sent: false, reason: 'sin monto cobrado' };

    const raw = await enviar({
      telefono: str(p.telefono),
      nombre: [str(p.nombre), str(p.apellido)].filter(Boolean).join(' ') || undefined,
      cnpoliza: str(emission.cnpoliza),
      cnrecibo: str(emission.cnrecibo),
      monto: Number(cobro.mpago),
      fecha: cobro.fpago || undefined,
      urlpoliza: str(emission.urlpoliza),
      url_ingreso_caja: str(p.urlIngresoCaja),
      ...(str(p.centidad) ? { centidad: str(p.centidad) } : {}),
    });
    const res = raw?.data && typeof raw.data === 'object' ? { ...raw, ...raw.data } : raw || {};
    if (res.sent) {
      console.log(`[${flujo}] WhatsApp de cobro enviado póliza ${emission.cnpoliza}`);
      return { sent: true };
    }
    console.warn(`[${flujo}] WhatsApp de cobro NO enviado póliza ${emission.cnpoliza}: ${res.reason || 'sin detalle'}`);
    return { sent: false, reason: res.reason || 'sin detalle' };
  } catch (err) {
    console.warn(`[${flujo}] Error enviando WhatsApp de cobro: ${err?.message || err}`);
    return { sent: false, reason: err?.message || 'error' };
  }
}

module.exports = { avisarCobroPorWhatsapp };
