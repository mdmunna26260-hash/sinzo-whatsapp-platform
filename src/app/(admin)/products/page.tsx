'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api, bdt, Empty, ErrorState, Modal, Pagination, Skeleton, Skeleton as Sk, timeAgo, useApi, useToast } from '@/components/ui';

interface Variant { id: string; size: string; color: string; stock: number }
interface Product {
  id: string; name: string; slug: string; price: string; comparePrice: string | null; stock: number; inStock: boolean;
  category: string | null; url: string; lastSyncedAt: string;
  images: { url: string }[]; variants: Variant[]; sizeChart: { imageUrl: string | null } | null;
}

export default function ProductsPage() {
  const { push } = useToast();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [chart, setChart] = useState<Product | null>(null);
  const { data, loading, error, reload } = useApi<{ items: Product[]; pages: number; total: number; lastSync: { startedAt: string; status: string } | null }>(
    `/api/products?page=${page}&pageSize=20${q ? `&q=${encodeURIComponent(q)}` : ''}`, { deps: [page, q] },
  );

  const sync = async () => {
    setSyncing(true);
    try {
      const r = await api<{ created: number; updated: number; failed: number; seen: number }>('/api/products/sync', { method: 'POST', body: JSON.stringify({}) });
      push({ kind: r.failed ? 'info' : 'success', title: 'Sync complete', msg: `${r.seen} products · ${r.created} new · ${r.updated} updated${r.failed ? ` · ${r.failed} failed` : ''}` });
      await reload(true);
    } catch (e) {
      push({ kind: 'error', title: 'Sync failed', msg: e instanceof Error ? e.message : '' });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="content">
      <div className="card">
        <div className="card-head">
          <div>
            <div className="card-title">Catalog</div>
            <div className="xs muted">
              {data ? `${data.total} products` : '—'}
              {data?.lastSync && ` · last synced ${timeAgo(data.lastSync.startedAt)}`}
            </div>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            <input className="input" style={{ width: 210 }} placeholder="Search products…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
            <button className="btn btn-primary" onClick={sync} disabled={syncing}>
              {syncing && <span className="spinner" />}Sync from website
            </button>
          </div>
        </div>

        {loading && !data ? (
          <div className="card-body"><Sk lines={7} /></div>
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : (data?.items.length ?? 0) === 0 ? (
          <Empty icon="▤" title="No products yet" text="Run a sync to pull the live SINZO catalog — prices, variants, stock and size charts."
            action={<button className="btn btn-primary" onClick={sync}>Sync now</button>} />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr><th></th><th>Product</th><th>Price</th><th>Sizes in stock</th><th>Colors</th><th>Stock</th><th>Size chart</th><th></th></tr>
                </thead>
                <tbody>
                  {data!.items.map((p) => {
                    const inStockSizes = p.variants.filter((v) => v.stock > 0 && v.size).map((v) => v.size);
                    const outSizes = p.variants.filter((v) => v.stock === 0 && v.size).map((v) => v.size);
                    const colors = [...new Set(p.variants.map((v) => v.color).filter(Boolean))];
                    const disc = p.comparePrice && Number(p.comparePrice) > Number(p.price);
                    return (
                      <tr key={p.id}>
                        <td style={{ width: 54 }}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {p.images[0] ? <img className="thumb" src={p.images[0].url} alt="" loading="lazy" /> : <div className="thumb" />}
                        </td>
                        <td>
                          <div style={{ fontWeight: 580 }}>{p.name.trim()}</div>
                          <div className="xs muted">{p.category ?? '—'} · {p.slug}</div>
                        </td>
                        <td>
                          <div style={{ fontWeight: 580 }}>{bdt(p.price)}</div>
                          {disc && <div className="xs muted" style={{ textDecoration: 'line-through' }}>{bdt(p.comparePrice)}</div>}
                        </td>
                        <td>
                          <div className="small">{inStockSizes.join(', ') || <span className="muted">—</span>}</div>
                          {outSizes.length > 0 && <div className="xs muted">out: {outSizes.join(', ')}</div>}
                        </td>
                        <td className="small">{colors.join(', ') || <span className="muted">—</span>}</td>
                        <td>
                          <span className={`badge ${p.inStock ? 'badge-green' : 'badge-red'}`}>{p.inStock ? `${p.stock}` : 'Sold out'}</span>
                        </td>
                        <td>
                          {p.sizeChart?.imageUrl ? (
                            <button className="btn btn-sm btn-ghost" onClick={() => setChart(p)}>View</button>
                          ) : <span className="xs muted">None</span>}
                        </td>
                        <td>
                          <div className="row" style={{ gap: 5 }}>
                            <Link className="btn btn-sm btn-ghost" href={p.url} target="_blank" rel="noopener">Site</Link>
                            <Link className="btn btn-sm" href={`/campaigns/new?productId=${p.id}`}>Campaign</Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pages={data!.pages} onPage={setPage} />
          </>
        )}
      </div>

      <Modal open={!!chart} title={`${chart?.name.trim() ?? ''} — Size chart`} onClose={() => setChart(null)} width={620}>
        {chart?.sizeChart?.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={chart.sizeChart.imageUrl} alt="Size chart" style={{ width: '100%', borderRadius: 8 }} />
        )}
        <p className="xs muted mt-2">This exact image is what the bot sends when a customer asks &quot;size chart den&quot; while discussing this product.</p>
      </Modal>
    </div>
  );
}
