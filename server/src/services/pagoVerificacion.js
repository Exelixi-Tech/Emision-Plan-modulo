/**
 * Verificación en el SERVIDOR del pago antes de activar el cobro del recibo (ingreso a caja).
 *
 * Por qué: `state.paymentVerified` y `state.paymentCapture.reference` llegan del navegador. Sin esta
 * comprobación, una referencia inventada (que no empiece por `EX-`) activaba el cobro de un recibo real.
 *
 * Fuente de verdad: `pagos.registros_pago` (BD `exelixi_nexus`, la escribe pagos-api). Misma regla que
 * nest-api (`payment-verification.service`) y Nexus (`cotizaciones-rc`):
 *   - SyPago: fila con la referencia y `estado = 'ACCP'`.
 *   - Pago móvil (Bancamiga / Banco Activo): la fila solo existe si pagos-api ya lo verificó con el banco.
 *
 * Interruptor `EMISION_PAGO_VERIFICACION`:
 *   - `off`      → comportamiento anterior (no consulta nada).
 *   - `observar` → (por defecto) consulta, NO cambia el resultado y deja en log `HABRÍA BLOQUEADO …`.
 *   - `bloquear` → pago no verificado: emite como pendiente (sin cobro) si la sesión lo permite; si no, rechaza.
 *
 * Si la fuente no está disponible (sin `PAGOS_DATABASE_URL`, sin `pg` o consulta fallida) NO se bloquea
 * (no se castiga a un cliente que sí pagó por una caída de la BD); queda un error en log.
 *
 * «Emitir como pendiente» legítimo (`paymentVerified` falso) no pasa por aquí: no hay cobro que proteger.
 */
const { isTarjetaFarmaciaPayment } = require('./collectionAfterPayment');

const MODOS = new Set(['off', 'observar', 'bloquear']);
const TAG = '[pago-verificacion]';

function resolveModo(env = process.env) {
  const raw = String(env.EMISION_PAGO_VERIFICACION ?? '').trim().toLowerCase();
  return MODOS.has(raw) ? raw : 'observar';
}

/** 1 % del monto o 1 Bs, el mayor (igual que nest-api / Nexus). */
function montoTolerancia(amountVes) {
  return Math.max(1, amountVes * 0.01);
}

/**
 * Lógica pura: dadas las filas de `pagos.registros_pago` de una referencia, ¿el pago está verificado?
 * @returns {{ verified: boolean, reason: 'ok'|'not_found'|'pending'|'amount_mismatch' }}
 */
function evaluarRegistros(rows, amountVes) {
  if (!Array.isArray(rows) || !rows.length) return { verified: false, reason: 'not_found' };
  let pendiente = false;
  for (const r of rows) {
    const estado = r.estado != null ? String(r.estado).toUpperCase().trim() : null;
    const proveedor = r.proveedor != null ? String(r.proveedor).toLowerCase().trim() : 'sypago';
    if (proveedor === 'sypago' && estado !== 'ACCP') {
      pendiente = true;
      continue;
    }
    const monto = r.monto != null ? Number(r.monto) : null;
    if (
      monto != null && Number.isFinite(monto) && amountVes > 0
      && Math.abs(monto - amountVes) > montoTolerancia(amountVes)
    ) {
      return { verified: false, reason: 'amount_mismatch' };
    }
    return { verified: true, reason: 'ok' };
  }
  return { verified: false, reason: pendiente ? 'pending' : 'not_found' };
}

let _pool = null;
function getPool() {
  if (_pool) return _pool;
  const connectionString = process.env.PAGOS_DATABASE_URL;
  if (!connectionString) return null;
  let Pool;
  try {
    ({ Pool } = require('pg')); // carga perezosa: sin `pg` instalado no rompe el arranque
  } catch {
    return null;
  }
  _pool = new Pool({
    connectionString,
    max: 2,
    connectionTimeoutMillis: 3000,
    statement_timeout: 3000,
    idleTimeoutMillis: 30000,
  });
  _pool.on('error', (err) => console.warn(`${TAG} pool: ${err?.message || err}`));
  return _pool;
}

