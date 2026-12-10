import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { registerHooks } from 'node:module';
import { Duplex } from 'node:stream';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { createApproval, decide, publicRecord } from '../app/api/approval/state.ts';
import * as drafts from '../app/reviewed-drafts.ts';
import 'next/dist/server/node-environment-baseline.js';

const { addApprovedDraft, isReviewedDraftKey, loadReviewedDrafts, mergeReviewedDrafts, persistApprovedDraft,
  syncDraftReview, trackedDraftReviewIds } = drafts;

const { NodeNextRequest, NodeNextResponse } = await import('next/dist/server/base-http/node.js');
const { addRequestMeta } = await import('next/dist/server/request-meta.js');
const { RouteKind } = await import('next/dist/server/route-kind.js');
const { AppRouteRouteModule } = await import('next/dist/server/route-modules/app-route/module.js');
const { sendResponse } = await import('next/dist/server/send-response.js');
const { NextRequestAdapter, signalFromNodeResponse } = await import('next/dist/server/web/spec-extension/adapters/next-request.js');
const routeURL = new URL('../app/api/approval/route.ts', import.meta.url);
const listenOrigin = 'http://127.0.0.1:3000';
const labURL = new URL('http://localhost:3000/api/approval');

async function loadApprovalRoute() {
  // The native Node runner needs the extensions that Next resolves in the app.
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL === routeURL.href) {
      if (specifier === './state') return nextResolve('./state.ts', context);
      if (specifier === 'next/headers') return nextResolve('next/headers.js', context);
    }
    return nextResolve(specifier, context);
  } });
  try {
    const userland = await import(routeURL.href);
    return new AppRouteRouteModule({
      userland,
      definition: {
        kind: RouteKind.APP_ROUTE, page: '/api/approval/route', pathname: labURL.pathname,
        filename: 'route', bundlePath: 'app/api/approval/route',
      },
      distDir: '.next',
      relativeProjectDir: '',
      resolvedPagePath: routeURL.pathname,
    });
  }
  finally { hooks.deregister(); }
}

function socketEndpoint(peer) {
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, done) { peer().push(Buffer.from(chunk)); done(); },
    final(done) { peer().push(null); done(); },
  });
  socket.setTimeout = socket.setNoDelay = socket.setKeepAlive = () => socket;
  return socket;
}

async function requestApproval(route, url, headers, form) {
  // Run the native HTTP parsers and installed Next adapters without a listening port.
  const clientSocket = socketEndpoint(() => serverSocket);
  const serverSocket = socketEndpoint(() => clientSocket);
  const server = createServer();
  try {
    return await new Promise((resolve, reject) => {
      server.once('request', async (incoming, outgoing) => {
        try {
          const nodeRequest = new NodeNextRequest(incoming);
          addRequestMeta(nodeRequest, 'initURL', new URL(incoming.url, listenOrigin).href);
          const nextRequest = NextRequestAdapter.fromNodeNextRequest(nodeRequest, signalFromNodeResponse(outgoing));
          const context = {
            renderOpts: { supportsDynamicResponse: true },
            sharedContext: { buildId: 'approval-test', deploymentId: '' },
            previewProps: {},
          };
          const response = await route.handle(nextRequest, context);
          await sendResponse(nodeRequest, new NodeNextResponse(outgoing), response, context.renderOpts.pendingWaitUntil);
        } catch (error) { reject(error); }
      });
      server.emit('connection', serverSocket);
      const client = request(url, {
        method: form ? 'POST' : 'GET',
        headers: { ...headers, connection: 'close' },
        createConnection: () => clientSocket,
      }, async response => {
        try {
          const chunks = [];
          for await (const chunk of response) chunks.push(chunk);
          resolve({ status: response.statusCode, headers: response.headers, body: JSON.parse(Buffer.concat(chunks)) });
        } catch (error) { reject(error); }
      });
      client.once('error', reject);
      client.end(form ? JSON.stringify(form) : undefined);
    });
  } finally {
    clientSocket.destroy();
    serverSocket.destroy();
  }
}

function browserSession(route) {
  let cookie = '';
  return async function send(query = '', form) {
    const url = new URL(labURL);
    url.search = query;
    const headers = { cookie, ...(form ? { origin: url.origin, 'content-type': 'application/json' } : {}) };
    const response = await requestApproval(route, url, headers, form);
    const setCookie = response.headers['set-cookie']?.[0];
    if (setCookie) cookie = setCookie.split(';', 1)[0];
    return response;
  };
}

