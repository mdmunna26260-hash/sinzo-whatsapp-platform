'use client';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { api, bdt, clockTime, Empty, initials, Skeleton, STATUS_BADGE, timeAgo, useApi, useToast } from '@/components/ui';

interface ConvListItem {
  id: string; mode: string; status: string; unreadCount: number; lastMessageAt: string; lastMessagePreview: string | null;
  customer: { id: string; name: string | null; phone: string; optedOut: boolean; totalOrders: number; tags: { tag: { name: string; color: string } }[] };
  product: { id: string; name: string } | null;
}
interface Msg {
  id: string; direction: string; kind: string; status: string; body: string | null; mediaUrl: string | null;
  caption: string | null; intent: string | null; isBot: boolean; createdAt: string; error: string | null;
  agent: { name: string } | null;
}
interface ConvDetail {
  id: string; mode: string; status: string; contextSize: string | null; contextColor: string | null; handoverReason: string | null;
  customer: {
    id: string; name: string | null; phone: string; optedOut: boolean; totalOrders: number; totalSpent: string;
    heightCm: number | null; weightKg: number | null; notes: string | null; firstContactAt: string;
    tags: { tag: { name: string } }[];
    orders: { id: string; orderNumber: string; status: string; total: string; items: { name: string }[] }[];
    interests: { product: { name: string; url: string } }[];
  };
  product: { id: string; name: string; price: string; url: string; images: { url: string }[]; variants: { size: string; color: string; stock: number }[] } | null;
}

export default function ConversationsPage() {
  return (
    <Suspense fallback={<div className="content"><Skeleton lines={6} /></div>}>
      <ConversationsInner />
    </Suspense>
  );
}

