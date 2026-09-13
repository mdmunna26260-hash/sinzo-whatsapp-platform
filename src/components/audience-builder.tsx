'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, bdt, Modal, Skeleton } from '@/components/ui';

/* ── Types mirrored from src/lib/marketing/rules.ts ─────────────── */

export type RuleField =
  | 'ordered' | 'never_ordered' | 'order_count' | 'total_spent'
  | 'last_order_within' | 'last_order_before' | 'product' | 'category'
  | 'size' | 'color' | 'area' | 'city' | 'tag' | 'source_system'
  | 'has_conversation' | 'product_interest' | 'marketing_consent' | 'wa_eligibility';

export interface RuleLeaf {
  field: RuleField;
  op?: 'gte' | 'lte' | 'eq' | 'gt' | 'lt';
  value?: number | string | boolean;
  values?: string[];
  days?: number;
}
export interface RuleGroup { op: 'AND' | 'OR' | 'NOT'; children: RuleNode[] }
export type RuleNode = RuleLeaf | RuleGroup;

export const isGroup = (n: RuleNode): n is RuleGroup =>
  typeof (n as RuleGroup).op === 'string' && Array.isArray((n as RuleGroup).children);

export interface AudiencePreview {
  description: string;
  matching: number;
  excluded: { optedOut: number; blocked: number; invalidNumbers: number; notOnWhatsApp: number; total: number };
  eligible: number;
  sample: {
    id: string; name: string | null; phone: string; totalOrders: number;
    totalSpent: number; lastOrderAt: string | null; area: string | null; sourceSystem: string;
  }[];
}

/* ── Field metadata drives the editor UI ────────────────────────── */

type InputKind = 'none' | 'number' | 'days' | 'list' | 'text' | 'bool';

const FIELDS: { value: RuleField; label: string; input: InputKind; group: string; hint?: string }[] = [
  { value: 'ordered', label: 'Has ordered before', input: 'none', group: 'Purchase' },
  { value: 'never_ordered', label: 'Never ordered', input: 'none', group: 'Purchase' },
  { value: 'order_count', label: 'Order count', input: 'number', group: 'Purchase' },
  { value: 'total_spent', label: 'Total spent (৳)', input: 'number', group: 'Purchase' },
  { value: 'last_order_within', label: 'Ordered within (days)', input: 'days', group: 'Recency' },
  { value: 'last_order_before', label: 'Last order older than (days)', input: 'days', group: 'Recency' },
  { value: 'product', label: 'Bought product', input: 'list', group: 'Product', hint: 'Product name or id' },
  { value: 'category', label: 'Bought category', input: 'list', group: 'Product', hint: 'e.g. STRIGHT FIT, POLO' },
  { value: 'size', label: 'Bought size', input: 'list', group: 'Product', hint: 'e.g. 30, 32, XL' },
  { value: 'color', label: 'Bought colour', input: 'list', group: 'Product' },
  { value: 'product_interest', label: 'Showed interest in', input: 'list', group: 'Product', hint: 'From chat/browsing, not a purchase' },
  { value: 'area', label: 'Delivery area', input: 'list', group: 'Location', hint: 'INSIDE_DHAKA / OUTSIDE_DHAKA' },
  { value: 'city', label: 'City', input: 'text', group: 'Location' },
  { value: 'tag', label: 'Has tag', input: 'list', group: 'Other' },
  { value: 'source_system', label: 'Source', input: 'list', group: 'Other', hint: 'website / whatsapp / import / both' },
  { value: 'has_conversation', label: 'Has chatted on WhatsApp', input: 'none', group: 'Other' },
  { value: 'marketing_consent', label: 'Marketing consent', input: 'bool', group: 'Other' },
  { value: 'wa_eligibility', label: 'WhatsApp status', input: 'list', group: 'Other', hint: 'WHATSAPP_ELIGIBLE, NOT_ON_WHATSAPP, UNKNOWN, INVALID, OPTED_OUT' },
];

