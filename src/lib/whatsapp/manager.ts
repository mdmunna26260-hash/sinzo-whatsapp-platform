import QRCode from 'qrcode';
import { prisma } from '../prisma';
import { logError, scoped } from '../logger';
import { encrypt } from '../crypto';
import { BaileysAdapter } from './baileys-adapter';
import { CloudApiAdapter } from './cloud-adapter';
import type { AdapterEvent, ConnectionState, OutboundPayload, SendResult, WhatsAppAdapter } from './types';

const log = scoped('wa-manager');

type Bus = (event: AdapterEvent) => void | Promise<void>;

interface ManagerGlobal {
  adapters: Map<string, WhatsAppAdapter>;
  qrCache: Map<string, { qr: string; dataUrl: string; expiresAt: Date }>;
  subscribers: Set<Bus>;
  bootstrapped: boolean;
}

// Survives Next.js HMR and route-module reloads; one transport per process.
const g = globalThis as unknown as { __sinzoWa?: ManagerGlobal };
const store: ManagerGlobal = (g.__sinzoWa ??= {
  adapters: new Map(),
  qrCache: new Map(),
  subscribers: new Set(),
  bootstrapped: false,
});

/** Subscribe to the normalized event stream (used by the bot engine + SSE). */
export function subscribe(fn: Bus): () => void {
  store.subscribers.add(fn);
  return () => store.subscribers.delete(fn);
}

function broadcast(event: AdapterEvent) {
  for (const fn of store.subscribers) {
    void Promise.resolve(fn(event)).catch((e) => logError('wa-manager.subscriber', e, { type: event.type }));
  }
}

export async function listAccounts() {
  await getDefaultAccount();
  const accounts = await prisma.whatsAppAccount.findMany({ where: { isActive: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] });
  return Promise.all(accounts.map((account: { id: string }) => getStatus(account.id)));
}

export async function createQrAccount(label: string) {
  const activeCount = await prisma.whatsAppAccount.count({ where: { isActive: true } });
  return prisma.whatsAppAccount.create({
    data: { label: label.trim(), provider: 'BAILEYS', isDefault: activeCount === 0, isActive: true },
  });
}

export async function setDefaultAccount(accountId: string) {
  await prisma.$transaction([
    prisma.whatsAppAccount.updateMany({ where: { isDefault: true }, data: { isDefault: false } }),
    prisma.whatsAppAccount.update({ where: { id: accountId }, data: { isDefault: true, isActive: true } }),
  ]);
}

export async function getDefaultAccount() {
  let account = await prisma.whatsAppAccount.findFirst({ where: { isDefault: true, isActive: true } });
  account ??= await prisma.whatsAppAccount.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' } });
  if (!account) {
    account = await prisma.whatsAppAccount.create({ data: { label: 'Primary', isDefault: true, provider: 'BAILEYS' } });
    log.info({ accountId: account.id }, 'created default WhatsApp account');
  }
  return account;
}

function buildAdapter(accountId: string, provider: 'BAILEYS' | 'CLOUD_API'): WhatsAppAdapter {
  const adapter = provider === 'CLOUD_API' ? new CloudApiAdapter(accountId) : new BaileysAdapter(accountId);
  adapter.on(async (event) => {
    if (event.type === 'qr') {
      const dataUrl = await QRCode.toDataURL(event.qr, { margin: 1, width: 320, errorCorrectionLevel: 'L' });
      store.qrCache.set(accountId, { qr: event.qr, dataUrl, expiresAt: event.expiresAt });
    }
    if (event.type === 'connected' || event.type === 'logged_out') store.qrCache.delete(accountId);
    broadcast(event);
  });
  return adapter;
}

export async function getAdapter(accountId?: string): Promise<WhatsAppAdapter> {
  const account = accountId ? await prisma.whatsAppAccount.findUniqueOrThrow({ where: { id: accountId } }) : await getDefaultAccount();
  const existing = store.adapters.get(account.id);
  if (existing && existing.provider === account.provider) return existing;
  if (existing) await existing.disconnect().catch(() => {});
  const adapter = buildAdapter(account.id, account.provider);
  store.adapters.set(account.id, adapter);
  return adapter;
}

export function peekAdapter(accountId: string): WhatsAppAdapter | undefined {
  return store.adapters.get(accountId);
}

export async function connectAccount(accountId?: string): Promise<ConnectionState> {
  if (transportDisabled()) {
    throw new Error(
      'WhatsApp linking is disabled on this deployment. The bot runs on your own PC — open the dashboard there to scan the QR code.',
    );
  }
  const adapter = await getAdapter(accountId);
  await adapter.connect();
  return adapter.getState();
}

export async function disconnectAccount(accountId?: string): Promise<void> {
  const account = accountId ? { id: accountId } : await getDefaultAccount();
  const adapter = store.adapters.get(account.id);
  if (adapter) await adapter.disconnect();
}

