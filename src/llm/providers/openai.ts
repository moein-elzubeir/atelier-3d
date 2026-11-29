import type { ProviderCallArgs } from './gemini';

/**
 * OpenAI Chat Completions REST adapter enforcing native `json_schema` strict mode.
 */
export async function callOpenAiStructured(args: ProviderCallArgs): Promise<unknown> {
  const endpoint = 'https://api.openai.com/v1/chat/completions';

  const userContent: Array<Record<string, unknown>> = [
    { type: 'text', text: args.userPrompt },
    ...args.images.map((img) => ({
      type: 'image_url',
      image_url: {
        url: `data:${img.mimeType};base64,${img.base64}`,
        detail: 'auto',
      },
    })),
  ];

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${args.apiKey}`,
    },
    body: JSON.stringify({
      model: args.model,
      temperature: 0.1,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: args.schemaName,
          strict: true,
          schema: args.jsonSchema,
        },
      },
      messages: [
        { role: 'system', content: args.systemPrompt },
        { role: 'user', content: userContent },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI API ${res.status}: ${errText.slice(0, 260)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content;
  if (!text) {
    throw new Error('OpenAI returned empty structured response');
  }
  return JSON.parse(text);
}
