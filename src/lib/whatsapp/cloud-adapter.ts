import { prisma } from '../prisma';
import { tryDecrypt } from '../crypto';
import { logError, scoped } from '../logger';
import { resolveMediaUrl } from './media';
import type { AdapterEvent, AdapterListener, ConnectionState, InboundMessage, OutboundPayload, SendResult, WhatsAppAdapter } from './types';

const log = scoped('cloud-api');
const GRAPH = 'https://graph.facebook.com/v21.0';

/**
 * Official Meta WhatsApp Cloud API transport.
 *
 * Inbound messages arrive by webhook (see /api/whatsapp/webhook) and are pushed
 * in via `handleWebhookEvent`, so the rest of the platform sees the exact same
 * AdapterEvent stream as the Baileys transport. Marketing sends through this
 * provider must use approved templates — the template workflow is honoured, not
 * bypassed.
 */
export class CloudApiAdapter implements WhatsAppAdapter {
  readonly provider = 'CLOUD_API' as const;
  private listeners = new Set<AdapterListener>();
  private state: ConnectionState;
  private token: string | null = null;
  private phoneNumberId: string | null = null;

  constructor(readonly accountId: string) {
    this.state = { accountId, status: 'DISCONNECTED' };
  }

  on(listener: AdapterListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: AdapterEvent) {
    for (const l of this.listeners) {
      void Promise.resolve(l(event)).catch((e) => logError('cloud.listener', e, { type: event.type }));
    }
  }

  getState(): ConnectionState {
    return { ...this.state };
  }

