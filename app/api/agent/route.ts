import { Agent, Runner, tool } from '@openai/agents';
import { Client, type ClientSession } from 'eve/client';
import { call, emptySessionView, foldEvents, interaction, openInteractions, reply, turn } from 'eve/events';
import type { ToolApproval } from '../../agent-request';

export const runtime = 'nodejs';
let running = 0;
type TurnResult = { text: string; savedDraft?: string } | { approval: ToolApproval };
type PendingApproval = { expires: number; resume: (approved: boolean, signal: AbortSignal) => Promise<TurnResult> };
type ApprovalOutcome = { status: number; body: TurnResult | { error: string; code: string } };
type DecisionReceipt = { id: string; approved: boolean; expires: number; outcome: Promise<ApprovalOutcome> };
const approvalWindowMs = 10 * 60_000;
const pending = new Map<string, PendingApproval>();
const receipts = new Map<string, DecisionReceipt>();
const saveDraftTool = 'save_workspace_draft';
const canRequestDraft = (kind: string) => kind === 'reply' || kind === 'interactive';

const instructions: Record<string, string> = {
  reply: 'Answer the most recent request concisely. Use the preceding conversation for context. Cover only what the user requests now. Save any explicitly deferred details for a later turn. Return plain text.',
  feedforward: 'While the user is still composing, surface the most important assumption they could clarify. Write one short sentence. Do not answer the prompt yet.',
  blank: 'Draft the first few sentences of your answer, leaving exactly one fillable blank in the form [[USER DETAIL]]. Put the blank where a preference or fact from the user would change the answer. Stop after those sentences.',
  interactive: 'Answer the most recent request concisely. If a material fact only the user can supply is missing, start the answer, insert exactly one [[USER DETAIL]] where that fact belongs, and stop there. Otherwise answer normally without a blank. Use plain text.',
  complete: 'Continue the last assistant answer, treating the detail filled into that answer as supplied by the user. Return only the new text that follows. Do not repeat the draft or create another blank. Use plain text.',
  continue: 'Continue where the most recent assistant response ended. Add one relevant, concrete paragraph without repeating prior material. Prioritize any detail the user explicitly saved for later. Ground the addition in the conversation. Omit unspecified factual details unless the user asks you to invent them.',
};
const excerptInstructions = 'Continue with an unused detail from the supplied sources, giving priority to any detail the user saved for later. Return one self-contained excerpt copied verbatim from a single source. Reply with the excerpt alone. If there is no suitable excerpt, return NO_EXCERPT.';
type Message = { role: 'user' | 'assistant'; content: string; sources?: unknown };

function draftText(input: unknown) {
  if (!input || typeof input !== 'object' || !('draft' in input) || typeof input.draft !== 'string' ||
      !input.draft.trim() || input.draft.length > 6000) throw new Error('Invalid workspace draft.');
  return input.draft;
}

function requestApproval(draft: string, resume: PendingApproval['resume']): TurnResult {
  for (const [id, entry] of pending) if (entry.expires <= Date.now()) pending.delete(id);
  if (pending.size >= 64) throw new Error('Too many pending tool approvals.');
  const id = crypto.randomUUID();
  pending.set(id, { expires: Date.now() + approvalWindowMs, resume });
  return { approval: { id, draft } };
}

