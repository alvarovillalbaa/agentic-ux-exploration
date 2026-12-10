// T2. The current page receives fictional browser gestures and controlled agent replies.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { prepareAgentRequest } from '../app/agent-request.ts';
import { promptFields } from '../app/composer-intent.ts';

const { outputText } = ts.transpileModule(await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});

function mount(search = '', savedThreads, tabStorage = new Map(), { tabWritesBlocked = false } = {}) {
  const requests = [];
  const listeners = new Map();
  const state = [];
  let cursor, tree;
  let dirty = true;
  let effects = [];
  let now = 1000;
  let bottom = 600;
  let dockTop = 720;
  let timerNumber = 0;
  let reviewFocusReturns = 0;
  let selection = null;
  let threadWritesBlocked = false;
  const pendingDigests = [];
  const browserCrypto = {
    randomUUID: () => crypto.randomUUID(),
    subtle: { digest(...args) {
      const digest = crypto.subtle.digest(...args);
      pendingDigests.push(digest);
      return digest;
    } },
  };
  const timers = new Map();
  let stored = JSON.stringify(savedThreads ?? [{ id: 'main', name: 'Main thread', messages: [
    { id: 'prompt', role: 'user', content: 'Tell me about the fictional garden.' },
    { id: 'answer', role: 'assistant', content: 'The garden has a north entrance.' },
  ] }]);
  const jsx = (type, props, key) => ({ type, props, key });
  const sentinel = { getBoundingClientRect: () => ({ bottom }) };
  const dock = { getBoundingClientRect: () => ({ top: dockTop }) };
  const textarea = { style: {}, scrollHeight: 46, focus() {} };
  const exports = {};
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], value => {
        const next = typeof value === 'function' ? value(state[index]) : value;
        if (!Object.is(next, state[index])) { state[index] = next; dirty = true; }
      }];
    },
    useRef(value) { return state[cursor++] ??= { current: value }; },
    useEffect(callback, dependencies) {
      const index = cursor++;
      const before = state[index];
      if (dependencies && before?.dependencies?.length === dependencies.length &&
          dependencies.every((item, i) => Object.is(item, before.dependencies[i]))) return;
      effects.push(() => { before?.cleanup?.(); state[index] = { dependencies, cleanup: callback() }; });
    },
  };
  const window = {
    innerHeight: 720,
    getSelection: () => selection,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener(name, listener) { if (listeners.get(name) === listener) listeners.delete(name); },
  };
  vm.runInNewContext(outputText, {
    exports, require(name) {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === './agent-request') return { prepareAgentRequest };
      if (name === './composer-intent') return { promptFields };
      if (name === './approvals') return { Approvals: 'approvals' };
      if (name.endsWith('/button')) return { Button: 'button' };
      if (name.endsWith('/message')) return { Message: 'article', MessageContent: 'p' };
      throw new Error(name);
    },
    window, location: { search }, Element: class {}, performance: { now: () => now },
    localStorage: { getItem: () => stored, setItem: (_key, value) => {
      if (threadWritesBlocked) throw new DOMException('The quota was exceeded.', 'QuotaExceededError');
      stored = value;
    } },
    sessionStorage: { getItem: key => tabStorage.get(key) ?? null, setItem: (key, value) => {
      if (tabWritesBlocked) throw new DOMException('The quota was exceeded.', 'QuotaExceededError');
      tabStorage.set(key, value);
    } },
    URLSearchParams, AbortController, DOMException, TextEncoder, crypto: browserCrypto,
    setTimeout(run, delay) { timers.set(++timerNumber, { run, at: now + delay }); return timerNumber; },
    clearTimeout(id) { timers.delete(id); },
    fetch(_url, request) {
      const deferred = Promise.withResolvers();
      requests.push({ input: JSON.parse(request.body), signal: request.signal,
        finish: value => deferred.resolve(Response.json(typeof value === 'string' ? { text: value } : value)),
        fail: (error, status = 503) => deferred.resolve(Response.json({ error }, { status })),
        disconnect: () => deferred.reject(new TypeError('Failed to fetch')) });
      return deferred.promise;
    },
  }, { filename: 'page.tsx' });
  const nodes = item => Array.isArray(item) ? item.flatMap(nodes) :
    item && typeof item === 'object' ? [item, ...nodes(item.props.children)] : [];
  async function flush() {
    for (let index = 0; index < 10; index++) {
      if (dirty) {
        dirty = false;
        cursor = 0;
        tree = exports.default();
        for (const item of nodes(tree)) {
          if (!item.props.ref) continue;
          item.props.ref.current = item.type === 'textarea' ? textarea : item.type === 'button' ? { focus() { reviewFocusReturns++; } } :
            item.props.className === 'composer-dock' ? dock : sentinel;
        }
        const pending = effects;
        effects = [];
        pending.forEach(effect => effect());
      }
      await Promise.all(pendingDigests.splice(0));
      await setImmediate();
      if (!dirty && !pendingDigests.length) return;
    }
    assert.fail('Fixture did not settle');
  }
  return {
    requests, flush, advance(ms) {
      now += ms;
      for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); void timer.run(); }
    }, setBottom(value) { bottom = value; },
    setDockTop(value) { dockTop = value; },
    selectExcerpt(text) {
      const node = {};
      selection = { isCollapsed: false, anchorNode: node, focusNode: node, toString: () => text };
      return { currentTarget: { closest: () => ({ querySelector: () => ({ contains: value => value === node }) }) } };
    },
    emit(name, event = {}) { listeners.get(name)?.(event); },
    elements(type, within = tree) { return nodes(within).filter(item => item.type === type); },
    button(label) { return nodes(tree).find(item => item.type === 'button' && (item.props['aria-label'] ?? item.props.children) === label); },
    storedBranches: () => JSON.parse(stored),
    blockThreadWrites() { threadWritesBlocked = true; },
    setTabWritesBlocked(blocked) { tabWritesBlocked = blocked; },
    reviewFocusReturns: () => reviewFocusReturns,
    unmount() { state.forEach(item => item?.cleanup?.()); assert.equal(listeners.size, 0); },
  };
}

