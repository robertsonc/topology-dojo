/**
 * One assistant turn: call the model, run the tools it asks for, repeat until
 * it answers or a limit is reached.
 *
 * It only stages changes; the caller commits them (`worker/chat.ts`). When a
 * step or token limit is near, the model gets one last call without tools to
 * say what it did, so work already staged is kept and explained rather than
 * thrown away. When every call is refused several steps in a row, nothing is
 * kept.
 */
import {
  TURN_LIMITS,
  type TurnActivity,
  type TurnNoticeCode,
  type TurnUsage,
} from './model.js';
import type { ModelTool, ToolOutcome } from './chat-tools.js';

export interface ModelToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: ModelToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string };

export interface ModelRequest {
  messages: ChatMessage[];
  tools: ModelTool[];
  /** `none` asks for words only; the tool list stays, so the prefix does. */
  toolChoice: 'auto' | 'none';
  maxOutputTokens: number;
}

export interface ModelReply {
  text: string;
  toolCalls: ModelToolCall[];
  /** The reply stopped at `maxOutputTokens`. */
  cutOff: boolean;
  /** Tokens as the provider counted them, when it said. */
  usage?: { input: number; output: number; cached: number };
}

export interface TurnLoopOptions {
  messages: ChatMessage[];
  tools: ModelTool[];
  callModel: (request: ModelRequest) => Promise<ModelReply>;
  callTool: (name: string, args: string) => Promise<ToolOutcome>;
  /** Throws when the turn was stopped or ran out of time. */
  checkpoint: () => void;
  onActivity: (activity: TurnActivity) => void;
  onStaged: (operations: number) => void;
  /** Errors the staged changes would leave in the diagram. */
  problems: () => readonly string[];
  /** What the staged changes lack of what was asked for. */
  unmet: () => readonly string[];
  /** Counted up as the turn goes, so it is right however the turn ends. */
  usage: TurnUsage;
}

export interface TurnLoopResult {
  reply: string;
  /** The limit that ended the turn, if one did. */
  limit?: Extract<TurnNoticeCode, 'steps' | 'tokens' | 'rejected'>;
  /** The last refusal, with `limit: 'rejected'`. */
  refusal?: string;
}

/** Output kept back for the closing summary. */
const SUMMARY_TOKENS = 256;
/** Characters per token when estimating a prompt: JSON runs denser than prose. */
const CHARS_PER_TOKEN = 3;

const SUMMARY_REQUEST =
  'You have reached the limit for one message. Do not call tools. In one or two sentences, say what you changed and what is left to do.';

/** What a step that ran out of room is told, and the person if it goes on. */
const CUT_OFF = {
  forModel:
    'Your call was too long and was cut off, so nothing in it was used. Send it again in smaller parts: the devices first, then the links in another call. Use mesh to link every device in one list to every device in another.',
  detail: 'the change was too long to write in one go; ask for a part of it',
};
const UNREADABLE = {
  forModel:
    'That call could not be read, so nothing in it was used. Send it again as a tool call, with less in it.',
  detail: 'the model wrote a change in a form that could not be read',
};

/** Whether text is a tool call that the provider did not recognise as one,
 * which is how one that was cut off can arrive. */
function isStrayCall(text: string): boolean {
  return /<\/?(tool_call|arg_key|arg_value)>/.test(text);
}

/** The call as the history keeps it. Servers parse the arguments of earlier
 * calls again, and one that is not an object fails the whole next request. */
function readableCall(call: ModelToolCall): ModelToolCall {
  try {
    const args: unknown = JSON.parse(call.function.arguments);
    if (args && typeof args === 'object' && !Array.isArray(args)) return call;
  } catch {
    // Not JSON.
  }
  return { ...call, function: { ...call.function, arguments: '{}' } };
}

export function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / CHARS_PER_TOKEN);
}

