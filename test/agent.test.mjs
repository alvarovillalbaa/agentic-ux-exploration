import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { OpenAIProvider, setDefaultModelProvider } from '@openai/agents';
import { prepareAgentRequest } from '../app/agent-request.ts';
import { POST } from '../app/api/agent/route.ts';

function eveReply(output) {
  const facts = [
    { type: 'delivery.admitted', data: { deliveryId: 'delivery_0' } },
    { type: 'turn.started', data: { turnId: 'turn_0', cause: { deliveryId: 'delivery_0' }, follows: null } },
    { type: 'delivery.consumed', data: { deliveryId: 'delivery_0', turnId: 'turn_0', parts: [] } },
    { type: 'content.completed', data: { partId: 'part_0', kind: 'text', phase: 'reply', value: output } },
    { type: 'turn.settled', data: { turnId: 'turn_0', outcome: 'completed', reply: ['part_0'] } },
    { type: 'delivery.settled', data: { deliveryId: 'delivery_0', turnId: 'turn_0', outcome: 'handled' } },
  ];
  return new Response(JSON.stringify({ at: '2026-11-18T00:00:00.000Z', facts }) + '\n', { headers: { 'x-eve-stream-version': '27' } });
}

// T2. The real Agents SDK sends a fictional request through a local transport fixture.
test('the OpenAI route uses Sol and Luna, validates draft blanks, and rejects excluded models before dispatch', async t => {
  const key = process.env.OPENAI_API_KEY;
  const override = process.env.OPENAI_TURN_MODEL;
  process.env.OPENAI_API_KEY = 'sk-turn-fixture';
  delete process.env.OPENAI_TURN_MODEL;
  t.after(() => {
    if (key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = key;
    if (override === undefined) delete process.env.OPENAI_TURN_MODEL;
    else process.env.OPENAI_TURN_MODEL = override;
  });
  const models = [];
  let reply = 'A fictional Turn Lab reply.';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'https://api.openai.com/v1/responses');
    const body = JSON.parse(init.body);
    models.push(body.model);
    assert.equal(body.store, false);
    assert.equal(body.max_output_tokens, 1200);
    assert.deepEqual(body.reasoning, body.model === 'gpt-6-luna' ? undefined : { effort: 'low' });
    assert.match(JSON.stringify(body.input), /Check the fictional model route/);
    return Response.json({ id: `resp_model_fixture_${models.length}`, object: 'response', model: body.model, created_at: 0,
      status: 'completed', output: [{ id: 'msg_model_fixture', type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: reply, annotations: [] }] }],
      usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28,
        input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } });
  });
  const request = (kind = 'reply') => POST(new Request('http://127.0.0.1:3000/api/agent', { method: 'POST',
    body: JSON.stringify({ provider: 'openai', kind, messages: [{ role: 'user', content: 'Check the fictional model route.' }] }),
  }));
  const defaultReply = await request();
  assert.equal(defaultReply.status, 200);
  assert.deepEqual(await defaultReply.json(), { text: reply });
  process.env.OPENAI_TURN_MODEL = '  gpt-6-luna ';
  const overrideReply = await request();
  assert.equal(overrideReply.status, 200);
  assert.deepEqual(await overrideReply.json(), { text: reply });
  assert.deepEqual(models, ['gpt-6.2-sol', 'gpt-6-luna']);
  assert.equal((await request('blank')).status, 422);
  reply = 'Budget [[USER DETAIL]], including delivery.';
  const validDraft = await request('blank');
  assert.equal(validDraft.status, 200);
  assert.deepEqual(await validDraft.json(), { text: reply });
  assert.equal((await request('interactive')).status, 200);
  assert.equal((await request('complete')).status, 422);
  reply = 'Budget [[USER DETAIL]] and venue [[USER DETAIL]].';
  assert.equal((await request('interactive')).status, 422);
  reply = 'Keep the budget as written.';
  assert.equal((await request('interactive')).status, 200);
  assert.equal((await request('complete')).status, 200);
  for (const model of ['gpt-6.2-astra', 'gpt-4.1-mini-2025-04-14']) {
    process.env.OPENAI_TURN_MODEL = model;
    assert.equal((await request()).status, 503);
  }
  assert.deepEqual(models, ['gpt-6.2-sol', ...Array(8).fill('gpt-6-luna')]);
});