test('successive deliberate scroll gestures continue a thread without consuming momentum twice', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  page.emit('scroll');
  assert.equal(page.requests.length, 0);

  page.setBottom(790);
  page.emit('keydown', { key: 'PageDown' });
  assert.equal(page.requests.length, 0);
  page.setBottom(600);
  page.setDockTop(580);
  page.emit('scroll');
  assert.equal(page.requests.length, 0);
  page.setDockTop(720);
  page.emit('scroll');
  await page.flush();
  assert.equal(page.requests.length, 1);
  page.requests[0].finish('The central paths are gravel.');
  await page.flush();
  page.emit('keydown', { key: 'PageDown', repeat: true });
  page.emit('scroll');
  assert.equal(page.requests.length, 1);

  page.emit('wheel', { deltaY: 50, deltaX: 0 });
  await page.flush();
  assert.equal(page.requests.length, 2);
  assert.equal(page.requests[1].input.messages.at(-1).content, 'The central paths are gravel.');
  page.advance(30);
  page.emit('wheel', { deltaY: 30, deltaX: 0 });
  page.requests[1].finish('Herbs grow beside the path.');
  await page.flush();
  page.advance(45);
  page.emit('wheel', { deltaY: 20, deltaX: 0 });
  page.emit('scroll');
  assert.equal(page.requests.length, 2);

  page.advance(350);
  page.emit('wheel', { deltaY: 50, deltaX: 0 });
  await page.flush();
  assert.equal(page.requests.length, 3);
  assert.equal(page.requests[2].input.messages.at(-1).content, 'Herbs grow beside the path.');
  page.requests[2].finish('The south path leads to a bench.');
  await page.flush();

  page.emit('touchstart', { touches: [{ clientY: 350 }] });
  page.emit('touchmove', { touches: [{ clientY: 310 }] });
  await page.flush();
  assert.equal(page.requests.length, 4);
  assert.equal(page.button('Continue reading').props.disabled, true);
  page.requests[3].finish('The bench faces the flowerbeds.');
  await page.flush();
  page.emit('touchmove', { touches: [{ clientY: 260 }] });
  assert.equal(page.requests.length, 4);

  page.button('Continue reading').props.onClick();
  assert.equal(page.requests.length, 5);
  assert.ok(page.requests.every(request => request.input.kind === 'continue'));
  page.requests[4].finish('The west path loops back to the entrance.');
  await page.flush();
  assert.equal(page.button('Continue reading').props.disabled, false);
});

async function type(page, value) {
  page.elements('textarea')[0].props.onChange({ target: { value } });
  await page.flush();
}
const submit = page => page.elements('form')[0].props.onSubmit({ preventDefault() {} });

test('the composer reveals editable fields as the user describes the task', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  assert.equal(page.button('Human review'), undefined);
  assert.equal(page.button('Preview approach'), undefined);
  assert.equal(page.elements('details').length, 0);

  for (const name of ['Intra-turn', 'Dynamic prompt']) {
    page.button('Next exploration').props.onClick();
    await page.flush();
    assert.equal(page.elements('h1').find(item => item.props['aria-live'] === 'polite')?.props.children, name);
  }
  await type(page, 'Schedule a garden review tomorrow at 3');
  const when = page.elements('input').find(item => item.props.placeholder === 'Add a time or date');
  assert.equal(when.props.value, 'tomorrow at 3');
  when.props.onChange({ target: { value: 'Friday at 4' } });
  await page.flush();
  const sent = submit(page);
  assert.equal(page.requests.length, 1);
  assert.match(page.requests[0].input.messages.at(-1).content, /Event: a garden review\nWhen: Friday at 4/);
  page.requests[0].finish('Organized the review details.');
  await sent;
  await page.flush();

  await type(page, '/plan');
  assert.equal(page.button('Send').props.disabled, true);
  await type(page, '/plan Keep the garden entrance clear.');
  const plan = submit(page);
  assert.equal(page.requests[1].input.messages.at(-1).content, 'Give a prioritized plan with a concrete first step. Keep the garden entrance clear.');
  page.requests[1].finish('Plan recorded.');
  await plan;
  await page.flush();
  page.button('Next exploration').props.onClick();
  await page.flush();
  page.elements('input').find(item => item.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await page.flush();
  page.button('Continue reading').props.onClick();
  const continued = page.requests[2];
  assert.equal(continued.input.sourceOnly, true);
  assert.ok(continued.input.messages.flatMap(item => item.sources ?? []).includes('Keep the garden entrance clear.'));
  continued.finish('Keep the garden entrance clear.');
  await page.flush();
});

test('combined feedforward previews the same edited draft that Send uses', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  await type(page, 'Schedule a garden review tomorrow at 3');
  page.advance(1000);
  const original = page.requests.at(-1);
  assert.equal(original.input.kind, 'feedforward');
  page.elements('input').find(item => item.props.placeholder === 'Add a time or date')
    .props.onChange({ target: { value: 'Friday at 4' } });
  await page.flush();
  assert.equal(original.signal.aborted, true);
  original.finish('I’ll use tomorrow at 3.');
  await page.flush();
  assert.ok(!page.elements('p').some(item => item.props.children === 'I’ll use tomorrow at 3.'));
  page.advance(500);
  assert.equal(page.requests.length, 1);
  page.advance(500);
  const refreshed = page.requests.at(-1);
  assert.equal(refreshed.input.kind, 'feedforward');
  assert.match(refreshed.input.messages.at(-1).content, /Event: a garden review\nWhen: Friday at 4/);
  refreshed.finish('I’ll use Friday at 4.');
  await page.flush();
  assert.ok(page.elements('p').some(item => item.props.children === 'I’ll use Friday at 4.'));
  const sent = submit(page);
  const turn = page.requests.at(-1);
  assert.equal(turn.input.kind, 'interactive');
  assert.deepEqual(turn.input.messages, refreshed.input.messages);
  turn.finish('Garden review noted.');
  await sent;
  await page.flush();

  await type(page, '/plan Keep the garden entrance clear.');
  page.advance(1000);
  const planPreview = page.requests.at(-1);
  assert.equal(planPreview.input.kind, 'feedforward');
  assert.equal(planPreview.input.messages.at(-1).content,
    'Give a prioritized plan with a concrete first step. Keep the garden entrance clear.');
  planPreview.finish('I’ll start with the entrance.');
  await page.flush();
  const planSent = submit(page);
  const plan = page.requests.at(-1);
  assert.equal(plan.input.kind, 'interactive');
  assert.deepEqual(plan.input.messages, planPreview.input.messages);
  plan.finish('Plan noted.');
  await planSent;
});

