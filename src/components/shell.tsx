'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ToastProvider, api, useToast } from './ui';

type User = { id: string; email: string; name: string; role: string };

const NAV = [
  {
    label: 'Overview',
    items: [
      { href: '/dashboard', name: 'Dashboard', icon: 'M3 12h4l3 8 4-16 3 8h4' },
      { href: '/whatsapp', name: 'WhatsApp', icon: 'M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.4A10 10 0 1 0 12 2z' },
    ],
  },
  {
    label: 'Customer',
    items: [
      { href: '/conversations', name: 'Conversations', icon: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z', badge: 'unread' },
      { href: '/customers', name: 'Customers', icon: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z' },
      { href: '/orders', name: 'Orders', icon: 'M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0' },
    ],
  },
  {
    label: 'Commerce',
    items: [{ href: '/products', name: 'Products', icon: 'M20 7 12 3 4 7m16 0v10l-8 4m8-14-8 4m0 10L4 17V7m8 10V11M4 7l8 4' }],
  },
  {
    label: 'Marketing',
    items: [
      { href: '/campaigns', name: 'Campaigns', icon: 'M3 11v3a1 1 0 0 0 1 1h3l5 4V6L7 10H4a1 1 0 0 0-1 1zM18 8a5 5 0 0 1 0 8' },
      { href: '/contacts', name: 'Contact Import', icon: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3' },
    ],
  },
  {
    label: 'System',
    items: [
      { href: '/automation', name: 'Automation', icon: 'M12 2v4m0 12v4M4.9 4.9l2.9 2.9m8.4 8.4 2.9 2.9M2 12h4m12 0h4M4.9 19.1l2.9-2.9m8.4-8.4 2.9-2.9' },
      { href: '/settings', name: 'Settings', icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 9 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 9a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z' },
    ],
  },
];

function Icon({ d }: { d: string }) {
  return (
    <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

function ShellInner({ user, initialUnread, children }: { user: User; initialUnread: number; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { push } = useToast();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(initialUnread);
  const [live, setLive] = useState(false);
  const esRef = useRef<EventSource | null>(null);

  // Real-time dashboard updates over SSE (no polling).
  useEffect(() => {
    const es = new EventSource('/api/events');
    esRef.current = es;
    es.addEventListener('ready', () => setLive(true));
    es.addEventListener('message', (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      setUnread((u) => u + 1);
      if (!pathname.startsWith('/conversations')) {
        push({ kind: 'info', title: `New message${d.name ? ` from ${d.name}` : ''}`, msg: d.text ?? 'Media message' });
      }
      router.refresh();
    });
    es.addEventListener('connection', () => router.refresh());
    es.onerror = () => setLive(false);
    return () => { es.close(); esRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { if (pathname.startsWith('/conversations')) setUnread(0); }, [pathname]);
  useEffect(() => { setOpen(false); }, [pathname]);

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    router.push('/login');
    router.refresh();
  };

  const title = NAV.flatMap((g) => g.items).find((i) => pathname.startsWith(i.href))?.name ?? 'Dashboard';

  return (
    <div className="shell">
      <div className={`backdrop ${open ? 'show' : ''}`} onClick={() => setOpen(false)} />
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="brand">
          <div className="brand-mark">SZ</div>
          <div>
            <div className="brand-name">SINZO</div>
            <div className="brand-sub">Commerce Platform</div>
          </div>
        </div>
        <nav className="nav">
          {NAV.map((group) => (
            <div className="nav-group" key={group.label}>
              <div className="nav-label">{group.label}</div>
              {group.items.map((item) => (
                <Link key={item.href} href={item.href} className={`nav-item ${pathname.startsWith(item.href) ? 'active' : ''}`}>
                  <Icon d={item.icon} />
                  <span>{item.name}</span>
                  {item.badge === 'unread' && unread > 0 && <span className="nav-badge">{unread > 99 ? '99+' : unread}</span>}
                </Link>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="row" style={{ gap: 9 }}>
            <div className="avatar" style={{ width: 32, height: 32, fontSize: 12 }}>
              {user.name.slice(0, 2).toUpperCase()}
            </div>
            <div className="flex-1" style={{ minWidth: 0 }}>
              <div className="small truncate" style={{ fontWeight: 600 }}>{user.name}</div>
              <div className="xs muted truncate">{user.role}</div>
            </div>
            <button className="btn btn-ghost btn-sm" onClick={logout} title="Sign out" aria-label="Sign out">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
              </svg>
            </button>
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="menu-btn" onClick={() => setOpen(true)} aria-label="Open menu">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M3 12h18M3 6h18M3 18h18" />
            </svg>
          </button>
          <div className="flex-1">
            <div className="page-title">{title}</div>
          </div>
          <span className={`badge ${live ? 'badge-green' : ''}`} title={live ? 'Live updates connected' : 'Reconnecting…'}>
            <span className={`dot ${live ? 'dot-pulse' : ''}`} />{live ? 'Live' : 'Offline'}
          </span>
        </header>
        {children}
      </div>
    </div>
  );
}

export function AdminShell(props: { user: User; initialUnread: number; children: React.ReactNode }) {
  return (
    <ToastProvider>
      <ShellInner {...props} />
    </ToastProvider>
  );
}
