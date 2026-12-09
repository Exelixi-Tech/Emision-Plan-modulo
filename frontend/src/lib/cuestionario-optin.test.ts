/**
 * Cuestionario opt-in (RCV / cotización RCV / patrimoniales).
 * Correr con: node --test src/lib/cuestionario-optin.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  consultarCuestionario,
  estadoCuestionario,
  cproductoConsultable,
  cuestionarioExtra,
  insuredsParaCuestionario,
  limpiarCacheCuestionario,
  type FetchPreguntas,
} from './cuestionario-optin.ts';

const preg = [{ id: 'p1' }] as never;
const log = () => {};

test('producto configurado: devuelve las preguntas (se muestra) y pide solo por producto', async () => {
  limpiarCacheCuestionario();
  let args: unknown[] = [];
  const f: FetchPreguntas = async (...a) => { args = a; return preg; };
  const qs = await consultarCuestionario({ cplan: '5', cproducto: '24', cramo: 18 }, f, { log });
  assert.equal(qs.length, 1);
  assert.deepEqual(args[3], { soloProducto: true, timeoutMs: 2500 });
});

test('producto no configurado (lista vacía): no muestra', async () => {
  limpiarCacheCuestionario();
  const qs = await consultarCuestionario({ cplan: '5', cproducto: '24' }, async () => [], { log });
  assert.deepEqual(qs, []);
});

test('la consulta falla: no muestra, no rechaza y deja registro', async () => {
  limpiarCacheCuestionario();
  const msgs: string[] = [];
  const qs = await consultarCuestionario(
    { cplan: '5', cproducto: '24' },
    async () => { throw new Error('500'); },
    { log: (m) => msgs.push(m) },
  );
  assert.deepEqual(qs, []);
  assert.equal(msgs.length, 1);
});

test('la consulta tarda más del límite: no muestra', async () => {
  limpiarCacheCuestionario();
  const lenta: FetchPreguntas = () => new Promise((r) => setTimeout(() => r(preg), 200));
  const qs = await consultarCuestionario({ cplan: '5', cproducto: '24' }, lenta, { timeoutMs: 20, log });
  assert.deepEqual(qs, []);
});

test('cproducto no numérico o vacío ("EMB", ""): ni siquiera consulta', async () => {
  limpiarCacheCuestionario();
  let llamadas = 0;
  const f: FetchPreguntas = async () => { llamadas++; return preg; };
  assert.deepEqual(await consultarCuestionario({ cplan: '5', cproducto: 'EMB' }, f, { log }), []);
  assert.deepEqual(await consultarCuestionario({ cplan: '5', cproducto: '' }, f, { log }), []);
  assert.equal(llamadas, 0);
  assert.equal(cproductoConsultable('24'), true);
  assert.equal(cproductoConsultable('EMB'), false);
});

test('caché: el prefetch y el clic comparten la consulta; un fallo no se reintenta de inmediato', async () => {
  limpiarCacheCuestionario();
  let llamadas = 0;
  const f: FetchPreguntas = async () => { llamadas++; return preg; };
  await consultarCuestionario({ cplan: '5', cproducto: '24' }, f, { log });
  await consultarCuestionario({ cplan: '5', cproducto: '24' }, f, { log });
  assert.equal(llamadas, 1);
  let t = 0;
  let fallos = 0;
  const mal: FetchPreguntas = async () => { fallos++; throw new Error('x'); };
  await consultarCuestionario({ cplan: '9', cproducto: '24' }, mal, { log, now: () => t });
  await consultarCuestionario({ cplan: '9', cproducto: '24' }, mal, { log, now: () => t + 1000 });
  assert.equal(fallos, 1);
  await consultarCuestionario({ cplan: '9', cproducto: '24' }, mal, { log, now: () => t + 60_000 });
  assert.equal(fallos, 2);
});

test('asegurados: tomador y, si es otra persona, el asegurado; extra con las respuestas', () => {
  const tom = { tipoDoc: 'V', identificacion: '123', nombre: 'Ana', apellido: 'Paz' };
  const aseg = { tipoDoc: 'V', identificacion: '456', nombre: 'Luis', apellido: 'Gil' };
  assert.deepEqual(insuredsParaCuestionario(tom, aseg, true).map((i) => i.key), ['V-123']);
  assert.deepEqual(insuredsParaCuestionario(tom, aseg, false).map((i) => i.key), ['V-123', 'V-456']);
  const ex = cuestionarioExtra({ cplan: '5', cproducto: '24', cramo: 18 }, { 'V-123': { a: true } }) as {
    cuestionario: { completado: boolean; healthAnswersByInsured: object };
  };
  assert.equal(ex.cuestionario.completado, true);
  assert.deepEqual(ex.cuestionario.healthAnswersByInsured, { 'V-123': { a: true } });
});

test('estadoCuestionario: ninguno, pendiente, listo y fallo vencido sin esperar la red', async () => {
  limpiarCacheCuestionario();
  const q = { cplan: '7', cproducto: '24' };
  assert.equal(estadoCuestionario(q).estado, 'ninguno');
  let fin!: (v: typeof preg) => void;
  const lenta: FetchPreguntas = () => new Promise((r) => { fin = r; });
  const p = consultarCuestionario(q, lenta, { log });
  assert.equal(estadoCuestionario(q).estado, 'pendiente');
  await Promise.resolve();
  fin(preg);
  await p;
  const st = estadoCuestionario(q);
  assert.equal(st.estado, 'listo');
  assert.equal(st.estado === 'listo' && st.preguntas.length, preg.length);
  assert.equal(estadoCuestionario({ cplan: '7', cproducto: 'EMB' }).estado, 'listo');
  const mal: FetchPreguntas = async () => { throw new Error('x'); };
  await consultarCuestionario({ cplan: '8', cproducto: '24' }, mal, { log, now: () => 0 });
  assert.equal(estadoCuestionario({ cplan: '8', cproducto: '24' }, { now: () => 1000 }).estado, 'listo');
  assert.equal(estadoCuestionario({ cplan: '8', cproducto: '24' }, { now: () => 60_000 }).estado, 'ninguno');
});

import { resolverScoring, extraConScoring, MENSAJE_MESA } from './cuestionario-optin.ts';

test('scoring verde o sin cuestionario: continúa', async () => {
  assert.deepEqual(await resolverScoring(async () => ({ verdict: 'emit' })), { accion: 'continuar', submissionId: undefined });
  assert.equal((await resolverScoring(async () => ({ sinCuestionario: true, verdict: 'emit' }))).accion, 'continuar');
});

test('scoring amarillo/rojo: no avanza y deja el candado de mesa técnica', async () => {
  const r = await resolverScoring(async () => ({
    verdict: 'referred', submission: { id: 's1' }, scoring: { total: 30, verdictMessage: 'Comunicarse con el corredor de seguro' },
  }));
  assert.equal(r.accion, 'bloquear');
  if (r.accion === 'bloquear') {
    assert.equal(r.lock?.id, 's1');
    assert.equal(r.lock?.verdict, 'referred');
    assert.doesNotMatch(r.mensaje, /prima|recargo/i);
  }
  const sinMsg = await resolverScoring(async () => ({ verdict: 'reject', submission: { id: 's2' } }));
  assert.equal(sinMsg.accion === 'bloquear' && sinMsg.mensaje, MENSAJE_MESA);
});

test('scoring 422 HEALTH_BLOCKED / 409: bloquea sin candado', async () => {
  const r = await resolverScoring(async () => { throw { status: 422, code: 'HEALTH_BLOCKED', message: 'No continúa' }; });
  assert.equal(r.accion, 'bloquear');
  assert.equal(r.mensaje, 'No continúa');
  assert.equal(r.lock.verdict, 'blocked'); // candado de sesión: no se reabre el modal
  const c = await resolverScoring(async () => { throw { status: 409, code: 'FUNERAL_SUBMISSION_EXISTS' }; });
  assert.equal(c.accion, 'bloquear');
});

test('scoring fail-open: sin respuesta de red o ruta inexistente sigue el flujo', async () => {
  assert.equal((await resolverScoring(async () => { throw { sinRespuesta: true }; })).accion, 'continuar');
  assert.equal((await resolverScoring(async () => { throw { status: 404 }; })).accion, 'continuar');
});

test('scoring timeout del cliente: reintentar, nunca seguir (el servidor pudo registrar)', async () => {
  const r = await resolverScoring(async () => { throw { timeout: true }; });
  assert.equal(r.accion, 'reintentar');
});

test('scoring error del servidor al registrar: no avanza, permite reintentar', async () => {
  const r = await resolverScoring(async () => { throw { status: 500, code: 'NEXUS_DOWN', message: 'x' }; });
  assert.equal(r.accion, 'reintentar');
});

test('extra a Pagos: cuestionario dentro de rcv (RCV/patrimoniales) y submissionId en metadataCanal', () => {
  const base = { cuestionario: { completado: true } };
  const e = extraConScoring(base, 'rcv', { rcv: { frecuencia: 'A' }, metadataCanal: { canal: 'x' } }, 'sub1');
  assert.deepEqual(e.rcv, { frecuencia: 'A', cuestionario: { completado: true } });
  assert.deepEqual(e.metadataCanal, { canal: 'x', funeralSubmissionId: 'sub1' });
  const cot = extraConScoring(base, 'rcv-cotizacion', { rcv: { a: 1 } });
  assert.equal(cot.rcv, undefined);
  assert.equal(cot.metadataCanal, undefined);
  assert.deepEqual(cot.cuestionario, { completado: true });
});
