import crypto from 'node:crypto';
import { prisma } from '../prisma';
import { logError, scoped } from '../logger';
import { getSettings } from '../bot/settings';
import { sendViaAccount } from '../whatsapp/manager';
import { resolveMediaUrl } from '../whatsapp/media';
import { backoffMs, claimJobs, reclaimStaleJobs } from './queue';
import { runDueCampaigns, refreshCampaignAnalytics } from './campaigns';
import { reconcileCampaignOrders } from './attribution';
import { noteSendOutcome } from '../whatsapp/eligibility';
import { syncCommerceData } from '../commerce/sync';
import { commerceConfigured } from '../commerce/gateway';

const log = scoped('worker');
const WORKER_ID = `w-${crypto.randomBytes(4).toString('hex')}`;

interface WorkerState {
  running: boolean;
  timer: NodeJS.Timeout | null;
  sentTimestamps: number[];
  cooldownUntil: number;
}

const g = globalThis as unknown as { __sinzoWorker?: WorkerState };
const state: WorkerState = (g.__sinzoWorker ??= { running: false, timer: null, sentTimestamps: [], cooldownUntil: 0 });

/** Token-bucket style limiter shared across all outbound traffic. */
function canSendNow(maxPerMinute: number): boolean {
  const now = Date.now();
  if (now < state.cooldownUntil) return false;
  state.sentTimestamps = state.sentTimestamps.filter((t) => now - t < 60_000);
  return state.sentTimestamps.length < maxPerMinute;
}

function recordSend() {
  state.sentTimestamps.push(Date.now());
}

/** Provider asked us to slow down: pause the whole queue briefly. */
function enterCooldown(ms: number) {
  state.cooldownUntil = Date.now() + ms;
  log.warn({ ms }, 'rate limited by provider — cooling down');
}

async function processJob(job: Awaited<ReturnType<typeof claimJobs>>[number]) {
  const mediaType = job.kind === 'IMAGE' ? 'image' : job.kind === 'VIDEO' ? 'video' : job.kind === 'DOCUMENT' ? 'document' : undefined;

  const result = await sendViaAccount(job.accountId, {
    to: job.phone,
    text: job.body ?? undefined,
    mediaUrl: job.mediaUrl ? resolveMediaUrl(job.mediaUrl) : undefined,
    mediaType,
    caption: job.caption ?? undefined,
  });

  if (result.ok) {
    recordSend();
    const sentAt = new Date();
    await prisma.outboundJob.update({
      where: { id: job.id },
      data: { status: 'SENT', sentAt, lockedAt: null, lockedBy: null, lastError: null, attempts: { increment: 1 } },
    });

    // Link the thread message to the real provider id so delivery/read receipts land.
    if (job.conversationId) {
      await prisma.message.updateMany({
        where: { conversationId: job.conversationId, waMessageId: `job:${job.id}` },
        data: { status: 'SENT', sentAt, waMessageId: result.providerMessageId ?? `job:${job.id}` },
      });
    }

    if (job.campaignMessageId) {
      await prisma.campaignMessage.update({
        where: { id: job.campaignMessageId },
        data: { status: 'SENT', sentAt, attempts: { increment: 1 } },
      });
      await prisma.messageDeliveryEvent.create({ data: { campaignMessageId: job.campaignMessageId, event: 'sent' } });
      if (job.campaignId) {
        await prisma.campaignAnalytics.upsert({
          where: { campaignId: job.campaignId },
          create: { campaignId: job.campaignId, sent: 1 },
          update: { sent: { increment: 1 } },
        });
      }
    }
    // A delivered send proves the number is on WhatsApp.
    await noteSendOutcome(job.customerId, true);
    return;
  }

  // ── Failure path
  if (result.rateLimited) enterCooldown(60_000);

  // If the provider says the recipient is not a WhatsApp user, remember it so
  // future campaigns skip them instead of retrying forever.
  await noteSendOutcome(job.customerId, false, result.error);

  const attempts = job.attempts + 1;
  const retryable = result.retryable !== false && attempts < job.maxAttempts;

  if (retryable) {
    await prisma.outboundJob.update({
      where: { id: job.id },
      data: {
        status: 'QUEUED',
        attempts,
        lockedAt: null,
        lockedBy: null,
        lastError: result.error?.slice(0, 500) ?? 'send failed',
        scheduledAt: new Date(Date.now() + backoffMs(attempts)),
      },
    });
    log.warn({ jobId: job.id, attempts, err: result.error }, 'send failed, will retry');
    return;
  }

  const failedAt = new Date();
  await prisma.outboundJob.update({
    where: { id: job.id },
    data: { status: 'FAILED', attempts, failedAt, lockedAt: null, lockedBy: null, lastError: result.error?.slice(0, 500) ?? 'send failed' },
  });
  if (job.conversationId) {
    await prisma.message.updateMany({
      where: { conversationId: job.conversationId, waMessageId: `job:${job.id}` },
      data: { status: 'FAILED', error: result.error?.slice(0, 500) },
    });
  }
  if (job.campaignMessageId) {
    await prisma.campaignMessage.update({
      where: { id: job.campaignMessageId },
      data: { status: 'FAILED', failedAt, attempts, error: result.error?.slice(0, 500) },
    });
    if (job.campaignId) {
      await prisma.campaignAnalytics.upsert({
        where: { campaignId: job.campaignId },
        create: { campaignId: job.campaignId, failed: 1 },
        update: { failed: { increment: 1 } },
      });
    }
  }
  await logError('worker.send', new Error(result.error ?? 'send failed'), { jobId: job.id, phone: job.phone });
}

