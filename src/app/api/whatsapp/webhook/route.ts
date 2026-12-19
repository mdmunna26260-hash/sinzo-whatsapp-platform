import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { tryDecrypt } from '@/lib/crypto';
import { logError, scoped } from '@/lib/logger';
import { getAdapter } from '@/lib/whatsapp/manager';
import { CloudApiAdapter } from '@/lib/whatsapp/cloud-adapter';
import { bootstrap } from '@/lib/server/bootstrap';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const log = scoped('webhook');

/** Meta webhook verification handshake. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get('hub.mode');
  const token = url.searchParams.get('hub.verify_token');
  const challenge = url.searchParams.get('hub.challenge');
  const accounts = await prisma.whatsAppAccount.findMany({ where: { provider: 'CLOUD_API' }, select: { cloudVerifyTokenEnc: true } });
  const valid = accounts.some((a) => tryDecrypt(a.cloudVerifyTokenEnc) === token);
  if (mode === 'subscribe' && valid) return new NextResponse(challenge, { status: 200 });
  return new NextResponse('Forbidden', { status: 403 });
}

/** Inbound messages + delivery receipts from the official API. */
export async function POST(req: Request) {
  const appSecret = process.env.WA_CLOUD_APP_SECRET;
  if (!appSecret) {
    log.error('WA_CLOUD_APP_SECRET is not configured; refusing webhook request');
    return NextResponse.json({ received: false, error: 'Webhook is not configured' }, { status: 503 });
  }
  const rawBody = await req.text();
  const signature = req.headers.get('x-hub-signature-256') ?? '';
  const expected = `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  const actualBytes = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  if (actualBytes.length !== expectedBytes.length || !timingSafeEqual(actualBytes, expectedBytes)) {
    return NextResponse.json({ received: false, error: 'Invalid signature' }, { status: 401 });
  }
  try {
    await bootstrap();
    const payload = JSON.parse(rawBody);
    for (const entry of payload?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        const value = change?.value;
        const phoneNumberId = value?.metadata?.phone_number_id;
        if (!phoneNumberId) continue;
        const account = await prisma.whatsAppAccount.findFirst({ where: { cloudPhoneNumberId: String(phoneNumberId) } });
        if (!account) {
          log.warn({ phoneNumberId }, 'webhook for unknown phone number id');
          continue;
        }
        const adapter = await getAdapter(account.id);
        if (adapter instanceof CloudApiAdapter) adapter.handleWebhookEvent(value);
      }
    }
  } catch (e) {
    await logError('whatsapp.webhook', e);
  }
  // Always 200 so Meta does not retry-storm us; failures are logged internally.
  return NextResponse.json({ received: true });
}
