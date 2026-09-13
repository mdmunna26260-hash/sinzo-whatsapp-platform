'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Empty, ErrorState, Pagination, Skeleton, STATUS_BADGE, timeAgo, useApi } from '@/components/ui';

interface Campaign {
  id: string; name: string; type: string; status: string; bodyText: string; scheduledAt: string | null;
  audienceCount: number; createdAt: string; startedAt: string | null;
  analytics: { audience: number; sent: number; delivered: number; read: number; replied: number; failed: number; optedOut: number } | null;
  media: { url: string; type: string } | null;
  product: { name: string } | null;
  createdBy: { name: string } | null;
}

export default function CampaignsPage() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('ALL');
  const { data, loading, error, reload } = useApi<{ items: Campaign[]; pages: number; total: number }>(
    `/api/campaigns?page=${page}&pageSize=20&status=${status}`, { interval: 15000, deps: [page, status] },
  );
  const { data: dash } = useApi<any>('/api/dashboard', { interval: 30000 });

  const all = data?.items ?? [];
  const agg = all.reduce((a, c) => ({
    sent: a.sent + (c.analytics?.sent ?? 0), delivered: a.delivered + (c.analytics?.delivered ?? 0),
    read: a.read + (c.analytics?.read ?? 0), replied: a.replied + (c.analytics?.replied ?? 0), failed: a.failed + (c.analytics?.failed ?? 0),
  }), { sent: 0, delivered: 0, read: 0, replied: 0, failed: 0 });
  const pct = (n: number) => (agg.sent ? `${Math.round((n / agg.sent) * 100)}%` : '—');

  return (
    <div className="content">
      <div className="grid grid-4 mb-2">
        <Stat label="Active campaigns" value={all.filter((c) => ['RUNNING', 'SCHEDULED'].includes(c.status)).length} meta={`${data?.total ?? 0} total`} />
        <Stat label="Messages sent" value={agg.sent} meta={`${agg.failed} failed`} />
        <Stat label="Delivery rate" value={pct(agg.delivered)} meta={`${agg.delivered} delivered`} />
        <Stat label="Reply rate" value={pct(agg.replied)} meta={`${agg.replied} replies · ${dash?.stats?.optedOut ?? 0} opted out`} />
      </div>

      {/* Website-connected marketing figures (spec §26) */}
      <div className="grid grid-4 mb-2">
        <Stat label="Website customers" value={dash?.stats?.websiteCustomers ?? 0} meta="synced from sinzooffcial.com" />
        <Stat label="Previous customers" value={dash?.stats?.previousCustomers ?? 0} meta="placed at least one order" />
        <Stat label="Orders from campaigns" value={dash?.stats?.campaignOrders ?? 0} meta="reliably attributed only" />
        <Stat label="Campaign revenue" value={`৳${Number(dash?.stats?.campaignRevenue ?? 0).toLocaleString('en-BD')}`} meta="attributed" />
      </div>

      <div className="card">
        <div className="card-head">
          <div className="card-title">Campaigns</div>
          <div className="row wrap" style={{ gap: 8 }}>
            <select className="select" style={{ width: 150 }} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              {['ALL', 'DRAFT', 'SCHEDULED', 'RUNNING', 'PAUSED', 'COMPLETED', 'CANCELLED', 'FAILED'].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <Link className="btn btn-primary" href="/campaigns/new">New campaign</Link>
          </div>
        </div>

        {loading && !data ? <div className="card-body"><Skeleton lines={6} /></div>
          : error ? <ErrorState message={error} onRetry={reload} />
          : all.length === 0 ? (
            <Empty icon="◈" title="No campaigns yet" text="Create a broadcast to reach a segment of your contacts with product drops, restocks and offers."
              action={<Link className="btn btn-primary" href="/campaigns/new">Create campaign</Link>} />
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Campaign</th><th>Status</th><th>Audience</th><th>Sent</th><th>Delivered</th><th>Read</th><th>Replied</th><th>Failed</th><th>When</th><th></th></tr></thead>
                  <tbody>
                    {all.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <div className="row" style={{ gap: 9 }}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            {c.media?.type === 'image' && <img className="thumb" style={{ width: 34, height: 34, borderRadius: 6 }} src={c.media.url} alt="" loading="lazy" />}
                            <div>
                              <div style={{ fontWeight: 570 }}>{c.name}</div>
                              <div className="xs muted truncate" style={{ maxWidth: 260 }}>{c.bodyText.slice(0, 60)}</div>
                            </div>
                          </div>
                        </td>
                        <td><span className={`badge ${STATUS_BADGE[c.status] ?? ''}`}>{c.status}</span></td>
                        <td>{c.analytics?.audience || c.audienceCount}</td>
                        <td>{c.analytics?.sent ?? 0}</td>
                        <td>{c.analytics?.delivered ?? 0}</td>
                        <td>{c.analytics?.read ?? 0}</td>
                        <td>{c.analytics?.replied ?? 0}</td>
                        <td style={{ color: c.analytics?.failed ? 'var(--red)' : undefined }}>{c.analytics?.failed ?? 0}</td>
                        <td className="small muted">{c.scheduledAt ? timeAgo(c.scheduledAt) : timeAgo(c.createdAt)}</td>
                        <td><Link className="btn btn-sm btn-ghost" href={`/campaigns/${c.id}`}>Open</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination page={page} pages={data!.pages} onPage={setPage} />
            </>
          )}
      </div>
    </div>
  );
}

function Stat({ label, value, meta }: { label: string; value: number | string; meta?: string }) {
  return <div className="card stat"><div className="stat-label">{label}</div><div className="stat-value">{value}</div>{meta && <div className="stat-meta">{meta}</div>}</div>;
}
