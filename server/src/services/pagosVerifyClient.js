/**
 * Verificación del pago contra Pagos (servidor a servidor).
 *
 * Emisión no puede creer `paymentVerified` del navegador: este cliente le pregunta a Pagos, con el secreto
 * compartido (DEFERRED_NOTIFY_SECRET), si la operación figura aprobada, si cubre el monto esperado y si la
 * referencia no se usó ya en otra cotización o recibo. Falla cerrado: sin secreto o sin respuesta, no se emite.
 */
const axios = require('axios');

/** Métodos que Pagos puede comprobar contra su registro de operaciones aprobadas. */
const METODOS_VERIFICABLES = new Set(['otp', 'mobile', 'mobile_bancamiga']);

function pagosBaseUrl() {
  return String(process.env.PAGOS_API_URL || 'http://127.0.0.1:4005').trim().replace(/\/+$/, '');
}

/**
 * @param {{ payment: object, expectedAmountVes: number, receiptKey: string }} params
 * @returns {Promise<{ ok: true } | { ok: false, code: string, message: string, httpStatus: number }>}
 */
async function verificarPago({ payment, expectedAmountVes, receiptKey }) {
  const secret = String(process.env.DEFERRED_NOTIFY_SECRET || '').trim();
  if (!secret) {
    return { ok: false, code: 'PAGO_VERIFICACION_SIN_SECRETO', httpStatus: 503, message: 'Falta configurar DEFERRED_NOTIFY_SECRET en Emisión para verificar el pago.' };
  }
  let res;
  try {
    res = await axios.post(
      `${pagosBaseUrl()}/api/internal/verify-capture`,
      { payment, expectedAmountVes, receiptKey },
      {
        headers: { 'Content-Type': 'application/json', 'x-deferred-notify-secret': secret },
        timeout: parseInt(process.env.PAGOS_VERIFY_TIMEOUT_MS || '15000', 10) || 15000,
        validateStatus: () => true,
      },
    );
  } catch (err) {
    return { ok: false, code: 'PAGO_VERIFICACION_NO_DISPONIBLE', httpStatus: 503, message: `No se pudo verificar el pago con el módulo de Pagos: ${err.message}` };
  }
  if (res.status >= 200 && res.status < 300 && res.data?.verified === true) return { ok: true };
  if (res.status === 401 || res.status === 503) {
    return { ok: false, code: 'PAGO_VERIFICACION_NO_DISPONIBLE', httpStatus: 503, message: 'Pagos rechazó la verificación (secreto o configuración). Avisa a soporte.' };
  }
  return {
    ok: false,
    code: res.data?.code || 'PAGO_NO_VERIFICADO',
    httpStatus: 402,
    message: res.data?.message || 'El pago no figura aprobado en el servidor.',
  };
}

module.exports = { verificarPago, METODOS_VERIFICABLES };