export async function runTurn(
  options: TurnLoopOptions,
): Promise<TurnLoopResult> {
  const { tools, callModel, callTool, checkpoint, usage } = options;
  const messages = [...options.messages];
  const toolTokens = estimateTokens(tools);
  let failedSteps = 0;
  let askedToRepair = false;
  let refusal = '';

  const ask = async (
    toolChoice: 'auto' | 'none',
    maxOutputTokens: number,
  ): Promise<ModelReply> => {
    checkpoint();
    const reply = await callModel({
      messages,
      tools,
      toolChoice,
      maxOutputTokens,
    });
    usage.steps += 1;
    usage.inputTokens +=
      reply.usage?.input ?? toolTokens + estimateTokens(messages);
    usage.outputTokens +=
      reply.usage?.output ?? estimateTokens([reply.text, reply.toolCalls]);
    usage.cachedTokens += reply.usage?.cached ?? 0;
    checkpoint();
    return reply;
  };

  for (;;) {
    const nextPrompt = toolTokens + estimateTokens(messages);
    const inputLeft = TURN_LIMITS.inputTokens - usage.inputTokens;
    const outputLeft =
      TURN_LIMITS.outputTokens - usage.outputTokens - SUMMARY_TOKENS;
    const lastStep = usage.steps >= TURN_LIMITS.steps - 1;
    // The closing summary reads the prompt once more, so a working step needs
    // room for two.
    const tokensShort =
      outputLeft < SUMMARY_TOKENS || inputLeft < 2 * nextPrompt;
    if (usage.steps > 0 && (lastStep || tokensShort)) {
      const limit = lastStep ? 'steps' : 'tokens';
      if (inputLeft < nextPrompt) return { reply: '', limit };
      messages.push({ role: 'user', content: SUMMARY_REQUEST });
      const summary = await ask('none', SUMMARY_TOKENS);
      return { reply: summary.text.trim(), limit };
    }

    const reply = await ask(
      'auto',
      Math.min(TURN_LIMITS.outputTokensPerStep, outputLeft),
    );
    const refuse = (why: typeof CUT_OFF): string => {
      refusal = why.detail;
      options.onActivity({
        label: 'A change was refused',
        ok: false,
        detail: why.detail,
      });
      return why.forModel;
    };
    if (!reply.toolCalls.length && isStrayCall(reply.text)) {
      messages.push({
        role: 'user',
        content: refuse(reply.cutOff ? CUT_OFF : UNREADABLE),
      });
      failedSteps += 1;
      if (failedSteps >= TURN_LIMITS.failedSteps)
        return { reply: '', limit: 'rejected', refusal };
      continue;
    }
    if (!reply.toolCalls.length) {
      const problems = options.problems();
      const unmet = options.unmet();
      if ((!problems.length && !unmet.length) || askedToRepair)
        return { reply: reply.text.trim() };
      askedToRepair = true;
      if (reply.text) messages.push({ role: 'assistant', content: reply.text });
      messages.push({
        role: 'user',
        content: [
          ...(problems.length
            ? [
                `Your staged changes leave errors, so they cannot be applied yet: ${JSON.stringify(problems)}`,
              ]
            : []),
          ...(unmet.length
            ? [
                `The diagram does not have what was asked for yet: ${JSON.stringify(unmet)}`,
              ]
            : []),
          'Fix these with the tools, then answer again.',
        ].join(' '),
      });
      continue;
    }

    messages.push({
      role: 'assistant',
      content: reply.text,
      tool_calls: reply.toolCalls.map(readableCall),
    });
    let anyOk = false;
    for (const [index, call] of reply.toolCalls.entries()) {
      checkpoint();
      if (reply.cutOff && index === reply.toolCalls.length - 1) {
        // The end of it is missing, even if what is there can be read.
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({ error: refuse(CUT_OFF) }),
        });
        continue;
      }
      const outcome = await callTool(
        call.function.name,
        call.function.arguments,
      );
      options.onActivity(outcome.activity);
      if (outcome.staged) options.onStaged(outcome.staged.total);
      if (outcome.ok) anyOk = true;
      else refusal = outcome.activity.detail ?? '';
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: outcome.content,
      });
    }
    failedSteps = anyOk ? 0 : failedSteps + 1;
    if (failedSteps >= TURN_LIMITS.failedSteps)
      return { reply: '', limit: 'rejected', refusal };
  }
}
