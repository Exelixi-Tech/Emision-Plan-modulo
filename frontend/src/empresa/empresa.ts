/**
 * Empresa (aseguradora) que usa el módulo: nombre y logo salen del verify de Nexus.
 * Funciones puras, sin React: las pruebas y el provider comparten esta resolución.
 *
 * Empresa principal = La Mundial (id 7): se ve exactamente como siempre, con sus logos locales.
 * Cualquier otra empresa muestra su nombre y su logo de Nexus; nunca el de La Mundial.
 * Sin verify o con las empresas falsas de los modos dev/bypass (id 0) = empresa principal.
 */

export const EMPRESA_PRINCIPAL_ID = 7
export const NOMBRE_PRINCIPAL = 'La Mundial'
export const NOMBRE_PRINCIPAL_LARGO = 'La Mundial de Seguros'
/** Respaldo si Nexus devolviera una empresa sin nombre: nunca se muestra «La Mundial» a otra empresa. */
export const NOMBRE_GENERICO = 'La aseguradora'

export interface EmpresaNexus { id: number; nombre?: string | null }
export interface MarcaNexus { colorPrincipal?: string | null; logoUrl?: string | null; version?: number }

export interface Empresa {
  id: number
  /** «La Mundial» para la empresa principal; el nombre de Nexus para las demás. */
  nombre: string
  /** Nombre completo (título, alt del logo): «La Mundial de Seguros» o el de Nexus. */
  nombreLargo: string
  esPrincipal: boolean
  /** URL del logo de Nexus; null si no cargó uno o si es la principal (usa sus archivos locales). */
  logo: string | null
  colorPrincipal: string | null
}

export const EMPRESA_POR_DEFECTO: Empresa = {
  id: EMPRESA_PRINCIPAL_ID,
  nombre: NOMBRE_PRINCIPAL,
  nombreLargo: NOMBRE_PRINCIPAL_LARGO,
  esPrincipal: true,
  logo: null,
  colorPrincipal: null,
}

const COLOR = /^#[0-9a-f]{6}$/i

/** URL absoluta del logo de Nexus: la ruta de verify es relativa a nexus-api (`/api/access/marca/:id/logo?v=`). */
export function urlLogoNexus(nexusApiUrl: string, logoUrl: string | null | undefined): string | null {
  if (!logoUrl) return null
  if (/^https?:\/\//i.test(logoUrl)) return logoUrl
  return `${nexusApiUrl.replace(/\/+$/, '')}/${logoUrl.replace(/^\/+/, '')}`
}

export function resolverEmpresa(empresa: EmpresaNexus | null | undefined, marca: MarcaNexus | null | undefined, nexusApiUrl = ''): Empresa {
  if (!empresa || !empresa.id || empresa.id === EMPRESA_PRINCIPAL_ID) return EMPRESA_POR_DEFECTO
  const nombre = empresa.nombre?.trim() || NOMBRE_GENERICO
  return {
    id: empresa.id,
    nombre,
    nombreLargo: nombre,
    esPrincipal: false,
    logo: urlLogoNexus(nexusApiUrl, marca?.logoUrl),
    colorPrincipal: marca?.colorPrincipal && COLOR.test(marca.colorPrincipal) ? marca.colorPrincipal : null,
  }
}

export const tituloPagina = (e: Empresa) => (e.esPrincipal ? 'La Mundial de Seguros · Emisión de Pólizas' : `Emisión de Pólizas · ${e.nombre}`)
export const descripcionPagina = (e: Empresa) =>
  e.esPrincipal ? 'Emisión digital de pólizas — La Mundial de Seguros, Un mundo de innovación a tu alcance.' : `Emisión digital de pólizas — ${e.nombreLargo}`

/** Favicon de respaldo para una empresa sin logo: su inicial sobre el color de marca (o el navy actual). */
export function inicialEmpresa(nombre: string): string {
  return (nombre.trim().match(/[\p{L}\p{N}]/u)?.[0] || '•').toUpperCase()
}

/** Sustituye «La Mundial de Seguros» / «La Mundial» dentro de un texto de datos por el nombre de la empresa (la principal queda igual). */
export function textoEmpresa(texto: string, e: Empresa): string {
  if (e.esPrincipal) return texto
  return texto.replace(/La Mundial( de Seguros)?/g, e.nombre)
}
