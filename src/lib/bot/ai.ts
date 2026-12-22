import { env } from '../env';
import { logError, scoped } from '../logger';
import type { Intent } from './intent';
import { isGroundedRewrite } from './ai-grounding';

const log = scoped('ai');

/**
 * AI is used ONLY for understanding — classifying an ambiguous message and
 * optionally phrasing a short clarification. It is never given the authority to
 * state a price, stock level, size availability, delivery fee or order status;
 * those always come from the database responders.
 */
export interface AiClassification {
  intent: Intent;
  confidence: number;
  productQuery: string | null;
  clarification: string | null;
}

const SYSTEM_PROMPT = `You are the message-understanding layer for SINZO, a Bangladeshi fashion brand's WhatsApp sales assistant.
Customers write in Bangla, Banglish (Bangla in Latin script), English, or a mix.

Your ONLY job is to classify the customer's message and extract a product search phrase.

You MUST NOT state or guess any price, stock, size availability, discount, delivery fee or order status. Those facts come from the business database, not from you.

Return strict JSON with this shape:
{"intent":"<INTENT>","confidence":<0..1>,"productQuery":<string|null>,"clarification":<string|null>}

Valid intents: GREETING, PRICE, PRODUCT, SIZE, SIZE_CHART, SIZE_RECOMMEND, COLOR, STOCK, DELIVERY, PAYMENT, ORDER, TRACKING, HUMAN, OPT_OUT, THANKS, UNKNOWN.

productQuery: the product the customer means (e.g. "black baggy pant"), or null.
clarification: if intent is UNKNOWN or confidence < 0.5, a SHORT Banglish question (max 15 words) asking what they need. Otherwise null.`;

/** Per-provider default model, used when AI_MODEL is not explicitly set. */
const DEFAULT_MODEL: Record<string, string> = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
  gemini: 'gemini-flash-lite-latest',
};

function modelFor(provider: string, configured: string): string {
  return configured.trim() || DEFAULT_MODEL[provider] || '';
}

export function aiConfigured(): boolean {
  const e = env();
  return e.AI_PROVIDER !== 'none' && !!e.AI_API_KEY;
}

/**
 * Rephrase a deterministic reply with Gemini without letting it invent business
 * facts. The original response remains the fallback and source of truth.
 */
export async function rewriteGroundedReply(
  customerText: string,
  groundedReply: string,
  recentMessages: { direction: string; body: string | null }[] = [],
): Promise<string> {
  const e = env();
  if (e.AI_PROVIDER !== 'gemini' || !e.AI_API_KEY || !groundedReply.trim()) return groundedReply;
  const model = modelFor('gemini', e.AI_MODEL);
  const history = recentMessages.slice(-4).map((m) => `${m.direction === 'INBOUND' ? 'Customer' : 'SINZO'}: ${(m.body ?? '').slice(0, 180)}`).join('\n');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetchWithRetry(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: { 'x-goog-api-key': e.AI_API_KEY, 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: `You are SINZO's friendly WhatsApp reply writer. Rewrite the supplied approved reply in the customer's language/style (Bangla, Banglish, or English). Use only facts in the supplied approved reply. Do not add prices, discounts, stock, delivery promises, policies, URLs, sizes, or other claims. Preserve every number, currency amount, product URL, and product name exactly. Keep it concise (1-3 sentences). Return only the rewritten reply, no quotes or explanation.` }] },
          contents: [{ role: 'user', parts: [{ text: `${history ? `Recent conversation:\n${history}\n\n` : ''}Customer's latest message:\n${customerText.slice(0, 500)}\n\nApproved reply to rewrite (the source of truth):\n${groundedReply.slice(0, 1800)}` }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 250 },
        }),
      },
    );
    if (!res.ok) throw new Error(`Gemini reply ${res.status}`);
    const json: any = await res.json();
    const parts = json.candidates?.[0]?.content?.parts;
    const candidate = Array.isArray(parts) ? parts.map((p: any) => p?.text ?? '').join('').trim() : '';
    if (!isGroundedRewrite(groundedReply, candidate)) {
      log.warn('Gemini reply rejected because it changed or added factual anchors');
      return groundedReply;
    }
    return candidate;
  } catch (err) {
    await logError('ai.reply', err, { provider: e.AI_PROVIDER });
    return groundedReply;
  } finally {
    clearTimeout(timeout);
  }
}