/** Filas de `pagos.registros_pago` cuya referencia bancaria o id de transacción coincide. Lanza si no hay fuente. */
async function consultarRegistros(referencias) {
  const pool = getPool();
  if (!pool) {
    const err = new Error('sin PAGOS_DATABASE_URL o sin dependencia pg');
    err.code = 'SIN_FUENTE';
    throw err;
  }
  const { rows } = await pool.query(
    `SELECT proveedor, estado, monto
       FROM pagos.registros_pago
      WHERE ref_ibp = ANY($1::text[]) OR transaction_id = ANY($1::text[])
      ORDER BY updated_at DESC
      LIMIT 5`,
    [referencias],
  );
  return rows;
}

function ultimos4(ref) {
  const s = String(ref ?? '').trim();
  if (!s) return '(vacía)';
  return `****${s.slice(-4)}`;
}

function esTrue(v) {
  return v === true || String(v ?? '').trim().toLowerCase() === 'true';
}

/**
 * ¿La sesión puede «emitir como pendiente»? Misma regla que Pagos (`allowsEmitPending`), evaluada SOLO
 * sobre la metadata del token SSO verificado (nunca sobre lo que manda el navegador).
 */
function sesionPermitePendiente(nexusMetadata) {
  const meta = nexusMetadata && typeof nexusMetadata === 'object' ? nexusMetadata : {};
  const origen = String(meta.origen ?? meta.source ?? '').trim().toLowerCase();
  const allowPending = esTrue(meta.allowPendingEmission);
  if (origen === 'marketplace') return allowPending;

  const crol = String(meta.crol ?? '').trim();
  const centidad = String(meta.centidad ?? '').trim().toUpperCase();
  const cusuario = String(meta.cusuario ?? '').trim();
  const cproductor = String(meta.cproductor ?? '').trim();
  const isAdmin = crol === '1' || cusuario === '1' || centidad === 'A';
  const isProductor = crol === '5' || crol === '8' || centidad === 'P'
    || (cproductor !== '' && cproductor !== '80080');
  const tipoEmit = String(meta.tipoEmision ?? '').trim().toLowerCase() === 'emit';
  return origen === 'backoffice' || allowPending || isAdmin || isProductor || tipoEmit;
}

/**
 * Verifica el pago que declara el navegador. No lanza.
 * @returns {Promise<{ modo: string, aplica: boolean, verificado: boolean, motivo: string, ref4: string, monto: number|null }>}
 */
async function verificarPago(state, { consultar = consultarRegistros, env = process.env } = {}) {
  const modo = resolveModo(env);
  const pay = state?.paymentCapture || {};
  const base = { modo, aplica: false, verificado: false, motivo: 'no_aplica', ref4: '', monto: null };

  if (modo === 'off') return { ...base, motivo: 'off' };
  // Emitir como pendiente legítimo: no habrá cobro, nada que verificar.
  if (!state?.paymentVerified) return { ...base, motivo: 'sin_pago_declarado' };
  // Tarjeta pagada en farmacia: se cobra contra la factura, no hay registro en Pagos (fuera de esta regla).
  if (isTarjetaFarmaciaPayment(state, pay)) return { ...base, motivo: 'tarjeta_farmacia' };

  const referencias = [...new Set(
    [pay.reference, pay.transactionId, pay.xreferencia]
      .map((v) => String(v ?? '').trim())
      .filter(Boolean),
  )];
  const monto = pay.amount != null && Number.isFinite(Number(pay.amount)) ? Number(pay.amount) : null;
  const out = { ...base, aplica: true, ref4: ultimos4(referencias[0]), monto };

  if (!referencias.length) return { ...out, motivo: 'sin_referencia' };
  // Referencias EX- (internas, sin banco) ya no cobran hoy: se dejan como están.
  if (/^EX-/i.test(referencias[0])) return { ...out, aplica: false, motivo: 'referencia_interna' };

  try {
    const rows = await consultar(referencias);
    const r = evaluarRegistros(rows, monto ?? 0);
    return { ...out, verificado: r.verified, motivo: r.reason };
  } catch (err) {
    console.error(
      `${TAG} FUENTE NO DISPONIBLE (no se bloquea) ref=${out.ref4} monto=${monto ?? '?'}: ${err?.message || err}`,
    );
    return { ...out, verificado: true, motivo: 'fuente_no_disponible' };
  }
}

