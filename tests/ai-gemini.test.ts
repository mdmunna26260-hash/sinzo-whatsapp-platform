import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * These tests pin the Gemini request/response contract without hitting the
 * network, so a provider refactor cannot silently stop the bot from replying.
 */
const ORIGINAL = { ...process.env };

async function loadAi() {
  vi.resetModules();
  return import('../src/lib/bot/ai');
}

function geminiBody(text: string) {
  return { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] };
}

beforeEach(() => {
  // env.ts validates the whole schema on first access.
  process.env.DATABASE_URL = 'postgresql://u:p@localhost:5432/test';
  process.env.AUTH_SECRET = 'x'.repeat(32);
  process.env.ENCRYPTION_KEY = 'y'.repeat(32);
  process.env.AI_PROVIDER = 'gemini';
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_MODEL = '';
});
afterEach(() => {
  process.env = { ...ORIGINAL };
  vi.restoreAllMocks();
});

describe('gemini adapter', () => {
  it('defaults to a non-retired flash-lite alias', async () => {
    const { activeAiModel } = await loadAi();
    expect(activeAiModel()).toBe('gemini-flash-lite-latest');
  });

  it('honours an explicit AI_MODEL override', async () => {
    process.env.AI_MODEL = 'gemini-3.5-flash';
    const { activeAiModel } = await loadAi();
    expect(activeAiModel()).toBe('gemini-3.5-flash');
  });

  it('calls the generateContent endpoint with the key header and parses JSON', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(geminiBody('{"intent":"STOCK","confidence":0.9,"productQuery":"black polo","clarification":null}')), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { classifyWithAi } = await loadAi();
    const res = await classifyWithAi('oita ki ache?', { recentMessages: [] });

    expect(res).toMatchObject({ intent: 'STOCK', confidence: 0.9, productQuery: 'black polo' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('gemini-flash-lite-latest:generateContent');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
    // The key must never travel as a query parameter (it would land in logs).
    expect(url).not.toContain('key=');
  });

  it('retries transient 503 then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":{"code":503}}', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(geminiBody('{"intent":"PRICE","confidence":0.8,"productQuery":null,"clarification":null}')), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { classifyWithAi } = await loadAi();
    const res = await classifyWithAi('dam koto', { recentMessages: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res?.intent).toBe('PRICE');
  });

  it('returns null on exhausted quota so the rule engine still answers', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":{"code":429}}', { status: 429 })));
    const { classifyWithAi } = await loadAi();
    await expect(classifyWithAi('hmm', { recentMessages: [] })).resolves.toBeNull();
  });

  it('is inert when no key is configured', async () => {
    process.env.AI_API_KEY = '';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { classifyWithAi, aiConfigured } = await loadAi();
    expect(aiConfigured()).toBe(false);
    await expect(classifyWithAi('hi', { recentMessages: [] })).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