test('Eve defaults to Gemini 4 Hydrogen and accepts exactly one fillable blank', async t => {
  const previous = { EVE_RESEARCH_URL: process.env.EVE_RESEARCH_URL, EVE_RESEARCH_MODEL: process.env.EVE_RESEARCH_MODEL };
  process.env.EVE_RESEARCH_URL = 'http://127.0.0.1:8080';
  delete process.env.EVE_RESEARCH_MODEL;
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const models = [];
  let result = 'Leave the garden gate open.';
  let kind = 'blank';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    if (path === '/eve/v1/session') {
      const actor = JSON.parse(JSON.parse(options.body).message);
      models.push(actor.model);
      assert.match(actor.instructions, {
        blank: /exactly one fillable blank/,
        interactive: /insert exactly one/,
        complete: /Do not repeat the draft or create another blank/,
      }[kind]);
      return Response.json({ ok: true, status: 'accepted', sessionId: 'session_0', deliveryId: 'delivery_0' }, { status: 202 });
    }
    assert.equal(path, '/eve/v1/session/session_0/stream');
    return eveReply(result);
  });
  const request = () => POST(new Request('http://127.0.0.1:3000/api/agent', { method: 'POST',
    body: JSON.stringify({ provider: 'eve', kind, messages: [{ role: 'user', content: 'Draft the fictional garden sign.' }] }),
  }));
  assert.equal((await request()).status, 422);
  result = 'North [[USER DETAIL]] and south [[USER DETAIL]].';
  assert.equal((await request()).status, 422);
  result = 'The garden opens when [[USER DETAIL]].';
  const accepted = await request();
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { text: result });
  kind = 'interactive';
  result = 'North [[USER DETAIL]] and south [[USER DETAIL]].';
  assert.equal((await request()).status, 422);
  kind = 'complete';
  assert.equal((await request()).status, 422);
  process.env.EVE_RESEARCH_MODEL = 'anthropic/claude-fable-5.2';
  assert.equal((await request()).status, 503);
  assert.deepEqual(models, Array(5).fill('google/gemini-4-hydrogen'));
});

