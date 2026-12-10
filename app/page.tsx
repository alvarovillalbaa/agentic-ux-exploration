'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Message, MessageContent } from '../components/ai-elements/message';
import { Button } from '../components/ui/button';
import { prepareAgentRequest, type GenerationKind, type ToolApproval } from './agent-request';
import { promptFields } from './composer-intent';
import { Approvals } from './approvals';
import type { ApprovalDraft } from './api/approval/state';

const slides = ['All interactions', 'Intra-turn', 'Dynamic prompt', 'Scroll to continue', 'Branches', 'Human review', 'Revise a prompt'];
const composerHints = [
  'Try starting with “Schedule”, “Remind me to”, or “Compare”.',
  'The agent can surface an assumption while you type.',
  'Try “Schedule a project review tomorrow”.',
  'Scroll past the reply to continue it.',
  'Branch from any reply to explore a different direction.',
  'Send a message, then select Review answer.',
  'Send a message, then select Revise prompt to try a different version.',
];
const composerPlaceholders = [
  'Message the agent…',
  'Ask the agent…',
  'Describe what you want to do…',
  'Ask about something you want to explore…',
  'Start a conversation to branch from…',
  'Ask the agent for a draft…',
  'Write a prompt to try…',
];
const wheelGestureGapMs = 250;
const tabStorageKey = 'turn-lab-tab-v1';
type ToolDecision = { id: string; approved: boolean };
type Entry = { id: string; role: 'user' | 'assistant'; content: string; sources?: string[];
  replyKind?: 'reply' | 'interactive'; consumedDraftId?: string;
  display?: string; incomplete?: boolean; approval?: ToolApproval; decision?: ToolDecision; savedDraft?: string };
type Branch = { id: string; name: string; parent?: string; forkAt?: string; messages: Entry[] };
type ComposerInput = { text: string; prefilled: boolean; restoredPrompt?: boolean; fieldOverrides?: Record<string, string>; recovered?: boolean };
type ComposerDraft = ComposerInput & { id: string };
type BlankDraft = { message: string; text: string };
type SavedTab = { branchId: string; slide: string; provider: string; sourceOnly: boolean;
  composers: [string, ComposerInput & { id?: string }][]; blanks: [string, BlankDraft][] };
type ThreadRequest = { busy: boolean; error: string };
type BranchSave = 'best-effort' | 'required';
const initialBranch: Branch = { id: 'main', name: 'Main thread', messages: [] };