test('debounced feedforward and an answer blank use the existing conversation turn', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  const prompt = 'Draft a fictional garden sign.';
  const template = 'Please use [[USER DETAIL]] on the sign.';
  const detail = 'Keep $& with $$ and use $1 literally.';
  const filled = 'Please use ' + detail + ' on the sign.';
  await type(page, prompt);
  page.advance(500);
  assert.equal(page.requests.length, 0);
  page.advance(500);
  assert.equal(page.requests[0].input.kind, 'feedforward');
  await type(page, prompt + ' Keep it short.');
  assert.equal(page.requests[0].signal.aborted, true);
  page.requests[0].finish('Stale interpretation.');
  page.advance(1000);
  page.requests[1].finish('I’ll assume this sign is for the north entrance.');
  await page.flush();
  assert.ok(page.elements('p').some(item => item.props.children === 'I’ll assume this sign is for the north entrance.'));

  const submission = submit(page);
  const reply = page.requests.at(-1);
  assert.equal(reply.input.kind, 'interactive');
  reply.finish(template);
  await submission;
  await page.flush();
  assert.equal(page.button('Continue answer').props.disabled, true);
  page.elements('input').find(item => item.props['aria-label'] === 'Fill in the missing detail').props.onChange({ target: { value: detail } });
  await page.flush();
  page.button('Continue answer').props.onClick();
  const continuation = page.requests.at(-1);
  assert.equal(continuation.input.kind, 'complete');
  assert.deepEqual(continuation.input.messages.at(-1), { role: 'assistant', content: filled });
  const continuationError = 'The continuation added another blank. Try continuing the answer again.';
  continuation.fail(continuationError, 422);
  await page.flush();
  assert.equal(page.elements('p').find(item => item.props.role === 'alert').props.children, continuationError);
  assert.equal(page.elements('input').find(item => item.props['aria-label'] === 'Fill in the missing detail').props.value, detail);
  assert.equal(page.button('Continue answer').props.disabled, false);
  page.button('Continue answer').props.onClick();
  const retry = page.requests.at(-1);
  assert.notEqual(retry, continuation);
  assert.deepEqual(retry.input, continuation.input);
  retry.finish('Place it by the gate.');
  await page.flush();
  assert.ok(page.elements('p').some(item => item.props.children === filled + '\n\nPlace it by the gate.'));
  assert.equal(page.button('Continue answer'), undefined);
});

test('right-hand branches keep their parent and tool approval stays in the chat across slides', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  page.button('Branch from here').props.onClick({ currentTarget: { closest: () => null } });
  await page.flush();
  assert.equal(page.elements('section').length, 2);
  assert.equal(page.elements('form').length, 1);
  assert.equal(page.elements('select').length, 1);
  assert.ok(page.button('Open Branch 1'));
  await type(page, 'Save the garden sign draft.');
  const submitted = submit(page);
  page.requests.at(-1).finish({ approval: { id: 'pending-draft', draft: 'Keep this gate open.' } });
  await submitted;
  await page.flush();
  assert.ok(page.button('Save draft'));
  assert.equal(page.button('Send').props.disabled, true);
  page.button('Next exploration').props.onClick();
  await page.flush();
  assert.ok(page.button('Save draft'));
  page.button('Save draft').props.onClick();
  const { approvalId, approved, decisionId } = page.requests.at(-1).input;
  assert.deepEqual({ approvalId, approved }, { approvalId: 'pending-draft', approved: true });
  assert.match(decisionId, /^[a-f0-9-]{36}$/);
  page.requests.at(-1).finish({ text: 'Done.', savedDraft: 'Keep this gate open.' });
  await page.flush();
  assert.equal(page.button('Save draft'), undefined);
  assert.ok(page.elements('p').some(item => item.props.children === 'Keep this gate open.'));
});

test('a lost Eve tool decision response can be recovered after reopening the conversation', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  page.elements('select').find(item => item.props['aria-label'] === 'Agent').props.onChange({ target: { value: 'eve' } });
  await page.flush();
  await type(page, 'Save the garden sign draft.');
  const submitted = submit(page);
  assert.equal(page.requests.at(-1).input.provider, 'eve');
  const draft = 'Keep this gate open.';
  page.requests.at(-1).finish({ approval: { id: 'pending-draft', draft } });
  await submitted;
  await page.flush();

  page.button('Save draft').props.onClick();
  const attempt = page.requests.at(-1);
  const { decision } = page.storedBranches()[0].messages.at(-1);
  assert.deepEqual(decision, { id: attempt.input.decisionId, approved: true });
  await page.flush();
  assert.ok(page.button('Recording decision…').props.disabled);
  assert.equal(page.button('Cancel request'), undefined);
  attempt.disconnect();
  await page.flush();
  assert.ok(page.button('Retry save draft'));

  const reopened = mount('', page.storedBranches());
  t.after(() => reopened.unmount());
  await reopened.flush();
  assert.equal(reopened.requests.length, 0);
  assert.equal(reopened.button('Decline'), undefined);
  reopened.button('Retry save draft').props.onClick();
  assert.deepEqual(reopened.requests[0].input, attempt.input);
  reopened.requests[0].fail('Upstream disconnected.', 502);
  await reopened.flush();
  reopened.button('Retry save draft').props.onClick();
  assert.deepEqual(reopened.requests[1].input, attempt.input);
  reopened.requests[1].finish({ text: 'Done.', savedDraft: draft });
  await reopened.flush();
  assert.equal(reopened.button('Retry save draft'), undefined);
  assert.equal(reopened.elements('strong').filter(item => item.props.children === 'Saved draft').length, 1);
  const settled = reopened.storedBranches()[0].messages.at(-1);
  assert.equal(settled.savedDraft, draft);
  assert.equal(settled.decision, undefined);
});

async function forkFrom(page, name) {
  const pane = page.elements('section').find(item => item.props['aria-label'] === name);
  page.elements('button', pane).find(item => item.props.children === 'Branch from here').props
    .onClick({ currentTarget: { closest: () => null } });
  await page.flush();
}

async function returnTo(page, name) {
  page.elements('button').find(item => item.props.className === 'thread-caption' && item.props.children[1] === name).props.onClick();
  await page.flush();
}

// T2. The chat hands the exact selected answer to the persistent review component.
test('answer review opens on demand and remains scoped while switching branches', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  assert.equal(page.elements('approvals').length, 0);
  const opener = page.button('Review answer');
  assert.equal(opener.props['aria-expanded'], false);
  opener.props.onClick();
  await page.flush();
  const review = () => page.elements('approvals')[0]?.props;
  const active = () => page.elements('section').find(item => item.props.className.includes('current-pane') || item.props['aria-label'] === 'Conversation');
  const workspaceKey = active().key;
  assert.equal(review().hidden, false);
  assert.deepEqual(JSON.parse(JSON.stringify(review().draft)), { id: 'answer', text: 'The garden has a north entrance.' });
  assert.equal(page.button('Review answer').props['aria-expanded'], true);
  assert.equal(page.button('Review answer').props['aria-controls'], 'review-panel');

  await forkFrom(page, 'Conversation');
  assert.equal(active().key, workspaceKey);
  assert.equal(page.elements('approvals').length, 1);
  assert.equal(review().hidden, true);
  assert.equal(review().draft, undefined);
  await type(page, 'Explore the garden entrance.');
  const submitted = submit(page);
  page.requests.at(-1).finish('The entrance opens onto the orchard.');
  await submitted;
  await page.flush();
  assert.equal(review().hidden, true);

  await returnTo(page, 'Main thread');
  assert.equal(active().key, workspaceKey);
  assert.equal(review().hidden, false);
  assert.equal(review().draft.text, 'The garden has a north entrance.');
  review().onClose();
  await page.flush();
  assert.equal(page.reviewFocusReturns(), 1);
  assert.equal(review().hidden, true);
  assert.equal(page.button('Review answer').props['aria-expanded'], false);

  page.button('Open Branch 1').props.onClick();
  await page.flush();
  page.button('Review answer').props.onClick();
  await page.flush();
  assert.equal(review().draft.text, 'The entrance opens onto the orchard.');
  assert.notEqual(review().draft.id, 'answer');
  assert.equal(page.requests.length, 1);
});

