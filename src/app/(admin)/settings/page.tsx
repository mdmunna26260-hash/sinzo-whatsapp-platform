'use client';
import { useEffect, useState } from 'react';
import { api, Skeleton, Switch, useApi, useToast } from '@/components/ui';

export default function SettingsPage() {
  const { push } = useToast();
  const { data, loading, reload } = useApi<any>('/api/settings');
  const [form, setForm] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const health = useApi<any>('/api/health', { interval: 15000 });

  useEffect(() => { if (data) setForm(data); }, [data]);

  const save = async () => {
    setBusy(true);
    try {
      const { botEnabled, autoReplyEnabled, aiEnabled, aiReplyEnabled, messageDelayMs, businessHoursEnabled, businessHoursStart,
        businessHoursEnd, timezone, awayMessage, deliveryInsideDhaka, deliveryOutsideDhaka, freeDeliveryOver,
        paymentMethods, returnPolicy, storeUrl, maxOutboundPerMinute } = form;
      await api('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          botEnabled, autoReplyEnabled, aiEnabled, aiReplyEnabled, messageDelayMs: Number(messageDelayMs),
          businessHoursEnabled, businessHoursStart, businessHoursEnd, timezone, awayMessage,
          deliveryInsideDhaka: Number(deliveryInsideDhaka), deliveryOutsideDhaka: Number(deliveryOutsideDhaka),
          freeDeliveryOver: Number(freeDeliveryOver), paymentMethods, returnPolicy, storeUrl,
          maxOutboundPerMinute: Number(maxOutboundPerMinute),
        }),
      });
      push({ kind: 'success', title: 'Settings saved' });
      reload();
    } catch (e) {
      push({ kind: 'error', title: 'Save failed', msg: e instanceof Error ? e.message : '' });
    } finally { setBusy(false); }
  };

  if (loading || !form) return <div className="content"><div className="card"><div className="card-body"><Skeleton lines={8} /></div></div></div>;
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });

  return (
    <div className="content" style={{ maxWidth: 900 }}>
      <div className="card mb-2">
        <div className="card-head"><div className="card-title">System health</div></div>
        <div className="card-body">
          <div className="grid grid-4" style={{ gap: 12 }}>
            {health.data && Object.entries(health.data.checks as Record<string, string>).map(([k, v]) => (
              <div key={k}>
                <div className="stat-label">{k}</div>
                <span className={`badge ${['ok', 'CONNECTED', 'running'].includes(v) ? 'badge-green' : v === 'down' ? 'badge-red' : 'badge-amber'}`}>
                  <span className="dot" />{v}
                </span>
              </div>
            ))}
          </div>
          <div className="xs muted mt-2">
            Uptime {health.data?.uptimeSeconds ?? 0}s · health endpoint: <span className="mono">/health</span>
          </div>
        </div>
      </div>

      <div className="card mb-2">
        <div className="card-head"><div className="card-title">Bot</div></div>
        <div className="card-body">
          <Toggle label="Bot enabled" hint="Master switch for all automated replies" checked={form.botEnabled} onChange={(v) => set('botEnabled', v)} />
          <Toggle label="Auto reply" hint="Respond automatically to incoming customer messages" checked={form.autoReplyEnabled} onChange={(v) => set('autoReplyEnabled', v)} />
          <Toggle label="AI understanding" hint="Use an LLM only for low-confidence messages. Prices, stock and orders always come from the database." checked={form.aiEnabled} onChange={(v) => set('aiEnabled', v)} />
          <Toggle label="Gemini customer replies" hint="Let Gemini rewrite database-grounded replies in natural Bangla/Banglish. If Gemini fails or changes key facts, the deterministic reply is sent instead." checked={form.aiReplyEnabled} onChange={(v) => set('aiReplyEnabled', v)} />
          {form.ai && (
            <div className="mt-1">
              {form.ai.provider === 'none' || !form.ai.keyPresent ? (
                <div className="badge badge-amber" style={{ display: 'block', padding: '9px 12px', borderRadius: 8, whiteSpace: 'normal', lineHeight: 1.55 }}>
                  No AI provider configured. The Bangla/Banglish rule engine handles every message on its own.
                  To enable Gemini, set <span className="mono">AI_PROVIDER=gemini</span> and <span className="mono">AI_API_KEY</span> in your environment, then redeploy.
                </div>
              ) : (
                <div className="row wrap" style={{ gap: 6 }}>
                  <span className="badge badge-green"><span className="dot" />{form.ai.provider}</span>
                  <span className="badge mono">{form.ai.model}</span>
                  {!form.aiEnabled && <span className="badge">configured but off</span>}
                </div>
              )}
            </div>
          )}
          <div className="grid grid-2 mt-2" style={{ gap: 12 }}>
            <Num label="Typing delay (ms)" hint="Pause before each bot reply" value={form.messageDelayMs} onChange={(v) => set('messageDelayMs', v)} />
            <Num label="Max outbound / minute" hint="Global send rate cap across bot and campaigns" value={form.maxOutboundPerMinute} onChange={(v) => set('maxOutboundPerMinute', v)} />
          </div>
        </div>
      </div>

      <div className="card mb-2">
        <div className="card-head"><div className="card-title">Business hours</div></div>
        <div className="card-body">
          <Toggle label="Enforce business hours" hint="Outside these hours the bot sends the away message instead" checked={form.businessHoursEnabled} onChange={(v) => set('businessHoursEnabled', v)} />
          <div className="grid grid-3 mt-2" style={{ gap: 12 }}>
            <Field label="Opens" type="time" value={form.businessHoursStart} onChange={(v) => set('businessHoursStart', v)} />
            <Field label="Closes" type="time" value={form.businessHoursEnd} onChange={(v) => set('businessHoursEnd', v)} />
            <Field label="Timezone" value={form.timezone} onChange={(v) => set('timezone', v)} />
          </div>
          <div className="field mt-2">
            <label className="label">Away message</label>
            <textarea className="textarea" value={form.awayMessage} onChange={(e) => set('awayMessage', e.target.value)} />
          </div>
        </div>
      </div>

      <div className="card mb-2">
        <div className="card-head"><div className="card-title">Commerce information</div></div>
        <div className="card-body">
          <p className="xs muted mt-0 mb-2">These values are what the bot quotes for delivery and payment questions.</p>
          <div className="grid grid-3" style={{ gap: 12 }}>
            <Num label="Delivery inside Dhaka (৳)" value={form.deliveryInsideDhaka} onChange={(v) => set('deliveryInsideDhaka', v)} />
            <Num label="Delivery outside Dhaka (৳)" value={form.deliveryOutsideDhaka} onChange={(v) => set('deliveryOutsideDhaka', v)} />
            <Num label="Free delivery over (৳)" value={form.freeDeliveryOver} onChange={(v) => set('freeDeliveryOver', v)} />
          </div>
          <div className="grid grid-2 mt-2" style={{ gap: 12 }}>
            <Field label="Payment methods" value={form.paymentMethods} onChange={(v) => set('paymentMethods', v)} />
            <Field label="Return policy" value={form.returnPolicy} onChange={(v) => set('returnPolicy', v)} />
          </div>
          <div className="field mt-2"><label className="label">Store URL</label><input className="input" value={form.storeUrl} onChange={(e) => set('storeUrl', e.target.value)} /></div>
        </div>
      </div>

      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn btn-primary btn-lg" onClick={save} disabled={busy}>{busy && <span className="spinner" />}Save settings</button>
      </div>
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="row-between" style={{ padding: '9px 0', borderBottom: '1px solid var(--border)' }}>
      <div style={{ paddingRight: 16 }}>
        <div className="small" style={{ fontWeight: 570 }}>{label}</div>
        <div className="xs muted">{hint}</div>
      </div>
      <Switch checked={!!checked} onChange={onChange} />
    </div>
  );
}
function Field({ label, value, onChange, type = 'text' }: { label: string; value: string; onChange: (v: string) => void; type?: string }) {
  return <div className="field"><label className="label">{label}</label><input className="input" type={type} value={value ?? ''} onChange={(e) => onChange(e.target.value)} /></div>;
}
function Num({ label, hint, value, onChange }: { label: string; hint?: string; value: number; onChange: (v: number) => void }) {
  return (
    <div className="field">
      <label className="label">{label}</label>
      <input className="input" type="number" value={value ?? 0} onChange={(e) => onChange(Number(e.target.value))} />
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}
