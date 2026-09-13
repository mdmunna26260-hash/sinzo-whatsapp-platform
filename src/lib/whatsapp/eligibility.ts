import { WhatsAppEligibility, type Customer } from '@prisma/client';
import { prisma } from '../prisma';
import { normalizePhone } from '../phone';
import { scoped, logError } from '../logger';
import { getAdapter } from './manager';

const log = scoped('eligibility');

/**
 * WhatsApp reachability for a phone number.
 *
 *   WHATSAPP_ELIGIBLE — the provider confirmed the number is on WhatsApp
 *   NOT_ON_WHATSAPP   — the provider confirmed it is NOT; excluded from campaigns
 *   INVALID           — fails phone normalisation, can never be messaged
 *   UNKNOWN           — not checked yet, or the provider could not tell
 *   OPTED_OUT         — consent withdrawn; always wins over everything else
 *
 * Consent is stored once, on `Customer.optedOut`. OPTED_OUT is therefore derived
 * at read time rather than written into `waEligibility`, so an opt-out can never
 * be silently overwritten by a later reachability check.
 */

/** Statuses that may receive a marketing campaign. */
export const SENDABLE: WhatsAppEligibility[] = [
  WhatsAppEligibility.WHATSAPP_ELIGIBLE,
  // UNKNOWN is still attempted: most providers cannot pre-verify every number,
  // and refusing to send to unchecked contacts would silently drop the audience.
  WhatsAppEligibility.UNKNOWN,
];

export type EligibilityInput = Pick<Customer, 'optedOut' | 'waEligibility' | 'phone'>;

/** Effective status, applying opt-out and phone validity on top of the stored value. */
export function effectiveEligibility(c: EligibilityInput): WhatsAppEligibility {
  if (c.optedOut) return WhatsAppEligibility.OPTED_OUT;
  if (!normalizePhone(c.phone).ok) return WhatsAppEligibility.INVALID;
  return c.waEligibility;
}

/** Can this contact be sent a message right now? */
export function isSendable(c: EligibilityInput): boolean {
  return SENDABLE.includes(effectiveEligibility(c));
}

export const isNotOnWhatsApp = (c: EligibilityInput) =>
  effectiveEligibility(c) === WhatsAppEligibility.NOT_ON_WHATSAPP;

/**
 * Ask the transport whether a number exists on WhatsApp and persist the answer.
 *
 * A provider that cannot answer (offline, unsupported, rate-limited) yields
 * UNKNOWN — never NOT_ON_WHATSAPP. Wrongly marking a real customer as
 * unreachable would permanently exclude them from every future campaign.
 */
export async function checkCustomerEligibility(
  customerId: string,
  accountId?: string,
): Promise<{ status: WhatsAppEligibility; changed: boolean }> {
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { id: true, phone: true, optedOut: true, waEligibility: true },
  });
  if (!customer) throw new Error('Customer not found');

  const before = customer.waEligibility;

  // Invalid numbers are decided locally; no provider call needed.
  const parsed = normalizePhone(customer.phone);
  if (!parsed.ok) {
    await prisma.customer.update({
      where: { id: customerId },
      data: { waEligibility: WhatsAppEligibility.INVALID, waCheckedAt: new Date(), waCheckError: parsed.reason },
    });
    return { status: WhatsAppEligibility.INVALID, changed: before !== WhatsAppEligibility.INVALID };
  }

  let status: WhatsAppEligibility = WhatsAppEligibility.UNKNOWN;
  let error: string | null = null;

  try {
    const adapter = await getAdapter(accountId);
    if (!adapter?.checkNumber) {
      error = 'provider cannot verify numbers';
    } else {
      const exists = await adapter.checkNumber(parsed.phone);
      if (exists === true) status = WhatsAppEligibility.WHATSAPP_ELIGIBLE;
      else if (exists === false) status = WhatsAppEligibility.NOT_ON_WHATSAPP;
      else error = 'provider returned no answer';
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    await logError('eligibility.check', err, { customerId });
  }

  await prisma.customer.update({
    where: { id: customerId },
    data: { waEligibility: status, waCheckedAt: new Date(), waCheckError: error },
  });

  return { status, changed: before !== status };
}