test('the OpenAI tool pauses before execution and handles exactly one explicit decision', async t => {
  const previous = process.env.OPENAI_API_KEY;
  setDefaultModelProvider(new OpenAIProvider());
  process.env.OPENAI_API_KEY = 'sk-turn-fixture';
  t.after(() => {
    setDefaultModelProvider(new OpenAIProvider());
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  });
  const draft = 'Keep the garden gate open.';
  const responseOutputs = [];
  let holdDecision;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'https://api.openai.com/v1/responses');
    const body = JSON.parse(init.body);
    const toolOutput = body.input.find(item => item.type === 'function_call_output');
    if (toolOutput) responseOutputs.push(toolOutput.output);
    calls++;
    if (toolOutput && holdDecision) {
      holdDecision.entered.resolve(init.signal);
      await holdDecision.release.promise;
    }
    const output = toolOutput
      ? [{ id: 'msg_resumed', type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: 'The tool decision was recorded.', annotations: [] }] }]
      : [{ id: 'fc_workspace', type: 'function_call', call_id: 'call_workspace', name: 'save_workspace_draft',
        arguments: JSON.stringify({ draft }), status: 'completed' }];
    return Response.json({ id: 'resp_approval_' + calls, object: 'response', model: body.model, created_at: 0,
      status: 'completed', output,
      usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28,
        input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } });
  });
  const send = (body, origin = 'http://localhost:3000', signal) => POST(new Request('http://localhost:3000/api/agent', {
    method: 'POST', headers: { origin }, body: JSON.stringify(body), signal,
  }));
  const start = () => send({ provider: 'openai', kind: 'reply', messages: [{ role: 'user', content: 'Save this draft: ' + draft }] });
  const first = await start();
  assert.equal(first.status, 200);
  const { approval } = await first.json();
  assert.equal(approval.draft, draft);
  assert.equal(calls, 1);
  assert.deepEqual(responseOutputs, []);
  const decision = { approvalId: approval.id, approved: true };
  assert.equal((await send(decision, 'http://other.example')).status, 403);
  const [resolved, replay] = await Promise.all([send(decision), send(decision)]);
  assert.equal(resolved.status, 200);
  assert.equal(replay.status, 409);
  assert.equal((await resolved.json()).savedDraft, draft);
  assert.match(responseOutputs[0], /Draft saved in the conversation/);
  const second = (await (await start()).json()).approval;
  const declined = await send({ approvalId: second.id, approved: false });
  assert.equal(declined.status, 200);
  assert.equal((await declined.json()).savedDraft, undefined);
  assert.doesNotMatch(responseOutputs[1], /Draft saved in the conversation/);

  const third = (await (await start()).json()).approval;
  const withReceipt = { approvalId: third.id, approved: true, decisionId: crypto.randomUUID() };
  const controller = new AbortController();
  holdDecision = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
  t.after(() => holdDecision.release.resolve());
  const initial = send(withReceipt, undefined, controller.signal);
  const providerSignal = await holdDecision.entered.promise;
  controller.abort();
  assert.equal(providerSignal.aborted, false);
  const retryInFlight = send(withReceipt);
  assert.equal((await send({ ...withReceipt, approved: false })).status, 409);
  assert.equal((await send({ ...withReceipt, decisionId: crypto.randomUUID() })).status, 409);
  assert.equal((await send(withReceipt, 'http://other.example')).status, 403);
  assert.equal(responseOutputs.length, 3);

  holdDecision.release.resolve();
  const replies = await Promise.all([initial, retryInFlight, send(withReceipt)]);
  for (const reply of replies) {
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), { text: 'The tool decision was recorded.', savedDraft: draft });
  }
  const recovered = await send(withReceipt);
  assert.equal(recovered.status, 200);
  assert.equal((await recovered.json()).savedDraft, draft);
  assert.equal(calls, 6);
  assert.equal(responseOutputs.length, 3);
});

// T2. A stored fictional branch exceeds the request's message count.
test('a long branch can send its latest messages through the real agent route', async t => {
  const before = process.env.EVE_RESEARCH_URL;
  process.env.EVE_RESEARCH_URL = 'http://127.0.0.1:8080';
  t.after(() => {
    if (before === undefined) delete process.env.EVE_RESEARCH_URL;
    else process.env.EVE_RESEARCH_URL = before;
  });
  const history = Array.from({ length: 61 }, (_, index) => ({
    id: `entry-${index}`, role: index % 2 ? 'assistant' : 'user',
    content: `Fictional message ${index}`, sources: [`Fictional message ${index}`],
  }));
  const projected = history.slice(-50).map(({ role, content }) => ({ role, content }));
  const calls = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    if (path === '/eve/v1/session') {
      const actor = JSON.parse(JSON.parse(options.body).message);
      assert.deepEqual(actor.input.conversation, projected);
      return Response.json({ ok: true, status: 'accepted', sessionId: 'session_0', deliveryId: 'delivery_0' }, { status: 202 });
    }
    assert.equal(path, '/eve/v1/session/session_0/stream');
    return eveReply('Reply to the last fictional message.');
  });
  const send = body => POST(new Request('http://127.0.0.1:3000/api/agent', { method: 'POST',
    body, headers: { 'content-length': String(Buffer.byteLength(body)) },
  }));
  assert.equal((await send(JSON.stringify({ kind: 'reply', provider: 'eve', messages: history }))).status, 400);
  assert.equal(calls.mock.callCount(), 0);
  const { body, included } = prepareAgentRequest('reply', 'eve', history, true);
  assert.equal(included, 50);
  assert.deepEqual(JSON.parse(body), { kind: 'reply', provider: 'eve', messages: projected });
  const response = await send(body);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: 'Reply to the last fictional message.' });
  assert.equal(history.length, 61);
  assert.equal(calls.mock.callCount(), 2);
});

