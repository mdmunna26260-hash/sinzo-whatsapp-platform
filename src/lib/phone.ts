/**
 * Bangladesh-first phone normalization to E.164 digits (no '+').
 * Accepts: 01712345678, 8801712345678, +8801712345678, 1712345678, 017-1234 5678
 */
export type PhoneResult =
  | { ok: true; phone: string; e164: string; country: string }
  | { ok: false; reason: string; input: string };

const BD_OPERATORS = new Set(['013', '014', '015', '016', '017', '018', '019']);

export function normalizePhone(raw: string | null | undefined, defaultCountry = 'BD'): PhoneResult {
  const input = String(raw ?? '').trim();
  if (!input) return { ok: false, reason: 'empty', input };

  // Strip everything except digits and a single leading '+'
  let d = input.replace(/[^\d+]/g, '');
  const hadPlus = d.startsWith('+');
  d = d.replace(/\+/g, '');
  if (!d) return { ok: false, reason: 'no_digits', input };
  d = d.replace(/^0+(?=880)/, ''); // 0088... -> 880...

  if (defaultCountry === 'BD') {
    if (d.startsWith('880')) d = d.slice(3);
    else if (d.startsWith('0')) d = d.slice(1);
    // Bare 10-digit local number (1712345678)
    if (d.length === 10 && d.startsWith('1')) {
      const op = '0' + d.slice(0, 2);
      if (!BD_OPERATORS.has(op)) return { ok: false, reason: 'invalid_operator', input };
      return { ok: true, phone: `880${d}`, e164: `+880${d}`, country: 'BD' };
    }
    // Non-BD international number supplied with '+'
    if (hadPlus && d.length >= 8 && d.length <= 15) {
      return { ok: true, phone: d, e164: `+${d}`, country: 'INTL' };
    }
    return { ok: false, reason: d.length < 10 ? 'too_short' : 'invalid_format', input };
  }

  if (d.length >= 8 && d.length <= 15) return { ok: true, phone: d, e164: `+${d}`, country: defaultCountry };
  return { ok: false, reason: 'invalid_format', input };
}

export const toJid = (phone: string) => `${phone}@s.whatsapp.net`;
export const fromJid = (jid: string) => jid.split('@')[0].split(':')[0].replace(/\D/g, '');
export const isGroupJid = (jid: string) => jid.endsWith('@g.us');
export const isStatusJid = (jid: string) => jid === 'status@broadcast' || jid.endsWith('@broadcast');

export function maskPhone(phone: string) {
  if (phone.length < 6) return '***';
  return `${phone.slice(0, 5)}****${phone.slice(-3)}`;
}
