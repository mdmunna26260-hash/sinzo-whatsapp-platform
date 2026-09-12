import { logout } from '@/lib/auth';
import { ok } from '@/lib/server/api';
export const runtime = 'nodejs';
export async function POST() {
  await logout();
  return ok({ loggedOut: true });
}