test('a shared review link opens the reviewer panel without an answer selection', async t => {
  const privateDraft = JSON.stringify({ branchId: 'main', slide: 'Dynamic prompt', provider: 'eve',
    composers: [['main', { text: 'Schedule the requester’s garden review', prefilled: false }]], blanks: [] });
  const tab = new Map([['turn-lab-tab-v1', privateDraft]]);
  const page = mount('?review=review-id.reviewer-token', undefined, tab);
  t.after(() => page.unmount());
  await page.flush();
  const [panel] = page.elements('approvals');
  assert.equal(panel.props.hidden, false);
  assert.equal(panel.props.draft, undefined);
  assert.equal(panel.props.onClose, undefined);
  assert.equal(page.button('Review answer'), undefined);
  assert.equal(page.elements('textarea')[0].props.value, '');
  assert.equal(tab.get('turn-lab-tab-v1'), privateDraft);
});

test('revising an earlier prompt forks only its preceding context and keeps the original conversation', async t => {
  const earlier = [
    { id: 'intro', role: 'user', content: 'Introduce the fictional garden.' },
    { id: 'introduction', role: 'assistant', content: 'It has an orchard.' },
  ];
  const original = [
    ...earlier,
    { id: 'route', role: 'user', display: 'Describe the north path.', content: 'Describe the north path in one paragraph.' },
    { id: 'north', role: 'assistant', content: 'The north path goes to the orchard.' },
  ];
  const page = mount('', [{ id: 'main', name: 'Main thread', messages: original }]);
  t.after(() => page.unmount());
  await page.flush();
  assert.ok(page.button('Revise prompt'));
  page.button('Previous exploration').props.onClick();
  await page.flush();
  assert.equal(page.elements('h1')[0].props.children, 'Revise a prompt');
  assert.equal(page.button('Branch from here'), undefined);
  assert.equal(page.button('Review answer'), undefined);
  const revise = page.elements('button').filter(item => item.props.children === 'Revise prompt');
  assert.equal(revise.length, 2);
  revise[1].props.onClick();
  await page.flush();

  assert.equal(page.elements('textarea')[0].props.value, 'Describe the north path.');
  const child = page.elements('section').find(item => item.props['aria-label'] === 'Revision 1');
  assert.ok(child);
  assert.equal(page.elements('article', child).length, 0);
  assert.ok(page.button('Open Revision 1'));
  page.advance(1500);
  assert.equal(page.requests.length, 0);

  await type(page, 'Describe the south path instead.');
  const sent = submit(page);
  assert.deepEqual(page.requests[0].input.messages, [
    ...earlier.map(({ role, content }) => ({ role, content })),
    { role: 'user', content: 'Describe the south path instead.' },
  ]);
  await returnTo(page, 'Main thread');
  page.requests[0].finish('The south path ends at a bench.');
  await sent;
  await page.flush();
  assert.deepEqual(page.storedBranches()[0].messages, original);
  assert.equal(page.storedBranches()[1].messages.at(-1).content, 'The south path ends at a bench.');
  assert.deepEqual(page.storedBranches()[1].messages.at(-2).sources, ['Describe the south path instead.']);
  page.button('Open Revision 1').props.onClick();
  await page.flush();
  const reopened = page.elements('section').find(item => item.props['aria-label'] === 'Revision 1');
  assert.deepEqual(page.elements('p', reopened).filter(item => typeof item.props.children === 'string').map(item => item.props.children).slice(0, 2),
    ['Describe the south path instead.', 'The south path ends at a bench.']);
  assert.equal(page.requests.length, 1);
});

test('a revised assistant excerpt stays outside wording sources across reload', async t => {
  const handwritten = 'Keep the garden entrance clear.';
  const excerpt = 'The path has copper signs.';
  const original = [{ id: 'main', name: 'Main thread', messages: [
    { id: 'prompt', role: 'user', content: handwritten, sources: [handwritten] },
    { id: 'answer', role: 'assistant', content: excerpt },
  ] }];
  const tab = new Map();
  const page = mount('', original, tab);
  t.after(() => page.unmount());
  await page.flush();
  page.button('Branch from here').props.onClick(page.selectExcerpt(excerpt));
  await page.flush();
  const prefilled = `Explore this excerpt in more depth: ${excerpt}`;
  assert.equal(page.elements('textarea')[0].props.value, prefilled);
  const branched = submit(page);
  page.requests[0].finish('Here is one way to organize the fictional signs.');
  await branched;
  await page.flush();
  assert.deepEqual(page.storedBranches()[1].messages.at(-2).sources, []);

  const lane = page.elements('section').find(item => item.props['aria-label'] === 'Branch 1');
  page.elements('button', lane).find(item => item.props.children === 'Revise prompt').props.onClick();
  await page.flush();
  assert.equal(page.elements('textarea')[0].props.value, prefilled);

  for (const [name, beforeReload, expectedSources, legacyDraft] of [
    ['unchanged', null, [], false],
    ['edited', `${prefilled} Add a short checklist.`, [], false],
    ['cleared and rewritten', 'Put one notice beside the garden gate.', ['Put one notice beside the garden gate.'], false],
    ['restored with the previous draft flag', null, [], true],
  ]) {
    await t.test(name, async t => {
      const savedTab = new Map(tab);
      const draft = mount('', page.storedBranches(), savedTab);
      t.after(() => draft.unmount());
      await draft.flush();
      if (expectedSources.length) await type(draft, '');
      if (beforeReload) await type(draft, beforeReload);
      if (legacyDraft) {
        const saved = JSON.parse(savedTab.get('turn-lab-tab-v1'));
        const [, composer] = saved.composers.find(([id]) => id === saved.branchId);
        assert.equal(composer.restoredPrompt, true);
        composer.prefilled = false;
        savedTab.set('turn-lab-tab-v1', JSON.stringify(saved));
      }

      const reopened = mount('', draft.storedBranches(), savedTab);
      t.after(() => reopened.unmount());
      await reopened.flush();
      assert.equal(reopened.elements('textarea')[0].props.value, beforeReload ?? prefilled);
      const sent = submit(reopened);
      reopened.requests[0].finish('The fictional sign plan is ready.');
      await sent;
      await reopened.flush();
      assert.deepEqual(reopened.storedBranches()[2].messages.at(-2).sources, expectedSources);
      reopened.elements('input').find(item => item.props.type === 'checkbox').props.onChange({ target: { checked: true } });
      await reopened.flush();
      reopened.button('Continue reading').props.onClick();
      const continuation = reopened.requests[1];
      assert.equal(continuation.input.sourceOnly, true);
      assert.deepEqual(continuation.input.messages.flatMap(message => message.sources ?? []), [handwritten, ...expectedSources]);
      continuation.finish(handwritten);
      await reopened.flush();
    });
  }
});

