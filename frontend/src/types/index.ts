import type { CanalVisibility } from '../lib/canal-visibility';

export type DocType =
  | 'cedula'
  | 'cedula_titular'
  | 'cedula_beneficiario'
  | 'licencia'
  | 'certificado'
  | 'rif'
  | 'pasaporte';

export type { DiligenciaState, TipoDiligencia } from '../lib/diligencia';

/** Producto de seguro que se está suscribiendo en el flujo. */
export type ProductId = 'rcv' | 'funerario' | 'patrimoniales' | 'combinado_familiar' | 'proveedor' | 'vida' | 'ap' | 'ap79';

export type RecaudoAdicionalDocKey =
  | 'recibo_servicio'
  | 'referencia_bancaria'
  | 'declaracion_islr';

export interface RecaudoAdicionalFile {
  id?: string;
  name: string;
  size?: number;
  mimeType?: string;
  url: string;
  hash?: string;
}


export type BienData = PatrimonialesData;

export type DocStatus = 'idle' | 'uploading' | 'processing' | 'done' | 'error';

export interface DocumentFile {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  url: string;
}

export interface OcrResult {
  nombre?: string;
  apellido?: string;
  identificacion?: string;
  tipoDoc?: string;
  fechaNacimiento?: string;
  sexo?: string;
  estadoCivil?: string;
  numeroLicencia?: string;
  categoria?: string;
  vencimiento?: string;
  placa?: string;
  marca?: string;
  modelo?: string;
  año?: string;
  serial?: string;
  color?: string;
  rif?: string;
  razonSocial?: string | null;
}

export interface DocumentState {
  status: DocStatus;
  progress: number;
  file?: DocumentFile;
  ocr?: OcrResult;
  error?: string;
}

export type TomadorData = ProfesionOcupacionFields & {
  tipoDoc: string;
  identificacion: string;
  nombre: string;
  apellido: string;
  telefono: string;
  email: string;
  email2: string;
  fechaNac: string;
  sexo: string;
  estadoCivil: string;
  estado: string;
  ciudad: string;
  direccion: string;
  /** Declara ser Persona Políticamente Expuesta (requerido por La Mundial). */
  personaPoliticamenteExpuesta: boolean;
  /** Código numérico La Mundial del estado (cestado). Se obtiene del selector de catálogo. */
  cestado?: number;
  /** Código numérico La Mundial de la ciudad (cciudad). Se obtiene del selector de catálogo. */
  cciudad?: number;
  /** Profesión (maprofes). Con ocupacionSeparada; sin ella, datos anteriores que traen la ocupación. */
  cprofesion?: number | string;
  /** Ocupación (maocupac). */
  cocupacion?: number | string;
  cactividad?: number | string;
  xprofesion?: string;
  xocupacion?: string;
  xactividad?: string;
  /** true: cprofesion es profesión y cocupacion ocupación (Formulario los captura por separado). */
  ocupacionSeparada?: boolean;
  itipoDiligencia?: 'S' | 'C';
};

export type PersonData = ProfesionOcupacionFields & {
  nombre: string;
  apellido: string;
  identificacion: string;
  tipoDoc?: string;
  fechaNac?: string;
  parentesco?: string;
  licencia?: string;
  relacion?: string;
  telefono?: string;
  email?: string;
  sexo?: string;
  estadoCivil?: string;
  estado?: string;
  cestado?: number;
  ciudad?: string;
  cciudad?: number;
  direccion?: string;
  /** Peso en kg (maclient.npeso). */
  peso?: string;
  /** Estatura en metros (maclient.nestatura). */
  estatura?: string;
};

export interface PlanCoberturaAdicional {
  value: string;
  text: string;
}

export interface PlanParentesco {
  cparen: number;
  xparentesco: string;
  min_edad: number;
  max_edad: number;
}

