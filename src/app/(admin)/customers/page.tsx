'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api, bdt, Empty, ErrorState, initials, Modal, Pagination, Skeleton, timeAgo, useApi, useToast } from '@/components/ui';

interface Customer {
  id: string; name: string | null; phone: string; email: string | null; city: string | null;
  optedOut: boolean; totalOrders: number; totalSpent: string; lastContactAt: string; createdAt: string; status: string;
  waEligibility?: string; waCheckedAt?: string | null;
  tags: { tag: { name: string } }[]; _count: { orders: number; conversations: number };
}

const SEGMENTS = [
  ['all', 'All contacts'], ['new', 'New customers'], ['existing', 'Existing customers'],
  ['repeat', 'Repeat customers'], ['never_ordered', 'Never ordered'], ['interested', 'Interested'],
] as const;

/** Reachability badge. OPTED_OUT is shown by the caller since consent wins. */
function WaBadge({ status }: { status: string }) {
  const map: Record<string, { cls: string; label: string; title: string }> = {
    WHATSAPP_ELIGIBLE: { cls: 'badge-green', label: 'On WhatsApp', title: 'Confirmed reachable on WhatsApp' },
    NOT_ON_WHATSAPP: { cls: 'badge-red', label: 'Not on WhatsApp', title: 'Provider confirmed this number has no WhatsApp account — excluded from campaigns' },
    INVALID: { cls: 'badge-red', label: 'Invalid number', title: 'Number cannot be normalised and can never be messaged' },
    OPTED_OUT: { cls: 'badge-red', label: 'Opted out', title: 'Customer withdrew consent' },
    UNKNOWN: { cls: '', label: 'Unchecked', title: 'Not verified yet — will still be attempted' },
  };
  const m = map[status] ?? map.UNKNOWN;
  return <span className={`badge ${m.cls}`} title={m.title}>{m.label}</span>;
}

