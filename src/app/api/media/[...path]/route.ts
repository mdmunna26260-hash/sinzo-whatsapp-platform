import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { mediaDir } from '@/lib/whatsapp/media';
import { getSessionUser } from '@/lib/auth';
export const runtime = 'nodejs';

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.mp4': 'video/mp4', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.pdf': 'application/pdf',
};

/** Serve locally stored media. Path traversal is blocked by strict validation. */
export async function GET(_req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path: parts } = await ctx.params;
  if (parts[0] === 'inbound' && !(await getSessionUser())) return new NextResponse('Unauthorized', { status: 401 });
  if (parts.length !== 2 || !['inbound', 'library'].includes(parts[0]) || !/^[A-Za-z0-9._-]+$/.test(parts[1])) {
    return new NextResponse('Not found', { status: 404 });
  }
  const file = path.join(mediaDir(), parts[0], parts[1]);
  if (!file.startsWith(mediaDir()) || !fs.existsSync(file)) return new NextResponse('Not found', { status: 404 });
  const ext = path.extname(file).toLowerCase();
  // Buffer -> Uint8Array keeps this a valid BodyInit across Node type versions.
  return new NextResponse(new Uint8Array(fs.readFileSync(file)), {
    headers: {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      'Cache-Control': parts[0] === 'inbound' ? 'private, no-store' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
