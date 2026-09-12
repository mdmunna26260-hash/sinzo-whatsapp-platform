import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handler, ok, fail } from '@/lib/server/api';
import { enqueueOutbound } from '@/lib/marketing/queue';
import { idempotencyKey } from '@/lib/crypto';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';

const schema = z.object({
  conversationId: z.string(),
  text: z.string().max(4000).optional(),
  mediaUrl: z.string().optional(),
  mediaType: z.enum(['image', 'video', 'document']).optional(),
  switchToHuman: z.boolean().optional(),
});

/** Manual agent reply. Queued through the same rate-controlled pipeline. */
export const POST = handler(async ({ body, user, ip }) => {
  if (!body.text?.trim() && !body.mediaUrl) return fail('Message body or media is required', 422);
  const conv = await prisma.conversation.findUnique({ where: { id: body.conversationId }, include: { customer: true } });
  if (!conv) return fail('Conversation not found', 404);

  if (body.switchToHuman !== false && conv.mode === 'BOT') {
    // An agent typing means a human has taken over.
    await prisma.conversation.update({ where: { id: conv.id }, data: { mode: 'HUMAN', status: 'HUMAN_REQUIRED', assignedToId: user.id } });
  }

  const job = await enqueueOutbound({
    accountId: conv.accountId,
    customerId: conv.customerId,
    conversationId: conv.id,
    phone: conv.customer.phone,
    category: 'SERVICE',
    kind: body.mediaUrl ? (body.mediaType === 'video' ? 'VIDEO' : body.mediaType === 'document' ? 'DOCUMENT' : 'IMAGE') : 'TEXT',
    body: body.text ?? null,
    mediaUrl: body.mediaUrl ?? null,
    caption: body.mediaUrl ? body.text ?? null : null,
    priority: 10,
    agentId: user.id,
    isBot: false,
    idempotencyKey: idempotencyKey('agent', conv.id, user.id, body.text ?? '', body.mediaUrl ?? '', Date.now()),
  });
  await audit({ userId: user.id, action: 'message.send', entity: 'Conversation', entityId: conv.id, ip });
  return ok({ queued: true, jobId: job?.id });
}, { schema, roles: ['OWNER', 'ADMIN', 'AGENT'], rateLimit: { limit: 60, windowMs: 60_000 } });
