import { prisma } from '@/lib/prisma';
import { getSessionUser } from '@/lib/auth';
import { subscribe } from '@/lib/whatsapp/manager';
import { bootstrap } from '@/lib/server/bootstrap';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Server-Sent Events for real-time dashboard updates (no polling).
 * Pushes WhatsApp connection changes and new-message notifications.
 */
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return new Response('Unauthorized', { status: 401 });
  await bootstrap();

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let closed = false;

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };

      send('ready', { at: Date.now() });

      unsubscribe = subscribe(async (e) => {
        if (e.type === 'message') {
          const c = await prisma.customer.findUnique({ where: { phone: e.message.from }, select: { id: true, name: true } }).catch(() => null);
          send('message', { accountId: e.accountId, from: e.message.from, customerId: c?.id, name: c?.name, text: e.message.text?.slice(0, 120) ?? null, at: Date.now() });
        } else if (e.type === 'qr') {
          send('qr', { accountId: e.accountId, expiresAt: e.expiresAt });
        } else if (e.type === 'connected' || e.type === 'disconnected' || e.type === 'logged_out' || e.type === 'error') {
          send('connection', { accountId: e.accountId, type: e.type });
        }
      });

      // Keep intermediaries from closing an idle stream.
      heartbeat = setInterval(() => send('ping', { at: Date.now() }), 25_000);

      req.signal.addEventListener('abort', () => {
        closed = true;
        unsubscribe?.();
        if (heartbeat) clearInterval(heartbeat);
        try { controller.close(); } catch { /* already closed */ }
      });
    },
    cancel() {
      closed = true;
      unsubscribe?.();
      if (heartbeat) clearInterval(heartbeat);
    },
  });

  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' },
  });
}
