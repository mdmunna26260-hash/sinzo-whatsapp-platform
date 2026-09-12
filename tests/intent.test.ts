import { describe, expect, it } from 'vitest';
import { detectIntent } from '@/lib/bot/intent';

const cases: [string, string][] = [
  ['vai pant er price koto', 'PRICE'],
  ['dam koto?', 'PRICE'],
  ['koto taka', 'PRICE'],
  ['দাম কত', 'PRICE'],
  ['bhai size chart den', 'SIZE_CHART'],
  ['size chart', 'SIZE_CHART'],
  ['সাইজ চার্ট দেন', 'SIZE_CHART'],
  ['amar height 5\'9 weight 70', 'SIZE_RECOMMEND'],
  ['height 5.9 weight 70kg', 'SIZE_RECOMMEND'],
  ['amar size konta', 'SIZE_RECOMMEND'],
  ['ki ki color ache?', 'COLOR'],
  ['delivery charge koto', 'DELIVERY'],
  ['dhakar baire delivery charge', 'DELIVERY'],
  ['order korbo', 'ORDER'],
  ['order korte chai', 'ORDER'],
  ['amar order koi', 'TRACKING'],
  ['order track', 'TRACKING'],
  ['agent er sathe kotha bolbo', 'HUMAN'],
  ['manusher sathe kotha bolte chai', 'HUMAN'],
  ['STOP', 'OPT_OUT'],
  ['আর মেসেজ দিবেন না', 'OPT_OUT'],
  ['bkash e payment hobe?', 'PAYMENT'],
  ['assalamu alaikum', 'GREETING'],
  ['black pant ache?', 'STOCK'],
];

describe('intent detection (Bangla / Banglish / English)', () => {
  for (const [text, expected] of cases) {
    it(`"${text}" -> ${expected}`, () => {
      expect(detectIntent(text).intent).toBe(expected);
    });
  }

  it('extracts height and weight', () => {
    const r = detectIntent("amar height 5'9 weight 70kg");
    expect(Math.round(r.entities.heightCm!)).toBe(175);
    expect(r.entities.weightKg).toBe(70);
  });

  it('extracts sizes without confusing weight/height numbers', () => {
    expect(detectIntent('34 size available?').entities.sizes).toContain('34');
    expect(detectIntent('weight 70kg height 5 feet 9').entities.sizes).toEqual([]);
  });

  it('extracts colors incl. Banglish', () => {
    expect(detectIntent('kalo pant ache').entities.color).toBe('black');
    expect(detectIntent('black ache?').entities.color).toBe('black');
    expect(detectIntent('সাদা শার্ট').entities.color).toBe('white');
  });

  it('returns UNKNOWN with low score for gibberish', () => {
    const r = detectIntent('zzz qqq');
    expect(r.intent).toBe('UNKNOWN');
    expect(r.score).toBeLessThan(0.6);
  });
});
