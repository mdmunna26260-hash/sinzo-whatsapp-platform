'use client';
import { useState } from 'react';
import { api, Empty, Skeleton, Switch, useApi, useToast } from '@/components/ui';

const INTENTS = [
  { intent: 'GREETING', name: 'Welcome message', hint: 'Sent when a customer says hello for the first time' },
  { intent: 'PRODUCT', name: 'Product inquiry', hint: 'Bot sends image, price, sizes and colors from the live catalog' },
  { intent: 'PRICE', name: 'Price inquiry', hint: 'Always answered from the synced catalog, never invented' },
  { intent: 'SIZE', name: 'Size inquiry', hint: 'Lists only sizes that are actually in stock' },
  { intent: 'SIZE_CHART', name: 'Size chart request', hint: 'Sends the product-specific size chart image' },
  { intent: 'SIZE_RECOMMEND', name: 'Size recommendation', hint: 'Recommends only sizes available for that product' },
  { intent: 'COLOR', name: 'Color inquiry', hint: 'Lists available color variants' },
  { intent: 'STOCK', name: 'Stock check', hint: 'Checks a specific size/color against variant stock' },
  { intent: 'DELIVERY', name: 'Delivery inquiry', hint: 'Uses the delivery charges configured in Settings' },
  { intent: 'PAYMENT', name: 'Payment inquiry', hint: 'Uses the payment methods configured in Settings' },
  { intent: 'ORDER', name: 'Order intent', hint: 'Collects order details and notifies an agent' },
  { intent: 'TRACKING', name: 'Order tracking', hint: 'Reads live order status from the database' },
  { intent: 'HUMAN', name: 'Human handover', hint: 'Switches the conversation to HUMAN mode' },
  { intent: 'THANKS', name: 'Thanks / closing', hint: 'Short acknowledgement' },
  { intent: 'UNKNOWN', name: 'Fallback', hint: 'Asks a clarifying question instead of guessing' },
];

export default function AutomationPage() {
  const { push } = useToast();
  const { data, loading, reload } = useApi<any[]>('/api/automation');
  const [saving, setSaving] = useState<string | null>(null);

  const save = async (intent: string, patch: Record<string, unknown>) => {
    const meta = INTENTS.find((i) => i.intent === intent)!;
    const existing = data?.find((r) => r.intent === intent);
    setSaving(intent);
    try {
      await api('/api/automation', {
        method: 'POST',
        body: JSON.stringify({
          intent, name: meta.name,
          enabled: existing?.enabled ?? true,
          responseText: existing?.responseText ?? '',
          handover: existing?.handover ?? intent === 'HUMAN',
          sendProduct: existing?.sendProduct ?? false,
          sendSizeChart: existing?.sendSizeChart ?? false,
          ...patch,
        }),
      });
      await reload(true);
      push({ kind: 'success', title: 'Automation rule saved' });
    } catch (e) {
      push({ kind: 'error', title: 'Save failed', msg: e instanceof Error ? e.message : '' });
    } finally { setSaving(null); }
  };

  if (loading && !data) return <div className="content"><div className="card"><div className="card-body"><Skeleton lines={8} /></div></div></div>;

  return (
    <div className="content" style={{ maxWidth: 920 }}>
      <div className="card">
        <div className="card-head">
          <div>
            <div className="card-title">Automated responses</div>
            <div className="xs muted">Custom text overrides the default reply. Product facts always come from the live catalog.</div>
          </div>
        </div>
        <div className="card-body">
          {INTENTS.map((meta) => {
            const rule = data?.find((r) => r.intent === meta.intent);
            const enabled = rule?.enabled ?? true;
            return (
              <div key={meta.intent} style={{ padding: '14px 0', borderBottom: '1px solid var(--border)' }}>
                <div className="row-between wrap mb-1">
                  <div>
                    <div className="row" style={{ gap: 8 }}>
                      <strong className="small">{meta.name}</strong>
                      <span className="badge xs mono">{meta.intent}</span>
                      {rule?.handover && <span className="badge badge-amber xs">Handover</span>}
                    </div>
                    <div className="xs muted">{meta.hint}</div>
                  </div>
                  <div className="row" style={{ gap: 10 }}>
                    {saving === meta.intent && <span className="spinner" />}
                    <Switch checked={enabled} onChange={(v) => save(meta.intent, { enabled: v })} />
                  </div>
                </div>
                {enabled && (
                  <textarea className="textarea" style={{ minHeight: 62 }} defaultValue={rule?.responseText ?? ''}
                    placeholder="Leave empty to use the smart default reply…"
                    onBlur={(e) => { if (e.target.value !== (rule?.responseText ?? '')) save(meta.intent, { responseText: e.target.value }); }} />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
