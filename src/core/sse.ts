import type { TokenUsage } from './types';

export interface SSEEvent {
  event?: string;
  data: string;
  id?: string;
}

/** Incremental Server-Sent Events parser (handles CRLF, multi-line data, comments, split chunks). */
export class SSEParser {
  private buffer = '';
  private eventName: string | undefined;
  private dataLines: string[] = [];
  private id: string | undefined;

  push(chunk: string): SSEEvent[] {
    this.buffer += chunk;
    return this.drain(false);
  }

  flush(): SSEEvent[] {
    return this.drain(true);
  }

  private drain(final: boolean): SSEEvent[] {
    const out: SSEEvent[] = [];
    let idx: number;
    while ((idx = this.indexOfLineBreak(this.buffer)) !== -1) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + (this.buffer[idx] === '\r' ? 2 : 1));
      this.consumeLine(line, out);
    }
    if (final) {
      if (this.buffer.length > 0) {
        this.consumeLine(this.buffer, out);
        this.buffer = '';
      }
      this.dispatch(out);
    }
    return out;
  }

  private indexOfLineBreak(s: string): number {
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\n' || s[i] === '\r') return i;
    }
    return -1;
  }

  private consumeLine(line: string, out: SSEEvent[]): void {
    if (line === '') {
      this.dispatch(out);
      return;
    }
    if (line.startsWith(':')) return; // comment / keep-alive
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') this.dataLines.push(value);
    else if (field === 'event') this.eventName = value;
    else if (field === 'id') this.id = value;
  }

  private dispatch(out: SSEEvent[]): void {
    if (this.dataLines.length === 0) {
      this.eventName = undefined;
      return;
    }
    out.push({ data: this.dataLines.join('\n'), event: this.eventName, id: this.id });
    this.dataLines = [];
    this.eventName = undefined;
  }
}

export interface ChatStreamResult {
  text: string;
  /** v0.4: thinking/reasoning trace (delta.reasoning_content / delta.reasoning) kept separate from the answer. */
  reasoningText?: string;
  usage?: TokenUsage;
  finishReason?: string;
  /** False when the gateway ignored stream:true and returned plain JSON (no streaming timing possible). */
  streamed?: boolean;
}

interface OpenAIChunk {
  choices?: Array<{
    delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
    message?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
    text?: string;
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  } | null;
}

function mergeUsage(prev: TokenUsage | undefined, chunk: OpenAIChunk['usage']): TokenUsage | undefined {
  if (!chunk) return prev;
  return {
    promptTokens: chunk.prompt_tokens ?? prev?.promptTokens,
    completionTokens: chunk.completion_tokens ?? prev?.completionTokens,
    totalTokens: chunk.total_tokens ?? prev?.totalTokens,
  };
}

/** Read an OpenAI-compatible streaming chat response (SSE) and emit incremental text / reasoning deltas. */
export async function readChatStream(
  response: Response,
  onDelta: (text: string) => void,
  onReasoning?: (text: string) => void,
): Promise<ChatStreamResult> {
  const contentType = response.headers.get('content-type') || '';
  const emitReasoning = (t: string) => {
    if (t && onReasoning) onReasoning(t);
  };
  // Non-streaming JSON response (some gateways ignore stream:true).
  if (contentType.includes('application/json') && !contentType.includes('event-stream')) {
    const json = (await response.json()) as OpenAIChunk;
    const choice = json.choices?.[0];
    const text = choice?.message?.content ?? choice?.delta?.content ?? choice?.text ?? '';
    if (text) onDelta(text);
    const reasoning = choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? choice?.delta?.reasoning_content ?? '';
    if (reasoning) emitReasoning(reasoning);
    return {
      text: text || '',
      reasoningText: reasoning || undefined,
      usage: mergeUsage(undefined, json.usage),
      finishReason: choice?.finish_reason ?? undefined,
      streamed: false,
    };
  }

  const body = response.body;
  if (!body) {
    const raw = await response.text();
    return { text: raw, usage: undefined, streamed: false };
  }
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  const parser = new SSEParser();
  let text = '';
  let reasoningText = '';
  let usage: TokenUsage | undefined;
  let finishReason: string | undefined;
  let streamDone = false;

  const handleEvent = (ev: SSEEvent) => {
    const data = ev.data.trim();
    if (!data) return;
    if (data === '[DONE]') {
      streamDone = true;
      return;
    }
    let chunk: OpenAIChunk;
    try {
      chunk = JSON.parse(data) as OpenAIChunk;
    } catch {
      return; // ignore malformed keep-alive lines
    }
    if (chunk.usage) usage = mergeUsage(usage, chunk.usage);
    const choice = chunk.choices?.[0];
    if (!choice) return;
    // v0.4: reasoning trace (DeepSeek reasoning_content / OpenRouter reasoning) is kept separate from the answer.
    const reasoningDelta = choice.delta?.reasoning_content ?? choice.delta?.reasoning;
    if (typeof reasoningDelta === 'string' && reasoningDelta.length > 0) {
      reasoningText += reasoningDelta;
      emitReasoning(reasoningDelta);
    }
    const delta = choice.delta?.content;
    if (typeof delta === 'string' && delta.length > 0) {
      text += delta;
      onDelta(delta);
    } else if (typeof choice.message?.content === 'string' && choice.message.content.length > 0 && text.length === 0 && choice.finish_reason) {
      text += choice.message.content;
      onDelta(choice.message.content);
    } else if (typeof choice.text === 'string' && choice.text.length > 0) {
      text += choice.text;
      onDelta(choice.text);
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  };

  try {
    while (!streamDone) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const ev of parser.push(chunk)) {
        handleEvent(ev);
        if (streamDone) break;
      }
    }
    for (const ev of parser.flush()) {
      if (streamDone) break;
      handleEvent(ev);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }
  return { text, reasoningText: reasoningText || undefined, usage, finishReason, streamed: true };
}
