import { Boom } from '@hapi/boom';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  type WASocket,
  type proto,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { prisma } from '../prisma';
import { logError, scoped } from '../logger';
import { fromJid, isGroupJid, isStatusJid, toJid } from '../phone';
import { usePostgresAuthState } from './auth-store';
import type { AdapterEvent, AdapterListener, ConnectionState, InboundMessage, OutboundPayload, SendResult, WhatsAppAdapter } from './types';
import { saveInboundMedia } from './media';

const log = scoped('baileys');
const QR_TTL_MS = 60_000;

/** WhatsApp Web multi-device transport. Isolated behind WhatsAppAdapter. */
export class BaileysAdapter implements WhatsAppAdapter {
  readonly provider = 'BAILEYS' as const;
  private sock: WASocket | null = null;
  private listeners = new Set<AdapterListener>();
  private state: ConnectionState;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private connecting = false;
  private saveCreds: (() => Promise<void>) | null = null;
  private clearAuth: (() => Promise<void>) | null = null;

  constructor(readonly accountId: string) {
    this.state = { accountId, status: 'DISCONNECTED' };
  }

  on(listener: AdapterListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: AdapterEvent) {
    for (const l of this.listeners) {
      void Promise.resolve(l(event)).catch((e) => logError('baileys.listener', e, { accountId: this.accountId, type: event.type }));
    }
  }

  getState(): ConnectionState {
    return { ...this.state };
  }

  private async persist(data: Parameters<typeof prisma.whatsAppAccount.update>[0]['data']) {
    try {
      await prisma.whatsAppAccount.update({ where: { id: this.accountId }, data });
    } catch (e) {
      await logError('baileys.persist', e, { accountId: this.accountId });
    }
  }

