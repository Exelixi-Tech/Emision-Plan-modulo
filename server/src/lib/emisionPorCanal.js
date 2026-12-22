/**
 * Pólizas emitidas por canal o punto de comercialización (`centidad = 'C'`: ccanalalt = canal, cscanalalt = punto
 * de comercialización): no reciben WhatsApp ni correo de enlace de pago ni de pago recibido desde Emisión; el aviso
 * lo gestiona el propio canal. Los productores (`centidad = 'P'`) siguen recibiéndolos aunque su gestor sea de un canal.
 * Mismo criterio que el Core (server-api-sys, `esEmisionPorCanal`).
 */
const MOTIVO_SIN_AVISO_CANAL = 'póliza emitida por canal o punto de comercialización: sin avisos al asegurado';

function esEmisionPorCanal(centidad) {
  return String(centidad ?? '').trim().toUpperCase() === 'C';
}

/** Resultado de un aviso omitido; mismo contrato que los demás avisos (`sent:false`, `skipped:true`). */
function avisoOmitidoPorCanal() {
  return { sent: false, to: null, skipped: true, error: MOTIVO_SIN_AVISO_CANAL };
}

module.exports = { esEmisionPorCanal, avisoOmitidoPorCanal, MOTIVO_SIN_AVISO_CANAL };
