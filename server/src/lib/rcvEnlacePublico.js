const jwt = require('jsonwebtoken');

/**
 * Enlace público de emisión de RCV (`#/emision-rcv?cotizacionID=<n>&t=<ticket>` de SysIP).
 *
 * Desde la ruta pública el SSO sale con el usuario genérico y cualquiera puede escribir otro número en la URL. Por eso,
 * con ese usuario, la cotización solo se retoma si la metadata trae el ticket que firma Auto Casco (después de que el
 * visitante verificó su teléfono) para ese mismo número. Los usuarios internos de SysIP siguen sin ticket.
 *
 * Variables: RCV_ENLACE_PUBLICO_SECRET (misma clave que Auto Casco) y RCV_PUBLICO_CUSUARIO (usuario genérico, 7).
 */
const TICKET_TIPO = 'rcv_enlace_publico';
const TICKET_ALGORITMOS = ['HS256'];
const USUARIO_PUBLICO_DEFAULT = '7';

function usuarioPublico(env = process.env) {
  return String(env.RCV_PUBLICO_CUSUARIO || USUARIO_PUBLICO_DEFAULT).trim();
}

/** Sin usuario o con el genérico: la sesión viene de una ruta pública y necesita el ticket. */
function requiereTicket(meta, env = process.env) {
  const cusuario = String(meta?.cusuario ?? '').trim();
  return cusuario === '' || cusuario === usuarioPublico(env);
}

/**
 * ¿La sesión puede retomar la cotización `cproces`?
 * @param {object} meta metadata verificada del nexus_token
 * @param {string} cproces número ya validado
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
function puedeRetomarCotizacion(meta, cproces, env = process.env) {
  if (!requiereTicket(meta, env)) return true;
  const secret = env.RCV_ENLACE_PUBLICO_SECRET;
  const ticket = meta?.cotizacionTicket;
  if (!secret || typeof ticket !== 'string' || !ticket) return false;
  try {
    const payload = jwt.verify(ticket, secret, { algorithms: TICKET_ALGORITMOS });
    return payload?.typ === TICKET_TIPO && String(payload.cotizacionID) === String(cproces);
  } catch {
    return false;
  }
}

module.exports = { puedeRetomarCotizacion, requiereTicket, TICKET_TIPO };
