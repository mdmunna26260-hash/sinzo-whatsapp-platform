import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handler, ok } from '@/lib/server/api';
import { extractVariables } from '@/lib/marketing/campaigns';
export const runtime = 'nodejs';

export const GET = handler(async () => ok(await prisma.messageTemplate.findMany({ orderBy: { createdAt: 'desc' }, include: { media: true } })));

const schema = z.object({
  name: z.string().min(2).max(120),
  category: z.string().default('MARKETING'),
  body: z.string().min(1).max(4000),
  mediaAssetId: z.string().optional().nullable(),
  /** For the official API, templates must be approved by Meta before use. */
  providerTemplateName: z.string().optional().nullable(),
});
export const POST = handler(async ({ body }) => {
  const tpl = await prisma.messageTemplate.upsert({
    where: { name: body.name },
    create: { name: body.name, category: body.category, body: body.body, mediaAssetId: body.mediaAssetId || null, variables: extractVariables(body.body), providerTemplateName: body.providerTemplateName || null },
    update: { category: body.category, body: body.body, mediaAssetId: body.mediaAssetId || null, variables: extractVariables(body.body), providerTemplateName: body.providerTemplateName || null },
  });
  return ok(tpl);
}, { schema, roles: ['OWNER', 'ADMIN'] });
