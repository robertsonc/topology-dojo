/**
 * The one place that knows the shape of a Workers AI chat call: what a turn's
 * `ModelRequest` looks like on the wire, how a reply is read, and what an
 * error means for the person waiting.
 *
 * Shapes: `ChatCompletionsInput` / `ChatCompletionsOutput` in
 * `@cloudflare/workers-types`; error codes:
 * https://developers.cloudflare.com/workers-ai/platform/errors/
 */
import type { TurnNoticeCode } from './model.js';
import type { ModelReply, ModelRequest } from './turn-loop.js';

export function modelInput(request: ModelRequest): Record<string, unknown> {
  return {
    messages: request.messages,
    tools: request.tools,
    tool_choice: request.toolChoice,
    max_completion_tokens: request.maxOutputTokens,
    // Low, not zero: tool arguments should be predictable.
    temperature: 0.2,
    // The model thinks by default, and thinking counts as output: it would
    // use up the per-step allowance before the first tool call.
    chat_template_kwargs: { enable_thinking: false },
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function count(value: unknown): number {
  return typeof value === 'number' && value > 0 ? Math.floor(value) : 0;
}

export function modelReply(output: unknown): ModelReply {
  const { choices, usage } = record(output);
  const choice = record(Array.isArray(choices) ? choices[0] : undefined);
  if (!choice.message)
    throw new Error('the model answered in a shape this app does not know');
  const message = record(choice.message);
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  return {
    text: typeof message.content === 'string' ? message.content : '',
    toolCalls: calls.map((raw, index) => {
      const call = record(raw);
      const fn = record(call.function);
      return {
        id: typeof call.id === 'string' && call.id ? call.id : `call_${index}`,
        type: 'function' as const,
        function: {
          name: String(fn.name ?? ''),
          // Text in the documented shape; some models send the object.
          arguments:
            typeof fn.arguments === 'string'
              ? fn.arguments
              : JSON.stringify(fn.arguments ?? {}),
        },
      };
    }),
    cutOff: choice.finish_reason === 'length',
    ...(usage
      ? {
          usage: {
            input: count(record(usage).prompt_tokens),
            output: count(record(usage).completion_tokens),
            cached: count(
              record(record(usage).prompt_tokens_details).cached_tokens,
            ),
          },
        }
      : {}),
  };
}

export interface ModelFailure {
  code: Extract<TurnNoticeCode, 'budget' | 'unavailable' | 'failed'>;
  message: string;
  /** Worth one more try straight away. */
  retry: boolean;
}

/**
 * What a failed model call means. The binding's error carries the code only in
 * its text as far as Cloudflare documents it, so the text is what is matched;
 * anything unknown is a plain failure.
 */
export function modelFailure(error: unknown): ModelFailure {
  const text = error instanceof Error ? error.message : String(error);
  if (/spend(ing)? limit|\b3036\b|daily free allocation/i.test(text))
    return {
      code: 'budget',
      message: 'The assistant has used up its budget for today.',
      retry: false,
    };
  if (/\b3040\b|out of capacity|capacity temporarily exceeded/i.test(text))
    return {
      code: 'unavailable',
      message: 'The model is busy right now. Try again in a minute.',
      retry: true,
    };
  if (/\b3007\b|\b3008\b|timed? ?out|\b408\b|\b429\b|\b50[0234]\b/i.test(text))
    return {
      code: 'unavailable',
      message: 'The model did not answer. Try again in a minute.',
      retry: false,
    };
  return {
    code: 'failed',
    message: 'The assistant ran into a problem.',
    retry: false,
  };
}