const fieldMeta = (f: RuleField) => FIELDS.find((x) => x.value === f);

const DAY_CHOICES = [7, 30, 60, 90, 180, 365];

/* ── Leaf editor ────────────────────────────────────────────────── */

function LeafEditor({ leaf, onChange, onRemove }: { leaf: RuleLeaf; onChange: (l: RuleLeaf) => void; onRemove: () => void }) {
  const meta = fieldMeta(leaf.field);
  const input = meta?.input ?? 'none';

  return (
    <div className="row wrap" style={{ gap: 6, alignItems: 'center', padding: '6px 0' }}>
      <select
        className="select"
        style={{ width: 210 }}
        value={leaf.field}
        onChange={(e) => {
          const field = e.target.value as RuleField;
          const m = fieldMeta(field);
          // Reset value shape when the field type changes.
          const next: RuleLeaf = { field };
          if (m?.input === 'number') { next.op = 'gte'; next.value = 1; }
          if (m?.input === 'days') next.days = 30;
          if (m?.input === 'list') next.values = [];
          if (m?.input === 'bool') next.value = true;
          onChange(next);
        }}
      >
        {Object.entries(
          FIELDS.reduce<Record<string, typeof FIELDS>>((acc, f) => { (acc[f.group] ??= []).push(f); return acc; }, {}),
        ).map(([group, items]) => (
          <optgroup key={group} label={group}>
            {items.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </optgroup>
        ))}
      </select>

      {input === 'number' && (
        <>
          <select className="select" style={{ width: 90 }} value={leaf.op ?? 'gte'} onChange={(e) => onChange({ ...leaf, op: e.target.value as RuleLeaf['op'] })}>
            <option value="gte">≥</option><option value="lte">≤</option><option value="eq">=</option>
            <option value="gt">&gt;</option><option value="lt">&lt;</option>
          </select>
          <input className="input" style={{ width: 110 }} type="number" value={Number(leaf.value ?? 0)} onChange={(e) => onChange({ ...leaf, value: Number(e.target.value) })} />
        </>
      )}

      {input === 'days' && (
        <select className="select" style={{ width: 130 }} value={leaf.days ?? 30} onChange={(e) => onChange({ ...leaf, days: Number(e.target.value) })}>
          {DAY_CHOICES.map((d) => <option key={d} value={d}>{d} days</option>)}
        </select>
      )}

      {input === 'list' && (
        <input
          className="input"
          style={{ minWidth: 220, flex: 1 }}
          placeholder={meta?.hint ?? 'comma separated'}
          value={(leaf.values ?? []).join(', ')}
          onChange={(e) => onChange({ ...leaf, values: e.target.value.split(',').map((v) => v.trim()).filter(Boolean) })}
        />
      )}

      {input === 'text' && (
        <input className="input" style={{ minWidth: 180 }} placeholder={meta?.hint ?? ''} value={String(leaf.value ?? '')} onChange={(e) => onChange({ ...leaf, value: e.target.value })} />
      )}

      {input === 'bool' && (
        <select className="select" style={{ width: 130 }} value={leaf.value === false ? 'no' : 'yes'} onChange={(e) => onChange({ ...leaf, value: e.target.value === 'yes' })}>
          <option value="yes">Given</option><option value="no">Not given</option>
        </select>
      )}

      <button type="button" className="btn btn-ghost btn-sm" onClick={onRemove} title="Remove condition">✕</button>
    </div>
  );
}

/* ── Group editor (recursive) ───────────────────────────────────── */

function GroupEditor({ group, onChange, onRemove, depth = 0 }: { group: RuleGroup; onChange: (g: RuleGroup) => void; onRemove?: () => void; depth?: number }) {
  const setChild = (i: number, n: RuleNode) => onChange({ ...group, children: group.children.map((c, j) => (j === i ? n : c)) });
  const removeChild = (i: number) => onChange({ ...group, children: group.children.filter((_, j) => j !== i) });

  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 10, background: depth % 2 ? 'transparent' : 'rgba(255,255,255,.02)' }}>
      <div className="row wrap" style={{ gap: 6, alignItems: 'center', marginBottom: 4 }}>
        <div className="row" style={{ gap: 0, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
          {(['AND', 'OR', 'NOT'] as const).map((op) => (
            <button
              key={op}
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ borderRadius: 0, background: group.op === op ? 'var(--brand)' : 'transparent', color: group.op === op ? '#111' : undefined, fontWeight: group.op === op ? 700 : 500 }}
              onClick={() => onChange({ ...group, op })}
            >{op}</button>
          ))}
        </div>
        <span className="muted" style={{ fontSize: 12 }}>
          {group.op === 'AND' ? 'all must match' : group.op === 'OR' ? 'any may match' : 'must NOT match'}
        </span>
        <div style={{ flex: 1 }} />
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange({ ...group, children: [...group.children, { field: 'ordered' }] })}>+ Condition</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange({ ...group, children: [...group.children, { op: 'OR', children: [{ field: 'ordered' }] }] })}>+ Group</button>
        {onRemove && <button type="button" className="btn btn-ghost btn-sm" onClick={onRemove} title="Remove group">✕</button>}
      </div>

      {group.children.length === 0 && <div className="muted" style={{ fontSize: 12, padding: '6px 2px' }}>No conditions — this matches every active customer.</div>}

      {group.children.map((child, i) => (
        <div key={i}>
          {isGroup(child)
            ? <div style={{ marginTop: 6 }}><GroupEditor group={child} depth={depth + 1} onChange={(g) => setChild(i, g)} onRemove={() => removeChild(i)} /></div>
            : <LeafEditor leaf={child} onChange={(l) => setChild(i, l)} onRemove={() => removeChild(i)} />}
        </div>
      ))}
    </div>
  );
}

