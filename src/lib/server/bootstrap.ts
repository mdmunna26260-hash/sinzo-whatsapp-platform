import { prisma } from '../prisma';
import { scoped, logError } from '../logger';
import { bootstrapConnections, shutdownConnections, subscribe } from '../whatsapp/manager';
import { handleInboundMessage } from '../bot/engine';
import { applyDeliveryStatus } from '../marketing/campaigns';
import { startWorker, stopWorker } from '../marketing/worker';
import { ensureSystemTags } from '../bot/conversation-service';
import { syncProducts } from '../products/sync';

const log = scoped('bootstrap');

interface BootState {
  started: boolean;
  syncTimer: NodeJS.Timeout | null;
  events: { at: number; type: string; accountId: string }[];
}

const g = globalThis as unknown as { __sinzoBoot?: BootState };
const state: BootState = (g.__sinzoBoot ??= { started: false, syncTimer: null, events: [] });

/** Recent adapter events, polled by the dashboard SSE stream. */
export function recentEvents(sinceMs: number) {
  return state.events.filter((e) => e.at > sinceMs);
}

const SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6h — cached, never hammering the store

/**
 * Single place that wires transport -> bot -> queue and restores state on boot.
 * Safe to call repeatedly; only the first call does work.
 */
export async function bootstrap(): Promise<void> {
  if (state.started) return;
  state.started = true;
  log.info('booting SINZO WhatsApp platform');

  try {
    await ensureSystemTags();
  } catch (e) {
    await logError('bootstrap.tags', e);
  }

  // Transport events -> business logic. The only coupling point.
  subscribe(async (event) => {
    state.events.push({ at: Date.now(), type: event.type, accountId: event.accountId });
    if (state.events.length > 200) state.events.splice(0, state.events.length - 200);

    try {
      if (event.type === 'message') {
        await handleInboundMessage(event.message);
      } else if (event.type === 'status') {
        await applyDeliveryStatus(event.providerMessageId, event.status, event.at);
      }
    } catch (e) {
      await logError('bootstrap.event', e, { type: event.type });
    }
  });

  await bootstrapConnections();

  // The outbound worker normally runs as its own process (`npm run worker`), so the
  // web process must not start a second one. In development — and anywhere
  // INLINE_WORKER=true is set — a single process runs both for convenience.
  const inlineWorker = process.env.INLINE_WORKER
    ? process.env.INLINE_WORKER === 'true'
    : process.env.NODE_ENV !== 'production';
  if (process.env.SINZO_ROLE === 'worker' || inlineWorker) {
    startWorker(5000);
  } else {
    log.info('inline worker disabled — expecting a separate `npm run worker` process');
  }

  // Periodic catalog refresh; skipped if a sync ran recently.
  const maybeSync = async () => {
    try {
      const last = await prisma.syncRun.findFirst({ where: { status: { in: ['SUCCESS', 'PARTIAL'] } }, orderBy: { startedAt: 'desc' } });
      if (!last || Date.now() - last.startedAt.getTime() > SYNC_INTERVAL_MS) {
        await syncProducts('schedule');
      }
    } catch (e) {
      await logError('bootstrap.sync', e);
    }
  };
  setTimeout(maybeSync, 15_000);
  state.syncTimer = setInterval(maybeSync, 60 * 60 * 1000);

  registerShutdown();
}

let shutdownRegistered = false;
function registerShutdown() {
  if (shutdownRegistered) return;
  shutdownRegistered = true;
  const handler = async (signal: string) => {
    log.info({ signal }, 'graceful shutdown');
    try {
      stopWorker();
      if (state.syncTimer) clearInterval(state.syncTimer);
      await shutdownConnections();
      await prisma.$disconnect();
    } catch (e) {
      log.error({ err: String(e) }, 'shutdown error');
    } finally {
      process.exit(0);
    }
  };
  process.once('SIGTERM', () => void handler('SIGTERM'));
  process.once('SIGINT', () => void handler('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    void logError('unhandledRejection', reason);
  });
  process.on('uncaughtException', (err) => {
    // Log and keep serving; a single bad async path must not kill the platform.
    void logError('uncaughtException', err);
  });
}
