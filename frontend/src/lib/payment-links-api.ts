import axios from 'axios';
import { moduleApiBase } from './app-base';
import { attachNexusTokenAxios } from './nexus-token-client';
import type { IssuedPolicy } from '../types';

const api = axios.create({ baseURL: moduleApiBase() });
attachNexusTokenAxios(api, 'nexus_access_token_emision');

export type PaymentLinkFlow = 'rcv' | 'personas' | 'patrimonial' | 'proveedor' | 'exelixi';

export interface PaymentLinkCheckoutInfo {
  ifrecuencia: string;
  cuotas: number;
  fraccionado: boolean;
  totalVes: number;
  totalUsd?: number;
  exchangeRate: number;
  title: string;
  subtitle: string;
}

export interface WhatsappSendResult {
  sent: boolean;
  to: string | null;
  error?: string;
}

export interface EmailSendResult {
  sent: boolean;
  to: string | null;
  originalTo?: string;
  redirected?: boolean;
  skipped?: boolean;
  error?: string;
}

export interface EmitPaymentLinkResponse {
  success: boolean;
  reusedEmission?: boolean;
  policy: IssuedPolicy;
  checkout: PaymentLinkCheckoutInfo;
  paymentUrl: string | null;
  paymentLinkError?: string;
  expiresInSeconds?: number;
  whatsapp?: WhatsappSendResult;
  email?: EmailSendResult;
}

export async function emitPendingWithPaymentLink(payload: {
  state: unknown;
  flow: PaymentLinkFlow;
  plan?: string;
  frecuencia?: string;
  ndias?: number | null;
  sessionId?: string;
  whatsappPhone?: string;
  customerEmail?: string;
}): Promise<EmitPaymentLinkResponse> {
  const { data } = await api.post<EmitPaymentLinkResponse>('/payment-links/emit', payload);
  return data;
}

export async function regeneratePaymentLink(payload: {
  state: unknown;
  flow: PaymentLinkFlow;
  policy: IssuedPolicy;
  plan?: string;
  frecuencia?: string;
  sessionId?: string;
  whatsappPhone?: string;
  customerEmail?: string;
}): Promise<EmitPaymentLinkResponse> {
  const { data } = await api.post<EmitPaymentLinkResponse>('/payment-links/regenerate', payload);
  return data;
}