const draft = { id: 'a2135785-e5f5-4fc8-92ba-26ac190bb112', text: 'Draft opening line.\nDraft closing line.' };

test('blocking and automatic approvals settle according to their configured mode', () => {
  const blocked = createApproval('owner', 'blocking', 'Save draft', 0);
  assert.equal(publicRecord(blocked, 'owner', 0).state, 'pending');
  assert.equal(decide(blocked, 'owner', 'approve', null, 0), 200);
  assert.equal(decide(blocked, 'owner', 'cancel', null, 1), 409);
  assert.equal(publicRecord(createApproval('owner', 'auto', 'Save draft', 0), 'owner', 0).state, 'applied');
});

test('undo is accepted only before the server deadline', () => {
  const cancelled = createApproval('owner', 'undo', 'Save draft', 0);
  assert.equal(decide(cancelled, 'owner', 'cancel', null, 11_999), 200);
  assert.equal(publicRecord(cancelled, 'owner', 12_001).state, 'cancelled');
  const expired = createApproval('owner', 'undo', 'Save draft', 0);
  assert.equal(decide(expired, 'owner', 'cancel', null, 12_000), 409);
  assert.equal(publicRecord(expired, 'owner', 12_001).state, 'applied');
});

test('cross-user review needs a valid token and a different actor', () => {
  const approval = createApproval('owner', 'cross-user', 'Save draft', 0);
  const token = publicRecord(approval, 'owner', 0).reviewToken;
  assert.equal(decide(approval, 'owner', 'approve', token, 0), 403);
  assert.equal(decide(approval, 'reviewer', 'approve', 'invalid', 0), 409);
  assert.equal(publicRecord(approval, 'reviewer', 0).reviewToken, undefined);
  assert.equal(decide(approval, 'reviewer', 'approve', token, 0), 200);
  assert.equal(publicRecord(approval, 'owner', 0).state, 'applied');
});

// T2. Exercise the actual route and HTTP cookie serialization with independent sessions.
test('a separate reviewer sees the exact draft and approval saves it once in the requester workspace', async () => {
  const route = await loadApprovalRoute();
  const owner = browserSession(route);
  const reviewer = browserSession(route);
  const form = { operation: 'create', mode: 'cross-user', title: 'Review answer', draft };
  const wrongOrigin = await requestApproval(route, labURL, { origin: 'https://other.example' }, form);
  assert.equal(wrongOrigin.status, 403);
  assert.equal(wrongOrigin.headers['set-cookie'], undefined);
  const invalid = await browserSession(route)('', { ...form, draft: { ...draft, text: ' ' } });
  assert.equal(invalid.status, 400);
  const created = await owner('', form);
  assert.equal(created.status, 201);
  assert.equal(created.headers['set-cookie']?.length, 1);
  const [ownerCookie] = created.headers['set-cookie'];
  assert.match(ownerCookie, /^turn-lab-actor=[a-f0-9]{48}(?=;)/);
  for (const attribute of ['Path=/', 'Max-Age=43200', 'HttpOnly', 'SameSite=strict']) {
    assert.ok(ownerCookie.split('; ').includes(attribute));
  }
  const { id, reviewToken } = created.body;
  const decision = { id, reviewToken, operation: 'approve' };
  const selfApproval = await owner('', decision);
  assert.equal(selfApproval.status, 403);
  assert.equal(selfApproval.headers['set-cookie'], undefined);
  const uninvited = await reviewer('?id=' + id);
  assert.equal(uninvited.status, 404);
  assert.equal(uninvited.headers['set-cookie']?.length, 1);
  assert.notEqual(uninvited.headers['set-cookie'][0], ownerCookie);
  assert.deepEqual(addApprovedDraft([], created.body), []);

  const invite = await reviewer('?id=' + id + '&reviewToken=' + reviewToken);
  assert.equal(invite.status, 200);
  assert.equal(invite.headers['cache-control'], 'no-store');
  assert.equal(invite.body.isOwner, false);
  assert.deepEqual(invite.body.draft, draft);
  assert.equal(invite.body.reviewToken, undefined);
  const approved = await reviewer('', decision);
  assert.equal(approved.status, 200);
  assert.equal(approved.body.state, 'applied');
  assert.equal((await reviewer('', decision)).status, 409);
  assert.deepEqual(addApprovedDraft([], approved.body), []);

  const returned = await owner('?id=' + id);
  assert.equal(returned.body.state, 'applied');
  const saved = addApprovedDraft([], returned.body);
  assert.deepEqual(saved, [draft]);
  assert.strictEqual(addApprovedDraft(saved, returned.body), saved);
});