/* ── Customer history drawer (spec §11) ─────────────────────────── */

function HistoryModal({ customerId, onClose }: { customerId: string | null; onClose: () => void }) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!customerId) { setData(null); return; }
    setLoading(true);
    api<any>(`/api/customers/${customerId}/history`)
      .then(setData)
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, [customerId]);

  const c = data?.customer;
  return (
    <Modal open={!!customerId} title={c ? `${c.name ?? 'Customer'} · ${c.phone}` : 'Customer'} onClose={onClose} width={720}>
      {loading && <Skeleton lines={6} />}
      {!loading && !data && <div className="muted">Could not load this customer.</div>}
      {!loading && data && (
        <div style={{ display: 'grid', gap: 14 }}>
          <div className="grid grid-4" style={{ gap: 8 }}>
            <Mini label="Orders" value={c.totalOrders} />
            <Mini label="Spent" value={bdt(c.totalSpent)} />
            <Mini label="Last order" value={c.lastOrderAt ? new Date(c.lastOrderAt).toLocaleDateString('en-GB') : '—'} />
            <Mini label="Opted out" value={c.optedOut ? 'YES' : 'No'} />
          </div>

          <div className="row wrap" style={{ gap: 6 }}>
            {c.area && <span className="badge">{c.area}</span>}
            <span className="badge">source: {c.sourceSystem}</span>
            {data.purchasedSizes.length > 0 && <span className="badge">sizes: {data.purchasedSizes.join(', ')}</span>}
            {data.purchasedColors.length > 0 && <span className="badge">colours: {data.purchasedColors.join(', ')}</span>}
          </div>

          <Section title={`Purchases (${data.purchases.length})`}>
            {data.purchases.length === 0 ? <div className="muted">No purchases recorded.</div> : (
              <table className="table"><tbody>
                {data.purchases.slice(0, 12).map((p: any, i: number) => (
                  <tr key={i}>
                    <td>{p.productTitle}</td>
                    <td className="muted">{[p.size, p.color].filter(Boolean).join(' / ') || '—'}</td>
                    <td>{bdt(p.lineTotal)}</td>
                    <td className="muted">{new Date(p.orderedAt).toLocaleDateString('en-GB')}</td>
                    <td><span className={`badge ${p.completed ? 'badge-green' : ''}`}>{p.orderStatus}</span></td>
                  </tr>
                ))}
              </tbody></table>
            )}
          </Section>

          <Section title={`Campaigns (${data.campaigns.length})`}>
            {data.campaigns.length === 0 ? <div className="muted">Never included in a campaign.</div> : (
              <div className="row wrap" style={{ gap: 6 }}>
                {data.campaigns.map((m: any) => <span key={m.id} className="badge">{m.campaign?.name ?? '—'} · {m.status}</span>)}
              </div>
            )}
          </Section>

          <Section title="Recent conversation">
            {!data.conversation ? <div className="muted">No WhatsApp conversation yet.</div> : (
              <div style={{ display: 'grid', gap: 4 }}>
                {data.conversation.messages.map((m: any, i: number) => (
                  <div key={i} style={{ fontSize: 13 }}>
                    <span className="muted">{m.direction === 'INBOUND' ? '← ' : '→ '}</span>
                    {(m.body ?? '').slice(0, 140)}
                  </div>
                ))}
              </div>
            )}
          </Section>
        </div>
      )}
    </Modal>
  );
}

