import { cookies, headers } from 'next/headers';
import { SignJWT, jwtVerify } from 'jose';
import type { UserRole } from '@prisma/client';
import { prisma } from './prisma';
import { env } from './env';
import { hashPassword, randomToken, sha256, verifyPassword } from './crypto';
import { audit } from './logger';

const COOKIE = 'sinzo_session';
const MAX_AGE_S = 60 * 60 * 12;

export type SessionUser = { id: string; email: string; name: string; role: UserRole };

const secret = () => new TextEncoder().encode(env().AUTH_SECRET);

export async function createSession(userId: string, meta: { ip?: string; userAgent?: string } = {}) {
  const raw = randomToken(32);
  const expiresAt = new Date(Date.now() + MAX_AGE_S * 1000);
  await prisma.session.create({
    data: { userId, tokenHash: sha256(raw), expiresAt, ip: meta.ip, userAgent: meta.userAgent?.slice(0, 300) },
  });
  const jwt = await new SignJWT({ sid: raw, uid: userId })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE_S}s`)
    .sign(secret());
  (await cookies()).set(COOKIE, jwt, {
    httpOnly: true,
    sameSite: 'lax', // CSRF defence for cookie-authenticated mutations
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: MAX_AGE_S,
  });
  return jwt;
}

export async function getSessionUser(): Promise<SessionUser | null> {
  try {
    const token = (await cookies()).get(COOKIE)?.value;
    if (!token) return null;
    const { payload } = await jwtVerify(token, secret());
    const sid = payload.sid as string;
    if (!sid) return null;
    const session = await prisma.session.findUnique({
      where: { tokenHash: sha256(sid) },
      select: { expiresAt: true, user: { select: { id: true, email: true, name: true, role: true, isActive: true } } },
    });
    if (!session || session.expiresAt < new Date() || !session.user.isActive) return null;
    const { isActive: _isActive, ...user } = session.user;
    return user;
  } catch {
    return null;
  }
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw new AuthError('Authentication required', 401);
  return user;
}

export async function requireRole(...roles: UserRole[]): Promise<SessionUser> {
  const user = await requireUser();
  if (!roles.includes(user.role)) throw new AuthError('Insufficient permissions', 403);
  return user;
}

export class AuthError extends Error {
  constructor(message: string, public status = 401) {
    super(message);
  }
}

export async function login(email: string, password: string, meta: { ip?: string; userAgent?: string }) {
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase().trim() } });
  // Constant-ish work factor whether or not the user exists.
  const ok = user ? verifyPassword(password, user.passwordHash) : verifyPassword(password, hashPassword('decoy'));
  if (!user || !ok || !user.isActive) {
    await audit({ action: 'auth.login_failed', entity: 'User', meta: { email }, ip: meta.ip });
    return null;
  }
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await createSession(user.id, meta);
  await audit({ userId: user.id, action: 'auth.login', entity: 'User', entityId: user.id, ip: meta.ip });
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

export async function logout() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) {
    try {
      const { payload } = await jwtVerify(token, secret());
      await prisma.session.deleteMany({ where: { tokenHash: sha256(payload.sid as string) } });
    } catch {
      /* expired token: just clear the cookie */
    }
  }
  jar.delete(COOKIE);
}

export async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get('x-forwarded-for')?.split(',')[0] || h.get('x-real-ip') || 'unknown').trim();
}

/** In-process sliding-window limiter. Sufficient for a single-VPS deployment. */
const buckets = new Map<string, number[]>();
export function rateLimit(key: string, limit: number, windowMs: number) {
  const now = Date.now();
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 5000) for (const [k, v] of buckets) if (!v.some((t) => now - t < windowMs)) buckets.delete(k);
  return { ok: hits.length <= limit, remaining: Math.max(0, limit - hits.length), retryAfterMs: windowMs };
}