// T2. Submit conflicting decisions through the same route with separate cookie jars.
test('a reviewer approval racing a requester cancellation settles once', async () => {
  const route = await loadApprovalRoute();
  const owner = browserSession(route);
  const reviewer = browserSession(route);
  const created = await owner('', { operation: 'create', mode: 'cross-user', title: 'Review answer', draft });
  const { id, reviewToken } = created.body;
  const invite = '?id=' + id + '&reviewToken=' + reviewToken;
  assert.equal((await reviewer(invite)).status, 200);

  const decisions = await Promise.all([
    reviewer('', { id, reviewToken, operation: 'approve' }),
    owner('', { id, operation: 'cancel' }),
  ]);
  assert.deepEqual(decisions.map(result => result.status).sort(), [200, 409]);
  const winningState = decisions[0].status === 200 ? 'applied' : 'cancelled';
  const [ownerState, reviewerState] = await Promise.all([owner('?id=' + id), reviewer(invite)]);
  assert.equal(ownerState.body.state, winningState);
  assert.equal(reviewerState.body.state, winningState);
  assert.deepEqual(addApprovedDraft([], ownerState.body), winningState === 'applied' ? [draft] : []);
  assert.deepEqual(addApprovedDraft([], reviewerState.body), []);
});

// T2. Two tabs load different snapshots of one browser's storage.
test('independent draft saves converge without overwriting an older tab or the saved archive', () => {
  const legacyKey = 'turn-lab-reviewed-drafts';
  const oldDraft = { id: 'older-draft', text: 'Saved before individual keys were used.' };
  const legacyValue = JSON.stringify([oldDraft]);
  const items = new Map([[legacyKey, legacyValue], [legacyKey + ':damaged', 'invalid JSON'], ['unrelated', 'keep']]);
  const storage = {
    get length() { return items.size; },
    key: index => [...items.keys()][index] ?? null,
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
  };
  const owner = 'owner';
  const first = publicRecord(createApproval(owner, 'auto', 'Save first answer', 0, draft), owner, 0);
  const nextDraft = { id: '400f0fa2-4852-4b6a-95e5-639266df3c22', text: 'A second, independently reviewed answer.' };
  const second = publicRecord(createApproval(owner, 'auto', 'Save second answer', 0, nextDraft), owner, 0);
  const firstTab = addApprovedDraft(loadReviewedDrafts(storage), first);
  const secondTab = addApprovedDraft(loadReviewedDrafts(storage), second);

  persistApprovedDraft(storage, first);
  persistApprovedDraft(storage, second);
  persistApprovedDraft(storage, first);
  persistApprovedDraft(storage, { ...second, isOwner: false, draft: { ...nextDraft, id: 'from-reviewer' } });
  persistApprovedDraft(storage, { ...second, state: 'cancelled', draft: { ...nextDraft, id: 'cancelled' } });

  const reloaded = loadReviewedDrafts(storage);
  assert.deepEqual(reloaded, [oldDraft, draft, nextDraft]);
  assert.deepEqual(mergeReviewedDrafts(firstTab, reloaded), [oldDraft, draft, nextDraft]);
  assert.deepEqual(mergeReviewedDrafts(secondTab, reloaded), [oldDraft, nextDraft, draft]);
  assert.equal(storage.getItem(legacyKey), legacyValue);
  assert.equal(storage.getItem('unrelated'), 'keep');
  assert.equal(storage.length, 5);
  assert.equal(isReviewedDraftKey(legacyKey + ':' + draft.id), true);
  assert.equal(isReviewedDraftKey('unrelated'), false);
});