async function openAITurn(model: string, prompt: string, input: string, kind: string, signal: AbortSignal): Promise<TurnResult> {
  const withDraftTool = canRequestDraft(kind);
  let savedDraft: string | undefined;
  const workspaceTool = tool({
    name: saveDraftTool,
    description: 'Save an exact text draft in this Turn Lab conversation. Use only when the user explicitly asks to save a draft. This requires human approval.',
    parameters: { type: 'object', properties: { draft: { type: 'string' } }, required: ['draft'], additionalProperties: false },
    needsApproval: true,
    execute(input) {
      savedDraft = draftText(input);
      return 'Draft saved in the conversation.';
    },
  });
  const agent = new Agent({ name: 'Turn Lab', instructions: prompt, model, tools: withDraftTool ? [workspaceTool] : [],
    modelSettings: { maxTokens: kind === 'feedforward' ? 256 : 1200, store: false, ...(withDraftTool ? { parallelToolCalls: false } : {}),
      ...(model.startsWith('gpt-6-luna') ? {} : { reasoning: { effort: 'low' } }) } });
  const runner = new Runner({ tracingDisabled: true });
  const result = await runner.run(agent, input, { maxTurns: withDraftTool ? 3 : 1, signal });
  if (!result.interruptions.length) return { text: result.finalOutput ?? '' };
  const [item] = result.interruptions;
  if (!withDraftTool || result.interruptions.length !== 1 || item.name !== workspaceTool.name || !item.arguments) {
    throw new Error('Unsupported tool approval.');
  }
  const draft = draftText(JSON.parse(item.arguments));
  return requestApproval(draft, async (approved, signal) => {
    if (approved) result.state.approve(item);
    else result.state.reject(item, { message: 'The user declined to save this draft.' });
    try {
      const resumed = await runner.run(agent, result.state, { maxTurns: 3, signal });
      return { text: resumed.finalOutput?.trim() || (savedDraft ? 'Draft saved.' : 'Draft declined.'),
        ...(savedDraft ? { savedDraft } : {}) };
    } catch (error) {
      if (savedDraft) return { text: 'Draft saved.', savedDraft };
      throw error;
    }
  });
}

type EveApproval = { interactionId: string; callId: string; turnId: string };

async function finishEveDraft(session: ClientSession, request: EveApproval, draft: string, approved: boolean, signal: AbortSignal): Promise<TurnResult> {
  await session.respond([{ interactionId: request.interactionId, optionId: approved ? 'approve' : 'deny' }], { signal });
  let view = emptySessionView();
  let recorded: TurnResult | undefined;
  try {
    for await (const event of session.stream({ signal, startIndex: 0 })) {
      view = foldEvents(view, [event]);
      const answer = interaction(view, request.interactionId);
      if (answer?.status !== 'settled') continue;
      if (answer.outcome !== (approved ? 'accepted' : 'declined')) throw new Error('Eve did not apply the draft decision.');
      const action = call(view, request.callId);
      const current = turn(view, request.turnId);
      if (approved && action?.outcome === 'completed') {
        if (!action.clearedBy || !('interactionId' in action.clearedBy) || action.clearedBy.interactionId !== request.interactionId ||
            draftText(action.output) !== draft) throw new Error('The executed draft did not match the approval.');
        recorded = { text: 'Draft saved.', savedDraft: draft };
      } else if (!approved && action?.outcome === 'rejected') recorded = { text: 'Draft declined.' };
      if (current?.status === 'settled') {
        if (!recorded) throw new Error('Eve ended the turn without recording the draft decision.');
        const text = reply(view, request.turnId).map(part => part.kind === 'text' && typeof part.value === 'string' ? part.value : '').join('').trim();
        return text ? { ...recorded, text } : recorded;
      }
      if (recorded && openInteractions(view).some(item => item.turnId === request.turnId && item.interactionId !== request.interactionId)) {
        return recorded;
      }
    }
  } catch (error) {
    if (!recorded) throw error;
  }
  if (!recorded) throw new Error('Eve did not record the draft decision.');
  return recorded;
}

async function eveTurn(client: Client, model: string, prompt: string, context: unknown, kind: string, signal: AbortSignal): Promise<TurnResult> {
  const draftApproval = canRequestDraft(kind);
  const { delivery, session } = await client.sessions.create({ message: JSON.stringify({
    schema: 'research-actor-v2', role: 'turn-lab', model,
    instructions: prompt, input: context, evidenceIds: [], skillIds: [], ...(draftApproval ? { draftApproval } : {}),
  }), signal });
  const result = await delivery?.result({ signal });
  if (result?.status === 'completed' && typeof result.reply === 'string') return { text: result.reply };
  if (result?.status !== 'awaiting-input') throw new Error('Eve did not complete the turn');
  const open = result.interactions.filter(item => item.status === 'open');
  const [item] = open;
  if (!draftApproval || open.length !== 1 || item.request.kind !== 'approval' || item.call?.name !== saveDraftTool) {
    throw new Error('Unsupported Eve approval.');
  }
  const draft = draftText(item.call.input);
  const request = { interactionId: item.interactionId, callId: item.call.callId, turnId: item.turnId };
  return requestApproval(draft, (approved, signal) => finishEveDraft(session, request, draft, approved, signal));
}

