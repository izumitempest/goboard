// Minimal LLM provider layer for the serverless API.
//
// Two providers are supported:
//   - Groq   (OpenAI-compatible chat completions, https://api.groq.com/openai)
//   - Google Gemini (@google/genai)
//
// Selection is env-driven:
//   1. AI_PROVIDER=gemini uses Gemini. It is the only way to reach it: Gemini is
//      never a fallback, so a missing or expired Groq key cannot quietly move
//      traffic back to the paid provider.
//   2. AI_PROVIDER=groq uses Groq.
//   3. With nothing set, Groq is used when GROQ_API_KEY is present.
//   4. Anything else (other value, or the chosen provider's key missing) resolves
//      to "none" and callers should return 503.
//
// A call is made on exactly one provider. A failure is reported to the caller;
// it is never retried on another provider.
//
// Models are overridable with GROQ_MODEL / GEMINI_MODEL.

const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';
const DEFAULT_GEMINI_MODEL = 'gemini-3-flash-preview';

export type AiProviderName = 'groq' | 'gemini';

export interface AiProviderConfig {
  name: AiProviderName;
  model: string;
  apiKey: string;
}

export interface StructuredJsonRequest {
  /** Full prompt, including output-format instructions. */
  prompt: string;
  /** JSON Schema (subset) describing the expected object. Gemini uses it natively; Groq gets a system-prompt reminder + json_object mode. */
  jsonSchema: {
    name: string;
    properties: Record<string, unknown>;
    required: string[];
  };
  maxOutputTokens?: number;
}

/** Resolve which provider to use from the environment. Exported for tests. */
export function resolveAiProvider(env: NodeJS.ProcessEnv = process.env): AiProviderConfig | null {
  const explicit = (env.AI_PROVIDER || '').trim().toLowerCase();
  const groqKey = env.GROQ_API_KEY?.trim();
  const geminiKey = (env.GEMINI_API_KEY || env.API_KEY)?.trim();

  const pick = (name: AiProviderName): AiProviderConfig | null => {
    if (name === 'groq') {
      return groqKey ? { name: 'groq', model: env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL, apiKey: groqKey } : null;
    }
    return geminiKey ? { name: 'gemini', model: env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL, apiKey: geminiKey } : null;
  };

  if (explicit === 'groq' || explicit === 'gemini') return pick(explicit);
  // An unrecognised AI_PROVIDER is a misconfiguration: don't guess a provider.
  if (explicit) return null;
  // Nothing chosen explicitly: Groq when its key is there. No silent Gemini fallback.
  return pick('groq');
}

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';

async function groqGenerateJson(cfg: AiProviderConfig, req: StructuredJsonRequest): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(GROQ_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          {
            role: 'system',
            content:
              'You are a precise assistant that responds with a single valid JSON object and nothing else. ' +
              `The object must match this JSON Schema: ${JSON.stringify({ type: 'object', properties: req.jsonSchema.properties, required: req.jsonSchema.required })}`,
          },
          { role: 'user', content: req.prompt },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.3,
        max_tokens: req.maxOutputTokens ?? 1024,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw new Error(`Groq request failed (${res.status}): ${detail}`);
    }
    const data: any = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('Groq returned an empty response');
    }
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

async function geminiGenerateJson(cfg: AiProviderConfig, req: StructuredJsonRequest): Promise<string> {
  const { GoogleGenAI, Type } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey: cfg.apiKey });
  const response = await ai.models.generateContent({
    model: cfg.model,
    contents: req.prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: Object.fromEntries(
          Object.entries(req.jsonSchema.properties).map(([k, v]) => [k, { ...(v as object), type: Type.STRING }])
        ) as Record<string, any>,
        required: req.jsonSchema.required,
      },
    },
  });
  const text = response.text;
  if (!text) throw new Error('Gemini returned an empty response');
  return text;
}

/**
 * Generate a JSON object as raw text from whichever provider is configured.
 * Throws when no provider is configured or the provider call fails.
 */
export async function generateStructuredJson(req: StructuredJsonRequest): Promise<string> {
  const cfg = resolveAiProvider();
  if (!cfg) {
    throw new AiNotConfiguredError();
  }
  if (cfg.name === 'groq') return groqGenerateJson(cfg, req);
  return geminiGenerateJson(cfg, req);
}

export class AiNotConfiguredError extends Error {
  constructor() {
    super('No AI provider is configured. Set GROQ_API_KEY (preferred) or GEMINI_API_KEY.');
    this.name = 'AiNotConfiguredError';
  }
}