test('reviewed drafts follow the blocking, undo, and auto modes', () => {
  const owner = 'owner';
  const blocking = createApproval(owner, 'blocking', 'Save draft', 0, draft);
  assert.deepEqual(addApprovedDraft([], publicRecord(blocking, owner, 0)), []);
  assert.equal(decide(blocking, owner, 'approve', null, 1), 200);
  assert.deepEqual(addApprovedDraft([], publicRecord(blocking, owner, 1)), [draft]);

  const cancel = createApproval(owner, 'undo', 'Save draft', 0, draft);
  assert.equal(decide(cancel, owner, 'cancel', null, 11_999), 200);
  assert.deepEqual(addApprovedDraft([], publicRecord(cancel, owner, 12_000)), []);
  const expire = createApproval(owner, 'undo', 'Save draft', 0, draft);
  assert.deepEqual(addApprovedDraft([], publicRecord(expire, owner, 11_999)), []);
  assert.deepEqual(addApprovedDraft([], publicRecord(expire, owner, 12_000)), [draft]);
  assert.deepEqual(addApprovedDraft([], publicRecord(createApproval(owner, 'auto', 'Save draft', 0, draft), owner, 0)), [draft]);
});

// T2. The requester browser reloads its tracked reviews without any tab-scoped state.
test('a fresh tab can recover multiple settled reviews and save approved drafts exactly once', async t => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const route = await loadApprovalRoute();
  const owner = browserSession(route);
  const reviewer = browserSession(route);
  const approvedElsewhere = { id: 'ceff8425-0366-40db-8641-818f84e4f48d', text: 'Approved by a reviewer after the tab closed.' };
  const cancelled = { id: 'ab35daf5-293b-456d-a8fc-5e07980a5747', text: 'Cancelled before the deadline.' };
  const data = new Map();
  let storageFull = false;
  let saves = 0;
  const storage = {
    get length() { return data.size; },
    key: index => [...data.keys()][index] ?? null,
    getItem: key => data.get(key) ?? null,
    setItem(key, value) {
      if (isReviewedDraftKey(key)) {
        if (storageFull) throw new Error('Storage quota exceeded');
        saves++;
      }
      data.set(key, value);
    },
    removeItem: key => data.delete(key),
  };
  const create = async (mode, value) => {
    const { status, body } = await owner('', { operation: 'create', mode, title: 'Review answer', draft: value });
    assert.equal(status, 201);
    syncDraftReview(storage, body);
    return body;
  };
  const undo = await create('undo', draft);
  const shared = await create('cross-user', approvedElsewhere);
  const cancelledUndo = await create('undo', cancelled);
  assert.deepEqual(trackedDraftReviewIds(storage), [undo.id, shared.id, cancelledUndo.id]);
  assert.deepEqual(loadReviewedDrafts(storage), []);
  assert.equal((await reviewer('?id=' + undo.id)).status, 404);

  now = 11_999;
  assert.equal((await owner('', { operation: 'cancel', id: cancelledUndo.id })).status, 200);
  const approved = await reviewer('', { operation: 'approve', id: shared.id, reviewToken: shared.reviewToken });
  assert.equal(approved.status, 200);
  syncDraftReview(storage, approved.body);
  assert.deepEqual(loadReviewedDrafts(storage), []);

  now = 12_000;
  const records = await Promise.all(trackedDraftReviewIds(storage).map(id => owner('?id=' + id)));
  assert.deepEqual(records.map(record => record.body.state), ['applied', 'applied', 'cancelled']);
  storageFull = true;
  assert.throws(() => syncDraftReview(storage, records[0].body), /quota/);
  assert.ok(trackedDraftReviewIds(storage).includes(undo.id));
  storageFull = false;
  for (const record of [...records, ...records]) syncDraftReview(storage, record.body);
  assert.deepEqual(loadReviewedDrafts(storage), [draft, approvedElsewhere]);
  assert.deepEqual(trackedDraftReviewIds(storage), []);
  assert.equal(saves, 2);
});

