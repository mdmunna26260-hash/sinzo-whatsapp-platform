'use client';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, bdt, Skeleton, useApi, useToast } from '@/components/ui';
import AudienceBuilder, { type RuleNode, type AudiencePreview } from '@/components/audience-builder';

const STEPS = ['Details', 'Audience', 'Message', 'Schedule', 'Review'] as const;

const SEGMENTS = [
  { id: 'all', label: 'All contacts' },
  { id: 'new', label: 'New customers' },
  { id: 'existing', label: 'Existing customers' },
  { id: 'repeat', label: 'Repeat customers' },
  { id: 'never_ordered', label: 'Never ordered' },
  { id: 'interested', label: 'Interested customers' },
  { id: 'product_interest', label: 'Specific product interest' },
  { id: 'tag', label: 'Specific tag' },
  { id: 'location', label: 'Location' },
];

const VARIABLES = ['name', 'product_name', 'price', 'discount', 'product_url', 'size', 'color', 'last_order_product', 'last_order_date'];

export default function NewCampaignPage() {
  return <Suspense fallback={<div className="content"><Skeleton lines={8} /></div>}><Wizard /></Suspense>;
}

function Wizard() {
  const router = useRouter();
  const params = useSearchParams();
  const { push } = useToast();
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState({
    name: '',
    accountId: '',
    type: 'MARKETING' as 'MARKETING' | 'TRANSACTIONAL',
    bodyText: '',
    productId: params.get('productId') ?? '',
    mediaAssetId: '',
    linkUrl: '',
    segment: 'all',
    tags: [] as string[],
    city: '',
    // 'smart' = website-connected rule builder (default), 'simple' = legacy segment list.
    audienceMode: 'smart' as 'smart' | 'simple',
    trackLinks: true,
    excludeOptedOut: true,
    scheduleMode: 'now' as 'now' | 'later',
    date: '',
    time: '20:00',
    recurrence: 'NONE',
    minGapHours: 48,
    throttlePerMinute: 12,
  });

  const [rules, setRules] = useState<RuleNode>({ op: 'AND', children: [{ field: 'ordered' }] });
  const [audiencePreview, setAudiencePreview] = useState<AudiencePreview | null>(null);

  const products = useApi<{ items: { id: string; name: string; price: string; url: string; images: { url: string }[] }[] }>('/api/products?pageSize=100');
  const media = useApi<{ id: string; name: string; url: string; type: string }[]>('/api/media/library');
  const accounts = useApi<{ accountId: string; label: string; phoneNumber: string | null; isDefault: boolean; status: string; provider: string }[]>('/api/whatsapp/accounts');
  useEffect(() => {
    if (!form.accountId && accounts.data?.length) {
      const preferred = accounts.data.find((a) => a.isDefault) ?? accounts.data[0];
      setForm((current) => ({ ...current, accountId: preferred.accountId }));
    }
  }, [accounts.data, form.accountId]);

  const audienceFilter = useMemo(() => ({
    type: form.segment,
    ...(form.tags.length ? { tags: form.tags } : {}),
    ...(form.city ? { city: form.city } : {}),
    ...(form.segment === 'product_interest' && form.productId ? { productIds: [form.productId] } : {}),
  }), [form.segment, form.tags, form.city, form.productId]);

  const [preview, setPreview] = useState<{ preview: string; media: any; audience: { included: number; excluded: number }; variables: { unknown: string[] } } | null>(null);
  const [previewing, setPreviewing] = useState(false);

  // Live preview whenever content or audience changes.
  useEffect(() => {
    const t = setTimeout(async () => {
      setPreviewing(true);
      try {
        setPreview(await api('/api/campaigns/preview', {
          method: 'POST',
          body: JSON.stringify({
            bodyText: form.bodyText, productId: form.productId || null, linkUrl: form.linkUrl || null,
            mediaAssetId: form.mediaAssetId || null, audienceFilter, excludeOptedOut: form.excludeOptedOut,
          }),
        }));
      } catch { /* preview is best-effort */ } finally { setPreviewing(false); }
    }, 450);
    return () => clearTimeout(t);
  }, [form.bodyText, form.productId, form.linkUrl, form.mediaAssetId, form.excludeOptedOut, audienceFilter]);

  const selectedProduct = products.data?.items.find((p) => p.id === form.productId);

  // Prefill from a product ("Create WhatsApp Campaign" on the product row).
  useEffect(() => {
    if (selectedProduct && !form.name && params.get('productId')) {
      setForm((f) => ({
        ...f,
        name: `${selectedProduct.name.trim()} drop`,
        bodyText: `Hi {{name}},\n\n{{product_name}} is now available at {{price}}.\n\nAvailable sizes: {{size}}\n\nShop now:\n{{product_url}}`,
      }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProduct]);

  const scheduledAt = form.scheduleMode === 'later' && form.date ? new Date(`${form.date}T${form.time}:00`) : null;

  const create = async (launch: boolean) => {
    setBusy(true);
    try {
      const campaign = await api<{ id: string }>('/api/campaigns', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name, accountId: form.accountId || undefined, type: form.type, bodyText: form.bodyText,
          productId: form.productId || null, mediaAssetId: form.mediaAssetId || null, linkUrl: form.linkUrl || null,
          audienceFilter,
          audienceRules: form.audienceMode === 'smart' ? rules : null,
          trackLinks: form.trackLinks,
          excludeOptedOut: form.excludeOptedOut,
          scheduledAt: scheduledAt ? scheduledAt.toISOString() : null,
          timezone: 'Asia/Dhaka', recurrence: form.recurrence,
          minGapHours: form.minGapHours, throttlePerMinute: form.throttlePerMinute,
        }),
      });
      push({ kind: 'success', title: 'Campaign created', msg: launch ? 'Review the safety check before sending.' : 'Saved as draft.' });
      router.push(`/campaigns/${campaign.id}`);
    } catch (e) {
      push({ kind: 'error', title: 'Could not create campaign', msg: e instanceof Error ? e.message : '' });
    } finally { setBusy(false); }
  };

  const canNext = [
    form.name.trim().length >= 2,
    true,
    form.bodyText.trim().length > 0,
    form.scheduleMode === 'now' || !!form.date,
    true,
  ][step];

  return (
    <div className="content" style={{ maxWidth: 1180 }}>
      <div className="step-dots">
        {STEPS.map((s, i) => (
          <div key={s} className="step" style={{ display: 'flex' }}>
            <div className={`step ${i === step ? 'active' : i < step ? 'done' : ''}`} style={{ display: 'flex' }}>
              <span className="step-num">{i < step ? '✓' : i + 1}</span>
              <span className="step-label">{s}</span>
            </div>
            {i < STEPS.length - 1 && <span className="step-line" />}
          </div>
        ))}
      </div>

      <div className="grid" style={{ gridTemplateColumns: '1fr 330px', gap: 16, alignItems: 'start' }}>
        <div className="card">
          <div className="card-body">
            {step === 0 && (
              <>
                <div className="field mb-2">
                  <label className="label">Campaign name</label>
                  <input className="input" placeholder="e.g. New Baggy Drop" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </div>
                <div className="field mb-2">
                  <label className="label">Send from WhatsApp account</label>
                  <select className="select" value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })}>
                    {(accounts.data ?? []).map((account) => <option key={account.accountId} value={account.accountId}>{account.label}{account.phoneNumber ? ` · +${account.phoneNumber}` : ''}{account.status !== 'CONNECTED' ? ` · ${account.status}` : ''}</option>)}
                  </select>
                  <span className="hint">The selected number will send this campaign.</span>
                  {form.type === 'MARKETING' && accounts.data?.find((a) => a.accountId === form.accountId)?.provider !== 'CLOUD_API' && (
                    <span className="hint" style={{ color: 'var(--amber)' }}>Bulk marketing requires the official Cloud API. QR-linked accounts cannot send marketing campaigns.</span>
                  )}
                </div>
                <div className="field mb-2">
                  <label className="label">Message category</label>
                  <select className="select" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as never })}>
                    <option value="MARKETING">Marketing — promotions, drops, offers</option>
                    <option value="TRANSACTIONAL">Transactional — order updates, customer-requested info</option>
                  </select>
                  <span className="hint">Marketing messages respect opt-outs and frequency caps. Transactional messages are order-related only.</span>
                </div>
                <div className="field">
                  <label className="label">Link to product (optional)</label>
                  <select className="select" value={form.productId} onChange={(e) => setForm({ ...form, productId: e.target.value })}>
                    <option value="">No product</option>
                    {products.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name.trim()} — {bdt(p.price)}</option>)}
                  </select>
                  <span className="hint">Linking a product enables {'{{product_name}}'}, {'{{price}}'}, {'{{size}}'} and {'{{product_url}}'} with live catalog data.</span>
                </div>
              </>
            )}

            {step === 1 && (
              <>
                <div className="row wrap mb-2" style={{ gap: 6 }}>
                  <button type="button" className={`btn btn-sm ${form.audienceMode === 'smart' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setForm({ ...form, audienceMode: 'smart' })}>Smart audience (website data)</button>
                  <button type="button" className={`btn btn-sm ${form.audienceMode === 'simple' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setForm({ ...form, audienceMode: 'simple' })}>Simple segment</button>
                </div>

                {form.audienceMode === 'smart' && (
                  <AudienceBuilder rules={rules} onRulesChange={setRules} onPreview={setAudiencePreview} />
                )}

                {form.audienceMode === 'simple' && (
                <div className="field mb-2">
                  <label className="label">Audience segment</label>
                  <select className="select" value={form.segment} onChange={(e) => setForm({ ...form, segment: e.target.value })}>
                    {SEGMENTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </select>
                </div>
                )}
                {form.audienceMode === 'simple' && form.segment === 'tag' && (
                  <div className="field mb-2">
                    <label className="label">Tags (comma separated)</label>
                    <input className="input" placeholder="Interested, VIP" onChange={(e) => setForm({ ...form, tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) })} />
                  </div>
                )}
                {form.audienceMode === 'simple' && form.segment === 'location' && (
                  <div className="field mb-2">
                    <label className="label">City</label>
                    <input className="input" placeholder="Dhaka" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
                  </div>
                )}
                <div className="divider" />
                <label className="row" style={{ gap: 10, cursor: 'pointer' }}>
                  <input type="checkbox" checked={form.excludeOptedOut} onChange={(e) => setForm({ ...form, excludeOptedOut: e.target.checked })} />
                  <span>
                    <span className="small" style={{ fontWeight: 570 }}>Exclude opted-out contacts</span>
                    <span className="hint" style={{ display: 'block' }}>Strongly recommended. Required for policy-compliant marketing.</span>
                  </span>
                </label>
                {!form.excludeOptedOut && (
                  <div className="badge badge-red mt-2" style={{ display: 'block', padding: '9px 12px', borderRadius: 8, whiteSpace: 'normal', lineHeight: 1.55 }}>
                    Contacts who asked to stop receiving messages will be included. This is not recommended and may violate WhatsApp&apos;s Business Messaging Policy.
                  </div>
                )}
                {form.audienceMode === 'simple' && preview && (
                  <div className="mt-2 small">
                    <strong>{preview.audience.included}</strong> recipients match
                    {preview.audience.excluded > 0 && <span className="muted"> · {preview.audience.excluded} opted-out excluded</span>}
                  </div>
                )}
              </>
            )}

            {step === 2 && (
              <>
                <div className="field mb-2">
                  <label className="label">Message</label>
                  <textarea className="textarea" style={{ minHeight: 150 }} value={form.bodyText}
                    onChange={(e) => setForm({ ...form, bodyText: e.target.value })}
                    placeholder={'Hi {{name}},\n\nOur new collection is live.\n\nShop now: {{product_url}}'} />
                  <div className="row wrap mt-1" style={{ gap: 5 }}>
                    {VARIABLES.map((v) => (
                      <button key={v} type="button" className="badge" style={{ cursor: 'pointer', border: 0 }}
                        onClick={() => setForm({ ...form, bodyText: `${form.bodyText}{{${v}}}` })}>
                        {`{{${v}}}`}
                      </button>
                    ))}
                  </div>
                  {preview?.variables.unknown.length ? (
                    <span className="hint" style={{ color: 'var(--amber)' }}>Unknown variables use a safe fallback: {preview.variables.unknown.join(', ')}</span>
                  ) : <span className="hint">Variables never render as &quot;undefined&quot; — missing values fall back safely.</span>}
                </div>

                <div className="field mb-2">
                  <label className="label">Attach media</label>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <select className="select" style={{ flex: 1, minWidth: 180 }} value={form.mediaAssetId} onChange={(e) => setForm({ ...form, mediaAssetId: e.target.value })}>
                      <option value="">No media</option>
                      {media.data?.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.type})</option>)}
                    </select>
                    <MediaUpload onUploaded={(id) => { media.reload(); setForm({ ...form, mediaAssetId: id }); }} />
                    {selectedProduct?.images[0] && (
                      <button className="btn btn-sm" onClick={async () => {
                        const asset = await api<{ id: string }>('/api/media/library', {
                          method: 'POST', body: JSON.stringify({ name: selectedProduct.name.trim(), url: selectedProduct.images[0].url, type: 'image' }),
                        });
                        media.reload();
                        setForm({ ...form, mediaAssetId: asset.id });
                      }}>Use product image</button>
                    )}
                  </div>
                  <span className="hint">Images up to 5MB, video up to 16MB. Media is uploaded once and reused for every recipient.</span>
                </div>

                <div className="field">
                  <label className="label">Call-to-action link</label>
                  <input className="input" placeholder={selectedProduct?.url ?? 'https://sinzooffcial.com/products/...'}
                    value={form.linkUrl} onChange={(e) => setForm({ ...form, linkUrl: e.target.value })} />
                </div>
              </>
            )}

            {step === 3 && (
              <>
                <div className="field mb-2">
                  <label className="label">When to send</label>
                  <select className="select" value={form.scheduleMode} onChange={(e) => setForm({ ...form, scheduleMode: e.target.value as never })}>
                    <option value="now">Send immediately after confirmation</option>
                    <option value="later">Schedule for a specific date and time</option>
                  </select>
                </div>
                {form.scheduleMode === 'later' && (
                  <div className="grid grid-2 mb-2" style={{ gap: 10 }}>
                    <div className="field"><label className="label">Date</label><input className="input" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></div>
                    <div className="field"><label className="label">Time (Asia/Dhaka)</label><input className="input" type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} /></div>
                  </div>
                )}
                <div className="field mb-2">
                  <label className="label">Repeat</label>
                  <select className="select" value={form.recurrence} onChange={(e) => setForm({ ...form, recurrence: e.target.value })}>
                    <option value="NONE">Do not repeat</option><option value="DAILY">Daily</option><option value="WEEKLY">Weekly</option><option value="MONTHLY">Monthly</option>
                  </select>
                </div>
                <div className="grid grid-2" style={{ gap: 10 }}>
                  <div className="field">
                    <label className="label">Minimum gap between marketing messages</label>
                    <select className="select" value={form.minGapHours} onChange={(e) => setForm({ ...form, minGapHours: Number(e.target.value) })}>
                      {[0, 24, 48, 72, 168].map((h) => <option key={h} value={h}>{h === 0 ? 'No limit' : `${h} hours`}</option>)}
                    </select>
                    <span className="hint">Prevents messaging the same customer too often.</span>
                  </div>
                  <div className="field">
                    <label className="label">Send rate</label>
                    <select className="select" value={form.throttlePerMinute} onChange={(e) => setForm({ ...form, throttlePerMinute: Number(e.target.value) })}>
                      {[6, 12, 20, 30].map((n) => <option key={n} value={n}>{n} messages / minute</option>)}
                    </select>
                    <span className="hint">Queued and rate-controlled; never sent in one burst.</span>
                  </div>
                </div>
              </>
            )}

            {step === 4 && (
              <>
                <Review label="Campaign" value={form.name} />
                <Review label="Category" value={form.type} />
                <Review label="Audience" value={form.audienceMode === 'smart'
                  ? `${audiencePreview?.description || 'Custom rules'} — ${audiencePreview?.eligible ?? 0} eligible recipients`
                  : `${SEGMENTS.find((s) => s.id === form.segment)?.label} — ${preview?.audience.included ?? 0} recipients`} />
                <Review label="Excluded (opted out)" value={String(preview?.audience.excluded ?? 0)} />
                <Review label="Media" value={preview?.media ? `1 ${preview.media.type}` : 'None'} />
                <Review label="Product" value={selectedProduct?.name.trim() ?? 'None'} />
                <Review label="Schedule" value={scheduledAt ? `${scheduledAt.toLocaleString('en-GB')} (Asia/Dhaka)` : 'Immediately'} />
                <Review label="Repeat" value={form.recurrence === 'NONE' ? 'No' : form.recurrence} />
                <Review label="Send rate" value={`${form.throttlePerMinute}/min`} />
                <div className="badge badge-blue mt-2" style={{ display: 'block', padding: '10px 13px', borderRadius: 8, whiteSpace: 'normal', lineHeight: 1.6 }}>
                  Creating the campaign does not send anything. You will see a final safety check with exact recipient counts, then confirm to start sending.
                </div>
              </>
            )}

            <div className="row mt-3" style={{ justifyContent: 'space-between' }}>
              <button className="btn" onClick={() => (step === 0 ? router.push('/campaigns') : setStep(step - 1))} disabled={busy}>
                {step === 0 ? 'Cancel' : 'Back'}
              </button>
              {step < STEPS.length - 1 ? (
                <button className="btn btn-primary" onClick={() => setStep(step + 1)} disabled={!canNext}>Continue</button>
              ) : (
                <div className="row" style={{ gap: 8 }}>
                  <button className="btn" onClick={() => create(false)} disabled={busy}>Save draft</button>
                  <button className="btn btn-primary" onClick={() => create(true)} disabled={busy}>
                    {busy && <span className="spinner" />}Create & review
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="card" style={{ position: 'sticky', top: 76 }}>
          <div className="card-head">
            <div className="card-title">Preview</div>
            {previewing && <span className="spinner" />}
          </div>
          <div className="card-body">
            <div className="wa-preview">
              <div className="wa-bubble">
                {preview?.media?.type === 'image' && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={preview.media.url} alt="" />
                )}
                {preview?.preview || <span style={{ opacity: 0.55 }}>Your message preview appears here…</span>}
                <div className="wa-time">{new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} ✓✓</div>
              </div>
            </div>
            <div className="xs muted mt-2">Rendered with a real contact name and live product data from the SINZO catalog.</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Review({ label, value }: { label: string; value: string }) {
  return (
    <div className="row-between" style={{ padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
      <span className="small muted">{label}</span>
      <span className="small" style={{ fontWeight: 560, textAlign: 'right' }}>{value}</span>
    </div>
  );
}

function MediaUpload({ onUploaded }: { onUploaded: (id: string) => void }) {
  const { push } = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
      {busy && <span className="spinner" />}Upload
      <input type="file" hidden accept="image/*,video/mp4" onChange={async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setBusy(true);
        try {
          const fd = new FormData();
          fd.append('file', file);
          const asset = await api<{ id: string }>('/api/media/upload', { method: 'POST', body: fd });
          onUploaded(asset.id);
          push({ kind: 'success', title: 'Media uploaded' });
        } catch (err) {
          push({ kind: 'error', title: 'Upload failed', msg: err instanceof Error ? err.message : '' });
        } finally { setBusy(false); }
      }} />
    </label>
  );
}
