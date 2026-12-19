import { prisma } from '@/lib/prisma';
import { fail, ok } from '@/lib/server/api';
import { requireRole, AuthError } from '@/lib/auth';
import { parseContactFile } from '@/lib/marketing/contacts';
import { logError, audit } from '@/lib/logger';
export const runtime = 'nodejs';
export const maxDuration = 120;

/**
 * Upload a CSV/XLSX and get a validation PREVIEW.
 * Importing never sends messages — that requires creating a campaign.
 */
export async function POST(req: Request) {
  try {
    const user = await requireRole('OWNER', 'ADMIN');
    if (Number(req.headers.get('content-length') ?? 0) > 11 * 1024 * 1024) return fail('Upload request too large (max 10MB file)', 413);
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) return fail('No file uploaded', 422);
    if (file.size > 10 * 1024 * 1024) return fail('File too large (max 10MB)', 413);
    if (!/\.(csv|xlsx|xls)$/i.test(file.name)) return fail('Only CSV and Excel (.xlsx) files are supported', 422);

    const buffer = Buffer.from(await file.arrayBuffer());
    const preview = await parseContactFile(buffer, file.name);

    const record = await prisma.contactImport.create({
      data: {
        filename: file.name,
        uploadedById: user.id,
        totalRows: preview.total,
        validCount: preview.valid,
        duplicateCount: preview.duplicatesInFile,
        invalidCount: preview.invalid,
        status: 'PREVIEW',
        preview: { rows: preview.rows } as object,
      },
    });
    await audit({ userId: user.id, action: 'contacts.import_preview', entity: 'ContactImport', entityId: record.id, meta: { filename: file.name, total: preview.total } });

    return ok({
      importId: record.id,
      summary: {
        total: preview.total, valid: preview.valid, duplicates: preview.duplicatesInFile,
        invalid: preview.invalid, alreadyExists: preview.alreadyExists, optedOutMatches: preview.optedOutMatches,
      },
      sample: preview.sample,
    });
  } catch (e) {
    if (e instanceof AuthError) return fail(e.message, e.status);
    await logError('contacts.import', e);
    return fail(e instanceof Error ? e.message : 'Import failed', 400);
  }
}

export async function GET() {
  try {
    await requireRole('OWNER', 'ADMIN');
    const items = await prisma.contactImport.findMany({ orderBy: { createdAt: 'desc' }, take: 20, include: { uploadedBy: { select: { name: true } } } });
    return ok(items.map(({ preview: _p, ...rest }) => rest));
  } catch (e) {
    if (e instanceof AuthError) return fail(e.message, e.status);
    return fail('Failed to list imports', 500);
  }
}