async function finishDecision(entry: PendingApproval, approved: boolean, signal: AbortSignal): Promise<ApprovalOutcome> {
  running++;
  try { return { status: 200, body: await entry.resume(approved, signal) }; }
  catch { return { status: 502, body: { error: 'The agent could not finish after the decision.', code: 'decision_failed' } }; }
  finally { running--; }
}

async function resolveApproval(request: Request, approvalId: unknown, approved: unknown, decisionId: unknown) {
  if (request.headers.get('origin') !== new URL(request.url).origin) {
    return Response.json({ error: 'Open the lab to record a decision.' }, { status: 403 });
  }
  if (typeof approvalId !== 'string' || typeof approved !== 'boolean' || (decisionId !== undefined &&
      (typeof decisionId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(decisionId)))) {
    return Response.json({ error: 'Choose a valid tool decision.' }, { status: 400 });
  }
  const now = Date.now();
  for (const [id, receipt] of receipts) if (receipt.expires <= now) receipts.delete(id);
  const receipt = receipts.get(approvalId);
  if (receipt && receipt.id === decisionId && receipt.approved === approved) {
    const result = await receipt.outcome;
    return Response.json(result.body, { status: result.status });
  }
  const entry = pending.get(approvalId);
  if (!entry || entry.expires <= now) {
    pending.delete(approvalId);
    return Response.json({ error: 'This tool request has expired or was already decided.', code: 'approval_unavailable' }, { status: 409 });
  }
  if (running >= 4) return Response.json({ error: 'The lab is busy.' }, { status: 429 });
  pending.delete(approvalId);
  const timeout = AbortSignal.timeout(70_000);
  // An accepted retryable decision can finish even if the browser disconnects.
  const outcome = finishDecision(entry, approved, decisionId ? timeout : AbortSignal.any([request.signal, timeout]));
  if (decisionId) {
    if (receipts.size >= 64) {
      const oldest = [...receipts].find(([, recent]) => recent.expires !== Infinity);
      if (oldest) receipts.delete(oldest[0]);
    }
    const recorded = { id: decisionId, approved, expires: Infinity, outcome };
    receipts.set(approvalId, recorded);
    void outcome.then(() => { recorded.expires = Date.now() + approvalWindowMs; });
  }
  const result = await outcome;
  return Response.json(result.body, { status: result.status });
}

