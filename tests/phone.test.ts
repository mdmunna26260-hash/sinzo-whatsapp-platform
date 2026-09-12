import { describe, expect, it } from 'vitest';
import { normalizePhone, maskPhone, toJid, fromJid } from '@/lib/phone';

describe('phone normalization', () => {
  it('normalizes all Bangladesh formats to E.164 digits', () => {
    for (const input of ['01712345678', '+8801712345678', '8801712345678', '1712345678', '017-1234 5678', '০১৭১২৩৪৫৬৭৮'.replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))]) {
      const r = normalizePhone(input);
      expect(r.ok, `failed on ${input}`).toBe(true);
      if (r.ok) expect(r.phone).toBe('8801712345678');
    }
  });
  it('rejects invalid numbers', () => {
    for (const bad of ['', '123', 'abcd', '0121234567', '019123']) {
      expect(normalizePhone(bad).ok).toBe(false);
    }
  });
  it('accepts international numbers with +', () => {
    const r = normalizePhone('+14155552671');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.phone).toBe('14155552671');
  });
  it('round-trips JIDs and masks numbers', () => {
    expect(fromJid(toJid('8801712345678'))).toBe('8801712345678');
    expect(fromJid('8801712345678:12@s.whatsapp.net')).toBe('8801712345678');
    expect(maskPhone('8801712345678')).toBe('88017****678');
  });
});
