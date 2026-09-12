/**
 * Standalone outbound worker.
 *
 * Campaign and bot messages are NEVER sent from a web request — the API only
 * enqueues OutboundJob rows. This process claims them (FOR UPDATE SKIP LOCKED),
 * respects the global rate limit, retries with backoff and writes delivery state.
 *
 * Run it as its own service:  npm run worker
 */
import { config } from 'dotenv';
config();

process.env.SINZO_ROLE = 'worker';

const { bootstrap } = await import('../src/lib/server/bootstrap.ts');
const { scoped } = await import('../src/lib/logger.ts');

const log = scoped('worker-process');

try {
  await bootstrap();
  log.info('worker process ready — draining outbound queue');
} catch (err) {
  log.error({ err: String(err) }, 'worker failed to start');
  process.exit(1);
}

// bootstrap() registers SIGTERM/SIGINT handlers that stop the worker,
// close WhatsApp sockets and disconnect Prisma cleanly.
setInterval(() => {}, 1 << 30);
