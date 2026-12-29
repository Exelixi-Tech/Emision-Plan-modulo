import { AxiosError } from 'axios';
import type { RecaudoAdicionalDocKey, RecaudoAdicionalFile } from '../types';
import { api } from './api';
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
  const form = new FormData();
  form.append('file', file);
  form.append('docType', docType);
  const trimmedCedula = String(cedulaTitular ?? '').trim();
  if (trimmedCedula) {
    form.append('cedulaTitular', trimmedCedula);
  }

  const emisionToken = getNexusToken('nexus_access_token_emision');
  const fallbackToken = !emisionToken ? getNexusToken('nexus_access_token') : null;

  try {
    const response = await api.post<OcrDocumentUploadResponse>(
      '/patrimonial/recaudos',
      form,
      {
        headers: {
          'Content-Type': undefined,
          ...(fallbackToken ? { Authorization: `Bearer ${fallbackToken}` } : {}),
        },
      },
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
