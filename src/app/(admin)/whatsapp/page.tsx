'use client';
import { useState } from 'react';
import { api, Confirm, ErrorState, fullDate, Modal, Skeleton, STATUS_BADGE, timeAgo, useApi, useToast } from '@/components/ui';

interface Status {
  accountId: string; label: string; provider: string; status: string;
  phoneNumber: string | null; displayName: string | null; deviceName: string | null; platform: string | null;
  lastConnectedAt: string | null; lastDisconnectAt: string | null; lastError: string | null;
  hasSession: boolean; sessionKeys: number; qr: string | null; qrExpiresAt: string | null;
}

export default function WhatsAppPage() {
  const { push } = useToast();
  // Poll faster while a QR is pending so the code refreshes before it expires.
  const { data, loading, error, reload } = useApi<Status>('/api/whatsapp/status', { interval: 3000 });
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [cloudOpen, setCloudOpen] = useState(false);

  const act = async (action: 'connect' | 'reconnect' | 'logout') => {
    setBusy(action);
    try {
      await api(`/api/whatsapp/${action}`, { method: 'POST', body: JSON.stringify({}) });
      push({ kind: 'success', title: action === 'logout' ? 'Device unlinked' : 'Session initializing', msg: action === 'logout' ? 'Session credentials were removed.' : 'Scan the QR code if one appears.' });
      await reload(true);
    } catch (e) {
      push({ kind: 'error', title: 'Action failed', msg: e instanceof Error ? e.message : 'Unknown error' });
    } finally {
      setBusy(null);
      setConfirmLogout(false);
    }
  };

  if (loading && !data) return <div className="content"><div className="card"><div className="card-body"><Skeleton lines={6} /></div></div></div>;
  if (error || !data) return <div className="content"><ErrorState message={error ?? 'Unavailable'} onRetry={reload} /></div>;

  const connected = data.status === 'CONNECTED';
  const needsQr = data.status === 'QR_REQUIRED' || (!connected && !!data.qr);

  return (
    <div className="content">
      <div className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <div className="card-title">Connection</div>
            <span className={`badge ${STATUS_BADGE[data.status] ?? ''}`}><span className={`dot ${connected ? 'dot-pulse' : ''}`} />{data.status.replace('_', ' ')}</span>
          </div>
          <div className="card-body">
            <Row label="Provider" value={data.provider === 'CLOUD_API' ? 'Meta Cloud API (official)' : 'WhatsApp Web device link'} />
            <Row label="Phone number" value={data.phoneNumber ? `+${data.phoneNumber}` : '—'} />
            <Row label="Display name" value={data.displayName ?? '—'} />
            <Row label="Device" value={data.deviceName ?? '—'} />
            <Row label="Last connected" value={data.lastConnectedAt ? `${fullDate(data.lastConnectedAt)} (${timeAgo(data.lastConnectedAt)})` : 'Never'} />
            <Row label="Session stored" value={data.hasSession ? `Yes — ${data.sessionKeys} encrypted keys` : 'No'} />
            {data.lastError && (
              <div className="badge badge-red mt-2" style={{ display: 'block', padding: '9px 12px', borderRadius: 8, whiteSpace: 'normal', lineHeight: 1.5 }}>
                {data.lastError}
              </div>
            )}
            <div className="divider" />
            <div className="row wrap" style={{ gap: 8 }}>
              {!connected && (
                <button className="btn btn-primary" onClick={() => act('connect')} disabled={!!busy}>
                  {busy === 'connect' && <span className="spinner" />}Connect / Show QR
                </button>
              )}
              <button className="btn" onClick={() => act('reconnect')} disabled={!!busy}>
                {busy === 'reconnect' && <span className="spinner" />}Reconnect
              </button>
              <button className="btn btn-danger" onClick={() => setConfirmLogout(true)} disabled={!!busy || (!data.hasSession && !connected)}>
                Logout device
              </button>
              <button className="btn btn-ghost" onClick={() => setCloudOpen(true)}>Use official API</button>
            </div>
            <p className="xs muted mt-2" style={{ lineHeight: 1.6 }}>
              Sessions are AES-256-GCM encrypted in PostgreSQL, survive server restarts and reconnect automatically with exponential backoff.
            </p>
          </div>
        </div>

        <div className="card">
          <div className="card-head"><div className="card-title">Device linking</div></div>
          <div className="card-body center">
            {connected ? (
              <div style={{ padding: '26px 0' }}>
                <div style={{ fontSize: 40, marginBottom: 10 }}>✓</div>
                <div style={{ fontWeight: 650, fontSize: 15 }}>Device linked</div>
                <div className="small muted mt-1">+{data.phoneNumber} is online and receiving messages.</div>
              </div>
            ) : needsQr && data.qr ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <div className="qr-frame"><img src={data.qr} alt="WhatsApp linking QR code" /></div>
                <div className="small muted mt-2" style={{ lineHeight: 1.7 }}>
                  WhatsApp → <strong>Settings</strong> → <strong>Linked devices</strong> → <strong>Link a device</strong>
                </div>
                <div className="xs muted mt-1">QR refreshes automatically when it expires.</div>
              </>
            ) : data.status === 'CONNECTING' ? (
              <div style={{ padding: '40px 0' }}>
                <div className="spinner" style={{ margin: '0 auto', width: 26, height: 26 }} />
                <div className="small muted mt-2">Initializing session…</div>
              </div>
            ) : (
              <div style={{ padding: '34px 0' }}>
                <div className="empty-icon">▢</div>
                <div className="empty-title">No active QR</div>
                <div className="empty-text">Press “Connect / Show QR” to generate a linking code.</div>
              </div>
            )}
          </div>
        </div>
      </div>

      <Confirm open={confirmLogout} title="Unlink this device?" danger confirmLabel="Unlink" busy={busy === 'logout'}
        message="This deletes the stored session credentials. The bot stops sending and receiving until a new device is linked by scanning a QR code."
        onConfirm={() => act('logout')} onCancel={() => setConfirmLogout(false)} />

      <CloudModal open={cloudOpen} onClose={() => setCloudOpen(false)} onSaved={reload} />
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="row-between" style={{ padding: '7px 0', borderBottom: '1px solid var(--border)' }}>
      <span className="small muted">{label}</span>
      <span className="small" style={{ fontWeight: 550, textAlign: 'right' }}>{value}</span>
    </div>
  );
}