test('the request keeps a contiguous suffix and counts UTF-8 bytes including wording sources', () => {
  const past = { role: 'assistant', content: 'Earlier answer.' };
  const wide = { role: 'user', content: '界'.repeat(9980), sources: ['界'.repeat(9980)] };
  const output = { role: 'assistant', content: 'Fictional answer.' };
  const history = [past, wide, wide, output];
  const { body, included, sourceOnly } = prepareAgentRequest('continue', 'openai', history, true);
  assert.ok(Buffer.byteLength(body) <= 64_000);
  assert.equal(sourceOnly, true);
  assert.equal(included, 2);
  assert.deepEqual(JSON.parse(body).messages, [wide, output]);
  assert.equal(history.length, 4);
  const oversize = { role: 'assistant', content: 'x'.repeat(10_001) };
  const recent = prepareAgentRequest('continue', 'eve', [past, oversize, output], false);
  assert.deepEqual(JSON.parse(recent.body).messages, [output]);
  assert.throws(() => prepareAgentRequest('continue', 'eve', [past, oversize], false), /latest message/);
});

test('concurrent requests reserve at most four active provider turns and cancellation frees slots', async t => {
  const before = process.env.EVE_RESEARCH_URL;
  process.env.EVE_RESEARCH_URL = 'http://127.0.0.1:8080';
  t.after(() => {
    if (before === undefined) delete process.env.EVE_RESEARCH_URL;
    else process.env.EVE_RESEARCH_URL = before;
  });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, { signal, body }) => {
    assert.equal(String(url), 'http://127.0.0.1:8080/eve/v1/session');
    const payload = JSON.parse(body);
    const actor = JSON.parse(payload.message);
    assert.equal(actor.schema, 'research-actor-v2');
    assert.equal(actor.role, 'turn-lab');
    assert.equal(actor.model, process.env.EVE_RESEARCH_MODEL?.trim() || 'google/gemini-4-hydrogen');
    assert.match(actor.instructions, /exactly one fillable blank/);
    assert.equal(actor.input.conversation[0].content, 'Draft a synthetic welcome message.');
    assert.deepEqual(actor.skillIds, []);
    calls++;
    return new Promise((_, reject) => {
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const body = JSON.stringify({ provider: 'eve', kind: 'blank', messages: [{ role: 'user', content: 'Draft a synthetic welcome message.' }] });
  const controllers = Array.from({ length: 5 }, () => new AbortController());
  const request = signal => new Request('http://127.0.0.1:3000/api/agent', { method: 'POST', body, signal });
  const responses = controllers.map(controller => POST(request(controller.signal)));
  try {
    for (let i = 0; i < 20 && calls < 4; i++) await setImmediate();
    assert.equal(calls, 4);
  } finally {
    for (const controller of controllers) controller.abort();
  }
  const statuses = (await Promise.all(responses)).map(response => response.status);
  assert.equal(statuses.filter(status => status === 429).length, 1);
  assert.equal(statuses.filter(status => status === 502).length, 4);
  const next = new AbortController();
  const reply = POST(request(next.signal));
  await setImmediate();
  next.abort();
  assert.equal((await reply).status, 502);
  assert.equal(calls, 5);
});

test('Eve continuation receives the prior reply and reads the settled turn from the client stream', async t => {
  const before = process.env.EVE_RESEARCH_URL;
  process.env.EVE_RESEARCH_URL = 'http://127.0.0.1:8080';
  t.after(() => {
    if (before === undefined) delete process.env.EVE_RESEARCH_URL;
    else process.env.EVE_RESEARCH_URL = before;
  });
  const messages = [
    { role: 'user', content: 'Cover the arrival time first. Save the queue instructions for later.' },
    { role: 'assistant', content: 'The fictional Cedar Workshop opens at 18:30.' },
  ];
  const output = 'Please wait at the blue mat and check in individually.';
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    requests.push(path);
    if (path === '/eve/v1/session') {
      const actor = JSON.parse(JSON.parse(options.body).message);
      assert.deepEqual(actor.input.conversation, messages);
      assert.match(actor.instructions, /detail the user explicitly saved for later/);
      assert.match(actor.instructions, /Ground the addition in the conversation/);
      assert.match(actor.instructions, /Omit unspecified factual details/);
      return Response.json({ ok: true, status: 'accepted', sessionId: 'session_0', deliveryId: 'delivery_0' }, { status: 202 });
    }
    assert.equal(path, '/eve/v1/session/session_0/stream');
    return eveReply(output);
  });
  const response = await POST(new Request('http://127.0.0.1:3000/api/agent', { method: 'POST',
    body: JSON.stringify({ provider: 'eve', kind: 'continue', messages }) }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: output });
  assert.deepEqual(requests, ['/eve/v1/session', '/eve/v1/session/session_0/stream']);
});

