import { handler, ok } from '@/lib/server/api';
import { getStatus } from '@/lib/whatsapp/manager';
import { bootstrap } from '@/lib/server/bootstrap';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = handler(async ({ req }) => {
  await bootstrap();
  const accountId = new URL(req.url).searchParams.get('accountId') ?? undefined;
  return ok(await getStatus(accountId));
});