export interface BulkCheckResult {
  checked: number;
  eligible: number;
  notOnWhatsApp: number;
  invalid: number;
  unknown: number;
  skipped: number;
}

/**
 * Verify a batch of contacts, pacing the calls so the provider is not hammered.
 * Contacts checked recently are skipped unless `force` is set.
 */
export async function bulkCheckEligibility(opts: {
  customerIds?: string[];
  limit?: number;
  recheckAfterDays?: number;
  force?: boolean;
  accountId?: string;
  delayMs?: number;
} = {}): Promise<BulkCheckResult> {
  const { customerIds, limit = 200, recheckAfterDays = 30, force = false, accountId, delayMs = 350 } = opts;
  const staleBefore = new Date(Date.now() - recheckAfterDays * 86_400_000);

  const targets = await prisma.customer.findMany({
    where: {
      ...(customerIds?.length ? { id: { in: customerIds } } : {}),
      status: 'ACTIVE',
      optedOut: false,
      ...(force ? {} : { OR: [{ waCheckedAt: null }, { waCheckedAt: { lt: staleBefore } }] }),
    },
    select: { id: true },
    take: limit,
  });

  const res: BulkCheckResult = { checked: 0, eligible: 0, notOnWhatsApp: 0, invalid: 0, unknown: 0, skipped: 0 };

  for (const t of targets) {
    try {
      const { status } = await checkCustomerEligibility(t.id, accountId);
      res.checked++;
      if (status === WhatsAppEligibility.WHATSAPP_ELIGIBLE) res.eligible++;
      else if (status === WhatsAppEligibility.NOT_ON_WHATSAPP) res.notOnWhatsApp++;
      else if (status === WhatsAppEligibility.INVALID) res.invalid++;
      else res.unknown++;
    } catch {
      res.skipped++;
    }
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  }

  log.info(res, 'bulk eligibility check finished');
  return res;
}

/**
 * Record reachability learned from an actual send. A provider error saying the
 * recipient is not a WhatsApp user is authoritative, so it is persisted.
 */
export async function noteSendOutcome(customerId: string | null, ok: boolean, error?: string | null) {
  if (!customerId) return;
  if (ok) {
    // A successful send proves the number is reachable.
    await prisma.customer.updateMany({
      where: { id: customerId, waEligibility: { not: WhatsAppEligibility.WHATSAPP_ELIGIBLE } },
      data: { waEligibility: WhatsAppEligibility.WHATSAPP_ELIGIBLE, waCheckedAt: new Date(), waCheckError: null },
    });
    return;
  }

  const text = (error ?? '').toLowerCase();
  const notRegistered =
    text.includes('not-registered') ||
    text.includes('not registered') ||
    text.includes('no whatsapp') ||
    text.includes('not on whatsapp') ||
    text.includes('invalid recipient') ||
    text.includes('recipient not found');

  if (notRegistered) {
    await prisma.customer.update({
      where: { id: customerId },
      data: { waEligibility: WhatsAppEligibility.NOT_ON_WHATSAPP, waCheckedAt: new Date(), waCheckError: (error ?? '').slice(0, 300) },
    });
  }
}

/** Counts per effective status, for the dashboard. */
export async function eligibilityBreakdown() {
  const [grouped, optedOut] = await Promise.all([
    prisma.customer.groupBy({
      by: ['waEligibility'],
      where: { optedOut: false, status: 'ACTIVE' },
      _count: { _all: true },
    }),
    prisma.customer.count({ where: { optedOut: true } }),
  ]);

  const get = (s: WhatsAppEligibility) => grouped.find((g) => g.waEligibility === s)?._count._all ?? 0;
  return {
    WHATSAPP_ELIGIBLE: get(WhatsAppEligibility.WHATSAPP_ELIGIBLE),
    NOT_ON_WHATSAPP: get(WhatsAppEligibility.NOT_ON_WHATSAPP),
    UNKNOWN: get(WhatsAppEligibility.UNKNOWN),
    INVALID: get(WhatsAppEligibility.INVALID),
    OPTED_OUT: optedOut,
  };
}
