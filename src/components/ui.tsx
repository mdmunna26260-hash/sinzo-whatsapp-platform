'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

/* ── Toasts ─────────────────────────────────── */
type Toast = { id: number; kind: 'success' | 'error' | 'info'; title: string; msg?: string };
const ToastCtx = createContext<{ push: (t: Omit<Toast, 'id'>) => void }>({ push: () => {} });
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((t: Omit<Toast, 'id'>) => {
    const id = Date.now() + Math.random();
    setToasts((p) => [...p, { ...t, id }]);
    setTimeout(() => setToasts((p) => p.filter((x) => x.id !== id)), 5000);
  }, []);
  return (
    <ToastCtx.Provider value={{ push }}>
      {children}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>
            <div className="flex-1">
              <div className="toast-title">{t.title}</div>
              {t.msg && <div className="toast-msg">{t.msg}</div>}
            </div>
            <button className="btn-ghost btn btn-sm" onClick={() => setToasts((p) => p.filter((x) => x.id !== t.id))} aria-label="Dismiss">×</button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* ── Data fetching ──────────────────────────── */
export async function api<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { ...(init?.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
    credentials: 'same-origin',
  });
  const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || json.ok === false) throw new Error(json.error || `Request failed (${res.status})`);
  return (json.data ?? json) as T;
}

/** Small polling-free fetch hook with manual refresh + optional interval. */
export function useApi<T>(url: string | null, opts: { interval?: number; deps?: unknown[] } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(!!url);
  const [error, setError] = useState<string | null>(null);
  const urlRef = useRef(url);
  urlRef.current = url;

  const load = useCallback(async (quiet = false) => {
    if (!urlRef.current) return;
    if (!quiet) setLoading(true);
    try {
      setData(await api<T>(urlRef.current));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    if (opts.interval) {
      const t = setInterval(() => void load(true), opts.interval);
      return () => clearInterval(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, ...(opts.deps ?? [])]);

  return { data, loading, error, reload: load, setData };
}

/* ── Presentational ─────────────────────────── */
export function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div>
      {Array.from({ length: lines }).map((_, i) => (
        <div key={i} className="skeleton sk-line" style={{ width: `${100 - i * 12}%` }} />
      ))}
    </div>
  );
}

export function Empty({ icon = '○', title, text, action }: { icon?: string; title: string; text?: string; action?: React.ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <div className="empty-title">{title}</div>
      {text && <div className="empty-text">{text}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="empty">
      <div className="empty-icon" style={{ color: 'var(--red)' }}>!</div>
      <div className="empty-title">Something went wrong</div>
      <div className="empty-text">{message}</div>
      {onRetry && <button className="btn mt-2" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function Modal({ open, title, children, onClose, footer, width }: { open: boolean; title: string; children: React.ReactNode; onClose: () => void; footer?: React.ReactNode; width?: number }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal" style={width ? { maxWidth: width } : undefined} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head"><div className="modal-title">{title}</div></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Confirm({ open, title, message, confirmLabel = 'Confirm', danger, onConfirm, onCancel, busy }: {
  open: boolean; title: string; message: string; confirmLabel?: string; danger?: boolean; onConfirm: () => void; onCancel: () => void; busy?: boolean;
}) {
  return (
    <Modal open={open} title={title} onClose={onCancel} width={420}
      footer={<>
        <button className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
        <button className={danger ? 'btn btn-danger' : 'btn btn-primary'} onClick={onConfirm} disabled={busy}>
          {busy && <span className="spinner" />}{confirmLabel}
        </button>
      </>}>
      <div className="small" style={{ color: 'var(--text-2)', lineHeight: 1.65 }}>{message}</div>
    </Modal>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <label className="row" style={{ cursor: 'pointer', gap: 10 }}>
      <span className="switch">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="switch-slider" />
      </span>
      {label && <span className="small">{label}</span>}
    </label>
  );
}

export function Pagination({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  if (pages <= 1) return null;
  return (
    <div className="row" style={{ justifyContent: 'center', padding: 14, gap: 8 }}>
      <button className="btn btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <span className="small muted">Page {page} of {pages}</span>
      <button className="btn btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
}

/* ── Formatting ─────────────────────────────── */
export const bdt = (n: unknown) => `৳${Number(n ?? 0).toLocaleString('en-BD', { maximumFractionDigits: 0 })}`;
export const initials = (name?: string | null, phone?: string) =>
  (name?.trim()?.split(/\s+/).map((w) => w[0]).slice(0, 2).join('') || phone?.slice(-2) || '?').toUpperCase();

export function timeAgo(date: string | Date | null | undefined) {
  if (!date) return '—';
  const d = typeof date === 'string' ? new Date(date) : date;
  const s = Math.floor((Date.now() - d.getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 604800) return `${Math.floor(s / 86400)}d ago`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
export function clockTime(date: string | Date) {
  return new Date(date).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
export function fullDate(date: string | Date | null | undefined) {
  if (!date) return '—';
  return new Date(date).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export const STATUS_BADGE: Record<string, string> = {
  CONNECTED: 'badge-green', DISCONNECTED: 'badge-red', CONNECTING: 'badge-amber',
  QR_REQUIRED: 'badge-amber', LOGGED_OUT: 'badge-red', ERROR: 'badge-red',
  OPEN: 'badge-blue', PENDING: 'badge-amber', HUMAN_REQUIRED: 'badge-red', RESOLVED: 'badge-green', CLOSED: '',
  DRAFT: '', SCHEDULED: 'badge-blue', RUNNING: 'badge-amber', COMPLETED: 'badge-green', PAUSED: 'badge-amber', CANCELLED: '', FAILED: 'badge-red',
  DELIVERED: 'badge-green', SHIPPED: 'badge-blue', CONFIRMED: 'badge-green', PROCESSING: 'badge-amber', RETURNED: 'badge-red',
};