export async function classifyWithAi(
  text: string,
  context: { recentMessages: { direction: string; body: string | null }[]; contextProductName?: string | null },
): Promise<AiClassification | null> {
  if (!aiConfigured()) return null;
  const e = env();

  const history = context.recentMessages
    .slice(-6)
    .map((m) => `${m.direction === 'INBOUND' ? 'Customer' : 'Shop'}: ${(m.body ?? '').slice(0, 200)}`)
    .join('\n');

  const userPrompt = [
    context.contextProductName ? `Product currently being discussed: ${context.contextProductName}` : 'No product context yet.',
    history ? `Recent conversation:\n${history}` : '',
    `New customer message: ${text}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    if (e.AI_PROVIDER === 'openai') {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${e.AI_API_KEY}`, 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelFor('openai', e.AI_MODEL),
          temperature: 0,
          max_tokens: 200,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!res.ok) throw new Error(`OpenAI ${res.status}`);
      const json: any = await res.json();
      return parse(json.choices?.[0]?.message?.content);
    }

    if (e.AI_PROVIDER === 'gemini') {
      const model = modelFor('gemini', e.AI_MODEL);
      const res = await fetchWithRetry(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'x-goog-api-key': e.AI_API_KEY, 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: {
              temperature: 0,
              maxOutputTokens: 300,
              responseMimeType: 'application/json',
            },
          }),
        },
      );
      if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 160)}`);
      const json: any = await res.json();
      // Gemini 3 models interleave reasoning parts; concatenate only real text.
      const parts = json.candidates?.[0]?.content?.parts;
      const text = Array.isArray(parts) ? parts.map((p: any) => p?.text ?? '').join('') : undefined;
      return parse(text);
    }

    if (e.AI_PROVIDER === 'anthropic') {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': e.AI_API_KEY, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelFor('anthropic', e.AI_MODEL),
          max_tokens: 300,
          temperature: 0,
          system: SYSTEM_PROMPT,
          messages: [{ role: 'user', content: `${userPrompt}\n\nRespond with JSON only.` }],
        }),
      });
      if (!res.ok) throw new Error(`Anthropic ${res.status}`);
      const json: any = await res.json();
      return parse(json.content?.[0]?.text);
    }

    return null;
  } catch (err) {
    // AI failure must degrade gracefully to the rule engine, never break the reply.
    await logError('ai.classify', err, { provider: e.AI_PROVIDER });
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Gemini's free tier intermittently answers 503 UNAVAILABLE / 429 under load.
 * Two quick retries recover almost all of those; anything else fails fast so
 * the caller can fall back to the deterministic rule engine.
 */
async function fetchWithRetry(url: string, init: RequestInit, attempts = 3): Promise<Response> {
  let last: Response | null = null;
  for (let i = 0; i < attempts; i++) {
    const res = await fetch(url, init);
    if (res.ok || (res.status !== 503 && res.status !== 429)) return res;
    last = res;
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
  }
  return last as Response;
}

const VALID: Intent[] = ['GREETING','PRICE','PRODUCT','SIZE','SIZE_CHART','SIZE_RECOMMEND','COLOR','STOCK','DELIVERY','PAYMENT','ORDER','TRACKING','HUMAN','OPT_OUT','THANKS','UNKNOWN'];

function parse(raw: unknown): AiClassification | null {
  if (typeof raw !== 'string') return null;
  try {
    const cleaned = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '');
    const j = JSON.parse(cleaned);
    const intent = VALID.includes(j.intent) ? (j.intent as Intent) : 'UNKNOWN';
    return {
      intent,
      confidence: typeof j.confidence === 'number' ? Math.max(0, Math.min(1, j.confidence)) : 0.5,
      productQuery: typeof j.productQuery === 'string' && j.productQuery.trim() ? j.productQuery.trim().slice(0, 120) : null,
      clarification: typeof j.clarification === 'string' && j.clarification.trim() ? j.clarification.trim().slice(0, 300) : null,
    };
  } catch {
    log.warn('failed to parse AI response');
    return null;
  }
}

/** Which model will actually be called, for display in Settings. */
export function activeAiModel(): string {
  const e = env();
  if (e.AI_PROVIDER === 'none') return '';
  return modelFor(e.AI_PROVIDER, e.AI_MODEL);
}
