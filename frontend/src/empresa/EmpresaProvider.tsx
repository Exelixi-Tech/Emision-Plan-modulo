import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { isExelixiCatalogFlow } from '../lib/exelixi-catalog'
import {
  EMPRESA_POR_DEFECTO, descripcionPagina, inicialEmpresa, resolverEmpresa, tituloPagina,
  type Empresa, type EmpresaNexus, type MarcaNexus,
} from './empresa'

const EmpresaCtx = createContext<Empresa>(EMPRESA_POR_DEFECTO)

/** Empresa actual (nombre, logo). Sin provider (p. ej. sin Nexus en desarrollo): La Mundial. */
export const useEmpresa = () => useContext(EmpresaCtx)

function fijarIcono(href: string) {
  document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]').forEach((l) => l.remove())
  const link = document.createElement('link')
  link.rel = 'icon'
  link.href = href
  document.head.appendChild(link)
}

function faviconInicial(e: Empresa): string | null {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 64
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = e.colorPrincipal ?? '#0F1A5A'
  ctx.fillRect(0, 0, 64, 64)
  ctx.fillStyle = '#FFFFFF'
  ctx.font = '700 38px Poppins, "Segoe UI", Arial, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(inicialEmpresa(e.nombre), 32, 35)
  try { return canvas.toDataURL('image/png') } catch { return null }
}

/** Título, descripción, nombre de app, favicon y theme-color de la pestaña para una empresa distinta de La Mundial. */
function aplicarCabecera(e: Empresa) {
  document.title = tituloPagina(e)
  document.querySelector('meta[name="description"]')?.setAttribute('content', descripcionPagina(e))
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', e.nombre)
  document.querySelector('meta[name="application-name"]')?.setAttribute('content', e.nombreLargo)
  if (e.colorPrincipal) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', e.colorPrincipal)
  const icono = e.logo ?? faviconInicial(e)
  if (icono) fijarIcono(icono)
  // El manifiesto estático es de La Mundial: no se ofrece a otra empresa.
  document.querySelector('link[rel="manifest"]')?.remove()
}

export function EmpresaProvider({ empresa, marca, nexusApiUrl = '', children }: { empresa?: EmpresaNexus | null; marca?: MarcaNexus | null; nexusApiUrl?: string; children: ReactNode }) {
  const id = empresa?.id
  const nombre = empresa?.nombre
  const logoUrl = marca?.logoUrl
  const color = marca?.colorPrincipal
  const valor = useMemo(
    () => resolverEmpresa(id == null ? null : { id, nombre }, { logoUrl, colorPrincipal: color }, nexusApiUrl),
    [id, nombre, logoUrl, color, nexusApiUrl],
  )
  useEffect(() => {
    // La Mundial queda con el HTML estático; el flujo catálogo Exélixi lleva su propia identidad.
    if (valor.esPrincipal || isExelixiCatalogFlow()) return
    aplicarCabecera(valor)
  }, [valor])
  return <EmpresaCtx.Provider value={valor}>{children}</EmpresaCtx.Provider>
}

/**
 * Logo de la empresa. La Mundial: su archivo local (`principal`, ruta ya resuelta con publicAsset);
 * otra empresa: su logo de Nexus o, sin logo, su nombre en texto. Nunca el logo de La Mundial.
 */
export function LogoEmpresa({ principal, className, otraClassName, textClassName }: { principal: string; className?: string; otraClassName?: string; textClassName?: string }) {
  const empresa = useEmpresa()
  const src = empresa.esPrincipal ? principal : empresa.logo
  if (src) return <img className={empresa.esPrincipal ? className : `${className ?? ''} ${otraClassName ?? ''}`.trim()} src={src} alt={empresa.nombreLargo} draggable={false} />
  return <span className={textClassName ?? 'font-wordmark text-white text-2xl text-center'} role="img" aria-label={empresa.nombreLargo}>{empresa.nombre}</span>
}


/** Nombre de la empresa para insertar en un texto JSX («La Mundial» o el de Nexus). */
export function NombreEmpresa({ largo = false }: { largo?: boolean }) {
  const empresa = useEmpresa()
  return <>{largo ? empresa.nombreLargo : empresa.nombre}</>
}
