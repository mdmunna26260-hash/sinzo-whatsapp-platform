'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api, Empty, fullDate, Skeleton, useApi, useToast } from '@/components/ui';

interface Preview {
  importId: string;
  summary: { total: number; valid: number; duplicates: number; invalid: number; alreadyExists: number; optedOutMatches: number };
  sample: { row: number; name: string | null; phone: string | null; normalizedPhone: string | null; tags: string[]; issue: string | null }[];
}

export default function ContactsPage() {
  const { push } = useToast();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [uploading, setUploading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [tags, setTags] = useState('');
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [consentSource, setConsentSource] = useState('');
  const history = useApi<any[]>('/api/contacts/import');

  const upload = async (file: File) => {
    setUploading(true);
    setPreview(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      setPreview(await api<Preview>('/api/contacts/import', { method: 'POST', body: fd }));
      push({ kind: 'success', title: 'File parsed', msg: 'Review the summary before importing.' });
    } catch (e) {
      push({ kind: 'error', title: 'Could not parse file', msg: e instanceof Error ? e.message : '' });
    } finally { setUploading(false); }
  };

  const commit = async () => {
    if (!preview) return;
    setCommitting(true);
    try {
      const r = await api<{ imported: number; updated: number; total: number }>(`/api/contacts/import/${preview.importId}/commit`, {
        method: 'POST',
        body: JSON.stringify({
          defaultTags: tags.split(',').map((t) => t.trim()).filter(Boolean),
          consentConfirmed,
          consentSource,
        }),
      });
      push({ kind: 'success', title: 'Contacts imported', msg: `${r.imported} new · ${r.updated} updated. No messages were sent.` });
      setPreview(null);
      setTags('');
      setConsentConfirmed(false);
      setConsentSource('');
      history.reload();
    } catch (e) {
      push({ kind: 'error', title: 'Import failed', msg: e instanceof Error ? e.message : '' });
    } finally { setCommitting(false); }
  };

  return (
    <div className="content" style={{ maxWidth: 1080 }}>
      <div className="card mb-2">
        <div className="card-head">
          <div className="card-title">Import contacts</div>
          <a className="btn btn-sm btn-ghost" href="/api/contacts/sample" download>Download sample CSV</a>
        </div>
        <div className="card-body">
          <label style={{
            display: 'block', border: '1.5px dashed var(--border-2)', borderRadius: 'var(--radius)',
            padding: '32px 20px', textAlign: 'center', cursor: 'pointer', background: 'var(--bg-2)',
          }}>
            <input type="file" hidden accept=".csv,.xlsx,.xls" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
            {uploading ? <span className="spinner" style={{ margin: '0 auto' }} /> : (
              <>
                <div style={{ fontSize: 26, marginBottom: 8, opacity: 0.5 }}>⇪</div>
                <div style={{ fontWeight: 600 }}>Upload CSV or Excel file</div>
                <div className="small muted mt-1">Columns: Name, Phone, Tag, Email, Country · max 10MB</div>
              </>
            )}
          </label>
          <div className="badge badge-blue mt-2" style={{ display: 'block', padding: '9px 12px', borderRadius: 8, whiteSpace: 'normal', lineHeight: 1.55 }}>
            Importing contacts never sends messages. Sending requires creating and confirming a campaign separately.
          </div>
        </div>
      </div>

      {preview && (
        <div className="card mb-2">
          <div className="card-head"><div className="card-title">Import preview</div></div>
          <div className="card-body">
            <div className="grid grid-4 mb-3" style={{ gap: 12 }}>
              <Sum label="Total rows" value={preview.summary.total} />
              <Sum label="Valid" value={preview.summary.valid} accent="green" />
              <Sum label="Duplicates" value={preview.summary.duplicates} accent="amber" />
              <Sum label="Invalid" value={preview.summary.invalid} accent="red" />
            </div>
            {preview.summary.optedOutMatches > 0 && (
              <div className="badge badge-amber mb-2" style={{ display: 'block', padding: '9px 12px', borderRadius: 8, whiteSpace: 'normal' }}>
                {preview.summary.optedOutMatches} of these contacts previously opted out. They stay excluded from marketing campaigns.
              </div>
            )}

            <div className="table-wrap mb-2" style={{ maxHeight: 320, overflowY: 'auto' }}>
              <table className="table">
                <thead><tr><th>Row</th><th>Name</th><th>Phone (input)</th><th>Normalized</th><th>Tags</th><th>Status</th></tr></thead>
                <tbody>
                  {preview.sample.map((r) => (
                    <tr key={r.row}>
                      <td className="xs muted">{r.row}</td>
                      <td>{r.name ?? '—'}</td>
                      <td className="mono xs">{r.phone ?? '—'}</td>
                      <td className="mono xs">{r.normalizedPhone ? `+${r.normalizedPhone}` : '—'}</td>
                      <td>{r.tags.map((t) => <span key={t} className="badge xs" style={{ marginRight: 3 }}>{t}</span>)}</td>
                      <td>
                        {!r.issue ? <span className="badge badge-green">Valid</span>
                          : r.issue.startsWith('Already') ? <span className="badge badge-blue">Will update</span>
                          : <span className="badge badge-red">{r.issue}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="field mb-2" style={{ maxWidth: 340 }}>
              <label className="label">Apply tags to all imported contacts</label>
              <input className="input" placeholder="e.g. Baggy Interested, Eid Campaign" value={tags} onChange={(e) => setTags(e.target.value)} />
            </div>

            <div className="field mb-2">
              <label className="row" style={{ gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
                <input type="checkbox" checked={consentConfirmed} onChange={(e) => setConsentConfirmed(e.target.checked)} />
                <span>I confirm these contacts explicitly opted in to receive marketing messages on WhatsApp. Importing a number alone is not consent.</span>
              </label>
              {consentConfirmed && <input className="input mt-1" style={{ maxWidth: 420 }} placeholder="Consent source / evidence (e.g. website signup form)" value={consentSource} onChange={(e) => setConsentSource(e.target.value)} />}
              {!consentConfirmed && <div className="small muted mt-1">Contacts will be added to the CRM, but not eligible for marketing broadcasts.</div>}
            </div>

            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-primary" onClick={commit} disabled={committing}>
                {committing && <span className="spinner" />}Import {preview.summary.valid} contacts
              </button>
              <button className="btn" onClick={() => setPreview(null)} disabled={committing}>Discard</button>
            </div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <div className="card-title">Import history</div>
          <Link className="btn btn-sm" href="/customers">View all contacts</Link>
        </div>
        {history.loading ? <div className="card-body"><Skeleton lines={4} /></div>
          : (history.data?.length ?? 0) === 0 ? <Empty icon="⇪" title="No imports yet" text="Uploaded contact files will be listed here." />
          : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>File</th><th>Rows</th><th>Valid</th><th>Imported</th><th>Status</th><th>Date</th></tr></thead>
                <tbody>
                  {history.data!.map((h) => (
                    <tr key={h.id}>
                      <td>{h.filename}</td><td>{h.totalRows}</td><td>{h.validCount}</td><td>{h.importedCount}</td>
                      <td><span className={`badge ${h.status === 'COMMITTED' ? 'badge-green' : ''}`}>{h.status}</span></td>
                      <td className="xs muted">{fullDate(h.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>
    </div>
  );
}

function Sum({ label, value, accent }: { label: string; value: number; accent?: string }) {
  return (
    <div>
      <div className="stat-label">{label}</div>
      <div style={{ fontSize: 23, fontWeight: 690, letterSpacing: '-0.6px', color: accent ? `var(--${accent})` : undefined }}>{value}</div>
    </div>
  );
}
