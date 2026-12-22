import { describe, expect, it } from 'vitest';
import { campaignReportCsv } from '../src/lib/marketing/report';

describe('campaign report CSV', () => {
  it('exports all status timestamps and safely escapes CSV values', () => {
    const csv = campaignReportCsv([{
      name: 'A "VIP", customer',
      phone: '8801712345678',
      status: 'DELIVERED',
      renderedBody: 'Thanks, Rahim\nSee you soon',
      attempts: 1,
      error: null,
      createdAt: new Date('2026-12-01T10:00:00Z'),
      sentAt: new Date('2026-12-01T10:01:00Z'),
      deliveredAt: new Date('2026-12-01T10:02:00Z'),
      readAt: null,
      repliedAt: null,
      failedAt: null,
    }]);
    expect(csv).toContain('"A ""VIP"", customer"');
    expect(csv).toContain('"\'+8801712345678"');
    expect(csv).toContain('"2026-12-01T10:02:00.000Z"');
    expect(csv).toContain('"Thanks, Rahim\nSee you soon"');
  });

  it.each(['=HYPERLINK("https://bad.invalid")', '+1+1', '-cmd', '@SUM(A1:A2)'])(
    'neutralizes spreadsheet formula input %s', (dangerous) => {
      const csv = campaignReportCsv([{
        name: dangerous, phone: '8801712345678', status: 'FAILED', renderedBody: '', attempts: 1, error: null,
        createdAt: '2026-12-01', sentAt: null, deliveredAt: null, readAt: null, repliedAt: null, failedAt: null,
      }]);
      expect(csv.split('\r\n')[1]).toContain(`"'${dangerous.replace(/"/g, '""')}"`);
    },
  );
});
