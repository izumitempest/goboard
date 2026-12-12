import { describe, it, expect, afterEach, vi } from 'vitest';
import { resolveAiProvider, generateStructuredJson } from '../../api/_lib/aiProvider';

const ENV_KEYS = ['AI_PROVIDER', 'GROQ_API_KEY', 'GROQ_MODEL', 'GEMINI_API_KEY', 'GEMINI_MODEL', 'API_KEY'];

// Gemini is only ever reached through AI_PROVIDER=gemini. Spying on its SDK proves
// a failing Groq call is never retried there.
const geminiConstructor = vi.fn();
vi.mock('@google/genai', () => ({
  Type: { OBJECT: 'OBJECT', STRING: 'STRING' },
  GoogleGenAI: class {
    constructor(config: unknown) {
      geminiConstructor(config);
    }
    models = { generateContent: vi.fn() };
  },
}));

function withEnv(env: Record<string, string | undefined>, fn: () => void) {
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  try {
    fn();
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

describe('resolveAiProvider', () => {
  it('returns null when nothing is configured', () => {
    withEnv({}, () => {
      expect(resolveAiProvider()).toBeNull();
    });
  });

  it('uses Groq when GROQ_API_KEY is set and nothing else is chosen', () => {
    withEnv({ GROQ_API_KEY: 'groq-key' }, () => {
      const cfg = resolveAiProvider();
      expect(cfg?.name).toBe('groq');
      expect(cfg?.model).toBe('llama-3.3-70b-versatile');
    });
  });

  it('does NOT fall back to Gemini when only GEMINI_API_KEY is set', () => {
    withEnv({ GEMINI_API_KEY: 'gemini-key' }, () => {
      expect(resolveAiProvider()).toBeNull();
    });
    withEnv({ API_KEY: 'legacy-key' }, () => {
      expect(resolveAiProvider()).toBeNull();
    });
  });

  it('uses Groq when both keys are set and nothing is chosen explicitly', () => {
    withEnv({ GROQ_API_KEY: 'groq-key', GEMINI_API_KEY: 'gemini-key' }, () => {
      expect(resolveAiProvider()?.name).toBe('groq');
    });
  });

  it('uses Gemini when AI_PROVIDER=gemini asks for it', () => {
    withEnv({ GROQ_API_KEY: 'groq-key', GEMINI_API_KEY: 'gemini-key', AI_PROVIDER: 'gemini' }, () => {
      const cfg = resolveAiProvider();
      expect(cfg?.name).toBe('gemini');
      expect(cfg?.model).toBe('gemini-3-flash-preview');
    });
  });

  it('AI_PROVIDER=groq with no Groq key means "not configured", not Gemini', () => {
    withEnv({ AI_PROVIDER: 'groq', GEMINI_API_KEY: 'gemini-key' }, () => {
      expect(resolveAiProvider()).toBeNull();
    });
  });

  it('an explicit provider whose key is missing is not configured', () => {
    withEnv({ AI_PROVIDER: 'groq', GROQ_API_KEY: undefined, GEMINI_API_KEY: 'gemini-key' }, () => {
      expect(resolveAiProvider()).toBeNull();
    });
    withEnv({ AI_PROVIDER: 'gemini', GROQ_API_KEY: 'groq-key' }, () => {
      expect(resolveAiProvider()).toBeNull();
    });
  });

  it('an unrecognised AI_PROVIDER is not configured either', () => {
    withEnv({ AI_PROVIDER: 'openai', GROQ_API_KEY: 'groq-key' }, () => {
      expect(resolveAiProvider()).toBeNull();
    });
  });

  it('honours model overrides', () => {
    withEnv({ GROQ_API_KEY: 'k', GROQ_MODEL: 'llama-3.1-8b-instant' }, () => {
      expect(resolveAiProvider()?.model).toBe('llama-3.1-8b-instant');
    });
    withEnv({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-test' }, () => {
      expect(resolveAiProvider()?.model).toBe('gemini-test');
    });
  });
});

describe('generateStructuredJson', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    for (const key of ENV_KEYS) delete process.env[key];
  });

  it('posts an OpenAI-compatible request to Groq and returns the content', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '{"description":"A campus shuttle tracker for GoUni students built with Next.js.","summary":"Shuttle Tracker plots campus shuttle routes in real time."}' } }] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const out = await generateStructuredJson({
      prompt: 'Describe this repo',
      jsonSchema: { name: 'project_summary', properties: { description: { type: 'string' }, summary: { type: 'string' } }, required: ['description', 'summary'] },
    });

    expect(JSON.parse(out).description).toContain('shuttle');
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer test-groq-key');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('llama-3.3-70b-versatile');
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('throws a descriptive error when Groq responds with an error status', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => 'rate limited',
    }));

    await expect(
      generateStructuredJson({
        prompt: 'x',
        jsonSchema: { name: 'x', properties: {}, required: [] },
      })
    ).rejects.toThrow(/429/);
  });

  it('throws when no provider is configured instead of guessing one', async () => {
    process.env.GEMINI_API_KEY = 'gemini-key'; // present, but not chosen
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      generateStructuredJson({ prompt: 'x', jsonSchema: { name: 'x', properties: {}, required: [] } })
    ).rejects.toThrow(/No AI provider is configured/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(geminiConstructor).not.toHaveBeenCalled();
  });

  it('never retries a failed Groq call on Gemini', async () => {
    process.env.GROQ_API_KEY = 'groq-key';
    process.env.GEMINI_API_KEY = 'gemini-key'; // available, but must not be used as a fallback
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503, text: async () => 'upstream down' });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      generateStructuredJson({ prompt: 'x', jsonSchema: { name: 'x', properties: {}, required: [] } })
    ).rejects.toThrow(/503/);

    // Exactly the one Groq attempt, and Gemini was never constructed.
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0][0])).toContain('api.groq.com');
    expect(geminiConstructor).not.toHaveBeenCalled();
  });
});