async function legacyComposerId(branch: string, draft: ComposerInput) {
  const bytes = new TextEncoder().encode(JSON.stringify([branch, draft]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return 'legacy:' + Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function recoverTabDrafts(tab: Partial<SavedTab>, branches: Branch[]) {
  const byId = new Map(branches.map(branch => [branch.id, branch]));
  const composers = new Map<string, ComposerDraft>();
  const blanks = new Map<string, BlankDraft>();
  for (const entry of Array.isArray(tab.composers) ? tab.composers : []) {
    if (!Array.isArray(entry)) continue;
    const [id, draft] = entry;
    const branch = byId.get(id);
    if (!branch || typeof draft?.text !== 'string' || !draft.text || draft.text.length > 6000) continue;
    const draftId = typeof draft.id === 'string' && draft.id ? draft.id : await legacyComposerId(id, draft);
    if (branch.messages.some(message => message.consumedDraftId === draftId)) continue;
    const fieldOverrides = Object.fromEntries(promptFields(draft.text).flatMap(({ label }) => {
      const value = draft.fieldOverrides?.[label];
      return typeof value === 'string' && value.length <= 500 ? [[label, value]] : [];
    }));
    const restoredPrompt = draft.restoredPrompt === true;
    // Older untouched revisions can recover the exclusion from their parent prompt.
    const original = restoredPrompt && branch.parent
      ? byId.get(branch.parent)?.messages.find(message => message.id === branch.forkAt)
      : undefined;
    const prefilled = draft.prefilled === true || (original?.role === 'user' && original.sources?.length === 0);
    composers.set(id, { id: draftId, text: draft.text, prefilled, restoredPrompt, fieldOverrides, recovered: true });
  }
  for (const entry of Array.isArray(tab.blanks) ? tab.blanks : []) {
    if (!Array.isArray(entry)) continue;
    const [id, draft] = entry;
    const last = byId.get(id)?.messages.at(-1);
    if (last?.role === 'assistant' && last.incomplete && last.id === draft?.message &&
        typeof draft.text === 'string' && draft.text && draft.text.length <= 500) {
      blanks.set(id, { message: last.id, text: draft.text });
    }
  }
  return { composers, blanks };
}

function selectedExcerpt(button: HTMLButtonElement) {
  const content = button.closest('[data-slot="message"]')?.querySelector('[data-slot="message-content"]');
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !content?.contains(selection.anchorNode) || !content.contains(selection.focusNode)) return '';
  return selection.toString().trim().slice(0, 500);
}

function sharedPrefix(branch: Branch, parent?: Branch) {
  const forkIndex = branch.messages.findIndex(entry => entry.id === branch.forkAt);
  if (forkIndex >= 0) return forkIndex + 1;
  let index = 0;
  while (parent && branch.messages[index] && branch.messages[index].id === parent.messages[index]?.id) index++;
  return index;
}

export default function Page() {
  const [slide, setSlide] = useState(0);
  const [provider, setProvider] = useState('openai');
  const [branches, setBranches] = useState<Branch[]>([initialBranch]);
  const [branchId, setBranch] = useState('main');
  const [hydrated, setHydrated] = useState(false);
  const [hasReviewLink, setHasReviewLink] = useState(false);
  const [review, setReview] = useState<{ thread: string; draft: ApprovalDraft; open: boolean } | null>(null);
  const [composerDrafts, setComposerDrafts] = useState(() => new Map<string, ComposerDraft>());
  const [preview, setPreview] = useState('');
  const [blankDrafts, setBlankDrafts] = useState(() => new Map<string, BlankDraft>());
  const [requests, setRequests] = useState(() => new Map<string, ThreadRequest>());
  const [storageError, setStorageError] = useState('');
  const [tabStorageError, setTabStorageError] = useState(false);
  const [sourceOnly, setSourceOnly] = useState(false);
  const latestBranches = useRef<Branch[]>([initialBranch]);
  const latestComposers = useRef(composerDrafts);
  // A rejected write can leave an older composer snapshot in session storage.
  const savedComposerIds = useRef(new Map<string, string>());
  const active = useRef(new Map<string, AbortController>());
  const sentinel = useRef<HTMLDivElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const composerDock = useRef<HTMLDivElement>(null);
  const activePane = useRef<HTMLElement>(null);
  const reviewOpener = useRef<HTMLButtonElement>(null);
  const scrollIntentUntil = useRef(0);
  const lastWheelAt = useRef(-Infinity);
  const touchStartY = useRef<number | undefined>(undefined);
  const branch = branches.find(item => item.id === branchId) ?? initialBranch;
  const busy = requests.get(branchId)?.busy ?? false;
  const error = requests.get(branchId)?.error || storageError ||
    (tabStorageError ? 'This tab could not save your unsent input for reload.' : '');
  const blankDraft = blankDrafts.get(branchId);
  const blankDetail = blankDraft && blankDraft.message === branch.messages.at(-1)?.id ? blankDraft.text : '';
  const composerDraft = composerDrafts.get(branchId);
  const fieldOverrides = composerDraft?.fieldOverrides ?? {};
  const prompt = composerDraft?.text ?? '';
  const enabled = (index: number) => slide === 0 || slide === index;
  const command = enabled(2) ? prompt.match(/^\s*\/(compare|plan)(?=\s|$)/) : null;
  const dynamicMode = command?.[1];
  const promptText = prompt.slice(command?.[0].length ?? 0).trim();
  const fields = enabled(2) && !dynamicMode ? promptFields(promptText) : [];
  const framing = dynamicMode === 'compare' ? 'Compare the alternatives and give one trade-off per option. ' :
    dynamicMode === 'plan' ? 'Give a prioritized plan with a concrete first step. ' : '';
  const details = fields.flatMap(field => {
    const value = (fieldOverrides[field.label] ?? field.value).trim();
    return value ? [`${field.label}: ${value}`] : [];
  });
  const draftContent = framing + promptText +
    (details.length ? `\n\nStructured details:\n${details.join('\n')}\nUse these details if they differ from the original request.` : '');
  const needsApproval = branch.messages.some(entry => Boolean(entry.approval));
  const submittingDecision = busy && branch.messages.some(entry => entry.approval && entry.decision);
  const reviewEnabled = enabled(5);
  const revisionEnabled = enabled(6);
  const reviewVisible = hasReviewLink || (reviewEnabled && Boolean(review?.open && review.thread === branch.id));
  const path = [branch];
  for (let cursor = branch; (enabled(4) || revisionEnabled) && cursor.parent;) {
    const parent = branches.find(item => item.id === cursor.parent);
    if (!parent || path.includes(parent)) break;
    path.unshift(parent);
    cursor = parent;
  }
  const splitView = path.length > 1;
  const composerLabel = dynamicMode === 'compare' ? 'What should the agent compare?' :
    dynamicMode === 'plan' ? 'What outcome should the plan pursue?' : 'Message the agent';

  useEffect(() => {
    const reviewLink = Boolean(new URLSearchParams(location.search).get('review'));
    let disposed = false;
    let storedBranches = [initialBranch];
    try {
      const saved = localStorage.getItem('turn-lab-branches');
      if (saved) {
        const value: Branch[] = JSON.parse(saved);
        if (Array.isArray(value) && value.some(item => item.id === 'main')) {
          storedBranches = value;
          latestBranches.current = value;
          setBranches(value);
        }
      }
    } catch { /* A new lab session can proceed. */ }
    async function restoreTab() {
      if (!reviewLink) {
        try {
          const saved = sessionStorage.getItem(tabStorageKey);
          const tab: Partial<SavedTab> | null = saved ? JSON.parse(saved) : null;
          if (tab) {
            const { composers, blanks } = await recoverTabDrafts(tab, storedBranches);
            if (disposed) return;
            latestComposers.current = composers;
            savedComposerIds.current = new Map(Array.from(composers, ([id, draft]) => [id, draft.id]));
            setComposerDrafts(composers);
            setBlankDrafts(blanks);
            if (storedBranches.some(item => item.id === tab.branchId) && tab.branchId) setBranch(tab.branchId);
            const nextSlide = slides.indexOf(tab.slide ?? '');
            if (nextSlide >= 0) setSlide(nextSlide);
            if (tab.provider === 'openai' || tab.provider === 'eve') setProvider(tab.provider);
            setSourceOnly(tab.sourceOnly === true);
          }
        } catch { /* The thread history can still be opened. */ }
      }
      if (disposed) return;
      setHasReviewLink(reviewLink);
      setHydrated(true);
    }
    void restoreTab();
    return () => {
      disposed = true;
      for (const controller of active.current.values()) controller.abort();
    };
  }, []);
  useEffect(() => {
    persistTab();
  }, [hydrated, hasReviewLink, branchId, slide, provider, sourceOnly, composerDrafts, blankDrafts]);

  useEffect(() => {
    const input = composerInput.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight}px`;
  }, [prompt, branchId]);

  useEffect(() => {
    if (splitView) activePane.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [branchId, splitView]);

  useEffect(() => {
    if (composerDraft?.restoredPrompt) composerInput.current?.focus();
  }, [branchId, composerDraft?.restoredPrompt]);

  useEffect(() => {
    setPreview('');
    if (!hydrated || (slide !== 0 && slide !== 1) || promptText.length < 12 || busy || needsApproval ||
      composerDraft?.prefilled || composerDraft?.restoredPrompt || composerDraft?.recovered) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { body } = prepareAgentRequest('feedforward', provider,
          [...branch.messages, { role: 'user', content: draftContent }], false);
        const response = await fetch('/api/agent', { method: 'POST', body, signal: controller.signal,
          headers: { 'content-type': 'application/json' } });
        const result = await response.json();
        if (!controller.signal.aborted && response.ok && typeof result.text === 'string') setPreview(result.text);
      } catch { /* The optional preview can be skipped while the user writes. */ }
    }, 950);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [hydrated, slide, provider, promptText, draftContent, branch.id, branch.messages, busy, needsApproval,
    composerDraft?.prefilled, composerDraft?.restoredPrompt, composerDraft?.recovered]);

  function clearPreview() {
    setPreview('');
  }

  function move(next: number) {
    const destination = (next + slides.length) % slides.length;
    if (destination === slide) return;
    setSlide(destination);
    clearPreview();
    scrollIntentUntil.current = 0;
    touchStartY.current = undefined;
  }

  function switchBranch(id: string) {
    if (id === branchId) return;
    setBranch(id);
    clearPreview();
    scrollIntentUntil.current = 0;
    touchStartY.current = undefined;
  }

  function update(target: string, entry: Entry, save?: BranchSave) {
    commitBranches(items => items.map(item => item.id === target ? { ...item, messages: [...item.messages, entry] } : item), save);
  }

  function commitBranches(change: (items: Branch[]) => Branch[], save: BranchSave = 'best-effort') {
    // A second reply can settle before React renders the first.
    const next = change(latestBranches.current);
    try {
      localStorage.setItem('turn-lab-branches', JSON.stringify(next));
      setStorageError('');
    } catch {
      if (save === 'required') throw new Error('Could not save this action to thread history. Try again when storage is available.');
      setStorageError('This tab could not save your thread changes for reload.');
    }
    latestBranches.current = next;
    setBranches(next);
  }

  function revise(target: string, id: string, value: Partial<Entry>, save?: BranchSave) {
    commitBranches(items => items.map(item => item.id === target
      ? { ...item, messages: item.messages.map(entry => entry.id === id ? { ...entry, ...value } : entry) } : item), save);
  }

  function writeDraft(target: string, draft?: ComposerInput) {
    const next = new Map(latestComposers.current);
    if (draft?.text) next.set(target, { ...draft, id: crypto.randomUUID() });
    else next.delete(target);
    latestComposers.current = next;
    setComposerDrafts(next);
  }

  function persistTab() {
    if (!hydrated || hasReviewLink) return;
    const composers = [...latestComposers.current];
    const snapshot: SavedTab = { branchId, slide: slides[slide], provider, sourceOnly,
      composers, blanks: [...blankDrafts] };
    try {
      sessionStorage.setItem(tabStorageKey, JSON.stringify(snapshot));
      savedComposerIds.current = new Map(composers.map(([id, draft]) => [id, draft.id]));
      setTabStorageError(false);
    } catch { setTabStorageError(true); }
  }

  function writeBlank(target: string, message: string, text: string) {
    setBlankDrafts(drafts => {
      if (!text && drafts.get(target)?.message !== message) return drafts;
      const next = new Map(drafts);
      if (text) next.set(target, { message, text });
      else next.delete(target);
      return next;
    });
  }

  function setThreadRequest(target: string, busy: boolean, error = '') {
    setRequests(current => {
      const next = new Map(current);
      if (busy || error) next.set(target, { busy, error });
      else next.delete(target);
      return next;
    });
  }

  async function runInThread(target: string, perform: (signal: AbortSignal) => Promise<void>) {
    if (active.current.has(target)) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current.set(target, controller);
    setThreadRequest(target, true);
    let error = '';
    try { await perform(signal); }
    catch (cause) { if (!signal.aborted) error = (cause as Error).message; }
    finally {
      active.current.delete(target);
      setThreadRequest(target, false, error);
    }
  }

  async function generate(kind: GenerationKind, messages: Entry[], dest: string, onStart?: () => void, onAnswer?: (text: string) => void) {
    if (active.current.has(dest)) return;
    let request;
    try { request = prepareAgentRequest(kind, provider, messages, sourceOnly); }
    catch (error) { setThreadRequest(dest, false, (error as Error).message); return; }
    await runInThread(dest, async signal => {
      onStart?.();
      const response = await fetch('/api/agent', { method: 'POST', body: request.body,
        signal, headers: { 'content-type': 'application/json' } });
      const result = await response.json().catch(() => null);
      signal.throwIfAborted();
      if (!response.ok) throw new Error(result?.error || 'The chat server could not complete the request.');
      if (result?.approval) {
        update(dest, { role: 'assistant', id: crypto.randomUUID(), content: '', approval: result.approval });
        return;
      }
      if (typeof result?.text !== 'string' || !result.text.trim()) throw new Error('The chat server returned an empty answer.');
      if (request.sourceOnly && messages.some(entry => entry.role === 'assistant' && entry.content.includes(result.text))) {
        throw new Error('The agent did not find an unused excerpt from your wording.');
      }
      if (onAnswer) onAnswer(result.text);
      else update(dest, { role: 'assistant', id: crypto.randomUUID(), content: result.text,
        incomplete: kind === 'interactive' && result.text.split('[[USER DETAIL]]').length === 2 });
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!promptText || active.current.has(branchId) || needsApproval) return;
    const replyKind = enabled(1) ? 'interactive' : 'reply';
    const message: Entry = { role: 'user', id: crypto.randomUUID(), content: draftContent, replyKind,
      display: prompt.trim(), sources: composerDraft?.prefilled ? [] : [promptText],
      consumedDraftId: savedComposerIds.current.get(branchId) };
    await generate(replyKind, [...branch.messages, message], branchId, () => {
      update(branchId, message, 'required');
      writeDraft(branchId);
      persistTab();
      clearPreview();
      scrollIntentUntil.current = 0;
    });
  }

  function retryReply(entry: Entry) {
    if (entry.role !== 'user' || entry !== branch.messages.at(-1) || active.current.has(branchId) || needsApproval) return;
    const kind = entry.replyKind ?? (enabled(1) ? 'interactive' : 'reply');
    clearPreview();
    scrollIntentUntil.current = 0;
    void generate(kind, branch.messages, branchId);
  }

  function fork(lane: Branch, index: number, excerpt: string) {
    const id = crypto.randomUUID();
    const entry = lane.messages[index];
    const revision = entry.role === 'user';
    commitBranches(items => [...items, { id, name: `${revision ? 'Revision' : 'Branch'} ${items.length}`, parent: lane.id,
      forkAt: entry.id, messages: lane.messages.slice(0, revision ? index : index + 1) }]);
    switchBranch(id);
    if (revision) writeDraft(id, { text: entry.display ?? entry.content, prefilled: entry.sources?.length === 0, restoredPrompt: true });
    else if (excerpt) writeDraft(id, { text: `Explore this excerpt in more depth: ${excerpt}`, prefilled: true });
  }

  function continueThread() {
    const last = branch.messages.at(-1);
    if (active.current.has(branchId) || last?.role !== 'assistant' || last.incomplete || last.approval) return;
    scrollIntentUntil.current = 0;
    void generate('continue', branch.messages, branchId);
  }

  function closeReview() {
    setReview(current => current ? { ...current, open: false } : current);
    reviewOpener.current?.focus();
  }

  function fillBlank(entry: Entry) {
    const detail = blankDetail.trim();
    if (!detail || active.current.has(branchId) || needsApproval) return;
    const filled = entry.content.replace('[[USER DETAIL]]', () => detail);
    const messages = branch.messages.map(item => item.id === entry.id ? { ...item, content: filled } : item);
    void generate('complete', messages, branchId, undefined, text => {
      revise(branchId, entry.id, { content: `${filled}\n\n${text}`, incomplete: false });
      writeBlank(branchId, entry.id, '');
    });
  }

  async function decideTool(entry: Entry, approved?: boolean) {
    const approval = entry.approval;
    if (!approval || (!entry.decision && approved === undefined)) return;
    const decision = entry.decision ?? { id: crypto.randomUUID(), approved: approved === true };
    await runInThread(branchId, async signal => {
      if (!entry.decision) revise(branchId, entry.id, { decision }, 'required');
      const interrupted = 'The decision response was interrupted. Retry the same decision.';
      let response, result;
      try {
        response = await fetch('/api/agent', { method: 'POST', signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ approvalId: approval.id, approved: decision.approved, decisionId: decision.id }) });
        result = await response.json();
      } catch { throw new Error(interrupted); }
      signal.throwIfAborted();
      if (!response.ok) {
        const error = result?.error || interrupted;
        if (result?.code === 'approval_unavailable' || result?.code === 'decision_failed') {
          revise(branchId, entry.id, { approval: undefined, decision: undefined, content: error });
        }
        throw new Error(error);
      }
      if (typeof result?.text !== 'string') throw new Error(interrupted);
      revise(branchId, entry.id, { approval: undefined, decision: undefined, content: result.text, savedDraft: result.savedDraft });
    });
  }

  useEffect(() => {
    if (!enabled(3)) return;
    const onScroll = () => {
      const element = sentinel.current;
      if (!element || active.current.has(branchId) || !scrollIntentUntil.current || performance.now() > scrollIntentUntil.current) return;
      const bounds = element.getBoundingClientRect();
      const visibleBottom = Math.min(window.innerHeight, composerDock.current?.getBoundingClientRect().top ?? window.innerHeight);
      if (bounds.bottom <= visibleBottom && bounds.bottom > 0) continueThread();
    };
    const requestContinuationWhenVisible = (target: EventTarget | null) => {
      if (!sentinel.current || active.current.has(branchId)) return;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]')) return;
      scrollIntentUntil.current = performance.now() + 750;
      onScroll();
    };
    const onWheel = (event: WheelEvent) => {
      const now = performance.now();
      const newGesture = now - lastWheelAt.current > wheelGestureGapMs;
      lastWheelAt.current = now;
      if (event.ctrlKey || event.deltaY <= Math.abs(event.deltaX)) {
        scrollIntentUntil.current = 0;
        return;
      }
      // Wheel events that continue a spent gesture must not start another request.
      if (newGesture || now < scrollIntentUntil.current) requestContinuationWhenVisible(event.target);
    };
    const onTouchStart = (event: TouchEvent) => {
      touchStartY.current = !active.current.has(branchId) && event.touches.length === 1 ? event.touches[0]?.clientY : undefined;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length === 1 && touchStartY.current !== undefined && touchStartY.current - event.touches[0].clientY > 20) {
        touchStartY.current = undefined;
        requestContinuationWhenVisible(event.target);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const scrollingKey = ['ArrowDown', 'PageDown', 'End'].includes(event.key);
      const spaceToScroll = event.key === ' ' &&
        !(event.target instanceof Element && event.target.closest('button, a, summary, [role="button"]'));
      if (scrollingKey || spaceToScroll) requestContinuationWhenVisible(event.target);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('keydown', onKeyDown);
    };
  });

  function renderMessages(lane: Branch, isActive: boolean) {
    const parent = branches.find(item => item.id === lane.parent);
    const offset = splitView ? sharedPrefix(lane, parent) : 0;
    const last = lane.messages.at(-1);
    return <div className="conversation" aria-live={isActive ? 'polite' : undefined}>
      {lane.messages.slice(offset).map((entry, index) => {
        const [before, after] = entry.content.split('[[USER DETAIL]]');
        const completedReply = entry.role === 'assistant' && !entry.approval && !entry.incomplete;
        const canBranch = enabled(4) && completedReply;
        const canRevise = revisionEnabled && entry.role === 'user';
        const canRetry = isActive && !hasReviewLink && !busy && !needsApproval && entry.role === 'user' && entry === last;
        const children = canBranch || canRevise ? branches.filter(child => child.parent === lane.id &&
          (child.forkAt ?? child.messages[sharedPrefix(child, lane) - 1]?.id) === entry.id) : [];
        const reviewable = reviewEnabled && completedReply && isActive && !hasReviewLink && entry.content.trim().length > 0;
        const reviewSelected = reviewVisible && review?.draft.id === entry.id;
        return <Message from={entry.role} aria-label={entry.role === 'user' ? 'You' : 'Assistant'} key={entry.id}>
          <MessageContent>{entry.incomplete
            ? <>{before}{isActive && entry === last ? <input className="inline-blank" aria-label="Fill in the missing detail"
              placeholder="Add detail" value={blankDetail} maxLength={500} disabled={busy}
              onChange={event => writeBlank(lane.id, entry.id, event.target.value)} onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  fillBlank(entry);
                }
              }} /> : <span className="blank-marker">…</span>}{after}</>
            : entry.display ?? entry.content}</MessageContent>
          {entry.incomplete && entry === last && isActive && <Button variant="ghost" disabled={!blankDetail.trim() || busy}
            onClick={() => fillBlank(entry)}>Continue answer</Button>}
          {entry.approval && isActive && <div className="tool-card">
            <strong>{entry.decision ? (entry.decision.approved ? 'Save requested' : 'Decline requested') : 'Allow the agent to save this draft?'}</strong>
            <p>{entry.approval.draft}</p>
            <div className="tool-actions">
              {entry.decision ? <Button disabled={busy} onClick={() => void decideTool(entry)}>
                {busy ? 'Recording decision…' : entry.decision.approved ? 'Retry save draft' : 'Retry decline'}
              </Button> : <>
                <Button variant="outline" disabled={busy} onClick={() => void decideTool(entry, false)}>Decline</Button>
                <Button disabled={busy} onClick={() => void decideTool(entry, true)}>Save draft</Button>
              </>}
            </div>
          </div>}
          {entry.approval && !isActive && <p className="thread-caption">Waiting for approval in this thread</p>}
          {entry.savedDraft && <div className="tool-card"><strong>Saved draft</strong><p>{entry.savedDraft}</p></div>}
          {(canBranch || canRevise || canRetry || reviewable) && <div className="fork-actions">
            {canBranch && <Button variant="ghost" onMouseDown={event => { if (selectedExcerpt(event.currentTarget)) event.preventDefault(); }}
              onClick={event => fork(lane, offset + index, selectedExcerpt(event.currentTarget))}>Branch from here</Button>}
            {canRevise && <Button variant="ghost" onClick={() => fork(lane, offset + index, '')}>Revise prompt</Button>}
            {canRetry && <Button variant="ghost" onClick={() => retryReply(entry)}>Retry answer</Button>}
            {children.map(child => <Button key={child.id} className="fork-link" variant="outline"
              aria-label={`Open ${child.name}`}
              aria-current={path.includes(child) ? 'true' : undefined} onClick={() => switchBranch(child.id)}>{child.name} →</Button>)}
            {reviewable && <Button variant="ghost" aria-expanded={reviewSelected}
              ref={reviewSelected ? reviewOpener : undefined} aria-controls={review ? 'review-panel' : undefined} onClick={() => {
                setReview({ thread: lane.id, draft: { id: entry.id, text: entry.content }, open: true });
              }}>Review answer</Button>}
          </div>}
        </Message>;
      })}
      {isActive && enabled(3) && last?.role === 'assistant' && !last.incomplete && !last.approval &&
        <div ref={sentinel} className="continuation">
          <Button className="continuation-trigger" variant="ghost" aria-label="Continue reading" disabled={busy} onClick={continueThread}>
            <span aria-hidden="true" />{busy ? 'Writing the next section…' : 'Scroll to keep reading'}
          </Button>
          <label><input type="checkbox" checked={sourceOnly} disabled={busy}
            onChange={event => { setSourceOnly(event.target.checked); scrollIntentUntil.current = 0; }} /> Use my wording</label>
        </div>}
    </div>;
  }

  return <main className="lab" inert={!hydrated} aria-busy={!hydrated}>
    <header className="toolbar">
      <div className="provider-picker">
        <select className="provider" aria-label="Agent" value={provider} onChange={event => {
          setProvider(event.target.value);
          clearPreview();
        }}><option value="openai">OpenAI</option><option value="eve">Eve</option></select>
      </div>
      <h1 className="exploration-title" aria-live="polite">{slides[slide]}</h1>
    </header>
    <nav className="carousel-controls" aria-label="Explorations" onKeyDown={event => {
      if (!event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        move(slide + (event.key === 'ArrowLeft' ? -1 : 1));
      }
    }}>
      <Button className="side-arrow previous" variant="outline" aria-label="Previous exploration" onClick={() => move(slide - 1)}><span aria-hidden="true" /></Button>
      <Button className="side-arrow next" variant="outline" aria-label="Next exploration" onClick={() => move(slide + 1)}><span aria-hidden="true" /></Button>
    </nav>
    <div className={splitView ? 'branch-canvas' : undefined}>
      {path.slice(0, -1).map(lane => <section className="workspace branch-pane ancestor-pane" key={lane.id} aria-label={lane.name}>
        <Button className="thread-caption" variant="ghost" onClick={() => switchBranch(lane.id)}>← {lane.name}</Button>
        {renderMessages(lane, false)}
        {requests.get(lane.id)?.busy && <p className="thread-caption" role="status">Waiting for the agent…</p>}
      </section>)}
      <section className={splitView ? 'workspace branch-pane current-pane' : 'workspace'}
        key="current-thread" ref={activePane} aria-label={splitView ? branch.name : 'Conversation'} data-empty={!branch.messages.length}>
      {splitView && <p className="thread-caption">{branch.name} <span>← {path.at(-2)?.name}</span></p>}
      {renderMessages(branch, true)}
      {(hasReviewLink || review) && <Approvals hidden={!reviewVisible} draft={reviewVisible ? review?.draft : undefined}
        onClose={hasReviewLink ? undefined : closeReview} />}
      <div className="composer-dock" ref={composerDock}>
        <form className="composer" onSubmit={submit}>
          {fields.length > 0 && <div className="prompt-fields" aria-label="Prompt details">
            {fields.map(field => <label key={field.label}>{field.label}
              <input value={fieldOverrides[field.label] ?? field.value} maxLength={500}
                placeholder={field.placeholder ?? field.label} onChange={event => {
                  if (composerDraft) writeDraft(branchId, {
                    ...composerDraft,
                    fieldOverrides: { ...fieldOverrides, [field.label]: event.target.value },
                    recovered: false,
                  });
                }} />
            </label>)}
          </div>}
          {preview && <div className="feedforward"><span>Before you send</span><p>{preview}</p></div>}
          <label className="sr-only" htmlFor="prompt">{composerLabel}</label>
          <textarea id="prompt" ref={composerInput} value={prompt} onChange={event => {
            const value = event.target.value;
            const previousFields = promptFields(prompt);
            const unchangedOverrides = Object.fromEntries(promptFields(value).flatMap(field =>
              Object.hasOwn(fieldOverrides, field.label) &&
              previousFields.some(previous => previous.label === field.label && previous.value === field.value)
                ? [[field.label, fieldOverrides[field.label]]] : []));
            writeDraft(branchId, { text: value, prefilled: Boolean(value.trim() && composerDraft?.prefilled),
              fieldOverrides: unchangedOverrides });
            clearPreview();
          }} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} placeholder={dynamicMode ? composerLabel : composerPlaceholders[slide]} rows={1} maxLength={6000} />
          <div className="composer-actions">
            {busy
              ? !submittingDecision && <Button className="send-button" aria-label="Cancel request" onClick={() => active.current.get(branchId)?.abort()}><span className="stop-icon" aria-hidden="true" /></Button>
              : <Button className="send-button" aria-label="Send" type="submit" disabled={!promptText || needsApproval}><span className="send-icon" aria-hidden="true" /></Button>}
          </div>
        </form>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="composer-meta">
          {busy ? <p role="status">{submittingDecision ? 'Recording the decision…' : 'Waiting for the agent…'}</p> :
            !branch.messages.length && !dynamicMode && <p>{composerHints[slide]}</p>}
        </div>
      </div>
      </section>
    </div>
  </main>;
}
