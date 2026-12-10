export type GenerationKind = 'reply' | 'feedforward' | 'blank' | 'interactive' | 'complete' | 'continue';
export type ToolApproval = { id: string; draft: string };
type Message = { role: 'user' | 'assistant'; content: string; sources?: string[] };

// These are the limits enforced by the agent route.
const maxMessages = 50;
const maxMessageLength = 10_000;
const maxRequestBytes = 64_000;
const encoder = new TextEncoder();

export function prepareAgentRequest(kind: GenerationKind, provider: string, history: readonly Message[], useWording: boolean) {
  const sourceOnly = kind === 'continue' && useWording;
  const messages: Message[] = [];
  const request = { kind, provider, messages, ...(sourceOnly ? { sourceOnly: true } : {}) };
  let bytes = encoder.encode(JSON.stringify(request)).byteLength;

  for (let index = history.length - 1; index >= 0 && messages.length < maxMessages; index--) {
    const { role, content, sources } = history[index];
    if (content.length > maxMessageLength) break;
    const message = { role, content, ...(sourceOnly && role === 'user' && sources ? { sources } : {}) };
    const nextBytes = encoder.encode(JSON.stringify(message)).byteLength + (messages.length ? 1 : 0);
    if (bytes + nextBytes > maxRequestBytes) break;
    bytes += nextBytes;
    messages.push(message);
  }

  if (!messages.length) throw new Error('The latest message does not fit in one request.');
  messages.reverse();
  return { body: JSON.stringify(request), included: messages.length, sourceOnly };
}