/**
 * Aplica el interruptor ANTES de emitir.
 * @param {object} state wizard state ya fusionado con la metadata SSO
 * @param {{ nexusMetadata?: object, flujo?: string, consultar?: Function, env?: object }} ctx
 * @returns {Promise<{ state: object, verificacion: object, rechazo?: { status: number, body: object } }>}
 *   - `state`: el mismo, o una copia SIN pago (pendiente) cuando `bloquear` degrada a pendiente.
 *   - `rechazo`: presente solo en `bloquear` cuando la sesión no puede emitir como pendiente.
 */
async function aplicarVerificacionPago(state, ctx = {}) {
  const flujo = ctx.flujo || 'emision';
  const v = await verificarPago(state, ctx);
  const verificacion = { ...v, flujo, accion: 'continuar' };
  if (!v.aplica || v.verificado) return { state, verificacion };

  const permitePendiente = sesionPermitePendiente(ctx.nexusMetadata);
  const destino = permitePendiente ? 'pendiente' : 'rechazo';
  const detalle = `flujo=${flujo} ref=${v.ref4} monto=${v.monto ?? '?'} motivo=${v.motivo} accion=${destino}`;

  if (v.modo !== 'bloquear') {
    console.warn(`${TAG} HABRÍA BLOQUEADO ${detalle}`);
    return { state, verificacion: { ...verificacion, habriaBloqueado: destino } };
  }

  if (permitePendiente) {
    console.warn(`${TAG} BLOQUEADO → se emite como pendiente (sin cobro) ${detalle}`);
    return {
      state: { ...state, paymentVerified: false, paymentCapture: null },
      verificacion: { ...verificacion, accion: 'pendiente' },
    };
  }

  console.warn(`${TAG} BLOQUEADO → emisión rechazada ${detalle}`);
  return {
    state,
    verificacion: { ...verificacion, accion: 'rechazo' },
    rechazo: {
      status: 402,
      body: {
        success: false,
        code: 'PAGO_NO_VERIFICADO',
        message: 'No pudimos confirmar tu pago con el banco. Verifica la referencia e intenta de nuevo; si ya pagaste, contacta a tu asesor de seguros.',
      },
    },
  };
}

/** Tras emitir: deja la línea con la póliza (para conciliar en log qué se habría bloqueado / qué quedó pendiente). */
function logVerificacionEmitida(verificacion, { cnpoliza, cnrecibo } = {}) {
  if (!verificacion) return;
  const cola = `flujo=${verificacion.flujo} cnpoliza=${cnpoliza ?? '?'} cnrecibo=${cnrecibo ?? '?'} ref=${verificacion.ref4} monto=${verificacion.monto ?? '?'} motivo=${verificacion.motivo}`;
  if (verificacion.habriaBloqueado) {
    console.warn(`${TAG} HABRÍA BLOQUEADO (póliza emitida y cobrada) accion=${verificacion.habriaBloqueado} ${cola}`);
  } else if (verificacion.accion === 'pendiente') {
    console.warn(`${TAG} EMITIDA COMO PENDIENTE (pago no verificado, sin cobro) ${cola}`);
  }
}

module.exports = {
  resolveModo,
  evaluarRegistros,
  sesionPermitePendiente,
  verificarPago,
  aplicarVerificacionPago,
  logVerificacionEmitida,
};