test('human review has an isolated slide and keeps the selected review when navigating away', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  const current = () => page.elements('h1').find(item => item.props['aria-live'] === 'polite')?.props.children;
  const panel = () => page.elements('approvals')[0]?.props;
  assert.equal(current(), 'All interactions');
  assert.ok(page.button('Branch from here') && page.button('Continue reading') && page.button('Review answer'));
  page.button('Previous exploration').props.onClick();
  await page.flush();
  page.button('Previous exploration').props.onClick();
  await page.flush();
  assert.equal(current(), 'Human review');
  assert.equal(page.button('Branch from here'), undefined);
  assert.equal(page.button('Continue reading'), undefined);
  await type(page, 'Schedule a garden review tomorrow.');
  page.advance(1000);
  assert.equal(page.elements('input').length, 0);
  assert.equal(page.requests.length, 0);

  page.button('Review answer').props.onClick();
  await page.flush();
  const draft = panel().draft;
  assert.equal(panel().hidden, false);
  page.button('Previous exploration').props.onClick();
  await page.flush();
  assert.equal(current(), 'Branches');
  assert.equal(page.button('Review answer'), undefined);
  assert.equal(panel().hidden, true);
  assert.equal(panel().draft, undefined);
  page.button('Next exploration').props.onClick();
  await page.flush();
  assert.equal(panel().hidden, false);
  assert.deepEqual(panel().draft, draft);
});

// T2. Hold overlapping replies open on the redesigned branch canvas.
test('parent and nested branch requests settle and cancel independently', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  page.button('Continue reading').props.onClick();
  await page.flush();
  const main = page.requests[0];
  await forkFrom(page, 'Conversation');
  assert.equal(page.button('Cancel request'), undefined);
  const ancestor = page.elements('section').find(item => item.props['aria-label'] === 'Main thread');
  assert.ok(page.elements('p', ancestor).some(item => item.props.role === 'status'));
  await type(page, 'Explore the north entrance.');
  assert.equal(page.button('Send').props.disabled, false);
  const childSubmit = submit(page);
  await submit(page);
  await page.flush();
  assert.equal(page.requests.length, 2);
  assert.deepEqual(page.requests[1].input.messages.map(item => item.content), [
    'Tell me about the fictional garden.', 'The garden has a north entrance.', 'Explore the north entrance.',
  ]);
  page.requests[1].finish('The north entrance opens onto an orchard.');
  await childSubmit;
  await page.flush();
  assert.equal(main.signal.aborted, false);

  await forkFrom(page, 'Branch 1');
  await type(page, 'Explore the orchard.');
  const nestedSubmit = submit(page);
  await page.flush();
  assert.equal(page.requests.length, 3);
  assert.equal(page.requests[2].input.messages.at(-2).content, 'The north entrance opens onto an orchard.');
  page.button('Cancel request').props.onClick();
  assert.equal(page.requests[2].signal.aborted, true);
  assert.equal(main.signal.aborted, false);
  page.requests[2].finish('A late cancelled reply.');
  await nestedSubmit;
  main.finish('The main garden has a shaded wall.');
  await page.flush();
  const trees = page.storedBranches();
  assert.deepEqual(trees.map(branch => branch.messages.at(-1).content), [
    'The main garden has a shaded wall.', 'The north entrance opens onto an orchard.', 'Explore the orchard.',
  ]);
  assert.deepEqual(trees.slice(1).map(branch => branch.parent), ['main', trees[1].id]);
  assert.ok(trees.slice(1).every(branch => !branch.messages.some(entry => entry.content.includes('shaded wall'))));

  await returnTo(page, 'Branch 1');
  await type(page, 'Ask about the fruit.');
  const failed = submit(page);
  await page.flush();
  await returnTo(page, 'Main thread');
  page.requests[3].fail('Fixture provider timed out.');
  await failed;
  await page.flush();
  assert.ok(page.elements('p').every(item => item.props.role !== 'alert'));
  page.button('Open Branch 1').props.onClick();
  await page.flush();
  assert.equal(page.elements('p').find(item => item.props.role === 'alert').props.children, 'Fixture provider timed out.');

  await type(page, 'Retry in this thread.');
  const childRetry = submit(page);
  await page.flush();
  await returnTo(page, 'Main thread');
  page.button('Continue reading').props.onClick();
  await page.flush();
  page.unmount();
  assert.equal(page.requests.length, 6);
  assert.ok(page.requests.slice(-2).every(request => request.signal.aborted));
  page.requests.slice(-2).forEach(request => request.finish('A late reply after closing the page.'));
  await childRetry;
});

test('a submitted prompt and its draft removal are saved before provider dispatch', async t => {
  const tab = new Map();
  const first = mount('', undefined, tab);
  t.after(() => first.unmount());
  await first.flush();
  await type(first, 'Keep the main thread draft.');
  await forkFrom(first, 'Conversation');
  await type(first, 'Schedule a project review tomorrow.');
  first.elements('input').find(item => item.props.placeholder === 'Add a time or date').props
    .onChange({ target: { value: 'Friday at 4' } });
  await first.flush();

  const sending = submit(first);
  assert.equal(first.requests.length, 1);
  // Take the storage snapshot without a render or any effects after Send.
  const savedBranches = first.storedBranches();
  const [main, child] = savedBranches;
  const { text, fieldOverrides } = JSON.parse(tab.get('turn-lab-tab-v1')).composers[0][1];
  assert.deepEqual([text, fieldOverrides], ['Keep the main thread draft.', {}]);
  assert.deepEqual(JSON.parse(tab.get('turn-lab-tab-v1')).composers.map(([id]) => id), [main.id]);
  assert.equal(child.messages.at(-1).role, 'user');
  assert.equal(child.messages.at(-1).content, first.requests[0].input.messages.at(-1).content);
  assert.match(child.messages.at(-1).content, /When: Friday at 4/);
  assert.equal(child.messages.at(-1).replyKind, 'interactive');
  first.unmount();
  assert.equal(first.requests[0].signal.aborted, true);
  first.requests[0].finish('Reply from the closed tab.');
  await sending;
  assert.deepEqual(first.storedBranches(), savedBranches);

  const restored = mount('', savedBranches, tab);
  t.after(() => restored.unmount());
  await restored.flush();
  assert.equal(restored.requests.length, 0);
  assert.equal(restored.elements('textarea')[0].props.value, '');
  restored.button('Retry answer').props.onClick();
  assert.deepEqual(restored.requests[0].input, first.requests[0].input);
  restored.requests[0].finish('The review is ready to schedule.');
  await restored.flush();
  assert.deepEqual(restored.storedBranches()[1].messages.slice(0, -1), child.messages);
  assert.equal(restored.storedBranches()[1].messages.at(-1).content, 'The review is ready to schedule.');
  await returnTo(restored, 'Main thread');
  assert.equal(restored.elements('textarea')[0].props.value, 'Keep the main thread draft.');
});