export default function CustomersPage() {
  const { push } = useToast();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [segment, setSegment] = useState('all');
  const [includeOptedOut, setIncludeOptedOut] = useState(true);
  const [detail, setDetail] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [eligibility, setEligibility] = useState('ALL');

  // Ask WhatsApp which of these numbers actually exist. Numbers confirmed
  // absent are excluded from every future campaign.
  const checkNumbers = async () => {
    setChecking(true);
    try {
      const r = await api<{ checked: number; eligible: number; notOnWhatsApp: number; invalid: number; unknown: number }>(
        '/api/eligibility/check', { method: 'POST', body: JSON.stringify({ limit: 200 }) },
      );
      push({
        kind: 'success',
        title: `Checked ${r.checked} numbers`,
        msg: `${r.eligible} on WhatsApp · ${r.notOnWhatsApp} not · ${r.invalid} invalid · ${r.unknown} unknown`,
      });
      reload();
    } catch (e) {
      push({ kind: 'error', title: 'Check failed', msg: e instanceof Error ? e.message : '' });
    } finally { setChecking(false); }
  };

  // Pull the latest customers/orders from the SINZO website (read-only source).
  const syncWebsite = async () => {
    setSyncing(true);
    try {
      const r = await api<{ customersCreated: number; customersUpdated: number; itemsUpserted: number }>(
        '/api/commerce/sync', { method: 'POST' },
      );
      push({ kind: 'success', title: 'Website data synced', msg: `${r.customersCreated} new, ${r.customersUpdated} updated, ${r.itemsUpserted} purchases` });
      reload();
    } catch (e) {
      push({ kind: 'error', title: 'Sync failed', msg: e instanceof Error ? e.message : '' });
    } finally { setSyncing(false); }
  };

  const url = `/api/customers?page=${page}&pageSize=25&segment=${segment}${q ? `&q=${encodeURIComponent(q)}` : ''}${includeOptedOut ? '&includeOptedOut=1' : ''}${eligibility !== 'ALL' ? `&eligibility=${eligibility}` : ''}`;
  const { data, loading, error, reload } = useApi<{ items: Customer[]; pages: number; total: number }>(url, { deps: [page, q, segment, includeOptedOut, eligibility] });

  return (
    <div className="content">
      <div className="card">
        <div className="card-head">
          <div>
            <div className="card-title">Contacts</div>
            <div className="xs muted">{data ? `${data.total} contacts` : '—'}</div>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            <input className="input" style={{ width: 200 }} placeholder="Search name or phone…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
            <select className="select" style={{ width: 175 }} value={segment} onChange={(e) => { setSegment(e.target.value); setPage(1); }}>
              {SEGMENTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select className="select" style={{ width: 165 }} value={eligibility} onChange={(e) => { setEligibility(e.target.value); setPage(1); }} title="Filter by WhatsApp reachability">
              <option value="ALL">Any WhatsApp status</option>
              <option value="WHATSAPP_ELIGIBLE">On WhatsApp</option>
              <option value="NOT_ON_WHATSAPP">Not on WhatsApp</option>
              <option value="UNKNOWN">Unchecked</option>
              <option value="INVALID">Invalid number</option>
              <option value="OPTED_OUT">Opted out</option>
            </select>
            <label className="row small" style={{ gap: 6, cursor: 'pointer' }}>
              <input type="checkbox" checked={includeOptedOut} onChange={(e) => setIncludeOptedOut(e.target.checked)} />
              Show opted-out
            </label>
            <button className="btn" onClick={checkNumbers} disabled={checking} title="Verify which contacts have a WhatsApp account">
              {checking && <span className="spinner" />}Check WhatsApp
            </button>
            <button className="btn" onClick={syncWebsite} disabled={syncing} title="Pull customers and orders from sinzooffcial.com">
              {syncing && <span className="spinner" />}Sync website
            </button>
            <Link className="btn" href="/contacts">Import CSV</Link>
            <button className="btn btn-primary" onClick={() => setAdding(true)}>Add contact</button>
          </div>
        </div>

        {loading && !data ? <div className="card-body"><Skeleton lines={7} /></div>
          : error ? <ErrorState message={error} onRetry={reload} />
          : (data?.items.length ?? 0) === 0 ? (
            <Empty icon="◇" title="No contacts found" text="Contacts are created automatically from WhatsApp conversations, or imported from CSV/Excel." />
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Contact</th><th>Tags</th><th>Orders</th><th>Spent</th><th>Last contact</th><th>Status</th><th></th></tr></thead>
                  <tbody>
                    {data!.items.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <div className="row" style={{ gap: 9 }}>
                            <div className="avatar" style={{ width: 31, height: 31, fontSize: 11.5 }}>{initials(c.name, c.phone)}</div>
                            <div>
                              <div style={{ fontWeight: 570 }}>{c.name || 'Unnamed'}</div>
                              <div className="xs muted mono">+{c.phone}</div>
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className="row wrap" style={{ gap: 4 }}>
                            {c.tags.slice(0, 3).map((t) => <span key={t.tag.name} className="badge xs">{t.tag.name}</span>)}
                            {c.tags.length > 3 && <span className="xs muted">+{c.tags.length - 3}</span>}
                          </div>
                        </td>
                        <td>{c.totalOrders}</td>
                        <td>{bdt(c.totalSpent)}</td>
                        <td className="small muted">{timeAgo(c.lastContactAt)}</td>
                        <td>
                          {c.optedOut
                            ? <span className="badge badge-red">Opted out</span>
                            : <WaBadge status={c.waEligibility ?? 'UNKNOWN'} />}
                        </td>
                        <td><button className="btn btn-sm btn-ghost" onClick={() => setDetail(c.id)}>View</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination page={page} pages={data!.pages} onPage={setPage} />
            </>
          )}
      </div>

      <CustomerDrawer id={detail} onClose={() => setDetail(null)} onChanged={reload} />
      <AddContact open={adding} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload(); push({ kind: 'success', title: 'Contact saved' }); }} />
    </div>
  );
}

function CustomerDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const { push } = useToast();
  const { data, loading, reload } = useApi<any>(id ? `/api/customers/${id}` : null, { deps: [id] });
  const [notes, setNotes] = useState('');
  const [tag, setTag] = useState('');

  const save = async (patch: Record<string, unknown>) => {
    try {
      await api(`/api/customers/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
      await reload(true);
      onChanged();
      push({ kind: 'success', title: 'Contact updated' });
    } catch (e) {
      push({ kind: 'error', title: 'Update failed', msg: e instanceof Error ? e.message : '' });
    }
  };

  return (
    <Modal open={!!id} title={data?.name || 'Contact'} onClose={onClose} width={560}>
      {loading || !data ? <Skeleton lines={6} /> : (
        <>
          <div className="grid grid-2 mb-2" style={{ gap: 10 }}>
            <Field label="Phone" value={`+${data.phone}`} />
            <Field label="Email" value={data.email ?? '—'} />
            <Field label="Orders" value={String(data.totalOrders)} />
            <Field label="Total spent" value={bdt(data.totalSpent)} />
            <Field label="First contact" value={timeAgo(data.firstContactAt)} />
            <Field label="Source" value={data.source ?? '—'} />
          </div>

          <div className="field mb-2">
            <label className="label">Tags</label>
            <div className="row wrap mb-1" style={{ gap: 5 }}>
              {data.tags.map((t: any) => (
                <span key={t.tag.name} className="badge">
                  {t.tag.name}
                  <button className="btn-ghost" style={{ background: 'none', border: 0, cursor: 'pointer', padding: 0, marginLeft: 3 }}
                    onClick={() => save({ removeTags: [t.tag.name] })} aria-label={`Remove ${t.tag.name}`}>×</button>
                </span>
              ))}
              {data.tags.length === 0 && <span className="xs muted">No tags</span>}
            </div>
            <div className="row" style={{ gap: 6 }}>
              <input className="input" placeholder="Add tag…" value={tag} onChange={(e) => setTag(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && tag.trim()) { save({ addTags: [tag.trim()] }); setTag(''); } }} />
              <button className="btn btn-sm" onClick={() => { if (tag.trim()) { save({ addTags: [tag.trim()] }); setTag(''); } }}>Add</button>
            </div>
          </div>

          <div className="field mb-2">
            <label className="label">Notes</label>
            <textarea className="textarea" defaultValue={data.notes ?? ''} onChange={(e) => setNotes(e.target.value)} placeholder="Internal notes about this customer…" />
            <button className="btn btn-sm mt-1" onClick={() => save({ notes })} style={{ alignSelf: 'flex-start' }}>Save notes</button>
          </div>

          <div className="row-between" style={{ padding: '10px 0', borderTop: '1px solid var(--border)' }}>
            <div>
              <div className="small" style={{ fontWeight: 570 }}>Marketing consent</div>
              <div className="xs muted">{data.optedOut ? 'Customer opted out — excluded from campaigns' : 'Receiving marketing messages'}</div>
            </div>
            <button className={data.optedOut ? 'btn btn-sm' : 'btn btn-sm btn-danger'} onClick={() => save({ optedOut: !data.optedOut })}>
              {data.optedOut ? 'Re-subscribe' : 'Opt out'}
            </button>
          </div>

          {data.orders?.length > 0 && (
            <>
              <div className="nav-label mt-2" style={{ padding: '0 0 6px' }}>Order history</div>
              {data.orders.map((o: any) => (
                <div key={o.id} className="row-between small" style={{ padding: '5px 0' }}>
                  <span className="mono">#{o.orderNumber}</span>
                  <span>{bdt(o.total)}</span>
                  <span className="badge xs">{o.status}</span>
                </div>
              ))}
            </>
          )}

          {data.campaignMsgs?.length > 0 && (
            <>
              <div className="nav-label mt-2" style={{ padding: '0 0 6px' }}>Campaign history</div>
              {data.campaignMsgs.map((m: any) => (
                <div key={m.id} className="row-between small" style={{ padding: '5px 0' }}>
                  <span className="truncate">{m.campaign.name}</span>
                  <span className="badge xs">{m.status}</span>
                </div>
              ))}
            </>
          )}
        </>
      )}
    </Modal>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return <div><div className="xs muted">{label}</div><div className="small" style={{ fontWeight: 560 }}>{value}</div></div>;
}

function AddContact({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const { push } = useToast();
  const [form, setForm] = useState({ name: '', phone: '', email: '', city: '', marketingConsent: false });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api('/api/customers', { method: 'POST', body: JSON.stringify(form) });
      setForm({ name: '', phone: '', email: '', city: '', marketingConsent: false });
      onSaved();
    } catch (e) {
      push({ kind: 'error', title: 'Could not save', msg: e instanceof Error ? e.message : '' });
    } finally { setBusy(false); }
  };
  return (
    <Modal open={open} title="Add contact" onClose={onClose} width={440}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={submit} disabled={busy || !form.name || !form.phone}>{busy && <span className="spinner" />}Save</button></>}>
      <div className="field mb-2"><label className="label">Name</label><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
      <div className="field mb-2"><label className="label">Phone</label><input className="input" placeholder="01712345678" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /><span className="hint">Bangladeshi numbers are normalized automatically.</span></div>
      <div className="field mb-2"><label className="label">Email</label><input className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
      <div className="field mb-2"><label className="label">City</label><input className="input" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></div>
      <label className="row small" style={{ gap: 8, cursor: 'pointer' }}>
        <input type="checkbox" checked={form.marketingConsent} onChange={(e) => setForm({ ...form, marketingConsent: e.target.checked })} />
        This contact consented to marketing messages
      </label>
    </Modal>
  );
}
