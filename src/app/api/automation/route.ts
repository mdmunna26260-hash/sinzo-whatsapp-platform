import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handler, ok } from '@/lib/server/api';
export const runtime = 'nodejs';
export const GET = handler(async () => ok(await prisma.automationRule.findMany({ orderBy: { priority: 'asc' } })));
const schema = z.object({
  intent: z.string().min(2),
  name: z.string().min(2),
  enabled: z.boolean().default(true),
  responseText: z.string().max(2000).default(''),
  handover: z.boolean().default(false),
  sendProduct: z.boolean().default(false),
  sendSizeChart: z.boolean().default(false),
});
export const POST = handler(async ({ body }) => {
  const rule = await prisma.automationRule.upsert({ where: { intent: body.intent }, create: body, update: body });
  return ok(rule);
}, { schema, roles: ['OWNER', 'ADMIN'] });