export async function logoutAccount(accountId?: string): Promise<void> {
  const account = accountId ? { id: accountId } : await getDefaultAccount();
  const adapter = await getAdapter(account.id);
  await adapter.logout();
  store.adapters.delete(account.id);
  store.qrCache.delete(account.id);
}

export async function reconnectAccount(accountId?: string): Promise<ConnectionState> {
  const account = accountId ? { id: accountId } : await getDefaultAccount();
  const existing = store.adapters.get(account.id);
  if (existing) {
    await existing.disconnect().catch(() => {});
    store.adapters.delete(account.id);
  }
  return connectAccount(account.id);
}

export function getQr(accountId: string): { dataUrl: string; expiresAt: Date } | null {
  const entry = store.qrCache.get(accountId);
  if (!entry) return null;
  if (entry.expiresAt.getTime() < Date.now()) {
    store.qrCache.delete(accountId);
    return null;
  }
  return { dataUrl: entry.dataUrl, expiresAt: entry.expiresAt };
}

/** Full status for the dashboard, merging live adapter state with the DB row. */
export async function getStatus(accountId?: string) {
  const account = accountId ? await prisma.whatsAppAccount.findUniqueOrThrow({ where: { id: accountId } }) : await getDefaultAccount();
  const adapter = store.adapters.get(account.id);
  const live = adapter?.getState();
  const qr = getQr(account.id);
  const sessionRows = await prisma.whatsAppSession.count({ where: { accountId: account.id } });

  return {
    accountId: account.id,
    label: account.label,
    isDefault: account.isDefault,
    provider: account.provider,
    status: live?.status ?? account.status,
    phoneNumber: live?.phoneNumber ?? account.phoneNumber,
    displayName: live?.displayName ?? account.displayName,
    deviceName: live?.deviceName ?? account.deviceName,
    platform: live?.platform ?? account.platform,
    lastConnectedAt: account.lastConnectedAt,
    lastDisconnectAt: account.lastDisconnectAt,
    lastError: live?.lastError ?? account.lastError,
    hasSession: sessionRows > 0,
    sessionKeys: sessionRows,
    inMemory: !!adapter,
    qr: qr?.dataUrl ?? null,
    qrExpiresAt: qr?.expiresAt ?? null,
  };
}

export async function sendViaAccount(accountId: string, payload: OutboundPayload): Promise<SendResult> {
  const adapter = await getAdapter(accountId);
  return adapter.send(payload);
}

export async function saveCloudCredentials(accountId: string, creds: { phoneNumberId: string; wabaId?: string; accessToken: string; verifyToken?: string }) {
  await prisma.whatsAppAccount.update({
    where: { id: accountId },
    data: {
      provider: 'CLOUD_API',
      cloudPhoneNumberId: creds.phoneNumberId,
      cloudWabaId: creds.wabaId ?? null,
      cloudTokenEnc: encrypt(creds.accessToken),
      cloudVerifyTokenEnc: creds.verifyToken ? encrypt(creds.verifyToken) : null,
    },
  });
  store.adapters.delete(accountId);
}

/**
 * Restore live sessions after a server restart. Accounts with stored
 * credentials reconnect automatically — no manual restart required.
 */
/**
 * A Baileys session may only be held by ONE process. Serverless platforms boot
 * a fresh instance per request, so every one of them would grab the session and
 * kick the real owner off with "Stream Errored (conflict)". Set
 * WA_TRANSPORT=off wherever the bot itself is not supposed to run.
 */
export function transportDisabled(): boolean {
  if (process.env.WA_TRANSPORT === 'off') return true;
  // Vercel is serverless: never hold a socket there unless explicitly allowed.
  return !!process.env.VERCEL && process.env.WA_TRANSPORT !== 'on';
}

export async function bootstrapConnections(): Promise<void> {
  if (store.bootstrapped) return;
  store.bootstrapped = true;
  if (transportDisabled()) {
    log.info('whatsapp transport disabled here — not restoring the session (another process owns it)');
    return;
  }
  try {
    const accounts = await prisma.whatsAppAccount.findMany({ where: { isActive: true } });
    for (const acc of accounts) {
      const hasSession =
        acc.provider === 'CLOUD_API'
          ? !!acc.cloudTokenEnc
          : (await prisma.whatsAppSession.count({ where: { accountId: acc.id, key: 'creds' } })) > 0;
      if (!hasSession) continue;
      log.info({ accountId: acc.id, provider: acc.provider }, 'restoring session after boot');
      const adapter = await getAdapter(acc.id);
      void adapter.connect().catch((e) => logError('wa-manager.bootstrap', e, { accountId: acc.id }));
    }
  } catch (e) {
    await logError('wa-manager.bootstrap', e);
  }
}

/** Close sockets cleanly so a graceful restart never leaks connections. */
export async function shutdownConnections(): Promise<void> {
  for (const [id, adapter] of store.adapters) {
    try {
      await adapter.disconnect();
    } catch (e) {
      log.warn({ id, err: String(e) }, 'shutdown error');
    }
  }
  store.adapters.clear();
}