test('two replies settling before the next render both reach browser storage', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  await type(page, 'Describe the garden.');
  const parent = submit(page);
  await page.flush();
  await forkFrom(page, 'Conversation');
  await type(page, 'Describe the orchard.');
  const child = submit(page);
  page.requests[1].finish('The orchard has an apple tree.');
  page.requests[0].finish('The garden has a shaded wall.');
  await Promise.all([parent, child]);
  assert.deepEqual(page.storedBranches().map(branch => branch.messages.at(-1).content), [
    'The garden has a shaded wall.', 'The orchard has an apple tree.',
  ]);
});

test('a submitted prompt suppresses its stale session draft after reload', async t => {
  for (const format of ['current', 'legacy without draft IDs']) await t.test(format, async sub => {
    const tab = new Map();
    const key = 'turn-lab-tab-v1';
    const parentDraft = 'Keep the main thread draft.';
    const prompt = 'Schedule a project review tomorrow.';
    const seed = mount('', undefined, tab);
    await seed.flush();
    await type(seed, parentDraft);
    await forkFrom(seed, 'Conversation');
    await type(seed, prompt);
    const history = seed.storedBranches();
    seed.unmount();
    if (format.startsWith('legacy')) {
      const saved = JSON.parse(tab.get(key));
      for (const [, draft] of saved.composers) delete draft.id;
      tab.set(key, JSON.stringify(saved));
    }
    const stale = tab.get(key);
    const childId = history[1].id;
    const oldRecord = JSON.parse(stale).composers.find(([id]) => id === childId);
    const oldDraftId = oldRecord[1].id ?? `legacy:${createHash('sha256').update(JSON.stringify(oldRecord)).digest('hex')}`;

    const first = mount('', history, tab, { tabWritesBlocked: true });
    await first.flush();
    assert.equal(first.elements('textarea')[0].props.value, prompt);
    // Neither the intervening clear nor the replacement edit reaches session storage.
    await type(first, '');
    await type(first, prompt);
    first.elements('input').find(item => item.props.placeholder === 'Add a time or date').props
      .onChange({ target: { value: 'Friday at 4' } });
    await first.flush();
    const submitted = submit(first);
    assert.equal(first.requests.length, 1);
    assert.match(first.requests[0].input.messages.at(-1).content, /When: Friday at 4/);
    assert.equal(tab.get(key), stale);
    const afterSend = first.storedBranches();
    assert.equal(afterSend[1].messages.at(-1).consumedDraftId, oldDraftId);
    first.unmount();
    first.requests[0].finish('Reply to the closed page.');
    await submitted;

    const retry = mount('', afterSend, tab, { tabWritesBlocked: true });
    await retry.flush();
    assert.equal(tab.get(key), stale);
    assert.equal(retry.elements('textarea')[0].props.value, '');
    assert.equal(retry.requests.length, 0);
    retry.button('Retry answer').props.onClick();
    assert.deepEqual(retry.requests[0].input, first.requests[0].input);
    retry.requests[0].finish('The review is ready to schedule.');
    await retry.flush();
    const answered = retry.storedBranches();
    assert.deepEqual(answered[1].messages.slice(0, -1), afterSend[1].messages);
    retry.unmount();

    const settled = mount('', answered, tab, { tabWritesBlocked: true });
    await settled.flush();
    assert.equal(settled.elements('textarea')[0].props.value, '');
    assert.equal(settled.button('Retry answer'), undefined);
    await returnTo(settled, 'Main thread');
    assert.equal(settled.elements('textarea')[0].props.value, parentDraft);
    settled.button('Open Branch 1').props.onClick();
    await settled.flush();
    settled.setTabWritesBlocked(false);
    await type(settled, prompt);
    const replacement = JSON.parse(tab.get(key)).composers.find(([id]) => id === childId)[1];
    assert.ok(replacement.id);
    assert.notEqual(replacement.id, oldDraftId);
    assert.equal(replacement.text, oldRecord[1].text);
    settled.unmount();

    const newDraft = mount('', answered, tab);
    sub.after(() => newDraft.unmount());
    await newDraft.flush();
    assert.equal(newDraft.elements('textarea')[0].props.value, prompt);
    assert.equal(newDraft.requests.length, 0);
    assert.deepEqual(newDraft.storedBranches(), answered);
  });
});

test('Send keeps the branch and edited draft recoverable when thread storage rejects a write', async t => {
  const tab = new Map();
  const first = mount('', undefined, tab);
  t.after(() => first.unmount());
  await first.flush();
  await type(first, 'Keep the main thread draft.');
  await forkFrom(first, 'Conversation');
  const prompt = 'Schedule a project review tomorrow.';
  await type(first, prompt);
  const timeField = page => page.elements('input').find(item => item.props.placeholder === 'Add a time or date');
  timeField(first).props.onChange({ target: { value: 'Friday at 4' } });
  await first.flush();
  const history = first.storedBranches();
  const drafts = tab.get('turn-lab-tab-v1');

  first.blockThreadWrites();
  const send = submit(first);
  assert.equal(first.requests.length, 0);
  await send;
  await first.flush();
  assert.deepEqual(first.storedBranches(), history);
  assert.equal(tab.get('turn-lab-tab-v1'), drafts);
  assert.equal(first.elements('textarea')[0].props.value, prompt);
  assert.equal(timeField(first).props.value, 'Friday at 4');
  assert.match(first.elements('p').find(item => item.props.role === 'alert').props.children, /thread history/);
  assert.equal(first.button('Retry answer'), undefined);

  const restored = mount('', history, tab);
  t.after(() => restored.unmount());
  await restored.flush();
  assert.equal(restored.elements('textarea')[0].props.value, prompt);
  const resumed = submit(restored);
  assert.equal(restored.requests.length, 1);
  assert.match(restored.requests[0].input.messages.at(-1).content, /When: Friday at 4/);
  assert.equal(restored.storedBranches()[1].messages.filter(entry => entry.role === 'user').length, 2);
  restored.requests[0].finish('The review is ready.');
  await resumed;
  await restored.flush();
  assert.equal(restored.elements('textarea')[0].props.value, '');
  await returnTo(restored, 'Main thread');
  assert.equal(restored.elements('textarea')[0].props.value, 'Keep the main thread draft.');
});

