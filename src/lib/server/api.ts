import { NextResponse } from 'next/server';
import { ZodError, type ZodType, type ZodTypeDef } from 'zod';
import { AuthError, requireUser, requireRole, clientIp, rateLimit } from '../auth';
import { logError } from '../logger';
import type { UserRole } from '@prisma/client';

export function ok<T>(data: T, init?: ResponseInit) {
  return NextResponse.json({ ok: true, data }, init);
}

export function fail(message: string, status = 400, extra?: Record<string, unknown>) {
  return NextResponse.json({ ok: false, error: message, ...extra }, { status });
}

/** Next.js 15 passes route params as a promise, with array values for catch-all segments. */
type RouteContext = { params: Promise<Record<string, string | string[] | undefined>> };

function normalizeParams(raw: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    out[key] = Array.isArray(value) ? (value[0] ?? '') : value;
  }
  return out;
}

/** Wraps a handler with auth, rate limiting, validation and error shaping. */
export function handler<T = unknown>(
  fn: (ctx: { user: Awaited<ReturnType<typeof requireUser>>; req: Request; params: Record<string, string>; body: T; ip: string }) => Promise<Response>,
  opts: { roles?: UserRole[]; schema?: ZodType<T, ZodTypeDef, unknown>; rateLimit?: { limit: number; windowMs: number }; public?: boolean } = {},
) {
  return async (req: Request, context: RouteContext) => {
    const ip = await clientIp();
    try {
      if (opts.rateLimit) {
        const rl = rateLimit(`${ip}:${new URL(req.url).pathname}`, opts.rateLimit.limit, opts.rateLimit.windowMs);
        if (!rl.ok) return fail('Too many requests. Please slow down.', 429);
      }

      const user = opts.public ? (null as never) : opts.roles ? await requireRole(...opts.roles) : await requireUser();

      let body = undefined as T;
      if (opts.schema) {
        const raw = await req.json().catch(() => ({}));
        body = opts.schema.parse(raw);
      }

      const params = normalizeParams(context?.params ? await context.params : {});
      return await fn({ user, req, params, body, ip });
    } catch (e) {
      if (e instanceof AuthError) return fail(e.message, e.status);
      if (e instanceof ZodError) {
        return fail('Validation failed', 422, { issues: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
      }
      await logError('api', e, { url: req.url, ip });
      const msg = e instanceof Error ? e.message : 'Internal server error';
      return fail(process.env.NODE_ENV === 'production' ? 'Something went wrong' : msg, 500);
    }
  };
}

export function parsePaging(req: Request, defaultSize = 20) {
  const url = new URL(req.url);
  const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? defaultSize) || defaultSize));
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize, q: url.searchParams.get('q')?.trim() || undefined };
}
