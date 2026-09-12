'use client';
import Link from 'next/link';
import { bdt, Empty, ErrorState, initials, Skeleton, STATUS_BADGE, timeAgo, useApi } from '@/components/ui';

interface Dash {
  whatsapp: { status: string; phoneNumber: string | null; provider: string; displayName: string | null };
  bot: { enabled: boolean; autoReply: boolean; aiEnabled: boolean };
  stats: Record<string, number>;
  queue: { queued: number; processing: number; failed: number; sentToday: number };
  lastSync: { startedAt: string; status: string; productsSeen: number } | null;
  recentConversations: { id: string; lastMessagePreview: string | null; lastMessageAt: string; mode: string; status: string; unreadCount: number; customer: { name: string | null; phone: string } }[];
}

export default function DashboardPage() {
  const { data, loading, error, reload } = useApi<Dash>('/api/dashboard', { interval: 20000 });

  if (loading && !data) {
    return (
      <div className="content">
        <div className="grid grid-4 mb-2">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="card skeleton sk-card" />)}</div>
        <div className="card"><div className="card-body"><Skeleton lines={5} /></div></div>
      </div>
    );
  }
  if (error || !data) return <div className="content"><ErrorState message={error ?? 'No data'} onRetry={reload} /></div>;

  const { whatsapp: wa, stats, queue, bot } = data;
  const connected = wa.status === 'CONNECTED';

  return (
    <div className="content">
      {/* Connection banner */}
      <div className="card mb-2">
        <div className="card-body row wrap" style={{ justifyContent: 'space-between' }}>
          <div className="row" style={{ gap: 13 }}>
            <div style={{ width: 42, height: 42, borderRadius: 11, display: 'grid', placeItems: 'center', background: connected ? 'var(--green-dim)' : 'var(--red-dim)', color: connected ? 'var(--green)' : 'var(--red)' }}>
              <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.4A10 10 0 1 0 12 2z" />
              </svg>
            </div>
            <div>
              <div className="row" style={{ gap: 8 }}>
                <strong style={{ fontSize: 14.5 }}>WhatsApp</strong>
                <span className={`badge ${STATUS_BADGE[wa.status] ?? ''}`}><span className="dot" />{wa.status.replace('_', ' ')}</span>
              </div>
              <div className="small muted">
                {connected ? `+${wa.phoneNumber} · ${wa.provider === 'CLOUD_API' ? 'Cloud API' : 'Device link'}` : 'Not connected — link a device to start receiving messages'}
              </div>
            </div>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            <span className={`badge ${bot.enabled ? 'badge-green' : 'badge-red'}`}>Bot {bot.enabled ? 'on' : 'off'}</span>
            {bot.aiEnabled && <span className="badge badge-blue">AI assist</span>}
            <Link href="/whatsapp" className="btn btn-primary btn-sm">{connected ? 'Manage' : 'Connect now'}</Link>
          </div>
        </div>
      </div>

      <div className="grid grid-4 mb-2">
        <Stat label="Active conversations" value={stats.activeConversations} meta={`${stats.pendingConversations} unread`} />
        <Stat label="Messages today" value={stats.messagesToday} meta={`${queue.sentToday} sent from queue`} />
        <Stat label="New customers" value={stats.newCustomersToday} meta={`${stats.totalCustomers} total`} />
        <Stat label="Orders today" value={stats.ordersToday} meta={bdt(stats.revenueToday)} />
      </div>

      <div className="grid grid-4 mb-2">
        <Stat label="Needs human" value={stats.humanConversations} meta="conversations in human mode" accent={stats.humanConversations > 0 ? 'amber' : undefined} />
        <Stat label="Queue" value={queue.queued} meta={`${queue.processing} sending · ${queue.failed} failed`} accent={queue.failed > 0 ? 'red' : undefined} />
        <Stat label="Products synced" value={stats.products} meta={data.lastSync ? `Synced ${timeAgo(data.lastSync.startedAt)}` : 'Never synced'} />
        <Stat label="Opted out" value={stats.optedOut} meta={`${stats.campaignsActive} campaigns active`} />
      </div>

      <div className="card">
        <div className="card-head">
          <div className="card-title">Recent conversations</div>
          <Link href="/conversations" className="btn btn-sm">View all</Link>
        </div>
        {data.recentConversations.length === 0 ? (
          <Empty icon="◌" title="No conversations yet" text="Once your WhatsApp number is linked, incoming customer messages will appear here automatically." />
        ) : (
          <div>
            {data.recentConversations.map((c) => (
              <Link key={c.id} href={`/conversations?id=${c.id}`} className="chat-item" style={{ borderBottom: '1px solid var(--border)' }}>
                <div className="avatar">{initials(c.customer.name, c.customer.phone)}</div>
                <div className="chat-meta">
                  <div className="chat-name">
                    {c.customer.name || `+${c.customer.phone}`}
                    {c.mode === 'HUMAN' && <span className="badge badge-amber xs">Human</span>}
                    {c.unreadCount > 0 && <span className="nav-badge">{c.unreadCount}</span>}
                  </div>
                  <div className="chat-preview">{c.lastMessagePreview ?? 'No messages'}</div>
                </div>
                <div className="chat-time">{timeAgo(c.lastMessageAt)}</div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, meta, accent }: { label: string; value: number | string; meta?: string; accent?: 'amber' | 'red' }) {
  return (
    <div className="card stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value" style={accent ? { color: `var(--${accent})` } : undefined}>{value}</div>
      {meta && <div className="stat-meta">{meta}</div>}
    </div>
  );
}