export interface Plan {
  /** Código del plan en Sis2000 (ej. "RCVBAS", "Auto"). Se envía al backend en quote/emit. */
  cplan?: string;
  /** Ramo Sis2000 del plan (puede diferir del cramo SSO en productos multi-ramo). */
  cramo?: number;
  name: string;
  price: string;
  priceNum: number;
  tag: string;
  desc: string;
  benefits: string[];
  /** Suma asegurada (USD) — máximo cubierto por la póliza */
  sumaAsegurada: number;
  /** Sufijo opcional para la suma asegurada (ej. "/unidad") */
  sumaAseguradaUnit?: string;
  /** Producto Sis2000 (0, E, E1…) — define reglas de coberturas adicionales */
  cproducto?: string;
  /** Producto con el que se eligió el cuestionario de salud (incluye 'otro'); no sustituye a cproducto. */
  cproductoCuestionario?: string;
  /** Opciones "Incluir" del plan (CA, PT, PP…) — paridad SysIP xcober */
  coberturasAdicionales?: PlanCoberturaAdicional[];
  /** Parentescos admitidos por el plan (personas/planes). */
  parentescos?: PlanParentesco[];
  /** Máximo de dependientes (maplanes_per.nmax_dep). */
  nmax_dep?: number | null;
  /** Tope de personas en la póliza: titular + nmax_dep. */
  maxAsegurados?: number;
  /** Días de vigencia (Viajero / maplanes_frec.ndias). */
  ndias?: number | null;
  /** Viajero: los días vienen de la configuración del plan (días exactos), no solo del nombre. */
  ndiasFijo?: boolean;
  /** Viajero: rango de días del viaje que admite el plan (nest-api). */
  ndiasMin?: number | null;
  ndiasMax?: number | null;
}

export interface ProveedorItem {
  xproveedor?: string;
  xcliente?: string;
  cci_rif: number | string;
  cplan?: string;
  cramo?: number;
  cclave_num?: number;
  itiposerv?: string;
  [key: string]: any;
}

export type PaymentMethod = 'card' | 'transfer' | 'mobile' | 'otp';

/** Profesión (maprofes), ocupación (maocupac) y actividad económica (maactivi) de una persona. */
export interface ProfesionOcupacionFields {
  cprofesion?: number | string;
  xprofesion?: string;
  cocupacion?: number | string;
  xocupacion?: string;
  cactividad?: number | string;
  xactividad?: string;
}

/** Persona (asegurado/beneficiario) del producto Funerario. */
export interface FuneralPerson extends ProfesionOcupacionFields {
  tipoDoc: string;
  identificacion: string;
  nombre: string;
  apellido: string;
  fechaNac: string;
  sexo: string;
  /** Código de parentesco La Mundial (1=Titular, 2=Cónyuge, 3=Hijo(a)…). */
  parentesco: string;
  pporcen?: number;
  /** Menor de edad sin cédula: se usa la cédula del titular + correlativo (provisional). */
  sinCedula?: boolean;
  telefono?: string;
  email?: string;
  estadoCivil?: string;
  estado?: string;
  cestado?: number;
  ciudad?: string;
  cciudad?: number;
  direccion?: string;
  /** Peso en kg (maclient.npeso). */
  peso?: string;
  /** Estatura en metros (maclient.nestatura). */
  estatura?: string;
}

/** Datos RCV: frecuencia de pago del plan (ramo 18). */
export interface RcvPlanData {
  frecuencia: string;
  ndias?: number | null;
  /**
   * Placa extranjera: vigencia corta elegida (mavigencias_PR). El servidor calcula fdesde/fhasta
   * y Sis2000 prorratea la prima anual (nvalor = % de la prima anual).
   */
  vigenciaExt?: {
    cvigencia: number;
    xvigencia: string;
    /** D = días, M = meses */
    imedida: string;
    ntiempo: number;
    nvalor: number;
  } | null;
  /**
   * RCV Binacional: tripulantes (1–3, por defecto 1). Son los puestos con los que Sis2000
   * cobra las coberturas de ocupantes; nacional y extranjera no lo usan (puestos del modelo).
   */
  tripulantes?: number | null;
  /** Cobertura opcional activa para emisión (RC = solo RCV). */
  coberAdicional?: string;
  /** Sync con coberAdicional; máximo una opción (CA, PT o PP). */
  coberAdicionales?: string[];
  /** Suma asegurada casco (USD) cuando aplica CA/PT/PP */
  sumaAsegurada?: number;
  tasaCA?: number;
  tasaPT?: number;
  tasaPP?: number;
  sumaAsegBl?: number;
  sumaAsegAd?: number;
  cproductor?: number | string | null;
  xproductor?: string | null;
  /** Observaciones de la póliza (máx. 255, opcional). Se guardan en adpoliza.xobserva al emitir. */
  observaciones?: string;
}

