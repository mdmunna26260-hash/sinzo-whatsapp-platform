'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, bdt, Confirm, ErrorState, fullDate, Skeleton, STATUS_BADGE, timeAgo, useApi, useToast } from '@/components/ui';

interface Safety {
  audience: number; excludedOptedOut: number; excludedNoConsent: number; excludedRecentlyMessaged: number; finalRecipients: number;
  mediaCount: number; scheduledAt: string | null; timezone: string; warnings: string[]; canLaunch: boolean;
}

export default function CampaignDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { push } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmLaunch, setConfirmLaunch] = useState(false);
  const campaign = useApi<any>(`/api/campaigns/${id}`, { interval: 8000 });
  const safety = useApi<Safety>(`/api/campaigns/${id}/safety`, { deps: [campaign.data?.status] });

  const duplicate = async () => {
    setBusy('duplicate');
    try {
      const copy = await api<{ id: string }>(`/api/campaigns/${id}/duplicate`, { method: 'POST', body: JSON.stringify({}) });
      push({ kind: 'success', title: 'Draft copied', msg: 'Review the audience and schedule before sending.' });
      router.push(`/campaigns/${copy.id}`);
    } catch (e) {
      push({ kind: 'error', title: 'Could not duplicate campaign', msg: e instanceof Error ? e.message : '' });
    } finally { setBusy(null); }
  };

  const act = async (action: 'launch' | 'pause' | 'resume' | 'cancel') => {
    setBusy(action);
    try {
      await api(`/api/campaigns/${id}/${action}`, { method: 'POST', body: JSON.stringify({}) });
      push({ kind: 'success', title: `Campaign ${action === 'launch' ? 'started' : action + 'd'}` });
      await Promise.all([campaign.reload(true), safety.reload(true)]);
    } catch (e) {
      push({ kind: 'error', title: 'Action failed', msg: e instanceof Error ? e.message : '' });
    } finally { setBusy(null); setConfirmLaunch(false); }
  };

  if (campaign.loading && !campaign.data) return <div className="content"><div className="card"><div className="card-body"><Skeleton lines={8} /></div></div></div>;
  if (campaign.error || !campaign.data) return <div className="content"><ErrorState message={campaign.error ?? 'Not found'} onRetry={campaign.reload} /></div>;

  const c = campaign.data;
  const a = c.analytics ?? { audience: 0, queued: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, optedOut: 0, clicks: 0, orders: 0, revenue: 0 };
  const pct = (n: number) => (a.sent ? Math.round((n / a.sent) * 100) : 0);
  const progress = a.audience ? Math.round(((a.sent + a.failed) / a.audience) * 100) : 0;

  return (
    <div className="content" style={{ maxWidth: 1180 }}>
      <div className="row-between wrap mb-2">
        <div>
          <div className="row" style={{ gap: 10 }}>
            <h1 style={{ fontSize: 19, fontWeight: 660, margin: 0 }}>{c.name}</h1>
            <span className={`badge ${STATUS_BADGE[c.status] ?? ''}`}>{c.status}</span>
            <span className="badge">{c.type}</span>
          </div>
          <div className="xs muted mt-1">
            Created {timeAgo(c.createdAt)}{c.createdBy && ` by ${c.createdBy.name}`}
            {c.scheduledAt && ` · scheduled ${fullDate(c.scheduledAt)} (${c.timezone})`}
          </div>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <Link className="btn btn-ghost" href="/campaigns">Back</Link>
          {c.status !== 'DRAFT' && <a className="btn" href={`/api/campaigns/${id}/report`}>Export report CSV</a>}
          <button className="btn" onClick={duplicate} disabled={!!busy}>Duplicate</button>
          {['DRAFT', 'SCHEDULED'].includes(c.status) && (
            <button className="btn btn-primary" onClick={() => setConfirmLaunch(true)} disabled={!!busy || !safety.data?.canLaunch}>
              {c.scheduledAt && new Date(c.scheduledAt) > new Date() ? 'Confirm schedule' : 'Send campaign'}
            </button>
          )}
          {c.status === 'RUNNING' && <button className="btn" onClick={() => act('pause')} disabled={!!busy}>Pause</button>}
          {c.status === 'PAUSED' && <button className="btn btn-primary" onClick={() => act('resume')} disabled={!!busy}>Resume</button>}
          {['RUNNING', 'PAUSED', 'SCHEDULED'].includes(c.status) && <button className="btn btn-danger" onClick={() => act('cancel')} disabled={!!busy}>Cancel</button>}
        </div>
      </div>

      {/* Safety check */}
      {['DRAFT', 'SCHEDULED'].includes(c.status) && safety.data && (
        <div className="card mb-2">
          <div className="card-head"><div className="card-title">Pre-send safety check</div></div>
          <div className="card-body">
            <div className="grid grid-4 mb-2" style={{ gap: 12 }}>
              <SafetyStat label="Audience" value={safety.data.audience} />
              <SafetyStat label="Excluded (opted out)" value={safety.data.excludedOptedOut} accent="amber" />
              <SafetyStat label="Excluded (no marketing consent)" value={safety.data.excludedNoConsent} accent="amber" />
              <SafetyStat label="Excluded (recently messaged)" value={safety.data.excludedRecentlyMessaged} accent="amber" />
              <SafetyStat label="Final recipients" value={safety.data.finalRecipients} accent="green" />
            </div>
            <div className="small muted">
              Media: {safety.data.mediaCount ? `1 attachment` : 'none'} · Schedule: {safety.data.scheduledAt ? `${fullDate(safety.data.scheduledAt)} (${safety.data.timezone})` : 'immediate'}
            </div>
            {safety.data.warnings.map((w, i) => (
              <div key={i} className="badge badge-amber mt-1" style={{ display: 'block', padding: '8px 11px', borderRadius: 8, whiteSpace: 'normal', lineHeight: 1.55 }}>{w}</div>
            ))}
          </div>
        </div>
      )}

      <div className="grid" style={{ gridTemplateColumns: '1fr 320px', gap: 16, alignItems: 'start' }}>
        <div>
          {c.status !== 'DRAFT' && (
            <div className="card mb-2">
              <div className="card-head">
                <div className="card-title">Analytics</div>
                <span className="small muted">{progress}% processed</span>
              </div>
              <div className="card-body">
                <div className="progress mb-2"><div className="progress-bar" style={{ width: `${progress}%` }} /></div>
                <div className="grid grid-4" style={{ gap: 12 }}>
                  <SafetyStat label="Audience" value={a.audience} />
                  <SafetyStat label="Queued" value={a.queued} />
                  <SafetyStat label="Sent" value={a.sent} />
                  <SafetyStat label="Delivered" value={a.delivered} meta={`${pct(a.delivered)}%`} />
                  <SafetyStat label="Read" value={a.read} meta={`${pct(a.read)}%`} />
                  <SafetyStat label="Replied" value={a.replied} meta={`${pct(a.replied)}%`} accent="green" />
                  <SafetyStat label="Failed" value={a.failed} accent={a.failed ? 'red' : undefined} />
                  <SafetyStat label="Opted out" value={a.optedOut} />
                  <SafetyStat label="Link clicks" value={a.clicks ?? 0} />
                  <SafetyStat label="Orders" value={a.orders ?? 0} accent={(a.orders ?? 0) > 0 ? 'green' : undefined} />
                  <SafetyStat label="Revenue" value={bdt(a.revenue ?? 0)} accent={Number(a.revenue ?? 0) > 0 ? 'green' : undefined} />
                </div>
                <div className="xs muted mt-1">
                  Orders and revenue only count website orders that could be reliably traced to this campaign.
                </div>
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-head"><div className="card-title">Recipients</div></div>
            {(c.messages?.length ?? 0) === 0 ? (
              <div className="empty"><div className="empty-title">Not queued yet</div><div className="empty-text">Recipients appear once the campaign starts sending.</div></div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Contact</th><th>Status</th><th>Sent</th><th>Delivered</th><th>Read</th><th>Error</th></tr></thead>
                  <tbody>
                    {c.messages.map((m: any) => (
                      <tr key={m.id}>
                        <td>
                          <div style={{ fontWeight: 550 }}>{m.customer.name || 'Unnamed'}</div>
                          <div className="xs muted mono">+{m.phone}</div>
                        </td>
                        <td><span className={`badge ${m.status === 'FAILED' ? 'badge-red' : m.status === 'REPLIED' ? 'badge-green' : m.status === 'QUEUED' ? '' : 'badge-blue'}`}>{m.status}</span></td>
                        <td className="xs muted">{m.sentAt ? timeAgo(m.sentAt) : '—'}</td>
                        <td className="xs muted">{m.deliveredAt ? timeAgo(m.deliveredAt) : '—'}</td>
                        <td className="xs muted">{m.readAt ? timeAgo(m.readAt) : '—'}</td>
                        <td className="xs" style={{ color: 'var(--red)', maxWidth: 180 }}>{m.error ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="card" style={{ position: 'sticky', top: 76 }}>
          <div className="card-head"><div className="card-title">Message</div></div>
          <div className="card-body">
            <div className="wa-preview">
              <div className="wa-bubble">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {c.media?.type === 'image' && <img src={c.media.url} alt="" />}
                {c.messages?.[0]?.renderedBody ?? c.bodyText}
                <div className="wa-time">✓✓</div>
              </div>
            </div>
            {c.product && <div className="xs muted mt-2">Linked product: {c.product.name.trim()}</div>}
            {c.linkUrl && <div className="xs muted truncate">Link: {c.linkUrl}</div>}
          </div>
        </div>
      </div>

      <Confirm open={confirmLaunch} title="Send this campaign?" confirmLabel="Confirm and send" busy={busy === 'launch'}
        message={`${safety.data?.finalRecipients ?? 0} contacts will receive this message${safety.data?.excludedOptedOut ? `, ${safety.data.excludedOptedOut} opted-out contacts are excluded` : ''}. Messages are queued and sent at a controlled rate — you can pause at any time.`}
        onConfirm={() => act('launch')} onCancel={() => setConfirmLaunch(false)} />
    </div>
  );
}

function SafetyStat({ label, value, meta, accent }: { label: string; value: number | string; meta?: string; accent?: string }) {
  return (
    <div>
      <div className="stat-label">{label}</div>
      <div style={{ fontSize: 21, fontWeight: 680, letterSpacing: '-0.5px', color: accent ? `var(--${accent})` : undefined }}>{value}</div>
      {meta && <div className="xs muted">{meta}</div>}
    </div>
  );
}