  async connect(): Promise<void> {
    const acc = await prisma.whatsAppAccount.findUnique({ where: { id: this.accountId } });
    if (!acc) throw new Error('Account not found');
    this.token = tryDecrypt(acc.cloudTokenEnc);
    this.phoneNumberId = acc.cloudPhoneNumberId;

    if (!this.token || !this.phoneNumberId) {
      this.state = { ...this.state, status: 'ERROR', lastError: 'Cloud API access token / phone number ID not configured' };
      await prisma.whatsAppAccount.update({ where: { id: this.accountId }, data: { status: 'ERROR', lastError: this.state.lastError } });
      this.emit({ type: 'error', accountId: this.accountId, error: this.state.lastError! });
      return;
    }

    try {
      const res = await fetch(`${GRAPH}/${this.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, {
        headers: { Authorization: `Bearer ${this.token}` },
      });
      if (!res.ok) throw new Error(`Graph API ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const info: any = await res.json();
      const phone = String(info.display_phone_number ?? '').replace(/\D/g, '');
      this.state = {
        ...this.state,
        status: 'CONNECTED',
        phoneNumber: phone || null,
        displayName: info.verified_name ?? null,
        deviceName: 'Meta Cloud API',
        platform: 'cloud-api',
        lastConnectedAt: new Date(),
        lastError: null,
      };
      await prisma.whatsAppAccount.update({
        where: { id: this.accountId },
        data: {
          status: 'CONNECTED',
          phoneNumber: phone || null,
          displayName: info.verified_name ?? null,
          deviceName: 'Meta Cloud API',
          platform: 'cloud-api',
          lastConnectedAt: new Date(),
          lastError: null,
        },
      });
      this.emit({ type: 'connected', accountId: this.accountId, phoneNumber: phone, displayName: info.verified_name ?? null, platform: 'cloud-api' });
      log.info({ accountId: this.accountId, phone }, 'cloud api verified');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.state = { ...this.state, status: 'ERROR', lastError: msg };
      await prisma.whatsAppAccount.update({ where: { id: this.accountId }, data: { status: 'ERROR', lastError: msg.slice(0, 500) } });
      this.emit({ type: 'error', accountId: this.accountId, error: msg });
    }
  }

  async disconnect(): Promise<void> {
    this.state.status = 'DISCONNECTED';
    await prisma.whatsAppAccount.update({ where: { id: this.accountId }, data: { status: 'DISCONNECTED', lastDisconnectAt: new Date() } });
  }

  async logout(): Promise<void> {
    this.token = null;
    this.state = { accountId: this.accountId, status: 'LOGGED_OUT' };
    await prisma.whatsAppAccount.update({
      where: { id: this.accountId },
      data: { status: 'LOGGED_OUT', cloudTokenEnc: null, phoneNumber: null, displayName: null },
    });
    this.emit({ type: 'logged_out', accountId: this.accountId });
  }

  async send(payload: OutboundPayload): Promise<SendResult> {
    if (!this.token || !this.phoneNumberId) return { ok: false, error: 'Cloud API not configured', retryable: false };

    const body: Record<string, unknown> = { messaging_product: 'whatsapp', recipient_type: 'individual', to: payload.to };
    if (payload.mediaUrl && payload.mediaType) {
      body.type = payload.mediaType;
      (body as any)[payload.mediaType] = {
        link: resolveMediaUrl(payload.mediaUrl),
        ...(payload.mediaType !== 'document' ? { caption: payload.caption ?? payload.text ?? undefined } : { filename: payload.filename }),
      };
    } else {
      body.type = 'text';
      body.text = { preview_url: true, body: payload.text ?? '' };
    }

    try {
      const res = await fetch(`${GRAPH}/${this.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = json?.error?.message ?? `HTTP ${res.status}`;
        const code = json?.error?.code;
        // 4=rate limit, 80007=throughput, 131048=spam rate limit -> back off, do not hammer.
        const rateLimited = res.status === 429 || [4, 80007, 130429, 131048].includes(Number(code));
        return { ok: false, error: err, rateLimited, retryable: rateLimited || res.status >= 500 };
      }
      return { ok: true, providerMessageId: json?.messages?.[0]?.id };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), retryable: true };
    }
  }

  /** Called by the webhook route; converts Meta payloads into AdapterEvents. */
  handleWebhookEvent(value: any) {
    for (const msg of value?.messages ?? []) {
      const inbound = this.normalizeWebhookMessage(msg, value);
      if (inbound) this.emit({ type: 'message', accountId: this.accountId, message: inbound });
    }
    for (const st of value?.statuses ?? []) {
      const mapped =
        st.status === 'read' ? 'read' : st.status === 'delivered' ? 'delivered' : st.status === 'sent' ? 'sent' : st.status === 'failed' ? 'failed' : null;
      if (mapped) {
        this.emit({
          type: 'status',
          accountId: this.accountId,
          providerMessageId: st.id,
          status: mapped,
          at: new Date(Number(st.timestamp ?? Date.now() / 1000) * 1000),
        });
      }
    }
  }

  private normalizeWebhookMessage(msg: any, value: any): InboundMessage | null {
    const from = String(msg.from ?? '').replace(/\D/g, '');
    if (!from) return null;
    const profileName = value?.contacts?.[0]?.profile?.name ?? null;
    const base = {
      providerMessageId: msg.id,
      accountId: this.accountId,
      from,
      pushName: profileName,
      timestamp: new Date(Number(msg.timestamp ?? Date.now() / 1000) * 1000),
    };
    switch (msg.type) {
      case 'text':
        return { ...base, kind: 'TEXT', text: msg.text?.body ?? '' };
      case 'image':
        return { ...base, kind: 'IMAGE', text: msg.image?.caption ?? null, caption: msg.image?.caption ?? null, mediaUrl: null, mediaMime: msg.image?.mime_type ?? null };
      case 'video':
        return { ...base, kind: 'VIDEO', text: msg.video?.caption ?? null, mediaMime: msg.video?.mime_type ?? null };
      case 'document':
        return { ...base, kind: 'DOCUMENT', text: msg.document?.caption ?? null, mediaMime: msg.document?.mime_type ?? null };
      case 'audio':
        return { ...base, kind: 'AUDIO', text: null, mediaMime: msg.audio?.mime_type ?? null };
      case 'sticker':
        return { ...base, kind: 'STICKER', text: null };
      case 'location':
        return { ...base, kind: 'LOCATION', text: `${msg.location?.latitude},${msg.location?.longitude}` };
      case 'button':
        return { ...base, kind: 'TEXT', text: msg.button?.text ?? '' };
      case 'interactive':
        return { ...base, kind: 'TEXT', text: msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? '' };
      default:
        return { ...base, kind: 'UNSUPPORTED', text: null };
    }
  }

  /**
   * The Cloud API has no contact-verification endpoint: reachability is only
   * learned from the result of an actual send. Returning undefined keeps the
   * contact at UNKNOWN rather than wrongly marking them unreachable.
   */
  async checkNumber(): Promise<boolean | undefined> {
    return undefined;
  }

  async markRead(providerMessageId: string): Promise<void> {
    if (!this.token || !this.phoneNumberId) return;
    try {
      await fetch(`${GRAPH}/${this.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: providerMessageId }),
      });
    } catch {
      /* non-critical */
    }
  }
}