/** Datos del producto Funerario (personas). Se usa cuando product = 'funerario'. */
export interface FuneralData {
  asegurados: FuneralPerson[];
  beneficiarios: FuneralPerson[];
  frecuencia: string;
  diagnosticoEnfermedad: boolean;
  descripcionEnfermedad: string;
  aceptaTerminos: boolean;
  /** Respuestas completas del cuestionario de salud (por plan). */
  healthAnswers?: Record<string, unknown>;
  /** Respuestas por asegurado (clave tipoDoc-cedula). */
  healthAnswersByInsured?: Record<string, Record<string, unknown>>;
  /** true cuando el cuestionario fue completado y guardado en BD. */
  healthQuestionnaireDone?: boolean;
  /** Viajero: fechas del viaje (YYYY-MM-DD); definen días, plan y vigencia de la póliza. */
  viajeFdesde?: string;
  viajeFhasta?: string;
  /** Viajero: destino del viaje (códigos maestados / maciudades, país 58); iTop R-093924. */
  viajeEstadoDestino?: number;
  viajeCiudadDestino?: number;
}

/** Datos del bien asegurado (producto patrimoniales). */
export interface PatrimonialesData {
  observacion?: string;
  datosBien: string;
  tipo: string;
  descripcion: string;
  embarcacion?: Partial<Record<string, string>>;
  recaudosAdicionales?: Partial<Record<RecaudoAdicionalDocKey, RecaudoAdicionalFile>>;
}

export interface VehicleData {
  placa: string;
  /** Tipo de placa: nacional (formato venezolano AAA000A/AAA000) o extranjera. */
  tipoPlaca: 'nacional' | 'extranjera' | 'binacional';
  /** Certificado circulación binacional (handoff OCR). */
  tipoCarnet?: 'nacional' | 'binacional';
  marca: string;   // nombre descriptivo (ej. "TOYOTA") — para display
  modelo: string;  // nombre descriptivo (ej. "COROLLA") — para display
  año: string;
  color: string;
  serial: string;
  uso: string;
  /** Código INMA de marca (ej. "074") — set al elegir en selector de catálogo */
  cmarca?: string;
  /** Código INMA de modelo (ej. "005") — set al elegir en selector de catálogo */
  cmodelo?: string;
  /** Código INMA de versión (ej. "05") — set al elegir en selector de catálogo */
  cversion?: string;
  /** Uso tarifario de la versión INMA (ccategotr) — se matchea con ccategoria_uso */
  ccategotr?: number | string;
  /** Código La Mundial de categoría de uso (numérico) — set por getCategoriasUso al elegir versión */
  ccategoria_uso?: number | string;
  /** Etiqueta legible de la categoría de uso (ej. "Auto particular") — para display */
  xcategoria_uso?: string;
  /** Tipo de vehículo INMA (1=particular, 2=rústico, 3=carga…) — set al elegir versión. Usado en planesRcv. */
  ctipo?: number;
  /** Serial del motor — opcional, máx. 60 caracteres. Aparece en el documento del vehículo. */
  serialMotor?: string;
  /** Peso del vehículo en toneladas — solo categoría de uso 11 (>12 TM). */
  ntoneladas?: number;
  /**
   * RCV Binacional: tripulantes elegidos en el Formulario (1–3). Valor inicial de
   * rcv.tripulantes en el paso de plan; nacional y extranjera no lo llevan.
   */
  tripulantes?: number | null;
  /** Porcentaje recargo RCV (masustac.porcenta). 0 = No aplica. */
  precargorcv?: number;
  /** Código masustac.csustanc del recargo seleccionado (auditoría). */
  csustanc_rcv?: string;
  /** Etiqueta masustac.xsustanc del recargo seleccionado. */
  xsustanc_rcv?: string;
}

export interface PolicyCoverageLine {
  ccobertura?: number | string;
  name: string;
  prima: number;
  sumaAsegurada: number | null;
  cproducto?: string;
  /** Alias Sis2000 / quote patrimonial. */
  xcobertura?: string;
  msuma?: number;
  msumamax?: number;
}

export interface PolicyQuote {
  /** Prima anual en bolivares (VES). */
  mprima: number;
  /** Prima anual en dolares (USD). */
  mprimaext: number;
  /** Tasa de cambio Bs/USD usada en la cotizacion. */
  ptasa: number;
  /** Desglose por cobertura (calculate-plan-coberturas). */
  coberturas?: PolicyCoverageLine[];
  /**
   * Prima anual USD de las coberturas que no se fraccionan (Daños a personas y a cosas): con frecuencia
   * distinta a la anual van completas en la cuota inicial; el resto se divide entre las cuotas.
   */
  primaCuotaInicial?: number;
  /** Etiqueta legible del vehiculo cotizado (ej. "TOYOTA / COROLLA"). */
  vehicleLabel?: string;
  /** Indica si La Mundial uso el catalogo por defecto (vehiculo no encontrado). */
  vehicleFallback?: boolean;
}

