import axios, { AxiosError } from 'axios';
import type { RecaudoAdicionalDocKey, RecaudoAdicionalFile } from '../types';
import { getNexusToken } from './nexus-token-client';

interface OcrDocumentUploadResponse {
  success?: boolean;
  message?: string;
  hash?: string;
  file?: {
    id?: string;
    name?: string;
    size?: number;
    mimeType?: string;
    url?: string;
  };
}

export async function uploadEmbarcacionRecaudo(
  file: File,
  docType: RecaudoAdicionalDocKey,
  cedulaTitular?: string,
): Promise<RecaudoAdicionalFile> {
  const ocrApiBase =
    (import.meta.env.VITE_OCR_API_BASE as string | undefined)?.replace(/\/$/, '') || '/ocr/api';
  const token =
    getNexusToken('nexus_access_token_ocr')
    || getNexusToken('nexus_access_token_emision')
    || getNexusToken('nexus_access_token');

  const form = new FormData();
  form.append('file', file);
  form.append('docType', docType);
  const trimmedCedula = String(cedulaTitular ?? '').trim();
  if (trimmedCedula) {
    form.append('cedulaTitular', trimmedCedula);
  }

  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const response = await axios.post<OcrDocumentUploadResponse>(
      `${ocrApiBase}/documents/upload`,
      form,
      { headers },
    );
    const data = response.data;
    const uploadedUrl = typeof data?.file?.url === 'string' ? data.file.url.trim() : '';
    if (data?.success === false || !uploadedUrl) {
      throw new Error(data?.message || 'No se pudo cargar el documento en el servidor documental.');
    }
    return {
      id: data.file?.id,
      name: data.file?.name || file.name,
      size: data.file?.size ?? file.size,
      mimeType: data.file?.mimeType ?? file.type,
      url: uploadedUrl,
      hash: data.hash,
    };
  } catch (err) {
    if (err instanceof AxiosError) {
      const errData = err.response?.data as { message?: string } | undefined;
      throw new Error(errData?.message || err.message || 'Error al subir el documento.');
    }
    throw err instanceof Error ? err : new Error('Error al subir el documento.');
  }
}
