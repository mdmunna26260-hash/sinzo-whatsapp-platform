'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/components/ui';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      router.push('/dashboard');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="row mb-3" style={{ justifyContent: 'center', gap: 12 }}>
          <div className="brand-mark" style={{ width: 42, height: 42, fontSize: 18 }}>SZ</div>
          <div>
            <div className="brand-name" style={{ fontSize: 17 }}>SINZO</div>
            <div className="brand-sub">Commerce Platform</div>
          </div>
        </div>
        <div className="card">
          <div className="card-body">
            <h1 style={{ fontSize: 17, fontWeight: 650, margin: '0 0 4px' }}>Sign in</h1>
            <p className="small muted mb-3" style={{ marginTop: 0 }}>Admin access to the WhatsApp commerce dashboard.</p>
            <form onSubmit={submit}>
              <div className="field mb-2">
                <label className="label" htmlFor="email">Email</label>
                <input id="email" className="input" type="email" required autoComplete="username"
                  value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@sinzo.com" />
              </div>
              <div className="field mb-2">
                <label className="label" htmlFor="password">Password</label>
                <input id="password" className="input" type="password" required autoComplete="current-password"
                  value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
              </div>
              {error && (
                <div className="badge badge-red mb-2" style={{ display: 'flex', padding: '8px 11px', borderRadius: 8, whiteSpace: 'normal' }}>
                  {error}
                </div>
              )}
              <button className="btn btn-primary btn-block btn-lg" type="submit" disabled={busy}>
                {busy && <span className="spinner" />} Sign in
              </button>
            </form>
          </div>
        </div>
        <p className="xs muted center mt-2">Sessions are encrypted and expire after 12 hours.</p>
      </div>
    </div>
  );
}
