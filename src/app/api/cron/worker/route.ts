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
 * Caveat: cron granularity is 1 minute, so campaign sends are batched per minute
 * rather than smoothly paced, and Hobby plans are limited to daily crons.
 * The VPS deployment remains the recommended target — see DEPLOYMENT.md.
 */
export async function GET(req: Request) {
  // Vercel Cron signs its requests; reject anything else when the secret is set.
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers.get('authorization');
    if (auth !== `Bearer ${secret}`) {
      return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
    }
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