  async connect(): Promise<void> {
    if (this.connecting || this.sock) return;
    this.connecting = true;
    this.stopping = false;
    try {
      const { state, saveCreds, clear } = await usePostgresAuthState(this.accountId);
      this.saveCreds = saveCreds;
      this.clearAuth = clear;
      const { version } = await fetchLatestBaileysVersion();

      this.state.status = 'CONNECTING';
      await this.persist({ status: 'CONNECTING', lastError: null });

      this.sock = makeWASocket({
        version,
        auth: state,
        // Baileys is chatty; keep its own logs quiet and use our structured logger.
        logger: pino({ level: 'silent' }) as any,
        printQRInTerminal: false,
        browser: ['SINZO Commerce', 'Chrome', '121.0.0'],
        syncFullHistory: false, // keep memory small on a modest VPS
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: true,
        retryRequestDelayMs: 1500,
        connectTimeoutMs: 45_000,
        keepAliveIntervalMs: 25_000,
      });

      this.sock.ev.on('creds.update', () => void saveCreds().catch((e) => logError('baileys.saveCreds', e)));
      this.sock.ev.on('connection.update', (u) => void this.onConnectionUpdate(u));
      this.sock.ev.on('messages.upsert', (m) => void this.onMessages(m));
      this.sock.ev.on('messages.update', (updates) => void this.onStatusUpdates(updates));
    } catch (e) {
      await logError('baileys.connect', e, { accountId: this.accountId });
      this.state.status = 'ERROR';
      this.state.lastError = e instanceof Error ? e.message : String(e);
      await this.persist({ status: 'ERROR', lastError: this.state.lastError });
      this.emit({ type: 'error', accountId: this.accountId, error: this.state.lastError });
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private async onConnectionUpdate(u: { connection?: string; lastDisconnect?: { error?: Error }; qr?: string }) {
    const { connection, lastDisconnect, qr } = u;

    if (qr) {
      const expiresAt = new Date(Date.now() + QR_TTL_MS);
      this.state = { ...this.state, status: 'QR_REQUIRED', qr, qrExpiresAt: expiresAt };
      await this.persist({ status: 'QR_REQUIRED', qrExpiresAt: expiresAt });
      this.emit({ type: 'qr', accountId: this.accountId, qr, expiresAt });
      log.info({ accountId: this.accountId }, 'QR issued');
    }

    if (connection === 'open') {
      this.reconnectAttempts = 0;
      const me = this.sock?.user;
      const phone = me?.id ? fromJid(me.id) : null;
      this.state = {
        ...this.state,
        status: 'CONNECTED',
        qr: null,
        qrExpiresAt: null,
        phoneNumber: phone,
        displayName: me?.name ?? null,
        deviceName: 'SINZO Commerce (Chrome)',
        platform: 'whatsapp-web',
        lastConnectedAt: new Date(),
        lastError: null,
      };
      await this.persist({
        status: 'CONNECTED',
        phoneNumber: phone,
        displayName: me?.name ?? null,
        deviceName: 'SINZO Commerce (Chrome)',
        platform: 'whatsapp-web',
        lastConnectedAt: new Date(),
        qrExpiresAt: null,
        lastError: null,
      });
      this.emit({ type: 'connected', accountId: this.accountId, phoneNumber: phone ?? '', displayName: me?.name ?? null, platform: 'whatsapp-web' });
      log.info({ accountId: this.accountId, phone }, 'whatsapp connected');
    }

    if (connection === 'close') {
      const boom = lastDisconnect?.error as Boom | undefined;
      const code = boom?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut;
      const reason = boom?.message ?? 'connection closed';

      this.sock = null;
      this.state.qr = null;

      if (loggedOut) {
        // Credentials are dead: wipe them so the next connect issues a fresh QR.
        this.state.status = 'LOGGED_OUT';
        await this.clearAuth?.();
        await this.persist({ status: 'LOGGED_OUT', phoneNumber: null, lastDisconnectAt: new Date(), lastError: 'Logged out from phone' });
        this.emit({ type: 'logged_out', accountId: this.accountId });
        log.warn({ accountId: this.accountId }, 'session logged out');
        return;
      }

      const willReconnect = !this.stopping;
      this.state.status = 'DISCONNECTED';
      await this.persist({ status: 'DISCONNECTED', lastDisconnectAt: new Date(), lastError: reason.slice(0, 500) });
      this.emit({ type: 'disconnected', accountId: this.accountId, reason, willReconnect });
      if (willReconnect) this.scheduleReconnect();
    }
  }

  /** Exponential backoff with jitter, capped at 60s — never a tight reconnect loop. */
  private scheduleReconnect() {
    if (this.stopping || this.reconnectTimer) return;
    this.reconnectAttempts++;
    const base = Math.min(60_000, 2000 * 2 ** Math.min(this.reconnectAttempts - 1, 5));
    const delay = Math.round(base * (0.75 + Math.random() * 0.5));
    log.info({ accountId: this.accountId, attempt: this.reconnectAttempts, delay }, 'scheduling reconnect');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private async onMessages(payload: { messages: proto.IWebMessageInfo[]; type: string }) {
    if (payload.type !== 'notify') return;
    for (const msg of payload.messages) {
      try {
        const jid = msg.key?.remoteJid;
        if (!jid || msg.key?.fromMe) continue;
        if (isGroupJid(jid) || isStatusJid(jid)) continue; // 1:1 customer chats only
        const inbound = await this.normalize(msg);
        if (inbound) this.emit({ type: 'message', accountId: this.accountId, message: inbound });
      } catch (e) {
        // One bad message must never take down the socket handler.
        await logError('baileys.onMessage', e, { accountId: this.accountId, id: msg.key?.id });
      }
    }
  }

  private async normalize(msg: proto.IWebMessageInfo): Promise<InboundMessage | null> {
    const m = msg.message;
    if (!m) return null;
    const jid = msg.key!.remoteJid!;
    const from = fromJid(jid);
    const base = {
      providerMessageId: msg.key!.id!,
      accountId: this.accountId,
      from,
      pushName: msg.pushName ?? null,
      timestamp: new Date(Number(msg.messageTimestamp ?? Date.now() / 1000) * 1000),
    };

    const text = m.conversation ?? m.extendedTextMessage?.text ?? null;
    if (text) return { ...base, kind: 'TEXT', text, caption: null };

    const download = async (): Promise<{ url: string | null; mime: string | null }> => {
      try {
        const buf = (await downloadMediaMessage(msg, 'buffer', {})) as Buffer;
        const mime = m.imageMessage?.mimetype ?? m.videoMessage?.mimetype ?? m.documentMessage?.mimetype ?? m.audioMessage?.mimetype ?? null;
        const url = await saveInboundMedia(buf, mime ?? 'application/octet-stream');
        return { url, mime };
      } catch (e) {
        await logError('baileys.downloadMedia', e, { accountId: this.accountId });
        return { url: null, mime: null };
      }
    };

    if (m.imageMessage) {
      const { url, mime } = await download();
      return { ...base, kind: 'IMAGE', text: m.imageMessage.caption ?? null, caption: m.imageMessage.caption ?? null, mediaUrl: url, mediaMime: mime };
    }
    if (m.videoMessage) {
      const { url, mime } = await download();
      return { ...base, kind: 'VIDEO', text: m.videoMessage.caption ?? null, caption: m.videoMessage.caption ?? null, mediaUrl: url, mediaMime: mime };
    }
    if (m.documentMessage) {
      const { url, mime } = await download();
      return { ...base, kind: 'DOCUMENT', text: m.documentMessage.caption ?? null, mediaUrl: url, mediaMime: mime };
    }
    if (m.audioMessage) {
      const { url, mime } = await download();
      return { ...base, kind: 'AUDIO', text: null, mediaUrl: url, mediaMime: mime };
    }
    if (m.stickerMessage) return { ...base, kind: 'STICKER', text: null };
    if (m.locationMessage) {
      const loc = m.locationMessage;
      return { ...base, kind: 'LOCATION', text: `${loc.degreesLatitude},${loc.degreesLongitude}` };
    }
    if (m.buttonsResponseMessage?.selectedDisplayText) return { ...base, kind: 'TEXT', text: m.buttonsResponseMessage.selectedDisplayText };
    if (m.listResponseMessage?.title) return { ...base, kind: 'TEXT', text: m.listResponseMessage.title };

    return { ...base, kind: 'UNSUPPORTED', text: null };
  }

  private async onStatusUpdates(updates: { key: proto.IMessageKey; update: Partial<proto.IWebMessageInfo> }[]) {
    for (const u of updates) {
      const id = u.key?.id;
      const status = u.update?.status;
      if (!id || status == null) continue;
      // 2=SERVER_ACK(sent) 3=DELIVERY_ACK 4/5=READ/PLAYED
      const mapped = status >= 4 ? 'read' : status === 3 ? 'delivered' : status === 2 ? 'sent' : null;
      if (mapped) this.emit({ type: 'status', accountId: this.accountId, providerMessageId: id, status: mapped, at: new Date() });
    }
  }

  async send(payload: OutboundPayload): Promise<SendResult> {
    // Baileys drops and re-establishes its socket periodically. Wait briefly
    // for an in-flight reconnect instead of failing the job immediately.
    if (!this.sock || this.state.status !== 'CONNECTED') {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && (!this.sock || this.state.status !== 'CONNECTED')) {
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    if (!this.sock || this.state.status !== 'CONNECTED') {
      return { ok: false, error: 'WhatsApp is not connected', retryable: true };
    }
    const jid = toJid(payload.to);
    try {
      let sent;
      if (payload.mediaUrl && payload.mediaType === 'image') {
        sent = await this.sock.sendMessage(jid, { image: { url: payload.mediaUrl }, caption: payload.caption ?? payload.text ?? undefined });
      } else if (payload.mediaUrl && payload.mediaType === 'video') {
        sent = await this.sock.sendMessage(jid, { video: { url: payload.mediaUrl }, caption: payload.caption ?? payload.text ?? undefined });
      } else if (payload.mediaUrl && payload.mediaType === 'document') {
        sent = await this.sock.sendMessage(jid, {
          document: { url: payload.mediaUrl },
          mimetype: 'application/pdf',
          fileName: payload.filename ?? 'document.pdf',
          caption: payload.caption ?? undefined,
        });
      } else {
        if (!payload.text) return { ok: false, error: 'Empty message body', retryable: false };
        sent = await this.sock.sendMessage(jid, { text: payload.text });
      }
      return { ok: true, providerMessageId: sent?.key?.id ?? undefined };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const rateLimited = /rate|overlimit|429|too many/i.test(msg);
      await logError('baileys.send', e, { accountId: this.accountId, to: payload.to });
      return { ok: false, error: msg, rateLimited, retryable: true };
    }
  }

  async checkNumber(phone: string): Promise<boolean | undefined> {
    if (!this.sock || this.state.status !== 'CONNECTED') return undefined;
    try {
      const res = await this.sock.onWhatsApp(toJid(phone));
      return !!res?.[0]?.exists;
    } catch {
      return undefined;
    }
  }

  async markRead(providerMessageId: string, from: string): Promise<void> {
    if (!this.sock) return;
    try {
      await this.sock.readMessages([{ remoteJid: toJid(from), id: providerMessageId, participant: undefined }]);
    } catch {
      /* non-critical */
    }
  }

  async disconnect(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      this.sock?.end(undefined);
    } catch {
      /* already closed */
    }
    this.sock = null;
    this.state.status = 'DISCONNECTED';
    await this.persist({ status: 'DISCONNECTED', lastDisconnectAt: new Date() });
  }

  async logout(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      await this.sock?.logout();
    } catch {
      /* socket may already be gone; still clear local creds */
    }
    try {
      this.sock?.end(undefined);
    } catch {
      /* noop */
    }
    this.sock = null;
    const { clear } = await usePostgresAuthState(this.accountId);
    await clear();
    this.state = { accountId: this.accountId, status: 'LOGGED_OUT', qr: null, phoneNumber: null };
    await this.persist({ status: 'LOGGED_OUT', phoneNumber: null, displayName: null, qrExpiresAt: null, lastDisconnectAt: new Date() });
    this.emit({ type: 'logged_out', accountId: this.accountId });
  }
}
