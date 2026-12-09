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

// ── Selector de producto (lista en vez de código a mano) ─────────────────────

/** Producto que devuelve GET /personas/productos-scoring. */
export interface ProductoCatalogo {
  cproducto: string;
  nombre: string;
  cramo?: string | number;
  /** Ramo real del plan en el catálogo (solo para mostrar). */
  ramoPlan?: string | number;
  /** Distingue dos códigos con el mismo nombre (descripción del catálogo o plan). */
  detalle?: string;
  /** personas | rcv | patrimonial. */
  tipo?: string;
  /** false = el flujo de emisión de este producto no muestra el cuestionario. */
  cuestionario?: boolean;
}

export const VALOR_TODOS = '*';
export const VALOR_OTRO = '__otro__';

export interface OpcionProducto {
  value: string;
  label: string;
  nombre: string;
  /** Ramo donde se guarda; vacío si se asigna al agregar (= código). */
  ramo: string;
  /** Texto del ramo para mostrar (ej. «Vida» o «ramo 18»). */
  ramoTexto: string;
  /** false = el flujo de emisión no muestra el cuestionario (aviso en la etiqueta). */
  cuestionario: boolean;
}

export const AVISO_SIN_CUESTIONARIO = '(no muestra cuestionario al emitir)';
const TIPO_TEXTO: Record<string, string> = { rcv: 'RCV', patrimonial: 'Patrimonial' };

export function parseCatalogoProductos(raw: unknown): ProductoCatalogo[] {
  if (!Array.isArray(raw)) return [];
  const out: ProductoCatalogo[] = [];
  for (const p of raw as Array<Record<string, unknown>>) {
    const cproducto = String(p?.cproducto ?? '').trim();
    if (!/^\d+$/.test(cproducto)) continue;
    out.push({
      cproducto,
      nombre: String(p?.nombre ?? '').trim(),
      cramo: p?.cramo as string | number | undefined,
      ramoPlan: p?.ramoPlan as string | number | undefined,
      detalle: String(p?.detalle ?? '').trim() || undefined,
      tipo: typeof p?.tipo === 'string' ? p.tipo : undefined,
      cuestionario: p?.cuestionario === false ? false : undefined,
    });
  }
  return out;
}

/** «nombre · código · ramo»; sin nombre queda «código · ramo». */
export function etiquetaProducto(cod: string, nombre: string, ramoTexto: string, detalle = '', cuestionario = true): string {
  const base = [nombre, detalle, cod, ramoTexto].filter(Boolean).join(' · ');
  return cuestionario ? base : `${base} ${AVISO_SIN_CUESTIONARIO}`;
}

/**
 * Opciones del selector de producto: «*», los productos del catálogo y los ya guardados en
 * healthProductoRamo que no estén en el catálogo. Sin duplicados por código.
 */
export function opcionesProductos(
  catalogo: ProductoCatalogo[],
  productoRamo: ProductoRamoMap,
  nombres: Record<string, string> = {},
): OpcionProducto[] {
  const out: OpcionProducto[] = [
    { value: VALOR_TODOS, label: '* Todos los productos sin cuestionario propio (solo personas)', nombre: 'Todos los productos', ramo: productoRamo['*'] || '', ramoTexto: '', cuestionario: true },
  ];
  const vistos = new Set<string>([VALOR_TODOS]);
  for (const p of catalogo) {
    if (vistos.has(p.cproducto)) continue;
    vistos.add(p.cproducto);
    const nombre = nombres[p.cproducto] || p.nombre || '';
    const rp = String(p.ramoPlan ?? p.cramo ?? '').trim();
    const ramoBase = rp ? (RAMOS_FIJOS[rp] ?? `ramo ${rp}`) : '';
    const tipoTxt = p.tipo ? TIPO_TEXTO[p.tipo] : '';
    const ramoTexto = tipoTxt && !(rp in RAMOS_FIJOS) ? [tipoTxt, ramoBase].filter(Boolean).join(' ') : ramoBase;
    const cuestionario = p.cuestionario !== false;
    const ramoFijo = p.cramo != null && String(p.cramo) in RAMOS_FIJOS ? String(p.cramo) : '';
    out.push({
      value: p.cproducto,
      label: etiquetaProducto(p.cproducto, nombre, ramoTexto, p.detalle, cuestionario),
      nombre,
      ramo: productoRamo[p.cproducto] || ramoFijo,
      ramoTexto,
      cuestionario,
    });
  }
  for (const [cod, ramo] of Object.entries(productoRamo)) {
    if (vistos.has(cod)) continue;
    vistos.add(cod);
    const nombre = nombres[cod] || '';
    const ramoTexto = RAMOS_FIJOS[ramo] ?? `ramo ${ramo}`;
    out.push({ value: cod, label: etiquetaProducto(cod, nombre, ramoTexto), nombre, ramo, ramoTexto, cuestionario: true });
  }
  return out;
}

/** Filtra por código o nombre (sin importar mayúsculas ni tildes). «*» siempre se conserva. */
export function filtrarProductos(opciones: OpcionProducto[], texto: string): OpcionProducto[] {
  const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const q = norm(texto.trim());
  if (!q) return opciones;
  return opciones.filter((o) => o.value === VALOR_TODOS || norm(o.label).includes(q));
}

/**
 * Productos para el combobox: sin texto salen todos (menos «*»); con texto se filtra por nombre,
 * código o ramo sin importar mayúsculas ni tildes. «*» y «Otro código…» los pone el componente al final.
 */
export function buscarProductos(opciones: OpcionProducto[], texto: string): OpcionProducto[] {
  const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const q = norm(texto.trim());
  const base = opciones.filter((o) => o.value !== VALOR_TODOS);
  return q ? base.filter((o) => norm(o.label).includes(q)) : base;
}

/**
 * Orígenes para «Copiar preguntas desde…»: los 5 ramos fijos siempre, más los agregados con
 * preguntas guardadas. Excluye solo el destino actual.
 */
export function opcionesCopiar(
  opciones: OpcionRamo[],
  destino: string,
  contarPreguntas: (ramo: string) => number,
): OpcionRamo[] {
  return opciones.filter(
    (o) => o.key !== destino && (ORDEN_RAMOS_FIJOS.includes(o.key) || contarPreguntas(o.key) > 0),
  );
}