let tickCount = 0;

const HEARTBEAT_KEY = 'worker:heartbeat';
const HEARTBEAT_STALE_MS = 45_000;

/** The worker runs in its own process, so liveness is published through the DB. */
async function heartbeat() {
  await prisma.botSetting.upsert({
    where: { key: HEARTBEAT_KEY },
    create: { key: HEARTBEAT_KEY, value: { at: Date.now(), workerId: WORKER_ID } },
    update: { value: { at: Date.now(), workerId: WORKER_ID } },
  });
}

/** Read by /health from any process: is an outbound worker alive right now? */
export async function workerHeartbeat(): Promise<{ alive: boolean; workerId: string | null; ageMs: number | null }> {
  const row = await prisma.botSetting.findUnique({ where: { key: HEARTBEAT_KEY } });
  const v = row?.value as { at?: number; workerId?: string } | null;
  if (!v?.at) return { alive: false, workerId: null, ageMs: null };
  const ageMs = Date.now() - v.at;
  return { alive: ageMs < HEARTBEAT_STALE_MS, workerId: v.workerId ?? null, ageMs };
}

export async function tick() {
  try {
    tickCount++;
    await heartbeat();
    if (tickCount % 12 === 0) await reclaimStaleJobs();
    if (tickCount % 6 === 0) {
      await runDueCampaigns();
      await refreshCampaignAnalytics();
    }
    // Attribution every ~5 min, website sync every ~30 min. Both are read-only
    // towards the ecommerce DB and failure must never stall the send loop.
    if (tickCount % 60 === 0) {
      await reconcileCampaignOrders().catch((e) => logError('worker.attribution', e));
    }
    if (tickCount % 360 === 0 && commerceConfigured()) {
      await syncCommerceData().catch((e) => logError('worker.commerceSync', e));
    }

    const settings = await getSettings();
    const perMinute = Math.max(1, settings.maxOutboundPerMinute);
    if (!canSendNow(perMinute)) return;

    const budget = Math.max(1, Math.min(5, perMinute - state.sentTimestamps.length));
    const jobs = await claimJobs(WORKER_ID, budget);
    if (!jobs.length) return;

    for (const job of jobs) {
      if (!canSendNow(perMinute)) {
        // Release the unused claim rather than sending over the limit.
        await prisma.outboundJob.update({ where: { id: job.id }, data: { status: 'QUEUED', lockedAt: null, lockedBy: null } });
        continue;
      }
      try {
        await processJob(job);
      } catch (e) {
        await logError('worker.processJob', e, { jobId: job.id });
        await prisma.outboundJob.update({
          where: { id: job.id },
          data: { status: 'QUEUED', lockedAt: null, lockedBy: null, attempts: { increment: 1 }, scheduledAt: new Date(Date.now() + backoffMs(job.attempts + 1)) },
        });
      }
      // Natural spacing between sends.
      await new Promise((r) => setTimeout(r, 400));
    }
  } catch (e) {
    await logError('worker.tick', e);
  }
}

export function startWorker(intervalMs = 5000) {
  if (state.running) return;
  state.running = true;
  log.info({ workerId: WORKER_ID }, 'outbound worker started');
  const loop = async () => {
    await tick();
    state.timer = setTimeout(loop, intervalMs);
  };
  state.timer = setTimeout(loop, 1500);
}

export function stopWorker() {
  state.running = false;
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
}

export const workerRunning = () => state.running;
