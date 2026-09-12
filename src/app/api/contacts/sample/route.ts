import { buildSampleCsv } from '@/lib/marketing/contacts';
export const runtime = 'nodejs';
export async function GET() {
  return new Response(buildSampleCsv(), {
    headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="sinzo-contacts-sample.csv"' },
  });
}
