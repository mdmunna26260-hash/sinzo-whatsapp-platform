import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../env';

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'application/pdf': 'pdf',
};

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 16 * 1024 * 1024;
export const MAX_DOC_BYTES = 100 * 1024 * 1024;

export function mediaDir() {
  return path.resolve(process.cwd(), env().MEDIA_DIR);
}

/** Store inbound media on disk and return a URL the dashboard can render. */
export async function saveInboundMedia(buffer: Buffer, mime: string): Promise<string> {
  const dir = path.join(mediaDir(), 'inbound');
  await fs.mkdir(dir, { recursive: true });
  const ext = EXT[mime] ?? 'bin';
  const name = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  await fs.writeFile(path.join(dir, name), buffer);
  return `/api/media/inbound/${name}`;
}

export async function saveUploadedMedia(buffer: Buffer, mime: string, originalName: string) {
  const dir = path.join(mediaDir(), 'library');
  await fs.mkdir(dir, { recursive: true });
  const ext = EXT[mime] ?? path.extname(originalName).replace('.', '') ?? 'bin';
  const name = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  await fs.writeFile(path.join(dir, name), buffer);
  return { url: `/api/media/library/${name}`, filename: name, sizeBytes: buffer.length };
}

export function validateMedia(type: 'image' | 'video' | 'document', mime: string, sizeBytes: number): { ok: true } | { ok: false; error: string } {
  const allowed: Record<string, string[]> = {
    image: ['image/jpeg', 'image/png', 'image/webp'],
    video: ['video/mp4', 'video/3gpp'],
    document: ['application/pdf'],
  };
  if (!allowed[type].includes(mime)) return { ok: false, error: `Unsupported ${type} type: ${mime}. Allowed: ${allowed[type].join(', ')}` };
  const max = type === 'image' ? MAX_IMAGE_BYTES : type === 'video' ? MAX_VIDEO_BYTES : MAX_DOC_BYTES;
  if (sizeBytes > max) return { ok: false, error: `File too large (${(sizeBytes / 1048576).toFixed(1)}MB). Max ${(max / 1048576).toFixed(0)}MB for ${type}.` };
  return { ok: true };
}

/**
 * Resolve a stored/relative URL to something the WhatsApp transport can fetch.
 * Remote SINZO CDN URLs pass through untouched — we never re-download or
 * re-host the same product image for each recipient.
 */
export function resolveMediaUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  return `${env().APP_URL.replace(/\/$/, '')}${url.startsWith('/') ? '' : '/'}${url}`;
}

export function localPathForMediaUrl(url: string): string | null {
  const m = /^\/api\/media\/(inbound|library)\/([A-Za-z0-9._-]+)$/.exec(url);
  if (!m) return null;
  return path.join(mediaDir(), m[1], m[2]);
}
