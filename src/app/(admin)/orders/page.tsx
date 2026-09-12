'use client';
import { useState } from 'react';
import { api, bdt, Empty, ErrorState, Modal, Pagination, Skeleton, STATUS_BADGE, timeAgo, useApi, useToast } from '@/components/ui';

interface Order {
  id: string; orderNumber: string; phone: string; customerName: string | null; status: string;
  paymentMethod: string; total: string; trackingCode: string | null; courier: string | null; placedAt: string;
  items: { id: string; name: string; size: string | null; color: string | null; quantity: number }[];
  customer: { id: string; name: string | null; phone: string };
}
const STATUSES = ['PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURNED'];

export default function OrdersPage() {
  const { push } = useToast();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('ALL');
  const [edit, setEdit] = useState<Order | null>(null);
  const { data, loading, error, reload } = useApi<{ items: Order[]; pages: number; total: number }>(
    `/api/orders?page=${page}&pageSize=25&status=${status}${q ? `&q=${encodeURIComponent(q)}` : ''}`, { deps: [page, q, status] },
  );

  const save = async (patch: Record<string, unknown>) => {
    if (!edit) return;
    try {
      await api(`/api/orders/${edit.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
      push({ kind: 'success', title: 'Order updated' });
      setEdit(null);
      reload();
    } catch (e) {
      push({ kind: 'error', title: 'Update failed', msg: e instanceof Error ? e.message : '' });
    }
  };

  return (
    <div className="content">
      <div className="card">
        <div className="card-head">
          <div><div className="card-title">Orders</div><div className="xs muted">{data ? `${data.total} orders` : '—'}</div></div>
          <div className="row wrap" style={{ gap: 8 }}>
            <input className="input" style={{ width: 190 }} placeholder="Order no. or phone…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
            <select className="select" style={{ width: 150 }} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="ALL">All statuses</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        </div>
        {loading && !data ? <div className="card-body"><Skeleton lines={6} /></div>
          : error ? <ErrorState message={error} onRetry={reload} />
          : (data?.items.length ?? 0) === 0 ? (
            <Empty icon="▢" title="No orders yet" text="Orders placed through WhatsApp conversations or synced from the SINZO store appear here." />
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Order</th><th>Customer</th><th>Items</th><th>Total</th><th>Payment</th><th>Status</th><th>Tracking</th><th>Placed</th><th></th></tr></thead>
                  <tbody>
                    {data!.items.map((o) => (
                      <tr key={o.id}>
                        <td className="mono">#{o.orderNumber}</td>
                        <td>
                          <div style={{ fontWeight: 550 }}>{o.customerName || o.customer.name || 'Unnamed'}</div>
                          <div className="xs muted mono">+{o.phone}</div>
                        </td>
                        <td className="small">
                          {o.items.map((i) => (
                            <div key={i.id} className="truncate" style={{ maxWidth: 200 }}>
                              {i.name.trim()}{i.size ? ` · ${i.size}` : ''}{i.color ? ` · ${i.color}` : ''} ×{i.quantity}
                            </div>
                          ))}
                        </td>
                        <td style={{ fontWeight: 570 }}>{bdt(o.total)}</td>
                        <td><span className="badge">{o.paymentMethod}</span></td>
                        <td><span className={`badge ${STATUS_BADGE[o.status] ?? ''}`}>{o.status}</span></td>
                        <td className="xs mono">{o.trackingCode ?? '—'}</td>
                        <td className="xs muted">{timeAgo(o.placedAt)}</td>
                        <td><button className="btn btn-sm btn-ghost" onClick={() => setEdit(o)}>Edit</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination page={page} pages={data!.pages} onPage={setPage} />
            </>
          )}
      </div>

      {edit && <OrderEdit order={edit} onClose={() => setEdit(null)} onSave={save} />}
    </div>
  );
}

function OrderEdit({ order, onClose, onSave }: { order: Order; onClose: () => void; onSave: (p: Record<string, unknown>) => void }) {
  const [status, setStatus] = useState(order.status);
  const [trackingCode, setTrackingCode] = useState(order.trackingCode ?? '');
  const [courier, setCourier] = useState(order.courier ?? '');
  return (
    <Modal open title={`Order #${order.orderNumber}`} onClose={onClose} width={440}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={() => onSave({ status, trackingCode, courier })}>Save</button></>}>
      <div className="field mb-2">
        <label className="label">Delivery status</label>
        <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <div className="field mb-2"><label className="label">Courier</label><input className="input" value={courier} onChange={(e) => setCourier(e.target.value)} placeholder="Pathao, Steadfast…" /></div>
      <div className="field"><label className="label">Tracking code</label><input className="input" value={trackingCode} onChange={(e) => setTrackingCode(e.target.value)} /></div>
      <p className="xs muted mt-2">The bot reads these fields when a customer asks &quot;amar order koi?&quot;.</p>
    </Modal>
  );
}
