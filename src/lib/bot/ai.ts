import { env } from '../env';
import { logError, scoped } from '../logger';
import type { Intent } from './intent';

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

export function aiConfigured(): boolean {
  const e = env();
  return e.AI_PROVIDER !== 'none' && !!e.AI_API_KEY;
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
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    if (e.AI_PROVIDER === 'openai') {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${e.AI_API_KEY}`, 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: e.AI_MODEL || 'gpt-4o-mini',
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

    if (e.AI_PROVIDER === 'anthropic') {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': e.AI_API_KEY, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: e.AI_MODEL || 'claude-3-5-haiku-latest',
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