// T2. Mount the review component with a real local route and separate requester and reviewer identities.
test('background reviews and all inline answer review modes settle through the real route', { timeout: 4000 }, async t => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const route = await loadApprovalRoute();
  const owner = browserSession(route);
  const reviewer = browserSession(route);
  const values = new Map();
  const storage = {
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const create = async (title, mode) => {
    const { status, body } = await owner('', { operation: 'create', mode, title, draft: { id: crypto.randomUUID(), text: title + ' exact draft.' } });
    assert.equal(status, 201);
    syncDraftReview(storage, body);
    return body;
  };
  const current = await create('Open review', 'blocking');
  const approved = await create('Separate reviewer', 'cross-user');
  const cancelled = await create('Cancelled elsewhere', 'blocking');
  const { outputText } = ts.transpileModule(await readFile(new URL('../app/approvals.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });

  const state = [];
  const timers = new Set();
  const requests = [];
  const submissions = [];
  const reads = new Set();
  const exports = {};
  const jsx = (_type, props) => props;
  let cursor, tree;
  let effects = [];
  let dirty = true;
  let latestDraft;
  let inline = false;
  let hidden = false;
  let closed = 0;
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], value => {
        const next = typeof value === 'function' ? value(state[index]) : value;
        if (!Object.is(next, state[index])) { state[index] = next; dirty = true; }
      }];
    },
    useRef(value) { return state[cursor++] ??= { current: value }; },
    useEffect(callback, dependencies) {
      const index = cursor++;
      const before = state[index];
      if (before && dependencies.length === before.dependencies.length &&
          dependencies.every((item, i) => Object.is(item, before.dependencies[i]))) return;
      effects.push(() => { before?.cleanup?.(); state[index] = { dependencies, cleanup: callback() }; });
    },
  };
  runInNewContext(outputText, {
    exports, require(name) {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === './reviewed-drafts') return drafts;
      if (name.endsWith('/button')) return { Button: 'button' };
      throw new Error(name);
    },
    Date, URL, URLSearchParams, AbortController, location: { search: '' }, localStorage: storage,
    sessionStorage: { getItem: () => current.id, setItem() {} },
    window: { addEventListener() {}, removeEventListener() {} },
    setTimeout(callback) { timers.add(callback); return callback; },
    clearTimeout(callback) { timers.delete(callback); },
    async fetch(url, { signal, method, body }) {
      const query = new URL(url, labURL);
      if (method !== 'POST') {
        assert.equal(query.searchParams.get('reviewToken'), '');
        requests.push(query.searchParams.get('id'));
      }
      const work = owner(query.search, method === 'POST' ? JSON.parse(body) : undefined);
      reads.add(work);
      try {
        const result = await work;
        signal?.throwIfAborted();
        if (method === 'POST') submissions.push(result);
        return Response.json(result.body, { status: result.status });
      } finally { reads.delete(work); }
    },
  });
  t.after(() => {
    state.forEach(entry => entry?.cleanup?.());
    assert.equal(timers.size, 0);
  });
  async function render() {
    do {
      if (dirty) {
        dirty = false;
        cursor = 0;
        tree = exports.Approvals({ draft: latestDraft, hidden, onClose: inline ? () => { closed++; } : undefined });
        effects.splice(0).forEach(effect => effect());
      }
      await Promise.all([...reads]);
      await setImmediate();
    } while (dirty || reads.size);
  }
  const text = node => typeof node === 'string' || typeof node === 'number' ? String(node)
    : Array.isArray(node) ? node.map(text).join(' ') : textChildren(node);
  const textChildren = node => node?.children ? text(node.children) : '';
  function find(node, matches) {
    if (Array.isArray(node)) {
      for (const child of node) {
        const result = find(child, matches);
        if (result) return result;
      }
    } else if (node && typeof node === 'object') {
      return matches(node) ? node : find(node.children, matches);
    }
  }
  const button = label => find(tree, node => (node.type === 'submit' || node.onClick) && textChildren(node) === label);
  const chooseMode = value => find(tree, node => node['aria-label'] === 'Approval mode').onChange({ target: { value } });
  async function poll() {
    const ready = [...timers];
    ready.forEach(callback => { timers.delete(callback); void callback(); });
    await render();
  }

  await render();
  assert.match(text(tree), /Other pending reviews \(\s*2\s*\)/);
  assert.match(text(tree), /Open review Waiting for approval/);
  assert.equal((await reviewer(`?id=${approved.id}&reviewToken=${approved.reviewToken}`)).status, 200);
  assert.equal((await reviewer('', { id: approved.id, operation: 'approve', reviewToken: approved.reviewToken })).status, 200);
  assert.equal((await owner('', { id: cancelled.id, operation: 'cancel' })).status, 200);

  await poll();
  assert.deepEqual(loadReviewedDrafts(storage), [approved.draft]);
  assert.match(text(tree), /Saved drafts \(\s*1\s*\) Separate reviewer exact draft\./);
  assert.match(text(tree), /Open review Waiting for approval/);
  await poll();
  assert.doesNotMatch(text(tree), /Other pending reviews|Cancelled elsewhere/);
  assert.deepEqual(trackedDraftReviewIds(storage), [current.id]);
  const readsAfterSettling = requests.length;
  await poll();
  assert.deepEqual(requests.slice(readsAfterSettling), [current.id]);
  assert.deepEqual(loadReviewedDrafts(storage), [approved.draft]);

  assert.equal(button('Try action').disabled, true);
  assert.equal((await owner('', { id: current.id, operation: 'approve' })).status, 200);
  await poll();
  const undoDraft = { id: crypto.randomUUID(), text: 'Draft staged during the undo mode.' };
  latestDraft = undoDraft;
  chooseMode('undo');
  await render();
  button('Review latest answer').onClick();
  await render();
  assert.equal(submissions[0].status, 201);
  const undo = submissions[0].body;
  assert.match(text(tree), /Applies in 12s/);
  assert.equal(button('Try action').disabled, false);
  assert.equal(button('Answer already in review').disabled, true);

  chooseMode('cross-user');
  await render();
  const form = find(tree, node => node.onSubmit);
  form.onSubmit({ preventDefault() {} });
  form.onSubmit({ preventDefault() {} });
  await render();
  assert.equal(submissions.length, 2);
  const shared = submissions[1].body;
  assert.equal(submissions[1].status, 201);
  assert.match(text(tree), /Waiting for another reviewer/);
  assert.match(text(tree), /Other pending reviews \(\s*1\s*\).*Draft staged during the undo mode/);
  button(undoDraft.text).onClick();
  await render();
  assert.match(text(tree), /Applies in 12s/);
  assert.equal(button('Undo').disabled, false);
  button(shared.title).onClick();
  await render();
  assert.match(text(tree), /Waiting for another reviewer/);

  const autoDraft = { id: crypto.randomUUID(), text: 'Another answer staged while the reviewer was pending.' };
  latestDraft = autoDraft;
  chooseMode('auto');
  await render();
  button('Review latest answer').onClick();
  await render();
  assert.equal(submissions[2].body.state, 'applied');
  assert.deepEqual(trackedDraftReviewIds(storage), [undo.id, shared.id]);
  assert.deepEqual(loadReviewedDrafts(storage), [approved.draft, current.draft, autoDraft]);
  assert.equal((await reviewer(`?id=${shared.id}&reviewToken=${shared.reviewToken}`)).status, 200);
  assert.equal((await reviewer('', { id: shared.id, operation: 'approve', reviewToken: shared.reviewToken })).status, 200);
  now = undo.deadline;
  await poll();
  await poll();
  assert.deepEqual(loadReviewedDrafts(storage), [approved.draft, current.draft, autoDraft, undoDraft]);
  assert.match(text(tree), /Saved drafts \(\s*4\s*\)/);
  assert.doesNotMatch(text(tree), /Other pending reviews/);
  assert.deepEqual(trackedDraftReviewIds(storage), []);

  inline = true;
  for (const mode of ['blocking', 'undo', 'cross-user', 'auto']) {
    latestDraft = { id: crypto.randomUUID(), text: `${mode} first line.\nSecond line kept verbatim.` };
    chooseMode(mode);
    dirty = true;
    await render();
    assert.ok(text(tree).includes(latestDraft.text));
    assert.equal(button('Try action'), undefined);
    assert.equal(button('Start review').disabled, false);
    const submit = find(tree, node => node.onSubmit);
    submit.onSubmit({ preventDefault() {} });
    await render();
    const started = submissions.at(-1).body;
    assert.equal(started.mode, mode);
    assert.deepEqual(started.draft, latestDraft);
    assert.equal(started.state, mode === 'auto' ? 'applied' : 'pending');

    if (mode === 'blocking') button('Approve').onClick();
    if (mode === 'undo') {
      hidden = true;
      dirty = true;
      await render();
      assert.equal(tree.hidden, true);
      now = started.deadline;
      await poll();
      hidden = false;
      dirty = true;
    }
    if (mode === 'cross-user') {
      assert.ok(button('Copy review link'));
      assert.equal((await reviewer('', { id: started.id, operation: 'approve', reviewToken: started.reviewToken })).status, 200);
      await poll();
    }
    await render();
    assert.deepEqual(loadReviewedDrafts(storage).filter(item => item.id === latestDraft.id), [latestDraft]);
  }
  button('Close review').onClick();
  assert.equal(closed, 1);
});
