import { afterEach, describe, expect, it, vi } from 'vitest';
import { testLlmConnection } from './client';
import {
  callLocalOpenAiStructured,
  extractJsonFromLlmText,
  normalizeLocalBaseUrl,
} from './providers/local';

describe('Local Vision LLM provider (Ollama / LM Studio)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('normalizes local base URLs and rejects unsafe protocols', () => {
    expect(normalizeLocalBaseUrl(undefined)).toBe('http://localhost:11434/v1');
    expect(normalizeLocalBaseUrl('http://localhost:11434')).toBe('http://localhost:11434/v1');
    expect(normalizeLocalBaseUrl('http://127.0.0.1:1234/v1/')).toBe('http://127.0.0.1:1234/v1');
    expect(normalizeLocalBaseUrl('http://localhost:11434/v1/chat/completions')).toBe(
      'http://localhost:11434/v1',
    );
    expect(() => normalizeLocalBaseUrl('file:///etc/passwd')).toThrow(/http:\/\/ or https:\/\//);
    expect(() => normalizeLocalBaseUrl('not-a-url')).toThrow(/Invalid Local LLM URL/);
  });

  it('extracts JSON cleanly from plain, markdown-fenced, and prose-wrapped local model replies', () => {
    expect(extractJsonFromLlmText('{"ok": true}')).toEqual({ ok: true });
    expect(extractJsonFromLlmText('```json\n{"category": "top"}\n```')).toEqual({
      category: 'top',
    });
    expect(extractJsonFromLlmText('Sure! Here is the JSON:\n{"ok": true}\nHope that helps.')).toEqual(
      { ok: true },
    );
  });

  it('sends requests with no Authorization header when apiKey is empty and supports testLlmConnection', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: '{"ok": true}' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await testLlmConnection({
      provider: 'local',
      model: 'qwen2.5vl:7b',
      apiKey: '',
      baseUrl: 'http://localhost:11434',
    });

    expect(res.model).toBe('qwen2.5vl:7b');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('automatically falls back from json_schema to json_object when server rejects json_schema', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('invalid response_format json_schema unsupported', { status: 400 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '```json\n{"ok": true}\n```' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const out = await callLocalOpenAiStructured({
      apiKey: '',
      model: 'gemma3:4b',
      baseUrl: 'http://localhost:1234/v1',
      systemPrompt: 'Return JSON',
      userPrompt: 'Ping',
      images: [],
      jsonSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
      schemaName: 'ping_check',
    });

    expect(out).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string);
    expect(secondBody.response_format).toEqual({ type: 'json_object' });
  });

  it('surfaces actionable Ollama CORS and model-not-found diagnostics', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Forbidden', { status: 403 })));
    await expect(
      callLocalOpenAiStructured({
        apiKey: '',
        model: 'qwen2.5vl:7b',
        baseUrl: 'http://localhost:11434/v1',
        systemPrompt: 'sys',
        userPrompt: 'usr',
        images: [],
        jsonSchema: { type: 'object' },
        schemaName: 'ping',
      }),
    ).rejects.toThrow(/OLLAMA_ORIGINS/);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Not Found', { status: 404 })));
    await expect(
      callLocalOpenAiStructured({
        apiKey: '',
        model: 'qwen2.5vl:7b',
        baseUrl: 'http://localhost:11434/v1',
        systemPrompt: 'sys',
        userPrompt: 'usr',
        images: [],
        jsonSchema: { type: 'object' },
        schemaName: 'ping',
      }),
    ).rejects.toThrow(/ollama pull qwen2\.5vl:7b/);
  });

  it('automatically retries with 1 image and compact prompt when local context window overflows', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message: 'request (5952 tokens) exceeds the available context size (4096 tokens)',
            },
          }),
          { status: 400 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: '{"ok": true}' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const out = await callLocalOpenAiStructured({
      apiKey: '',
      model: 'qwen2.5vl:7b',
      baseUrl: 'http://localhost:11434/v1',
      systemPrompt: 'sys',
      userPrompt: 'x'.repeat(5000),
      images: [
        { mimeType: 'image/jpeg', base64: 'AAA' },
        { mimeType: 'image/jpeg', base64: 'BBB' },
      ],
      jsonSchema: { type: 'object' },
      schemaName: 'extract_garment',
    });

    expect(out).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string);
    const retryUserContent = retryBody.messages[1].content as Array<{ type: string; text?: string }>;
    expect(retryUserContent.filter((c) => c.type === 'image_url')).toHaveLength(1);
    expect(retryUserContent[0]!.text!.length).toBeLessThanOrEqual(2400);
  });
});