export type QuoteState = 'idle' | 'loading' | 'ready' | 'error';

/** Anexo del plan devuelto por la emisión (nest_auth.plan_anexo, ej. Beneficiario Preferencial de Vida CAPRE). */
export interface AnexoPlanDoc {
  codigo?: string;
  titulo?: string;
  url: string;
}

/** Póliza de RCV emitida aparte de la principal, con el estado del cobro de su recibo. */
export interface PolizaRcv {
  cnpoliza: string;
  cnrecibo?: string;
  urlpoliza?: string;
  ncuota?: number | null;
  cobro?: { estado: 'cobrado' | 'pendiente'; motivo?: string };
  url_ingreso_caja?: string;
}

export interface IssuedPolicy {
  /** Numero de poliza La Mundial (ej. "18-1-0000048127"). Tambien expuesto como `number`. */
  number: string;
  cnpoliza: string;
  /** Numero de recibo La Mundial (ej. "18-100143232"). */
  cnrecibo?: string;
  /** URL al PDF emitido por La Mundial. */
  urlpoliza?: string;
  /** URL al PDF del Anexo Conductor Habitual (opcional) */
  url_conductor_habitual?: string;
  /** Solo cuando el RCV sale en póliza aparte. */
  polizaRcv?: PolizaRcv;
  url_club_arys?: string;
  url_ingreso_caja?: string;
  /** Anexos del plan (solo si el plan los tiene configurados). */
  url_anexos?: AnexoPlanDoc[];
  /** Identificador interno (no es el numero oficial). */
  internalPolicyId?: string;
  ncuota?: number;
  emittedAt: string;
  quote?: PolicyQuote;
}

export interface WizardState {
  step: number;
  /** Producto activo del flujo (rcv | funerario). Se propaga entre módulos. */
  product: ProductId;
  documents: Record<DocType, DocumentState>;
  ocrDone: boolean;
  tomador: TomadorData;
  /** Datos del producto Funerario (personas). Solo se usa si product = 'funerario'. */
  funeral: FuneralData;
  /** Datos del bien (patrimoniales). */
  patrimoniales?: PatrimonialesData;
  /** Frecuencia de pago RCV (plan automóvil). */
  rcv: RcvPlanData;
  /** true cuando la frecuencia activa es M/T/S (propaga a Pagos vía bridge). */
  fraccionado?: boolean;
  sameInsured: boolean;
  asegurado: PersonData;
  /** True cuando quien rellena el formulario NO es quien va a pagar la póliza. */
  differentPayer: boolean;
  /** Datos del pagador alternativo cuando differentPayer = true. */
  pagador: PersonData;
  hasBeneficiary: boolean;
  beneficiario: PersonData;
  hasDriver: boolean;
  conductor: PersonData;
  vehicle: VehicleData;
  category: string;
  selectedPlan: Plan | null;
  paymentMethod: PaymentMethod;
  policy: IssuedPolicy | null;
  /** Cotizacion vigente desde La Mundial (mprima/mprimaext/ptasa). */
  quote: PolicyQuote | null;
  /** Estado de la cotizacion para feedback en UI. */
  quoteState: QuoteState;
  /** Mensaje de error de la cotizacion (si quoteState === 'error'). */
  quoteError: string | null;
  /** Snapshot del vehiculo con el que se hizo la ultima cotizacion. Sirve para
   *  invalidar la quote si cambian datos relevantes (placa, marca, modelo, año, uso). */
  quoteVehicleSignature: string | null;
  /** Datos dinámicos del canal (SSO Delegate) para emisión dinámica */
  metadataCanal: Record<string, any> | null;
  diligencia: import('../lib/diligencia').DiligenciaState | null;
  /** Reglas de visibilidad del canal (SysIP / nest-api canal/visibility). */
  canalVisibility: CanalVisibility | null;
  /** Proveedor de servicio seleccionado (cproveedor: cci_rif). */
  cproveedor?: number | string;
  xproveedor?: string;
  cplan_proveedor?: string;
  cramo_proveedor?: number;
  cclave_num?: number;
  itiposerv?: string;
  selectedProveedor?: ProveedorItem | null;
  /** Solicitud de personas ya enviada a mesa técnica en esta sesión (bloquea recotizar/responder). */
  funeralSubmission: FuneralSubmissionLock | null;
}

export interface FuneralSubmissionLock {
  id: string;
  sessionId: string;
  cplan: string;
  verdict: string;
  scoreTotal: number;
  message?: string;
  createdAt: string;
}
