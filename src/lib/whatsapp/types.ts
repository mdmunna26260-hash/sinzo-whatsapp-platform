import type { WaStatus } from '@prisma/client';

/** Normalized inbound message, provider-independent. */
export interface InboundMessage {
  providerMessageId: string;
  accountId: string;
  from: string; // E.164 digits, no '+'
  pushName?: string | null;
  kind: 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'AUDIO' | 'STICKER' | 'LOCATION' | 'UNSUPPORTED';
  text?: string | null;
  caption?: string | null;
  mediaUrl?: string | null;
  mediaMime?: string | null;
  timestamp: Date;
  raw?: unknown;
}

export interface OutboundPayload {
  to: string; // E.164 digits
  text?: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'document';
  caption?: string;
  filename?: string;
}

export interface SendResult {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
  /** Provider asked us to back off; the queue slows down instead of hammering. */
  rateLimited?: boolean;
  retryable?: boolean;
}

export interface ConnectionState {
  accountId: string;
  status: WaStatus;
  qr?: string | null;
  qrExpiresAt?: Date | null;
  phoneNumber?: string | null;
  displayName?: string | null;
  deviceName?: string | null;
  platform?: string | null;
  lastConnectedAt?: Date | null;
  lastError?: string | null;
}

export type AdapterEvent =
  | { type: 'qr'; accountId: string; qr: string; expiresAt: Date }
  | { type: 'connected'; accountId: string; phoneNumber: string; displayName?: string | null; platform?: string | null }
  | { type: 'disconnected'; accountId: string; reason: string; willReconnect: boolean }
  | { type: 'logged_out'; accountId: string }
  | { type: 'message'; accountId: string; message: InboundMessage }
  | { type: 'status'; accountId: string; providerMessageId: string; status: 'sent' | 'delivered' | 'read' | 'failed'; at: Date }
  | { type: 'error'; accountId: string; error: string };

export type AdapterListener = (event: AdapterEvent) => void | Promise<void>;

/**
 * The single seam between WhatsApp and the rest of the platform.
 * Business logic depends only on this interface, so swapping Baileys for the
 * official Cloud API (or any BSP) requires no CRM/bot/dashboard changes.
 */
export interface WhatsAppAdapter {
  readonly accountId: string;
  readonly provider: 'BAILEYS' | 'CLOUD_API';
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  logout(): Promise<void>;
  send(payload: OutboundPayload): Promise<SendResult>;
  getState(): ConnectionState;
  on(listener: AdapterListener): () => void;
  /** Does this number exist on WhatsApp? Undefined when the provider can't tell. */
  checkNumber?(phone: string): Promise<boolean | undefined>;
  markRead?(providerMessageId: string, from: string): Promise<void>;
}