export async function POST(request: Request) {
  if (Number(request.headers.get('content-length') ?? 0) > 64_000) return Response.json({ error: 'Request is too large.' }, { status: 413 });
  let input;
  try {
    const raw = await request.text();
    if (raw.length > 64_000) return Response.json({ error: 'Request is too large.' }, { status: 413 });
    input = JSON.parse(raw);
  } catch { return Response.json({ error: 'Enter a valid request.' }, { status: 400 }); }
  if (input && Object.hasOwn(input, 'approvalId')) return resolveApproval(request, input.approvalId, input.approved, input.decisionId);
  if (!Object.hasOwn(instructions, input?.kind) || !['openai', 'eve'].includes(input?.provider) || !Array.isArray(input.messages) ||
      !input.messages.length || input.messages.length > 50 || input.messages.some((message: { role?: string; content?: unknown }) =>
        !['user', 'assistant'].includes(String(message?.role)) || typeof message?.content !== 'string' || message.content.length > 10000)) {
    return Response.json({ error: 'Enter a message and choose a provider.' }, { status: 400 });
  }
  const messages: Message[] = input.messages;
  if (input.sourceOnly !== undefined && (input.kind !== 'continue' || typeof input.sourceOnly !== 'boolean')) {
    return Response.json({ error: 'Use my wording applies to a continuation.' }, { status: 400 });
  }
  const sources = new Set<string>();
  if (input.sourceOnly) {
    for (const { role, content, sources: entries } of messages) {
      if (role !== 'user' || entries === undefined) continue;
      if (!Array.isArray(entries) || entries.length > 2 || entries.some(entry =>
        typeof entry !== 'string' || !entry.trim() || !content.includes(entry))) {
        return Response.json({ error: 'The continuation sources must come from your messages.' }, { status: 400 });
      }
      for (const entry of entries) sources.add(entry);
    }
    if (!sources.size) return Response.json({ error: 'Send a message with the text you want to continue from.' }, { status: 422 });
  }
  const model = input.provider === 'openai'
    ? process.env.OPENAI_TURN_MODEL?.trim() || 'gpt-6.2-sol'
    : process.env.EVE_RESEARCH_MODEL?.trim() || 'google/gemini-4-hydrogen';
  if (/^(?:(?:openai\/)?(?:gpt-6\.2-astra|gpt-4\.1-mini)|(?:anthropic\/)?claude-fable)(?:-|$)/i.test(model)) {
    return Response.json({ error: 'Turn Lab excludes Astra, Fable, and GPT-4.1 mini.' }, { status: 503 });
  }
  if (running >= 4) return Response.json({ error: 'The lab is busy.' }, { status: 429 });
  running++;
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(70_000)]);
    const conversation = messages.map(({ role, content }) => ({ role, content }));
    const context = { conversation, ...(input.sourceOnly ? { sources: [...sources] } : {}) };
    const prompt = input.sourceOnly ? excerptInstructions : instructions[input.kind];
    let answer;
    if (input.provider === 'openai') {
      if (!process.env.OPENAI_API_KEY) return Response.json({ error: 'Set OPENAI_API_KEY on the server.' }, { status: 503 });
      const result = await openAITurn(model, prompt, JSON.stringify(input.sourceOnly ? context : conversation), input.kind, signal);
      if ('approval' in result) return Response.json(result);
      answer = result.text;
    } else {
      const baseUrl = process.env.EVE_RESEARCH_URL;
      if (!baseUrl) return Response.json({ error: 'Set EVE_RESEARCH_URL to the Turn Lab Eve agent.' }, { status: 503 });
      const client = new Client({ baseUrl, ...(process.env.EVE_RESEARCH_TOKEN ? { auth: { bearer: process.env.EVE_RESEARCH_TOKEN } } : {}) });
      const result = await eveTurn(client, model, prompt, context, input.kind, signal);
      if ('approval' in result) return Response.json(result);
      answer = result.text;
    }
    signal.throwIfAborted();
    if (typeof answer !== 'string' || !answer.trim()) throw new Error('The agent returned no text');
    const blankCount = answer.split('[[USER DETAIL]]').length - 1;
    if (input.kind === 'blank' && blankCount !== 1) {
      return Response.json({ error: 'The draft must contain one fillable blank. Try drafting again.' }, { status: 422 });
    }
    if (input.kind === 'interactive' && blankCount > 1) {
      return Response.json({ error: 'The draft contained more than one blank. Try drafting again.' }, { status: 422 });
    }
    if (input.kind === 'complete' && blankCount) {
      return Response.json({ error: 'The continuation added another blank. Try continuing the answer again.' }, { status: 422 });
    }
    if (input.sourceOnly) {
      const excerpt = answer.trim();
      if (excerpt === 'NO_EXCERPT' || ![...sources].some(source => source.includes(excerpt)) ||
          messages.some(message => message.role === 'assistant' && message.content.includes(excerpt))) {
        return Response.json({ error: 'The agent did not find an unused excerpt from your wording.' }, { status: 422 });
      }
      answer = excerpt;
    }
    return Response.json({ text: answer });
  } catch { return Response.json({ error: 'The provider interrupted the turn.' }, { status: 502 }); }
  finally { running--; }
}
