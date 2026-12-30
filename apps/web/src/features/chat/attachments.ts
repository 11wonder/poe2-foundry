export const MAX_VISION_IMAGES = 3;
export const MAX_VISION_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB per file
export const MAX_VISION_TOTAL_BYTES = 12 * 1024 * 1024; // 12 MiB total

export const ALLOWED_VISION_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export type AttachmentRejectionReason =
  | 'unsupported_mime'
  | 'file_too_large'
  | 'total_too_large'
  | 'too_many'
  | 'duplicate';

export interface VisionAttachmentCandidate {
  name: string;
  mimeType: string;
  sizeBytes: number;
  contentHash: string;
  dataUrl: string;
}

export interface StagedVisionAttachment extends VisionAttachmentCandidate {
  id: string;
  previewUrl?: string;
}

export interface AttachmentRejection {
  name: string;
  reason: AttachmentRejectionReason;
  detail: string;
}

export interface AttachmentValidationResult {
  accepted: VisionAttachmentCandidate[];
  rejected: AttachmentRejection[];
}

/**
 * Deterministic 64-bit FNV-1a hex digest for fast synchronous content dedup
 * in both browser and Node Vitest environments.
 */
export function computeContentHashHex(input: Uint8Array | string): string {
  const bytes =
    typeof input === 'string'
      ? new TextEncoder().encode(input)
      : input;
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;

  for (let i = 0; i < bytes.length; i++) {
    const b = BigInt(bytes[i]);
    h1 ^= b;
    h1 = (h1 * prime) & mask;
    h2 ^= b ^ BigInt(i & 0xff);
    h2 = (h2 * prime) & mask;
  }
  return `${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return dataUrl.length;
  const b64 = dataUrl.slice(comma + 1);
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

/**
 * Validate and deduplicate a batch of vision screenshot attachments against
 * existing staged attachments (max 3 files, PNG/JPEG/WebP, 5 MiB each, 12 MiB total).
 */
export function validateVisionAttachmentBatch(
  existing: ReadonlyArray<{ contentHash: string; sizeBytes: number }>,
  incoming: ReadonlyArray<VisionAttachmentCandidate>
): AttachmentValidationResult {
  const accepted: VisionAttachmentCandidate[] = [];
  const rejected: AttachmentRejection[] = [];
  const seenHashes = new Set(existing.map((item) => item.contentHash));

  let count = existing.length;
  let totalBytes = existing.reduce((sum, item) => sum + item.sizeBytes, 0);

  for (const candidate of incoming) {
    const mime = candidate.mimeType.trim().toLowerCase();
    if (!ALLOWED_VISION_MIMES.has(mime)) {
      rejected.push({
        name: candidate.name,
        reason: 'unsupported_mime',
        detail: `${candidate.name}: unsupported format (${candidate.mimeType || 'unknown'}). Use PNG, JPEG, or WebP.`,
      });
      continue;
    }

    if (candidate.sizeBytes > MAX_VISION_FILE_BYTES) {
      rejected.push({
        name: candidate.name,
        reason: 'file_too_large',
        detail: `${candidate.name}: exceeds 5 MiB limit (${(candidate.sizeBytes / (1024 * 1024)).toFixed(2)} MiB).`,
      });
      continue;
    }

    if (seenHashes.has(candidate.contentHash)) {
      rejected.push({
        name: candidate.name,
        reason: 'duplicate',
        detail: `${candidate.name}: duplicate image already attached.`,
      });
      continue;
    }

    if (count >= MAX_VISION_IMAGES) {
      rejected.push({
        name: candidate.name,
        reason: 'too_many',
        detail: `${candidate.name}: maximum ${MAX_VISION_IMAGES} images per message.`,
      });
      continue;
    }

    if (totalBytes + candidate.sizeBytes > MAX_VISION_TOTAL_BYTES) {
      rejected.push({
        name: candidate.name,
        reason: 'total_too_large',
        detail: `${candidate.name}: exceeds 12 MiB total attachment limit.`,
      });
      continue;
    }

    seenHashes.add(candidate.contentHash);
    count += 1;
    totalBytes += candidate.sizeBytes;
    accepted.push({ ...candidate, mimeType: mime });
  }

  return { accepted, rejected };
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function readFileAsVisionCandidate(
  file: File
): Promise<VisionAttachmentCandidate> {
  const mimeType = (file.type || '').trim().toLowerCase();
  const buffer = await file.arrayBuffer();
  const contentHash = computeContentHashHex(new Uint8Array(buffer));

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });

  return {
    name: file.name || 'screenshot.png',
    mimeType,
    sizeBytes: file.size || estimateDataUrlBytes(dataUrl),
    contentHash,
    dataUrl,
  };
}