test('an approval waits for a saved decision ID and the route recovers exactly one result', async t => {
  const { OpenAIProvider, setDefaultModelProvider } = await import('@openai/agents');
  const { POST } = await import('../app/api/agent/route.ts');
  const oldKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-turn-fixture';
  setDefaultModelProvider(new OpenAIProvider());
  t.after(() => {
    setDefaultModelProvider(new OpenAIProvider());
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  });
  const text = 'The tool decision was recorded.';
  const draft = 'Keep the garden gate open.';
  const toolOutputs = [];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'https://api.openai.com/v1/responses');
    const body = JSON.parse(init.body);
    const toolOutput = body.input.find(item => item.type === 'function_call_output');
    if (toolOutput) toolOutputs.push(toolOutput.output);
    const output = toolOutput
      ? [{ id: 'msg_resumed', type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }] }]
      : [{ id: 'fc_workspace', type: 'function_call', call_id: 'call_workspace', name: 'save_workspace_draft',
        arguments: JSON.stringify({ draft }), status: 'completed' }];
    return Response.json({ id: `resp_storage_${++calls}`, object: 'response', model: body.model, created_at: 0,
      status: 'completed', output,
      usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28,
        input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } });
  });
  const origin = 'http://localhost:3000';
  const route = request => POST(new Request(`${origin}/api/agent`, {
    method: 'POST', headers: { origin }, body: JSON.stringify(request.input), signal: request.signal,
  }));

  for (const choice of ['Save draft', 'Decline']) await t.test(choice, async sub => {
    const counts = [calls, toolOutputs.length];
    const page = mount();
    sub.after(() => page.unmount());
    await page.flush();
    await type(page, 'Save this draft for the fictional garden sign.');
    const started = submit(page);
    const start = await route(page.requests[0]);
    assert.equal(start.status, 200);
    page.requests[0].finish(await start.json());
    await started;
    await page.flush();
    const history = page.storedBranches();
    const awaitingApproval = history[0].messages.at(-1);
    assert.equal(awaitingApproval.approval.draft, draft);

    page.blockThreadWrites();
    page.button(choice).props.onClick();
    assert.equal(page.requests.length, 1);
    await page.flush();
    assert.deepEqual(page.storedBranches(), history);
    assert.ok(page.button('Save draft'));
    assert.ok(page.button('Decline'));
    assert.match(page.elements('p').find(item => item.props.role === 'alert').props.children, /thread history/);
    assert.deepEqual([calls, toolOutputs.length], [counts[0] + 1, counts[1]]);

    const writable = mount('', history);
    sub.after(() => writable.unmount());
    await writable.flush();
    writable.button(choice).props.onClick();
    const attempt = writable.requests[0];
    const approved = choice === 'Save draft';
    assert.deepEqual(writable.storedBranches()[0].messages.at(-1).decision,
      { id: attempt.input.decisionId, approved });
    const completed = await route(attempt);
    assert.equal(completed.status, 200);
    assert.deepEqual(await completed.json(), { text, ...(approved ? { savedDraft: draft } : {}) });
    attempt.disconnect();
    await writable.flush();

    const reopened = mount('', writable.storedBranches());
    sub.after(() => reopened.unmount());
    await reopened.flush();
    reopened.button(approved ? 'Retry save draft' : 'Retry decline').props.onClick();
    const retry = reopened.requests[0];
    assert.deepEqual(retry.input, attempt.input);
    const recovered = await route(retry);
    assert.equal(recovered.status, 200);
    retry.finish(await recovered.json());
    await reopened.flush();
    const settled = reopened.storedBranches()[0].messages.at(-1);
    assert.equal(settled.content, text);
    assert.equal(settled.savedDraft, approved ? draft : undefined);
    assert.equal(settled.decision, undefined);
    assert.equal(settled.approval, undefined);
    assert.deepEqual([calls, toolOutputs.length], [counts[0] + 2, counts[1] + 1]);
    assert.equal(toolOutputs.at(-1).includes('Draft saved in the conversation.'), approved);
  });
});

test('an unanswered prompt retries once after reload without duplicating it or clearing another draft', async t => {
  const tab = new Map();
  const first = mount('', undefined, tab);
  t.after(() => first.unmount());
  await first.flush();
  await forkFrom(first, 'Conversation');
  await type(first, 'Schedule a project review tomorrow.');
  const send = submit(first);
  await first.flush();
  const submitted = first.requests[0].input;
  assert.equal(submitted.kind, 'interactive');
  assert.equal(submitted.provider, 'openai');
  first.requests[0].fail('Fixture provider timed out.');
  await send;
  await first.flush();
  await type(first, 'Keep this draft for a later turn.');
  for (let i = 0; i < 4; i++) {
    first.button('Next exploration').props.onClick();
    await first.flush();
  }
  const previous = first.storedBranches();
  assert.equal(previous[1].messages.filter(entry => entry.role === 'user').length, 2);
  first.unmount();

  const restored = mount('', previous, tab);
  t.after(() => restored.unmount());
  await restored.flush();
  restored.advance(2000);
  await restored.flush();
  assert.equal(restored.requests.length, 0);
  assert.equal(restored.elements('textarea')[0].props.value, 'Keep this draft for a later turn.');
  const provider = restored.elements('select').find(item => item.props['aria-label'] === 'Agent');
  provider.props.onChange({ target: { value: 'eve' } });
  await restored.flush();
  const retry = restored.button('Retry answer');
  assert.ok(retry, 'The unanswered prompt must have a retry action');
  retry.props.onClick();
  retry.props.onClick();
  await restored.flush();
  assert.equal(restored.requests.length, 1);
  assert.deepEqual(restored.requests[0].input, { ...submitted, provider: 'eve' });
  assert.deepEqual(restored.storedBranches(), previous);
  restored.requests[0].finish('Set the time to [[USER DETAIL]].');
  await restored.flush();
  const [parent, child] = restored.storedBranches();
  assert.deepEqual(parent, previous[0]);
  assert.deepEqual(child.messages.slice(0, -1), previous[1].messages);
  assert.equal(child.messages.at(-1).incomplete, true);
  assert.equal(restored.elements('textarea')[0].props.value, 'Keep this draft for a later turn.');
  assert.equal(restored.button('Retry answer'), undefined);
});

