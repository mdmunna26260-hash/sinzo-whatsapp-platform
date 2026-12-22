export interface CampaignReportRow {
  name: string | null;
  phone: string;
  status: string;
  renderedBody: string;
  attempts: number;
  error: string | null;
  createdAt: Date | string;
  sentAt: Date | string | null;
  deliveredAt: Date | string | null;
  readAt: Date | string | null;
  repliedAt: Date | string | null;
  failedAt: Date | string | null;
}

function csvCell(value: unknown): string {
  let text = value == null ? '' : value instanceof Date ? value.toISOString() : String(value);
  // Prevent spreadsheet formula injection when admins open exported recipient data.
  if (/^[\s]*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function campaignReportCsv(rows: CampaignReportRow[]): string {
  const columns: Array<[string, (row: CampaignReportRow) => unknown]> = [
    ['Name', (r) => r.name],
    ['Phone', (r) => `+${r.phone}`],
    ['Status', (r) => r.status],
    ['Rendered message', (r) => r.renderedBody],
    ['Attempts', (r) => r.attempts],
    ['Error', (r) => r.error],
    ['Created at', (r) => r.createdAt],
    ['Sent at', (r) => r.sentAt],
    ['Delivered at', (r) => r.deliveredAt],
    ['Read at', (r) => r.readAt],
    ['Replied at', (r) => r.repliedAt],
    ['Failed at', (r) => r.failedAt],
  ];
  return [
    columns.map(([name]) => csvCell(name)).join(','),
    ...rows.map((row) => columns.map(([, get]) => csvCell(get(row))).join(',')),
  ].join('\r\n');
}
