import { NextResponse } from 'next/server';
import { tick } from '@/lib/marketing/worker';
import { logError } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Serverless substitute for the long-running worker process.
 *
 * On a VPS `npm run worker` loops continuously. On Vercel there is no persistent
 * process, so Vercel Cron invokes this route every minute and we drain the queue
 * for a bounded slice of time.
 *
 * Campaign sends are still paced by the queue worker. The configured per-minute
 * Vercel schedule requires a plan that supports minute-level cron; the VPS
 * deployment remains the recommended target — see DEPLOYMENT.md.
 */
export async function GET(req: Request) {
  // Never expose a queue-draining endpoint without a secret in production.
  const secret = process.env.CRON_SECRET;
  if (process.env.NODE_ENV === 'production' && !secret) {
    return NextResponse.json({ ok: false, error: 'Cron is not configured' }, { status: 503 });
  }
  if (secret && req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  const startedAt = Date.now();
  const budgetMs = 50_000; // stay inside maxDuration
  let ticks = 0;

  try {
    while (Date.now() - startedAt < budgetMs) {
      await tick();
      ticks++;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return NextResponse.json({ ok: true, data: { ticks, elapsedMs: Date.now() - startedAt } });
  } catch (e) {
    await logError('cron.worker', e);
    return NextResponse.json(
      { ok: false, error: 'Worker tick failed', ticks, elapsedMs: Date.now() - startedAt },
      { status: 500 },
    );
  }
}
