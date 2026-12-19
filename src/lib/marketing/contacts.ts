import * as XLSX from 'xlsx';
import { prisma } from '../prisma';
import { normalizePhone } from '../phone';
import { scoped } from '../logger';
import { addTag } from '../bot/conversation-service';

const log = scoped('contacts');

export interface ParsedRow {
  row: number;
  name: string | null;
  phone: string | null;
  normalizedPhone: string | null;
  email: string | null;
  country: string | null;
  tags: string[];
  externalId: string | null;
  custom: Record<string, string>;
  issue: string | null; // null = valid
}

export interface ImportPreview {
  total: number;
  valid: number;
  duplicatesInFile: number;
  alreadyExists: number;
  invalid: number;
  optedOutMatches: number;
  rows: ParsedRow[];
  sample: ParsedRow[];
}

const HEADER_ALIASES: Record<string, string[]> = {
  name: ['name', 'full name', 'customer name', 'নাম', 'fullname', 'contact name'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'number', 'whatsapp', 'whatsapp number', 'ফোন', 'msisdn', 'contact'],
  email: ['email', 'e-mail', 'mail'],
  tags: ['tag', 'tags', 'label', 'segment', 'category'],
  country: ['country', 'region'],
  externalId: ['customer id', 'customerid', 'id', 'external id', 'ref'],
};

function mapHeaders(headers: string[]): Record<string, number> {
  const map: Record<string, number> = {};
  headers.forEach((raw, idx) => {
    const h = String(raw ?? '').trim().toLowerCase();
    if (!h) return;
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (map[field] === undefined && aliases.includes(h)) map[field] = idx;
    }
  });
  return map;
}

/** Parse a CSV/XLSX buffer into normalized, validated rows. Never sends anything. */
export async function parseContactFile(buffer: Buffer, filename: string): Promise<ImportPreview> {
  const wb = XLSX.read(buffer, { type: 'buffer', raw: false });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) throw new Error('No sheet found in the uploaded file');

  const matrix = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: '', blankrows: false });
  if (!matrix.length) throw new Error('File is empty');
  if (matrix.length > 50_001) throw new Error('File has more than 50,000 contact rows. Split it into smaller files.');

  const headers = (matrix[0] ?? []).map((h) => String(h ?? ''));
  const map = mapHeaders(headers);
  if (map.phone === undefined) {
    throw new Error(`Could not find a phone column. Detected headers: ${headers.filter(Boolean).join(', ') || '(none)'}`);
  }

  const knownIdx = new Set(Object.values(map));
  const rows: ParsedRow[] = [];
  const seen = new Set<string>();
  let duplicatesInFile = 0;
  let invalid = 0;

  for (let i = 1; i < matrix.length; i++) {
    const cells = matrix[i] ?? [];
    const get = (k: string) => (map[k] !== undefined ? String(cells[map[k]] ?? '').trim() : '');
    const rawPhone = get('phone');
    if (!rawPhone && !get('name')) continue; // skip blank line

    const custom: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (!knownIdx.has(idx) && h && String(cells[idx] ?? '').trim()) custom[h.trim()] = String(cells[idx]).trim();
    });

    const parsed = normalizePhone(rawPhone, get('country') || 'BD');
    const tags = get('tags')
      .split(/[;,|]/)
      .map((t) => t.trim())
      .filter(Boolean);

    const base: ParsedRow = {
      row: i + 1,
      name: get('name') || null,
      phone: rawPhone || null,
      normalizedPhone: parsed.ok ? parsed.phone : null,
      email: get('email') || null,
      country: get('country') || (parsed.ok ? parsed.country : null),
      tags,
      externalId: get('externalId') || null,
      custom,
      issue: null,
    };

    if (!parsed.ok) {
      base.issue = `Invalid number (${parsed.reason})`;
      invalid++;
      rows.push(base);
      continue;
    }
    if (seen.has(parsed.phone)) {
      base.issue = 'Duplicate in file';
      duplicatesInFile++;
      rows.push(base);
      continue;
    }
    seen.add(parsed.phone);
    rows.push(base);
  }

  const validPhones = rows.filter((r) => !r.issue && r.normalizedPhone).map((r) => r.normalizedPhone!);
  const existing = validPhones.length
    ? await prisma.customer.findMany({ where: { phone: { in: validPhones } }, select: { phone: true, optedOut: true } })
    : [];
  const existingSet = new Set(existing.map((e) => e.phone));
  const optedOutMatches = existing.filter((e) => e.optedOut).length;

  for (const r of rows) {
    if (!r.issue && r.normalizedPhone && existingSet.has(r.normalizedPhone)) r.issue = 'Already in database (will update)';
  }

  const valid = rows.filter((r) => !r.issue || r.issue.startsWith('Already')).length;

  log.info({ filename, total: rows.length, valid, invalid, duplicatesInFile }, 'contact file parsed');

  return {
    total: rows.length,
    valid,
    duplicatesInFile,
    alreadyExists: existingSet.size,
    invalid,
    optedOutMatches,
    rows,
    sample: rows.slice(0, 25),
  };
}

