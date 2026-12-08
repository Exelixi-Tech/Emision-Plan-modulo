/**
 * Asegurados agregados que NO entran en la cotización de personas (faltan datos)
 * y el aviso que se le muestra al usuario. El caso «edad fuera de rango» tiene su
 * propio error y no se lista aquí.
 *
 * Correr: node --test frontend/src/lib/aseguradosFuera.test.ts
 */

export interface AseguradoMin {
  identificacion?: string;
  fechaNac?: string;
  parentesco?: string;
  nombre?: string;
  apellido?: string;
}

export interface AseguradoFuera {
  /** Posición 1-based (Asegurado 1 = titular). */
  numero: number;
  nombreCompleto: string;
  faltantes: string[];
}

const txt = (v: unknown) => String(v ?? '').trim();

/** Mismo criterio que usa la cotización para dejar a alguien fuera por datos incompletos. */
export function aseguradosFueraPorDatos(lista: AseguradoMin[]): AseguradoFuera[] {
  const fuera: AseguradoFuera[] = [];
  lista.forEach((a, idx) => {
    const faltantes: string[] = [];
    if (!txt(a.identificacion)) faltantes.push('la identificación');
    if (!txt(a.fechaNac)) faltantes.push('la fecha de nacimiento');
    if (idx > 0 && !txt(a.parentesco)) faltantes.push('el parentesco');
    if (!faltantes.length) return;
    fuera.push({
      numero: idx + 1,
      nombreCompleto: [txt(a.nombre), txt(a.apellido)].filter(Boolean).join(' '),
      faltantes,
    });
  });
  return fuera;
}

function unir(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;
}

/** «La prima incluye 1 de 2 asegurados. Asegurado 2 (Nombre Apellido): falta la fecha de nacimiento.» */
export function avisoAseguradosFuera(total: number, incluidos: number, fuera: AseguradoFuera[]): string {
  if (!fuera.length) return '';
  const detalle = fuera
    .map((f) => {
      const quien = f.nombreCompleto ? `Asegurado ${f.numero} (${f.nombreCompleto})` : `Asegurado ${f.numero}`;
      return `${quien}: falta ${unir(f.faltantes)}.`;
    })
    .join(' ');
  return `La prima incluye ${incluidos} de ${total} asegurados. ${detalle}`;
}

/** «para 2 asegurados» cuando la cotización cubre a más de una persona; vacío si es una. */
export function textoParaAsegurados(incluidos: number): string {
  return incluidos > 1 ? `para ${incluidos} asegurados` : '';
}
