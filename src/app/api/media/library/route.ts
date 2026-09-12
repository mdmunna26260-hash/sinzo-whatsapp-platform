import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handler, ok } from '@/lib/server/api';
export const runtime = 'nodejs';

export const GET = handler(async ({ req }) => {
  const type = new URL(req.url).searchParams.get('type');
  const items = await prisma.mediaAsset.findMany({
    where: type ? { type } : {},
    orderBy: { createdAt: 'desc' }, take: 100,
    include: { uploadedBy: { select: { name: true } } },
  });
  return ok(items);
});

/** Register an existing SINZO product image as a reusable campaign creative. */
const schema = z.object({ name: z.string().min(1), url: z.string().min(1), type: z.enum(['image', 'video', 'document']).default('image') });
export const POST = handler(async ({ body, user }) => {
  const asset = await prisma.mediaAsset.create({
    data: { name: body.name, url: body.url, type: body.type, source: 'sinzo', uploadedById: user.id },
  });
  return ok(asset);
}, { schema, roles: ['OWNER', 'ADMIN'] });
