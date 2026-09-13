import { describe, it, expect } from 'vitest';
import { WhatsAppEligibility } from '@prisma/client';
import { effectiveEligibility, isSendable, isNotOnWhatsApp, SENDABLE } from '../src/lib/whatsapp/eligibility';
import { compileAudience, compileRules } from '../src/lib/marketing/rules';

const c = (over: Partial<{ optedOut: boolean; waEligibility: WhatsAppEligibility; phone: string }> = {}) => ({
  optedOut: false,
  waEligibility: WhatsAppEligibility.UNKNOWN,
  phone: '8801712345678',
  ...over,
});

describe('effective eligibility', () => {
  it('reports the stored status for a valid, consenting contact', () => {
    expect(effectiveEligibility(c({ waEligibility: WhatsAppEligibility.WHATSAPP_ELIGIBLE })))
      .toBe(WhatsAppEligibility.WHATSAPP_ELIGIBLE);
  });

  it('opt-out overrides every other status', () => {
    for (const s of Object.values(WhatsAppEligibility)) {
      expect(effectiveEligibility(c({ optedOut: true, waEligibility: s }))).toBe(WhatsAppEligibility.OPTED_OUT);
    }
  });

  it('an unparseable number is INVALID even if stored as eligible', () => {
    expect(effectiveEligibility(c({ phone: '123', waEligibility: WhatsAppEligibility.WHATSAPP_ELIGIBLE })))
      .toBe(WhatsAppEligibility.INVALID);
  });
});

describe('sendability', () => {
  it('allows WHATSAPP_ELIGIBLE and UNKNOWN', () => {
    expect(isSendable(c({ waEligibility: WhatsAppEligibility.WHATSAPP_ELIGIBLE }))).toBe(true);
    expect(isSendable(c({ waEligibility: WhatsAppEligibility.UNKNOWN }))).toBe(true);
    expect(SENDABLE).toEqual([WhatsAppEligibility.WHATSAPP_ELIGIBLE, WhatsAppEligibility.UNKNOWN]);
  });

  it('blocks NOT_ON_WHATSAPP, INVALID and OPTED_OUT', () => {
    expect(isSendable(c({ waEligibility: WhatsAppEligibility.NOT_ON_WHATSAPP }))).toBe(false);
    expect(isSendable(c({ waEligibility: WhatsAppEligibility.INVALID }))).toBe(false);
    expect(isSendable(c({ optedOut: true }))).toBe(false);
    expect(isSendable(c({ phone: 'not-a-number' }))).toBe(false);
  });

  it('identifies not-on-whatsapp contacts', () => {
    expect(isNotOnWhatsApp(c({ waEligibility: WhatsAppEligibility.NOT_ON_WHATSAPP }))).toBe(true);
    expect(isNotOnWhatsApp(c())).toBe(false);
  });
});

describe('audience compilation excludes unreachable numbers', () => {
  const floor = (w: any) => (w.AND as any[]) ?? [];

  it('drops NOT_ON_WHATSAPP and INVALID by default', () => {
    expect(floor(compileAudience(null))).toEqual(
      expect.arrayContaining([{ waEligibility: { notIn: ['NOT_ON_WHATSAPP', 'INVALID'] } }]),
    );
  });

  it('keeps the exclusion even for transactional sends that skip opt-out', () => {
    const f = floor(compileAudience(null, { excludeOptedOut: false }));
    expect(f).toEqual(expect.arrayContaining([{ waEligibility: { notIn: ['NOT_ON_WHATSAPP', 'INVALID'] } }]));
  });

  it('can be lifted only by an explicit internal flag (for counting)', () => {
    const f = floor(compileAudience(null, { excludeNotOnWhatsApp: false }));
    expect(f).not.toEqual(expect.arrayContaining([{ waEligibility: { notIn: ['NOT_ON_WHATSAPP', 'INVALID'] } }]));
  });

  it('supports filtering by eligibility, mapping OPTED_OUT to the consent flag', () => {
    const c1 = compileRules({ field: 'wa_eligibility', values: ['NOT_ON_WHATSAPP'] });
    expect(c1).toEqual({ waEligibility: { in: ['NOT_ON_WHATSAPP'] } });

    const c2 = compileRules({ field: 'wa_eligibility', values: ['OPTED_OUT'] });
    expect(c2).toEqual({ optedOut: true });

    const c3: any = compileRules({ field: 'wa_eligibility', values: ['UNKNOWN', 'OPTED_OUT'] });
    expect(c3.OR).toHaveLength(2);
  });
});