/**
 * Commit a previewed import. Importing NEVER triggers any message send —
 * campaigns are a separate, explicitly-confirmed action.
 */
export async function commitImport(
  importId: string,
  options: { defaultTags?: string[]; consentConfirmed?: boolean; consentSource?: string } = {},
) {
  const defaultTags = options.defaultTags ?? [];
  const consentConfirmed = options.consentConfirmed === true;
  const consentSource = options.consentSource?.trim().slice(0, 200) || 'bulk-import-confirmation';
  const record = await prisma.contactImport.findUniqueOrThrow({ where: { id: importId } });
  if (record.status === 'COMMITTED') throw new Error('This import has already been committed');

  const rows = (record.preview as unknown as { rows: ParsedRow[] })?.rows ?? [];
  let imported = 0;
  let updated = 0;

  for (const r of rows) {
    if (!r.normalizedPhone) continue;
    if (r.issue && !r.issue.startsWith('Already')) continue;

    const existing = await prisma.customer.findUnique({ where: { phone: r.normalizedPhone } });
    const customFields = Object.keys(r.custom).length ? r.custom : undefined;

    if (existing) {
      await prisma.customer.update({
        where: { id: existing.id },
        data: {
          name: existing.name ?? r.name,
          email: existing.email ?? r.email,
          country: existing.country ?? r.country ?? 'BD',
          customFields: customFields ? ({ ...(existing.customFields as object ?? {}), ...customFields } as object) : existing.customFields ?? undefined,
          ...(consentConfirmed && !existing.optedOut && !existing.marketingConsent
            ? { marketingConsent: true, consentSource: `${consentSource}:import:${record.filename}` }
            : {}),
        },
      });
      for (const t of [...r.tags, ...defaultTags]) await addTag(existing.id, t);
      updated++;
    } else {
      const created = await prisma.customer.create({
        data: {
          phone: r.normalizedPhone,
          name: r.name,
          email: r.email,
          country: r.country ?? 'BD',
          source: 'import',
          customFields: customFields as object | undefined,
          // Importing a phone number is not consent. Only record marketing consent
          // when an authorized admin explicitly attests to its provenance.
          marketingConsent: consentConfirmed,
          consentSource: consentConfirmed ? `${consentSource}:import:${record.filename}` : null,
        },
      });
      for (const t of [...r.tags, ...defaultTags]) await addTag(created.id, t);
      imported++;
    }
  }

  await prisma.contactImport.update({
    where: { id: importId },
    data: { status: 'COMMITTED', importedCount: imported + updated, committedAt: new Date(), defaultTags },
  });

  log.info({ importId, imported, updated }, 'contact import committed');
  return { imported, updated, total: imported + updated };
}

export function buildSampleCsv(): string {
  return ['Name,Phone,Tag,Email,Country', 'Rahim,+8801712345678,Interested,rahim@example.com,BD', 'Karim,01812345678,Existing Customer,,BD', 'Sadia,8801912345678,VIP,sadia@example.com,BD'].join('\n');
}
