import { prisma } from '@/lib/prisma';
import { fail, ok } from '@/lib/server/api';
import { requireRole, AuthError } from '@/lib/auth';
import { saveUploadedMedia, validateMedia } from '@/lib/whatsapp/media';
import { logError, audit } from '@/lib/logger';
export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(req: Request) {
  try {
    const user = await requireRole('OWNER', 'ADMIN');
    const contentLength = Number(req.headers.get('content-length') ?? 0);
    // Largest supported file is 100 MiB; allow modest multipart framing overhead.
    if (contentLength > 101 * 1024 * 1024) return fail('Upload request too large', 413);
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) return fail('No file uploaded', 422);

    const kind = file.type.startsWith('video/') ? 'video' : file.type.startsWith('image/') ? 'image' : 'document';
    const check = validateMedia(kind, file.type, file.size);
    if (!check.ok) return fail(check.error, 422);

    const buffer = Buffer.from(await file.arrayBuffer());
    const saved = await saveUploadedMedia(buffer, file.type, file.name);
    const asset = await prisma.mediaAsset.create({
      data: { name: file.name, url: saved.url, type: kind, mime: file.type, sizeBytes: saved.sizeBytes, source: 'upload', uploadedById: user.id },
    });
    await audit({ userId: user.id, action: 'media.upload', entity: 'MediaAsset', entityId: asset.id, meta: { name: file.name, kind } });
    return ok(asset);
  } catch (e) {
    if (e instanceof AuthError) return fail(e.message, e.status);
    await logError('media.upload', e);
    return fail('Upload failed', 500);
  }
}
