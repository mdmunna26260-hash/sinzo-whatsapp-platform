import { z } from 'zod';
import { login, clientIp, rateLimit } from '@/lib/auth';
import { fail, ok } from '@/lib/server/api';
import { headers } from 'next/headers';

export const runtime = 'nodejs';

const schema = z.object({ email: z.string().email(), password: z.string().min(1) });

export async function POST(req: Request) {
  const ip = await clientIp();
  // Brute-force protection on the login endpoint.
  const rl = rateLimit(`login:${ip}`, 8, 5 * 60_000);
  if (!rl.ok) return fail('Too many login attempts. Try again in a few minutes.', 429);

  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return fail('Email and password are required', 422);

  const ua = (await headers()).get('user-agent') ?? undefined;
  const user = await login(parsed.data.email, parsed.data.password, { ip, userAgent: ua });
  if (!user) return fail('Invalid email or password', 401);
  return ok(user);
}
