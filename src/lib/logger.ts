import pino from 'pino';
import { prisma } from './prisma';

const REDACT = ['password', 'token', 'secret', 'apiKey', 'authorization', 'creds', 'dataEnc', 'passwordHash'];

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: { paths: [...REDACT, ...REDACT.map((p) => `*.${p}`)], censor: '[redacted]' },
  base: { app: 'sinzo-wa' },
});

export function scoped(scope: string) {
  return logger.child({ scope });
}

/** Persist an error for the dashboard without ever throwing from the logger itself. */
export async function logError(scope: string, err: unknown, context?: Record<string, unknown>) {
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  logger.error({ scope, err: message, ...context }, 'error');
  try {
    await prisma.errorLog.create({
      data: { scope, message: message.slice(0, 4000), stack: stack?.slice(0, 8000), context: (context ?? {}) as object },
    });
  } catch {
    /* never let logging break the request path */
  }
}

export async function audit(opts: {
  userId?: string | null;
  actorType?: string;
  action: string;
  entity?: string;
  entityId?: string;
  meta?: Record<string, unknown>;
  ip?: string | null;
}) {
  try {
    await prisma.auditLog.create({
      data: {
        userId: opts.userId ?? null,
        actorType: opts.actorType ?? 'USER',
        action: opts.action,
        entity: opts.entity,
        entityId: opts.entityId,
        meta: (opts.meta ?? {}) as object,
        ip: opts.ip ?? null,
      },
    });
  } catch (e) {
    logger.warn({ e: String(e) }, 'audit write failed');
  }
}