test('a background blank completion preserves a different branch’s identical typed detail', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  const blank = () => page.elements('input').find(item => item.props['aria-label'] === 'Fill in the missing detail');
  async function requestBlank(prompt) {
    await type(page, prompt);
    const submitted = submit(page);
    page.requests.at(-1).finish('Use [[USER DETAIL]] for the sign.');
    await submitted;
    await page.flush();
    blank().props.onChange({ target: { value: 'stone' } });
    await page.flush();
  }

  await requestBlank('Draft a sign for the garden.');
  page.button('Continue answer').props.onClick();
  const completion = page.requests.at(-1);
  assert.equal(completion.input.kind, 'complete');
  await page.flush();
  await forkFrom(page, 'Conversation');
  await requestBlank('Draft a sign for the orchard.');
  completion.finish('The main sign is ready.');
  await page.flush();
  assert.match(page.storedBranches()[0].messages.at(-1).content, /main sign is ready/);
  assert.equal(blank().props.value, 'stone');
  assert.equal(page.button('Continue answer').props.disabled, false);
});

test('edited prompt fields stay with their branch across navigation and hidden slides', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  const when = () => page.elements('input').find(item => item.props.placeholder === 'Add a time or date')?.props;
  const editTime = async value => {
    when().onChange({ target: { value } });
    await page.flush();
  };

  await type(page, 'Schedule a garden review tomorrow at 3');
  await editTime('Friday at 4');
  await forkFrom(page, 'Conversation');
  await type(page, 'Schedule an orchard review tomorrow at 3');
  await editTime('Monday at 9');

  await returnTo(page, 'Main thread');
  assert.equal(when().value, 'Friday at 4');
  page.button('Next exploration').props.onClick();
  await page.flush();
  assert.equal(when(), undefined);
  await type(page, 'Schedule a quick garden review tomorrow at 3');
  page.button('Previous exploration').props.onClick();
  await page.flush();
  assert.equal(when().value, 'Friday at 4');
  const parentSent = submit(page);
  assert.match(page.requests[0].input.messages.at(-1).content, /Event: a quick garden review\nWhen: Friday at 4/);
  page.requests[0].finish('Garden review recorded.');
  await parentSent;
  await page.flush();

  page.button('Open Branch 1').props.onClick();
  await page.flush();
  assert.equal(when().value, 'Monday at 9');
  await type(page, 'Schedule an orchard review next Wednesday');
  assert.equal(when().value, 'next Wednesday');
});

test('unsubmitted inline details survive switching between two unfinished answers', async t => {
  const page = mount();
  t.after(() => page.unmount());
  await page.flush();
  const blank = () => page.elements('input').find(item => item.props['aria-label'] === 'Fill in the missing detail').props;
  const draftBlank = async (prompt, detail) => {
    await type(page, prompt);
    const submitted = submit(page);
    page.requests.at(-1).finish('Use [[USER DETAIL]] on the sign.');
    await submitted;
    await page.flush();
    blank().onChange({ target: { value: detail } });
    await page.flush();
  };

  await draftBlank('Draft the garden sign.', 'Keep $& as written');
  await forkFrom(page, 'Conversation');
  await draftBlank('Draft the orchard sign.', 'Orchard hours');
  await returnTo(page, 'Main thread');
  assert.equal(blank().value, 'Keep $& as written');
  page.button('Continue answer').props.onClick();
  const parentCompletion = page.requests.at(-1);
  assert.equal(parentCompletion.input.messages.at(-1).content, 'Use Keep $& as written on the sign.');
  await page.flush();

  page.button('Open Branch 1').props.onClick();
  await page.flush();
  assert.equal(blank().value, 'Orchard hours');
  parentCompletion.finish('Ready for the gate.');
  await page.flush();
  assert.equal(blank().value, 'Orchard hours');
  assert.equal(page.button('Continue answer').props.disabled, false);
});

test('a reload restores the active branch, edited fields and unfinished answers without requesting a preview', async t => {
  const tab = new Map();
  const page = mount('', undefined, tab);
  await page.flush();
  await type(page, 'Draft the garden sign.');
  const request = submit(page);
  page.requests[0].finish('Use [[USER DETAIL]] on the sign.');
  await request;
  await page.flush();
  const blank = fixture => fixture.elements('input').find(item => item.props['aria-label'] === 'Fill in the missing detail').props;
  blank(page).onChange({ target: { value: 'Keep $& as written' } });
  await page.flush();
  await forkFrom(page, 'Conversation');
  const draft = 'Schedule an orchard review tomorrow at 3';
  const time = fixture => fixture.elements('input').find(item => item.props.placeholder === 'Add a time or date').props;
  await type(page, draft);
  time(page).onChange({ target: { value: 'Monday at 9' } });
  page.elements('select').find(item => item.props['aria-label'] === 'Agent').props.onChange({ target: { value: 'eve' } });
  await page.flush();
  page.button('Next exploration').props.onClick();
  await page.flush();
  const branches = page.storedBranches();
  page.unmount();

  const reopened = mount('', branches, tab);
  t.after(() => reopened.unmount());
  await reopened.flush();
  assert.equal(reopened.elements('h1')[0].props.children, 'Intra-turn');
  assert.equal(reopened.elements('textarea')[0].props.value, draft);
  assert.equal(reopened.elements('select').find(item => item.props['aria-label'] === 'Agent').props.value, 'eve');
  reopened.advance(1000);
  await reopened.flush();
  assert.equal(reopened.requests.length, 0);
  reopened.button('Previous exploration').props.onClick();
  await reopened.flush();
  assert.equal(time(reopened).value, 'Monday at 9');
  await returnTo(reopened, 'Main thread');
  assert.equal(blank(reopened).value, 'Keep $& as written');

  reopened.button('Open Branch 1').props.onClick();
  await reopened.flush();
  time(reopened).onChange({ target: { value: 'Friday at 4' } });
  await reopened.flush();
  reopened.advance(1000);
  assert.equal(reopened.requests[0].input.kind, 'feedforward');
  assert.match(reopened.requests[0].input.messages.at(-1).content, /When: Friday at 4/);
  const sent = submit(reopened);
  assert.equal(reopened.requests[1].input.provider, 'eve');
  assert.equal(reopened.requests[1].input.messages.at(-1).content, reopened.requests[0].input.messages.at(-1).content);
  reopened.requests[1].finish('Orchard review recorded.');
  await sent;
  await reopened.flush();
  const afterSend = mount('', reopened.storedBranches(), tab);
  t.after(() => afterSend.unmount());
  await afterSend.flush();
  assert.equal(afterSend.elements('textarea')[0].props.value, '');
});
