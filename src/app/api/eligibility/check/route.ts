import { z } from 'zod';
import { handler, ok } from '@/lib/server/api';
import { bulkCheckEligibility, checkCustomerEligibility } from '@/lib/whatsapp/eligibility';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const schema = z.object({
  customerIds: z.array(z.string()).max(500).optional(),
  limit: z.number().int().min(1).max(500).optional(),
  recheckAfterDays: z.number().int().min(0).max(365).optional(),
  force: z.boolean().optional(),
});

/**
 * Verify whether contacts exist on WhatsApp. Rate limited because it talks to
 * the provider; a provider that cannot answer leaves the contact UNKNOWN.
 */
export const POST = handler(
  async ({ body, user, ip }) => {
    if (body.customerIds?.length === 1) {
      const r = await checkCustomerEligibility(body.customerIds[0]);
      await audit({ userId: user.id, action: 'eligibility.check', entity: 'Customer', entityId: body.customerIds[0], meta: { status: r.status }, ip });
      return ok({ checked: 1, status: r.status });
    }
    const result = await bulkCheckEligibility({
      customerIds: body.customerIds,
      limit: body.limit ?? 200,
      recheckAfterDays: body.recheckAfterDays ?? 30,
      force: body.force ?? false,
    });
    await audit({ userId: user.id, action: 'eligibility.bulkCheck', entity: 'Customer', meta: result as unknown as Record<string, unknown>, ip });
    return ok(result);
  },
  { schema, roles: ['OWNER', 'ADMIN'], rateLimit: { limit: 10, windowMs: 60_000 } },
);
