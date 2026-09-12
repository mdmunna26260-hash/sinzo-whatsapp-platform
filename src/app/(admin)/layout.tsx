import { redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { AdminShell } from '@/components/shell';

export const dynamic = 'force-dynamic';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect('/login');
  const unread = await prisma.conversation.count({ where: { unreadCount: { gt: 0 } } }).catch(() => 0);
  return <AdminShell user={user} initialUnread={unread}>{children}</AdminShell>;
}