function CloudModal({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const { push } = useToast();
  const [form, setForm] = useState({ phoneNumberId: '', wabaId: '', accessToken: '', verifyToken: '' });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api('/api/whatsapp/cloud', { method: 'POST', body: JSON.stringify(form) });
      push({ kind: 'success', title: 'Cloud API configured', msg: 'Credentials stored encrypted; verifying connection.' });
      onSaved();
      onClose();
    } catch (e) {
      push({ kind: 'error', title: 'Could not save', msg: e instanceof Error ? e.message : 'Unknown error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} title="Official WhatsApp Cloud API" onClose={onClose} width={520}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={busy || !form.phoneNumberId || !form.accessToken}>{busy && <span className="spinner" />}Save & connect</button></>}>
      <p className="small muted mb-2" style={{ marginTop: 0, lineHeight: 1.6 }}>
        For commercial bulk messaging, Meta&apos;s official API with approved templates is the compliant route. Credentials are encrypted at rest and never exposed to the browser.
      </p>
      {([['phoneNumberId', 'Phone Number ID', 'From Meta Business → WhatsApp → API Setup'],
         ['wabaId', 'WhatsApp Business Account ID', 'Optional'],
         ['accessToken', 'Permanent access token', 'System user token with whatsapp_business_messaging'],
         ['verifyToken', 'Webhook verify token', 'Any string; enter the same value in Meta']] as const).map(([key, label, hint]) => (
        <div className="field mb-2" key={key}>
          <label className="label">{label}</label>
          <input className="input" type={key.includes('Token') ? 'password' : 'text'} value={form[key]}
            onChange={(e) => setForm({ ...form, [key]: e.target.value })} placeholder={hint} />
          <span className="hint">{hint}</span>
        </div>
      ))}
      <div className="badge badge-blue" style={{ display: 'block', padding: '9px 12px', borderRadius: 8, whiteSpace: 'normal', lineHeight: 1.55 }}>
        Webhook URL: <span className="mono">{typeof window !== 'undefined' ? window.location.origin : ''}/api/whatsapp/webhook</span>
      </div>
    </Modal>
  );
}