const Mini = ({ label, value }: { label: string; value: unknown }) => (
  <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px' }}>
    <div className="muted" style={{ fontSize: 11 }}>{label}</div>
    <div style={{ fontWeight: 700 }}>{String(value)}</div>
  </div>
);

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div>
    <div style={{ fontWeight: 600, marginBottom: 6 }}>{title}</div>
    {children}
  </div>
);

/* ── Main component ─────────────────────────────────────────────── */

export default function AudienceBuilder({
  rules, onRulesChange, onPreview,
}: {
  rules: RuleNode;
  onRulesChange: (r: RuleNode) => void;
  onPreview?: (p: AudiencePreview | null) => void;
}) {
  const [preview, setPreview] = useState<AudiencePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [presets, setPresets] = useState<{ id: string; name: string; description: string; rules: RuleNode }[]>([]);
  const [saved, setSaved] = useState<{ id: string; name: string; lastCount: number; rules: RuleNode }[]>([]);
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [savingName, setSavingName] = useState('');

  useEffect(() => {
    api<{ presets: typeof presets }>('/api/audiences/presets').then((d) => setPresets(d.presets)).catch(() => {});
    api<{ items: typeof saved }>('/api/audiences/saved').then((d) => setSaved(d.items)).catch(() => {});
  }, []);

  const group: RuleGroup = useMemo(
    () => (isGroup(rules) ? rules : { op: 'AND', children: rules ? [rules] : [] }),
    [rules],
  );

  const runPreview = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const p = await api<AudiencePreview>('/api/audiences/preview', {
        method: 'POST',
        body: JSON.stringify({ rules: group, sampleSize: 25 }),
      });
      setPreview(p); onPreview?.(p);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Preview failed');
      setPreview(null); onPreview?.(null);
    } finally { setLoading(false); }
  }, [group, onPreview]);

  // Debounced auto-preview so the count follows the rules as they are edited.
  useEffect(() => {
    const t = setTimeout(runPreview, 600);
    return () => clearTimeout(t);
  }, [runPreview]);

  const saveAudience = async () => {
    if (!savingName.trim()) return;
    try {
      await api('/api/audiences/saved', { method: 'POST', body: JSON.stringify({ name: savingName.trim(), rules: group }) });
      setSavingName('');
      const d = await api<{ items: typeof saved }>('/api/audiences/saved');
      setSaved(d.items);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save');
    }
  };

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {/* Presets */}
      <div>
        <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>Quick audiences</div>
        <div className="row wrap" style={{ gap: 6 }}>
          {presets.map((p) => (
            <button key={p.id} type="button" className="btn btn-ghost btn-sm" title={p.description}
              onClick={() => onRulesChange(isGroup(p.rules) ? p.rules : { op: 'AND', children: [p.rules] })}>
              {p.name}
            </button>
          ))}
        </div>
      </div>

      {saved.length > 0 && (
        <div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>Saved audiences</div>
          <div className="row wrap" style={{ gap: 6 }}>
            {saved.map((s) => (
              <button key={s.id} type="button" className="btn btn-ghost btn-sm"
                onClick={() => onRulesChange(isGroup(s.rules) ? s.rules : { op: 'AND', children: [s.rules] })}>
                {s.name} <span className="muted">· {s.lastCount}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <GroupEditor group={group} onChange={onRulesChange} />

      {/* Preview */}
      <div className="card" style={{ margin: 0 }}>
        <div className="card-head">
          <div className="card-title">Audience preview</div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={runPreview} disabled={loading}>
            {loading ? 'Counting…' : 'Refresh'}
          </button>
        </div>
        <div className="card-body">
          {err && <div className="badge badge-red" style={{ display: 'block', padding: 10, whiteSpace: 'normal' }}>{err}</div>}
          {!err && !preview && loading && <Skeleton lines={3} />}
          {!err && preview && (
            <>
              <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>{preview.description || 'All active customers'}</div>
              <div className="grid grid-4" style={{ gap: 8, marginBottom: 12 }}>
                <Mini label="Matching" value={preview.matching.toLocaleString()} />
                <Mini label="Excluded" value={preview.excluded.total.toLocaleString()} />
                <div style={{ border: '1px solid var(--brand)', borderRadius: 8, padding: '8px 10px' }}>
                  <div className="muted" style={{ fontSize: 11 }}>Final eligible</div>
                  <div style={{ fontWeight: 800, fontSize: 20, color: 'var(--brand)' }}>{preview.eligible.toLocaleString()}</div>
                </div>
                <Mini label="Sample shown" value={preview.sample.length} />
              </div>

              <div className="row wrap" style={{ gap: 6, marginBottom: 12 }}>
                <span className="badge">opted out: {preview.excluded.optedOut}</span>
                <span className="badge">blocked: {preview.excluded.blocked}</span>
                <span className="badge">invalid numbers: {preview.excluded.invalidNumbers}</span>
                <span className="badge">not on WhatsApp: {preview.excluded.notOnWhatsApp ?? 0}</span>
              </div>

              {preview.sample.length > 0 && (
                <div style={{ maxHeight: 260, overflow: 'auto' }}>
                  <table className="table">
                    <thead><tr><th>Name</th><th>Phone</th><th>Orders</th><th>Spent</th><th>Last order</th><th /></tr></thead>
                    <tbody>
                      {preview.sample.map((s) => (
                        <tr key={s.id}>
                          <td>{s.name ?? '—'}</td>
                          <td className="mono">{s.phone}</td>
                          <td>{s.totalOrders}</td>
                          <td>{bdt(s.totalSpent)}</td>
                          <td className="muted">{s.lastOrderAt ? new Date(s.lastOrderAt).toLocaleDateString('en-GB') : '—'}</td>
                          <td><button type="button" className="btn btn-ghost btn-sm" onClick={() => setHistoryFor(s.id)}>View</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="row wrap" style={{ gap: 6, marginTop: 12 }}>
                <input className="input" style={{ maxWidth: 240 }} placeholder="Save this audience as…" value={savingName} onChange={(e) => setSavingName(e.target.value)} />
                <button type="button" className="btn btn-ghost btn-sm" onClick={saveAudience} disabled={!savingName.trim()}>Save audience</button>
              </div>
            </>
          )}
        </div>
      </div>

      <HistoryModal customerId={historyFor} onClose={() => setHistoryFor(null)} />
    </div>
  );
}
