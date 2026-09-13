import { handler, ok, fail } from '@/lib/server/api';
import { customerHistory } from '@/lib/marketing/audience';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 360° customer view used by the audience preview panel (spec §11). */
export const GET = handler(async ({ params }) => {
  const data = await customerHistory(params.id);
  if (!data) return fail('Customer not found', 404);
  return ok(data);
});
