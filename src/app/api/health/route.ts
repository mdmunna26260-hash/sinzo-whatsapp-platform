import { NextResponse } from 'next/server';
import { prisma, dbHealthy } from '@/lib/prisma';
import { getStatus } from '@/lib/whatsapp/manager';
import { queueStats } from '@/lib/marketing/queue';
import { workerHeartbeat } from '@/lib/marketing/worker';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Public health probe for uptime monitoring and deployment checks. */
export async function GET() {
  const started = Date.now();
  const db = await dbHealthy();

  let whatsapp: { status: string; phoneNumber: string | null; provider: string } = { status: 'UNKNOWN', phoneNumber: null, provider: 'NONE' };
  let lastSync: { at: Date; status: string; products: number } | null = null;
  let queue: Awaited<ReturnType<typeof queueStats>> | null = null;
  let worker: Awaited<ReturnType<typeof workerHeartbeat>> = { alive: false, workerId: null, ageMs: null };

  if (db) {
    try {
      const s = await getStatus();
      whatsapp = { status: s.status, phoneNumber: s.phoneNumber, provider: s.provider };
      const run = await prisma.syncRun.findFirst({ where: { status: { in: ['SUCCESS', 'PARTIAL'] } }, orderBy: { startedAt: 'desc' } });
      if (run) lastSync = { at: run.startedAt, status: run.status, products: run.productsSeen };
      queue = await queueStats();
      worker = await workerHeartbeat();
    } catch {
      /* degraded, reported below */
    }
  }

  const healthy = db;
  return NextResponse.json(
    {
      status: !healthy ? 'unhealthy' : whatsapp.status === 'CONNECTED' && worker.alive ? 'ok' : 'degraded',
      uptimeSeconds: Math.round(process.uptime()),
      checks: {
        application: 'ok',
        database: db ? 'ok' : 'down',
        whatsapp: whatsapp.status,
        worker: worker.alive ? 'running' : 'stopped',
      },
      whatsapp,
      worker,
      lastSync,
      queue,
      responseTimeMs: Date.now() - started,
      timestamp: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503 },
  );
}
