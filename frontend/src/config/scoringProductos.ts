/**
 * Selector de productos del panel «Preguntas salud» (Emisión).
 * El cuestionario sigue guardado por ramo (product_config.healthQuestionsByRamo / healthScoringRulesByRamo).
 * Un producto sin ramo propio se asocia con product_config.healthProductoRamo = { "<cproducto>": ramo, "*": ramo }
 * ("*" = todos los productos sin cuestionario propio). Nada de esto es visible al cliente.
 *
 * Correr: node --test frontend/src/config/scoringProductos.test.ts
 */

/** Ramos de siempre: no se pueden quitar del selector. */
export const RAMOS_FIJOS: Record<string, string> = {
  '9': 'Funerario',
  '1': 'Vida',
  '5': 'Accidentes personales',
  '7': 'Salud',
  '51': 'Combinado Familiar',
};

export const ORDEN_RAMOS_FIJOS = ['9', '1', '5', '7', '51'];

export type ProductoRamoMap = Record<string, string>;

/** Lee el mapa guardado; ignora entradas inválidas (el ramo debe ser un entero positivo). */
export function parseProductoRamo(raw: unknown): ProductoRamoMap {
  const out: ProductoRamoMap = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const n = Number(v);
    if (k.trim() && Number.isInteger(n) && n > 0) out[k.trim()] = String(n);
  }
  return out;
}

export function parseNombres(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const s = String(v ?? '').trim();
    if (s) out[k.trim()] = s;
  }
  return out;
}

export interface OpcionRamo {
  key: string;
  label: string;
}

/**
 * Opciones del selector: los 5 ramos de siempre + cualquier ramo guardado (aunque no tenga mapa)
 * + los ramos a los que apunta un producto del mapa. Orden: fijos primero, luego numérico.
 */
export function opcionesRamos(
  ramosGuardados: string[],
  productoRamo: ProductoRamoMap,
  nombres: Record<string, string> = {},
): OpcionRamo[] {
  const keys = new Set<string>(ORDEN_RAMOS_FIJOS);
  for (const k of ramosGuardados) if (/^\d+$/.test(k)) keys.add(k);
  for (const r of Object.values(productoRamo)) keys.add(r);
  const extras = [...keys]
    .filter((k) => !ORDEN_RAMOS_FIJOS.includes(k))
    .sort((a, b) => Number(a) - Number(b));
  return [...ORDEN_RAMOS_FIJOS, ...extras].map((key) => ({
    key,
    label: etiquetaRamo(key, productoRamo, nombres),
  }));
}

export function etiquetaRamo(
  ramo: string,
  productoRamo: ProductoRamoMap,
  nombres: Record<string, string> = {},
): string {
  if (RAMOS_FIJOS[ramo]) return RAMOS_FIJOS[ramo];
  const prods = Object.entries(productoRamo)
    .filter(([, r]) => r === ramo)
    .map(([p]) => p);
  const nombre = prods.map((p) => nombres[p]).find(Boolean);
  if (prods.includes('*') && prods.length === 1) return nombre || 'Todos los productos';
  if (nombre) return nombre;
  if (prods.length > 0) return `Producto ${prods.join(', ')}`;
  return `Ramo ${ramo}`;
}

/**
 * Asocia un producto (o «*» = todos) a un ramo. Devuelve el mapa nuevo y el ramo usado.
 * Sin ramo explícito: el mismo código del producto; para «*» sin ramo, 999.
 */
export function agregarProducto(
  actual: ProductoRamoMap,
  cproducto: string,
  ramo?: string,
): { mapa: ProductoRamoMap; ramo: string; producto: string } | null {
  const prod = cproducto.trim() === '*' ? '*' : cproducto.trim().replace(/\D/g, '');
  if (!prod) return null;
  const pedido = String(ramo ?? '').replace(/\D/g, '');
  const r = pedido || (prod === '*' ? '999' : prod);
  if (!(Number(r) > 0)) return null;
  return { mapa: { ...actual, [prod]: String(Number(r)) }, ramo: String(Number(r)), producto: prod };
}

interface PreguntaCopiable {
  plans?: string[];
}

/**
 * Copia profunda de una lista de preguntas (conserva opciones de multi_select, optionScores y showIf).
 * Los planes se abren a todos ('*'): los códigos de plan del ramo origen no existen en el destino.
 */
export function copiarPreguntas<Q extends PreguntaCopiable>(origen: Q[]): Q[] {
  const copia = JSON.parse(JSON.stringify(Array.isArray(origen) ? origen : [])) as Q[];
  return copia.map((q) => ({ ...q, plans: ['*'] }));
}

/** Copia profunda de las reglas del semáforo (o null si no hay). */
export function copiarReglas<R>(reglas: R | null | undefined): R | null {
  return reglas == null ? null : (JSON.parse(JSON.stringify(reglas)) as R);
}

/**
 * Ramos cuyo cuestionario hay que cargar al abrir el panel: los fijos, los que apuntan los productos
 * del mapa y todo ramo numérico ya guardado (el PUT reemplaza healthQuestionsByRamo completo).
 */
export function clavesRamoACargar(storedRamo: unknown, productoRamo: ProductoRamoMap): string[] {
  const claves = new Set<string>([...ORDEN_RAMOS_FIJOS, ...Object.values(productoRamo)]);
  if (storedRamo && typeof storedRamo === 'object' && !Array.isArray(storedRamo)) {
    for (const k of Object.keys(storedRamo as Record<string, unknown>)) if (/^\d+$/.test(k)) claves.add(k);
  }
  return [...claves];
}

/**
 * Payload de healthQuestionsByRamo: los 5 fijos (aunque estén vacíos) + todo ramo cargado.
 * `listaFunerario` es la lista vigente del ramo 9 (puede venir del editor en pantalla).
 */
export function armarPreguntasPorRamo<Q>(
  byRamo: Record<string, Q[]>,
  listaFunerario: Q[],
  limpiar: (lista: Q[], ramo: string) => Q[],
): Record<string, Q[]> {
  const out: Record<string, Q[]> = {};
  for (const k of ORDEN_RAMOS_FIJOS) {
    out[k] = limpiar(k === '9' ? listaFunerario : byRamo[k] || [], k);
  }
  for (const [k, list] of Object.entries(byRamo)) {
    if (!(k in out)) out[k] = limpiar(list || [], k);
  }
  return out;
}
