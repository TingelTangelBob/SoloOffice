import { apiService } from '../services/api';
import type { Receipt } from '../types';
import { fileToBase64 } from './fileUtils';
import { sessionWriteBoundary } from './sessionWriteBoundary';
import { downscaleReceiptImage, getReceiptDownscalePreference } from './receiptImage';

export const MAX_RECEIPT_FILE_SIZE = 25 * 1024 * 1024;
export const RECEIPT_UPLOAD_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';

const supportedReceiptTypes = new Set(['application/pdf', 'image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const receiptTypeByExtension: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

export interface ReceiptUploadResult {
  created: Receipt[];
  errors: string[];
}

export function getReceiptContentType(file: File): string {
  const declaredType = file.type.toLowerCase();
  if (supportedReceiptTypes.has(declaredType)) return declaredType;
  const extension = file.name.split('.').pop()?.toLowerCase() || '';
  return receiptTypeByExtension[extension] || '';
}

export async function uploadReceiptFiles(files: File[]): Promise<ReceiptUploadResult> {
  const created: Receipt[] = [];
  const errors: string[] = [];
  const sessionScope = sessionWriteBoundary.capture();

  const downscale = getReceiptDownscalePreference();

  for (const original of files) {
    // Fotos werden vor der Größenprüfung verkleinert, damit auch große Aufnahmen durchgehen.
    const originalType = getReceiptContentType(original);
    const file = downscale && originalType ? await downscaleReceiptImage(original, originalType) : original;
    const contentType = file === original ? originalType : 'image/jpeg';
    if (file.size > MAX_RECEIPT_FILE_SIZE) {
      errors.push(`"${file.name}" ist zu groß. Die maximale Größe beträgt 25 MB.`);
      continue;
    }
    if (!contentType) {
      errors.push(`"${file.name}" wird nicht unterstützt. Bitte PDF, JPG, PNG oder WEBP verwenden.`);
      continue;
    }

    try {
      const content = await fileToBase64(file);
      if (!sessionWriteBoundary.isCurrent(sessionScope)) {
        errors.push('Die Sitzung hat sich geändert. Bitte wählen Sie die Datei erneut aus.');
        break;
      }
      created.push(await apiService.createReceipt({
        name: file.name,
        content,
        contentType,
        size: file.size,
      }));
    } catch (uploadError) {
      errors.push(uploadError instanceof Error
        ? `"${file.name}": ${uploadError.message}`
        : `"${file.name}" konnte nicht hochgeladen werden.`);
    }
  }

  return { created, errors };
}
