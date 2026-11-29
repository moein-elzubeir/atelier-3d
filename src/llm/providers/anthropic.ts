import type { ProviderCallArgs } from './gemini';

/**
 * Anthropic Messages REST adapter:
 *   - Uses native `tools` + `tool_choice: { type: 'tool', name }` to guarantee valid JSON
 *     matching the extraction schema (avoiding markdown fence wrapping drift).
 *   - Includes `anthropic-dangerous-direct-browser-access: true` for extension execution.
 */
export async function callAnthropicStructured(args: ProviderCallArgs): Promise<unknown> {
  const endpoint = 'https://api.anthropic.com/v1/messages';

  const userContent: Array<Record<string, unknown>> = [
    ...args.images.map((img) => ({
      type: 'image',
      source: {
        type: 'base64',
        media_type: img.mimeType,
        data: img.base64,
      },
    })),
    { type: 'text', text: args.userPrompt },
  ];

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': args.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: args.model,
      max_tokens: 2048,
      temperature: 0.1,
      system: args.systemPrompt,
      tools: [
        {
          name: args.schemaName,
          description: 'Return structured garment specification JSON.',
          input_schema: args.jsonSchema,
        },
      ],
      tool_choice: {
        type: 'tool',
        name: args.schemaName,
      },
      messages: [{ role: 'user', content: userContent }],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Anthropic API ${res.status}: ${errText.slice(0, 260)}`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type: string; name?: string; input?: unknown }>;
  };
  const toolBlock = data.content?.find(
    (block) => block.type === 'tool_use' && block.name === args.schemaName,
  );
  if (!toolBlock || !toolBlock.input) {
    throw new Error('Anthropic response missing structured tool_use output');
  }
  return toolBlock.input;
}