test('Use my wording accepts an unused excerpt and rejects generated, repeated, or missing source text', async t => {
  const before = process.env.EVE_RESEARCH_URL;
  process.env.EVE_RESEARCH_URL = 'http://127.0.0.1:8080';
  t.after(() => {
    if (before === undefined) delete process.env.EVE_RESEARCH_URL;
    else process.env.EVE_RESEARCH_URL = before;
  });
  const excerpt = 'Wait at the blue mat and check in individually.';
  const opening = 'The fictional Cedar Workshop opens at 18:30.';
  const generated = 'Staff will be waiting outside Room Juniper.';
  const source = opening + ' Save this rule for later: ' + excerpt;
  const messages = [{ role: 'user', content: source + '\nContinue the draft with my detail: ' + generated, sources: [source] },
    { role: 'assistant', content: opening, sources: [generated] },
    { role: 'user', content: 'Explore this excerpt in more depth: ' + generated, sources: [] },
    { role: 'assistant', content: 'Here is the opening paragraph.' }];
  let reply = excerpt;
  let dispatched = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    if (path === '/eve/v1/session') {
      const actor = JSON.parse(JSON.parse(options.body).message);
      assert.deepEqual(actor.input, { conversation: messages.map(({ role, content }) => ({ role, content })), sources: [source] });
      assert.match(actor.instructions, /copied verbatim from a single source/);
      dispatched++;
      return Response.json({ ok: true, status: 'accepted', sessionId: 'session_0', deliveryId: 'delivery_0' }, { status: 202 });
    }
    assert.equal(path, '/eve/v1/session/session_0/stream');
    return eveReply(reply);
  });
  const request = (threads = messages, kind = 'continue') => POST(new Request('http://127.0.0.1:3000/api/agent', { method: 'POST',
    body: JSON.stringify({ provider: 'eve', kind, messages: threads, sourceOnly: true }) }));
  assert.deepEqual(await (await request()).json(), { text: excerpt });
  for (reply of [generated, opening, 'NO_EXCERPT', excerpt + ' Staff will help.']) {
    assert.equal((await request()).status, 422);
  }
  assert.equal(dispatched, 5);
  assert.equal((await request(messages.map(({ role, content }) => ({ role, content })))).status, 422);
  assert.equal((await request(messages.slice(2))).status, 422);
  assert.equal((await request([{ ...messages[0], sources: ['A fabricated source.'] }, messages[1]])).status, 400);
  assert.equal((await request(messages, 'reply')).status, 400);
  assert.equal(dispatched, 5);
});