function ConversationsInner() {
  const params = useSearchParams();
  const router = useRouter();
  const { push } = useToast();
  const [selected, setSelected] = useState<string | null>(params.get('id'));
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('ALL');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  const listUrl = `/api/conversations?pageSize=40${filter !== 'ALL' ? `&${filter === 'UNREAD' ? 'unread=1' : filter === 'HUMAN' ? 'mode=HUMAN' : `status=${filter}`}` : ''}${search ? `&q=${encodeURIComponent(search)}` : ''}`;
  const list = useApi<{ items: ConvListItem[] }>(listUrl, { interval: 10000, deps: [filter, search] });
  const detail = useApi<ConvDetail>(selected ? `/api/conversations/${selected}` : null, { deps: [selected] });
  const messages = useApi<{ items: Msg[] }>(selected ? `/api/conversations/${selected}/messages?pageSize=80&markRead=1` : null, { interval: 5000, deps: [selected] });

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [messages.data?.items.length, selected]);

  const select = (id: string) => {
    setSelected(id);
    router.replace(`/conversations?id=${id}`, { scroll: false });
  };

  const send = async () => {
    if (!draft.trim() || !selected) return;
    setSending(true);
    try {
      await api('/api/messages/send', { method: 'POST', body: JSON.stringify({ conversationId: selected, text: draft.trim() }) });
      setDraft('');
      await Promise.all([messages.reload(true), detail.reload(true), list.reload(true)]);
    } catch (e) {
      push({ kind: 'error', title: 'Message not sent', msg: e instanceof Error ? e.message : 'Unknown error' });
    } finally {
      setSending(false);
    }
  };

  const toggleMode = async () => {
    if (!selected || !detail.data) return;
    const mode = detail.data.mode === 'BOT' ? 'HUMAN' : 'BOT';
    try {
      await api(`/api/conversations/${selected}/mode`, { method: 'POST', body: JSON.stringify({ mode }) });
      push({ kind: 'success', title: `Switched to ${mode} mode`, msg: mode === 'BOT' ? 'The bot will reply automatically again.' : 'Automated replies are paused for this chat.' });
      await Promise.all([detail.reload(true), list.reload(true)]);
    } catch (e) {
      push({ kind: 'error', title: 'Could not switch mode', msg: e instanceof Error ? e.message : '' });
    }
  };

  const items = list.data?.items ?? [];

  return (
    <div className="chat-layout">
      <div className={`chat-list ${selected ? '' : 'mobile-show'}`}>
        <div className="chat-search">
          <input className="input mb-1" placeholder="Search name or number…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="row" style={{ gap: 4, overflowX: 'auto' }}>
            {['ALL', 'UNREAD', 'HUMAN_REQUIRED', 'OPEN'].map((f) => (
              <button key={f} className={`btn btn-sm ${filter === f ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setFilter(f === 'HUMAN_REQUIRED' ? 'HUMAN' : f)}>
                {f === 'HUMAN_REQUIRED' ? 'Human' : f.charAt(0) + f.slice(1).toLowerCase()}
              </button>
            ))}
          </div>
        </div>
        <div className="chat-items">
          {list.loading && !list.data ? (
            <div style={{ padding: 14 }}><Skeleton lines={6} /></div>
          ) : items.length === 0 ? (
            <Empty icon="◌" title="No conversations" text="Incoming WhatsApp messages will appear here." />
          ) : (
            items.map((c) => (
              <div key={c.id} className={`chat-item ${selected === c.id ? 'active' : ''}`} onClick={() => select(c.id)}>
                <div className="avatar">{initials(c.customer.name, c.customer.phone)}</div>
                <div className="chat-meta">
                  <div className="chat-name">
                    <span className="truncate">{c.customer.name || `+${c.customer.phone}`}</span>
                    {c.mode === 'HUMAN' && <span className="badge badge-amber xs">Human</span>}
                    {c.customer.optedOut && <span className="badge badge-red xs">Opted out</span>}
                  </div>
                  <div className="chat-preview">{c.lastMessagePreview ?? '—'}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div className="chat-time">{timeAgo(c.lastMessageAt)}</div>
                  {c.unreadCount > 0 && <span className="nav-badge" style={{ marginTop: 4, display: 'inline-block' }}>{c.unreadCount}</span>}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className={`chat-panel ${selected ? '' : 'mobile-hide'}`} style={{ display: 'flex' }}>
        {!selected ? (
          <div style={{ flex: 1, display: 'grid', placeItems: 'center' }}>
            <Empty icon="✉" title="Select a conversation" text="Choose a customer on the left to view the full chat history, product context and order details." />
          </div>
        ) : (
          <>
            <div className="chat-header">
              <button className="btn btn-ghost btn-sm" onClick={() => { setSelected(null); router.replace('/conversations'); }} style={{ display: 'none' }} />
              <div className="avatar">{initials(detail.data?.customer.name, detail.data?.customer.phone)}</div>
              <div className="flex-1" style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 620, fontSize: 14 }} className="truncate">
                  {detail.data?.customer.name || (detail.data ? `+${detail.data.customer.phone}` : '…')}
                </div>
                <div className="xs muted">
                  {detail.data ? `+${detail.data.customer.phone}` : ''}
                  {detail.data?.product && ` · Discussing ${detail.data.product.name.trim()}`}
                </div>
              </div>
              <div className="row wrap" style={{ gap: 7 }}>
                <span className={`badge ${detail.data?.mode === 'HUMAN' ? 'badge-amber' : 'badge-green'}`}>
                  <span className="dot" />{detail.data?.mode === 'HUMAN' ? 'Human mode' : 'Bot mode'}
                </span>
                <button className="btn btn-sm" onClick={toggleMode}>
                  {detail.data?.mode === 'HUMAN' ? 'Return to bot' : 'Take over'}
                </button>
              </div>
            </div>

            <div className="chat-body" ref={bodyRef}>
              {messages.loading && !messages.data ? (
                <div style={{ padding: 16 }}><Skeleton lines={5} /></div>
              ) : (messages.data?.items.length ?? 0) === 0 ? (
                <Empty icon="◌" title="No messages yet" />
              ) : (
                messages.data!.items.map((m) => (
                  <div key={m.id} className={`bubble ${m.direction === 'INBOUND' ? 'bubble-in' : m.isBot ? 'bubble-out bubble-bot' : 'bubble-out'}`}>
                    {m.mediaUrl && m.kind === 'IMAGE' && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img className="bubble-img" src={m.mediaUrl} alt="attachment" loading="lazy" />
                    )}
                    {m.body || m.caption || <em className="muted">[{m.kind.toLowerCase()}]</em>}
                    <div className="bubble-foot">
                      {m.isBot && <span className="badge xs" style={{ padding: '0 5px' }}>BOT</span>}
                      {m.agent && <span className="xs">{m.agent.name}</span>}
                      {m.intent && m.direction === 'INBOUND' && <span className="xs muted">{m.intent}</span>}
                      <span>{clockTime(m.createdAt)}</span>
                      {m.direction === 'OUTBOUND' && (
                        <span title={m.error ?? m.status} style={{ color: m.status === 'FAILED' ? 'var(--red)' : undefined }}>
                          {m.status === 'PENDING' ? '◌' : m.status === 'FAILED' ? '⚠' : m.status === 'READ' ? '✓✓' : '✓'}
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="chat-compose">
              {detail.data?.mode === 'BOT' && (
                <div className="xs muted mb-1">Bot mode is active — sending a reply switches this chat to human mode.</div>
              )}
              <div className="compose-row">
                <textarea className="textarea" style={{ minHeight: 44, maxHeight: 130 }} rows={1} placeholder="Type a reply…"
                  value={draft} onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
                <button className="btn btn-primary" onClick={send} disabled={sending || !draft.trim()}>
                  {sending ? <span className="spinner" /> : 'Send'}
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {selected && detail.data && (
        <aside className="chat-info">
          <Section title="Customer">
            <Info label="Name" value={detail.data.customer.name ?? '—'} />
            <Info label="Phone" value={`+${detail.data.customer.phone}`} />
            <Info label="First contact" value={timeAgo(detail.data.customer.firstContactAt)} />
            <Info label="Orders" value={String(detail.data.customer.totalOrders)} />
            <Info label="Total spent" value={bdt(detail.data.customer.totalSpent)} />
            {detail.data.customer.heightCm && <Info label="Height" value={`${detail.data.customer.heightCm} cm`} />}
            {detail.data.customer.weightKg && <Info label="Weight" value={`${detail.data.customer.weightKg} kg`} />}
            {detail.data.customer.optedOut && <div className="badge badge-red mt-1">Opted out of marketing</div>}
            <div className="row wrap mt-1" style={{ gap: 5 }}>
              {detail.data.customer.tags.map((t) => <span key={t.tag.name} className="badge xs">{t.tag.name}</span>)}
            </div>
          </Section>

          {detail.data.product && (
            <Section title="Product context">
              <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
                {detail.data.product.images[0] && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img className="thumb" src={detail.data.product.images[0].url} alt="" loading="lazy" />
                )}
                <div className="flex-1">
                  <div className="small" style={{ fontWeight: 600 }}>{detail.data.product.name.trim()}</div>
                  <div className="small muted">{bdt(detail.data.product.price)}</div>
                  <div className="xs muted mt-1">
                    In stock: {detail.data.product.variants.filter((v) => v.stock > 0).map((v) => v.size).filter(Boolean).join(', ') || 'None'}
                  </div>
                </div>
              </div>
            </Section>
          )}

          {detail.data.customer.orders.length > 0 && (
            <Section title="Recent orders">
              {detail.data.customer.orders.map((o) => (
                <div key={o.id} className="row-between" style={{ padding: '6px 0' }}>
                  <div>
                    <div className="small mono">#{o.orderNumber}</div>
                    <div className="xs muted">{o.items.map((i) => i.name.trim()).join(', ').slice(0, 40)}</div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div className="small">{bdt(o.total)}</div>
                    <span className={`badge xs ${STATUS_BADGE[o.status] ?? ''}`}>{o.status}</span>
                  </div>
                </div>
              ))}
            </Section>
          )}

          {detail.data.customer.interests.length > 0 && (
            <Section title="Interested in">
              {detail.data.customer.interests.map((i, idx) => (
                <div key={idx} className="small truncate" style={{ padding: '3px 0' }}>· {i.product.name.trim()}</div>
              ))}
            </Section>
          )}
        </aside>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <div className="nav-label" style={{ padding: '0 0 8px' }}>{title}</div>
      {children}
    </div>
  );
}
function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="row-between" style={{ padding: '4px 0' }}>
      <span className="xs muted">{label}</span>
      <span className="small" style={{ fontWeight: 550, textAlign: 'right' }}>{value}</span>
    </div>
  );
}
