import { describe, expect, it } from 'vitest';
import { campaignTransportWarning } from '../src/lib/marketing/campaign-policy';

describe('campaign transport policy', () => {
  it('blocks marketing broadcasts over QR-linked WhatsApp Web sessions', () => {
    expect(campaignTransportWarning('MARKETING', 'BAILEYS')).toMatch(/official WhatsApp Cloud API/i);
  });

  it('allows marketing broadcasts over the official Cloud API transport', () => {
    expect(campaignTransportWarning('MARKETING', 'CLOUD_API')).toBeNull();
  });

  it('does not block non-marketing replies on a QR-linked account', () => {
    expect(campaignTransportWarning('TRANSACTIONAL', 'BAILEYS')).toBeNull();
  });
});
