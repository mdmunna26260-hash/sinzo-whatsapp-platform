import type { MessageCategory, MessageKind } from '@prisma/client';
import { prisma } from '../prisma';
import { logError, scoped } from '../logger';
import { idempotencyKey } from '../crypto';

const log = scoped('queue');

export interface EnqueueInput {
  accountId: string;
  phone: string;
  customerId?: string | null;
  conversationId?: string | null;
  campaignId?: string | null;
  campaignMessageId?: string | null;
  category: MessageCategory;
  kind: MessageKind;
  body?: string | null;
  mediaUrl?: string | null;
  mediaMime?: string | null;
  caption?: string | null;
  scheduledAt?: Date;
  priority?: number;
  idempotencyKey?: string;
  intent?: string;
  isBot?: boolean;
  agentId?: string | null;
}

/**
 * Single outbound path for bot replies, agent replies and campaigns.
 * The idempotency key makes re-enqueues (reconnect, retry, double-click) no-ops.
 */
export async function enqueueOutbound(input: EnqueueInput) {
  const key =
    input.idempotencyKey ??
    idempotencyKey(input.accountId, input.phone, input.campaignId ?? '', input.body ?? '', input.mediaUrl ?? '', input.scheduledAt?.toISOString() ?? '');

  try {
    const job = await prisma.outboundJob.create({
      data: {
        idempotencyKey: key,
        accountId: input.accountId,
        customerId: input.customerId ?? null,
        conversationId: input.conversationId ?? null,
        campaignId: input.campaignId ?? null,
        campaignMessageId: input.campaignMessageId ?? null,
        phone: input.phone,
        kind: input.kind,
        category: input.category,
        body: input.body ?? null,
        mediaUrl: input.mediaUrl ?? null,
        mediaMime: input.mediaMime ?? null,
        caption: input.caption ?? null,
        scheduledAt: input.scheduledAt ?? new Date(),
        // Service replies jump ahead of bulk marketing.
        priority: input.priority ?? (input.category === 'MARKETING' ? 200 : 50),
      },
    });

    // Mirror the pending message into the conversation thread immediately so the
    // dashboard shows it as "sending" rather than appearing only after delivery.
    if (input.conversationId && input.customerId) {
      await prisma.message.create({
        data: {
          conversationId: input.conversationId,
          customerId: input.customerId,
          accountId: input.accountId,
          direction: 'OUTBOUND',
          kind: input.kind,
          category: input.category,
          status: 'PENDING',
          body: input.body ?? null,
          mediaUrl: input.mediaUrl ?? null,
          caption: input.caption ?? null,
          intent: input.intent ?? null,
          isBot: input.isBot ?? false,
          agentId: input.agentId ?? null,
          campaignId: input.campaignId ?? null,
          waMessageId: `job:${job.id}`, // replaced with the provider id on send
        },
      });
      await prisma.conversation.update({
        where: { id: input.conversationId },
        data: { lastMessageAt: new Date(), lastMessagePreview: (input.body ?? '[media]').slice(0, 160) },
      });
    }

    return job;
  } catch (e: unknown) {
    if (typeof e === 'object' && e && 'code' in e && (e as { code: string }).code === 'P2002') {
      log.debug({ key }, 'duplicate enqueue suppressed');
      return prisma.outboundJob.findUnique({ where: { idempotencyKey: key } });
    }
    await logError('queue.enqueue', e, { phone: input.phone });
    throw e;
  }
}

/** Claim a batch of due jobs atomically so multiple workers never collide. */
export async function claimJobs(workerId: string, limit: number) {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "OutboundJob" SET status = 'PROCESSING', "lockedAt" = NOW(), "lockedBy" = ${workerId}
    WHERE id IN (
      SELECT id FROM "OutboundJob"
      WHERE status = 'QUEUED' AND "scheduledAt" <= NOW()
      ORDER BY priority ASC, "scheduledAt" ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id`;
  if (!rows.length) return [];
  return prisma.outboundJob.findMany({ where: { id: { in: rows.map((r) => r.id) } } });
}

/** Recover jobs whose worker died mid-flight. */
export async function reclaimStaleJobs(olderThanMs = 120_000) {
  const cutoff = new Date(Date.now() - olderThanMs);
  const { count } = await prisma.outboundJob.updateMany({
    where: { status: 'PROCESSING', lockedAt: { lt: cutoff } },
    data: { status: 'QUEUED', lockedAt: null, lockedBy: null },
  });
  if (count) log.warn({ count }, 'reclaimed stale jobs');
  return count;
}

export function backoffMs(attempts: number) {
  // 5s, 15s, 45s, 135s, 405s (+/- jitter)
  const base = 5000 * 3 ** Math.max(0, attempts - 1);
  return Math.min(600_000, Math.round(base * (0.8 + Math.random() * 0.4)));
}

export async function queueStats() {
  const [queued, processing, failed, sentToday] = await Promise.all([
    prisma.outboundJob.count({ where: { status: 'QUEUED' } }),
    prisma.outboundJob.count({ where: { status: 'PROCESSING' } }),
    prisma.outboundJob.count({ where: { status: 'FAILED' } }),
    prisma.outboundJob.count({ where: { status: 'SENT', sentAt: { gte: startOfToday() } } }),
  ]);
  return { queued, processing, failed, sentToday };
}

export function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}
