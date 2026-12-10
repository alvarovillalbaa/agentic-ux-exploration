'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../components/ui/button';
import type { ApprovalDraft, ApprovalRecord } from './api/approval/state';
import { addApprovedDraft, forgetDraftReview, isReviewedDraftKey, loadReviewedDrafts, mergeReviewedDrafts, syncDraftReview, trackedDraftReviewIds } from './reviewed-drafts';

const modes = [['blocking', 'Blocking'], ['undo', 'Undo countdown'], ['cross-user', 'Cross-user'], ['auto', 'Auto']];
const requestKey = 'turn-lab-active-approval';
const pollIntervalMs = 850;

async function readReview(id: string, token: string, signal: AbortSignal): Promise<ApprovalRecord | null> {
  const response = await fetch(`/api/approval?id=${encodeURIComponent(id)}&reviewToken=${encodeURIComponent(token)}`, { cache: 'no-store', signal });
  const value = await response.json();
  signal.throwIfAborted();
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(value.error);
  return value;
}

export function Approvals({ draft, hidden, onClose }: { draft?: ApprovalDraft; hidden?: boolean; onClose?: () => void }) {
  const [mode, setMode] = useState('blocking');
  const [title, setTitle] = useState('Add draft to the workspace');
  const [record, setRecord] = useState<ApprovalRecord | null>(null);
  const [savedDrafts, setSavedDrafts] = useState<ApprovalDraft[]>([]);
  const [pendingReviews, setPendingReviews] = useState<ApprovalRecord[]>([]);
  const [recovering, setRecovering] = useState(true);
  const [busy, setBusy] = useState(false);
  const [ticket, setTicket] = useState('');
  const [notice, setNotice] = useState('');
  const [time, setTime] = useState(0);
  const polling = useRef<AbortController | null>(null);
  const sending = useRef(false);
  const panel = useRef<HTMLElement>(null);
  const inline = Boolean(onClose);

  useEffect(() => {
    if (inline && !hidden && draft) panel.current?.focus();
  }, [inline, hidden, draft?.id]);

  function applyReviews(records: ApprovalRecord[]) {
    setSavedDrafts(items => records.reduce(addApprovedDraft, items));
    setPendingReviews(previous => {
      const next = new Map(previous.map(item => [item.id, item]));
      for (const item of records) {
        if (item.isOwner && item.state === 'pending') next.set(item.id, item);
        else next.delete(item.id);
      }
      return [...next.values()];
    });
    for (const item of records) {
      try { syncDraftReview(localStorage, item); }
      catch { setNotice('Browser storage is unavailable. Review changes are visible in this tab.'); }
    }
  }

  function showReview(value: ApprovalRecord) {
    if (value.deadline) setTime(Math.max(0, Math.ceil((value.deadline - Date.now()) / 1000)));
    if (value.isOwner) {
      try { sessionStorage.setItem(requestKey, value.id); }
      catch { /* The current tab can show the request. */ }
    }
    setRecord(value);
  }

  function forgetPendingReview(id: string) {
    try { forgetDraftReview(localStorage, id); } catch { /* Optional browser storage. */ }
    setPendingReviews(items => items.filter(item => item.id !== id));
  }

  useEffect(() => {
    const syncDrafts = (event?: StorageEvent) => {
      try {
        if (event && (event.storageArea !== localStorage || !isReviewedDraftKey(event.key))) return;
        const drafts = loadReviewedDrafts(localStorage);
        setSavedDrafts(items => mergeReviewedDrafts(items, drafts));
      } catch { /* A new lab session can proceed. */ }
    };
    window.addEventListener('storage', syncDrafts);
    syncDrafts();
    const controller = new AbortController();
    const { signal } = controller;
    async function restore() {
      const [id, token] = (new URLSearchParams(location.search).get('review') ?? '').split('.');
      if (id && token) {
        setTicket(token);
        const review = await readReview(id, token, signal);
        signal.throwIfAborted();
        if (!review) throw new Error('Approval is unavailable.');
        applyReviews([review]);
        showReview(review);
        return;
      }
      let activeId = '';
      let tracked: string[] = [];
      try { activeId = sessionStorage.getItem(requestKey) ?? ''; } catch { /* Optional tab state. */ }
      try { tracked = trackedDraftReviewIds(localStorage); } catch { /* Optional browser storage. */ }
      const ids = [...new Set([activeId, ...tracked].filter(Boolean))];
      const restored = await Promise.allSettled(ids.map(id => readReview(id, '', signal)));
      signal.throwIfAborted();
      const available: ApprovalRecord[] = [];
      for (const [index, result] of restored.entries()) {
        if (result.status === 'rejected') setNotice('Some reviews could not be restored. Reload the page to retry.');
        else if (result.value) available.push(result.value);
        else {
          try { forgetDraftReview(localStorage, ids[index]); } catch { /* Optional browser storage. */ }
        }
      }
      applyReviews(available);
      const latest = available.find(item => item.id === activeId) ?? available.find(item => item.state === 'pending');
      if (latest) showReview(latest);
    }
    void restore().catch(error => { if (!signal.aborted) setNotice(error.message); })
      .finally(() => { if (!signal.aborted) setRecovering(false); });
    return () => {
      window.removeEventListener('storage', syncDrafts);
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (!record || record.state !== 'pending' || busy) return;
    const controller = new AbortController();
    polling.current = controller;
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!record) return;
      if (record.deadline) setTime(Math.max(0, Math.ceil((record.deadline - Date.now()) / 1000)));
      try {
        const value = await readReview(record.id, ticket, signal);
        signal.throwIfAborted();
        if (!value) {
          forgetPendingReview(record.id);
          setRecord(null);
          setNotice('Approval is unavailable.');
          return;
        }
        if (value.state !== 'pending') {
          applyReviews([value]);
          showReview(value);
          return;
        }
      } catch (error) { if (!signal.aborted) setNotice((error as Error).message); }
      if (!signal.aborted) timer = setTimeout(refresh, pollIntervalMs);
    }
    timer = setTimeout(refresh, pollIntervalMs);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [record?.id, record?.state, record?.deadline, ticket, busy]);

  useEffect(() => {
    if (recovering || busy || ticket) return;
    const otherReviews = pendingReviews.filter(item => item.id !== record?.id);
    if (!otherReviews.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let next = 0;
    async function refresh() {
      const { id } = otherReviews[next];
      next = (next + 1) % otherReviews.length;
      try {
        const value = await readReview(id, '', signal);
        signal.throwIfAborted();
        if (!value) forgetPendingReview(id);
        else if (value.state !== 'pending') applyReviews([value]);
      } catch { /* Try the remaining reviews before revisiting a transient failure. */ }
      if (!signal.aborted) timer = setTimeout(refresh, pollIntervalMs);
    }
    timer = setTimeout(refresh, pollIntervalMs);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [pendingReviews, record?.id, ticket, busy, recovering]);

  async function send(form: Record<string, unknown>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch('/api/approval', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(form) });
      const value = await response.json() as ApprovalRecord & { error?: string };
      if (!response.ok) throw new Error(value.error);
      polling.current?.abort();
      applyReviews([value]);
      showReview(value);
    } catch (error) { setNotice((error as Error).message); }
    finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const creatingDisabled = recovering || busy || (record?.mode === 'blocking' && record.state === 'pending');
  const draftQueued = draft !== undefined && pendingReviews.some(item => item.draft?.id === draft.id);
  const otherReviews = pendingReviews.filter(item => item.id !== record?.id);
  function create(event: FormEvent) {
    event.preventDefault();
    if (creatingDisabled) return;
    if (inline) { if (draft && !draftQueued) startDraftReview(draft); }
    else void send({ operation: 'create', mode, title });
  }
  function startDraftReview(value: ApprovalDraft) {
    void send({ operation: 'create', mode, title: 'Save reviewed answer', draft: value });
  }
  return <section id="review-panel" ref={panel} tabIndex={inline ? -1 : undefined} hidden={hidden}
    className={inline ? 'approval-panel inline-review' : 'approval-panel'} aria-label="Human review">
    {onClose && <header className="review-heading"><strong>Review answer</strong>
      <Button variant="ghost" onClick={onClose}>Close review</Button>
    </header>}
    {!ticket && inline && draft && draft.id !== record?.draft?.id && <p className="approval-draft">{draft.text}</p>}
    {!ticket && <form onSubmit={create}>
      <select aria-label="Approval mode" value={mode} onChange={event => setMode(event.target.value)}>{modes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
      {inline ? <Button type="submit" disabled={creatingDisabled || draftQueued || !draft}>
        {draftQueued ? 'Answer already in review' : 'Start review'}</Button> : <>
        <input aria-label="Simulated action" value={title} maxLength={100} onChange={event => setTitle(event.target.value)} required />
        <Button type="submit" disabled={creatingDisabled}>Try action</Button>
        {draft && <Button variant="outline" disabled={creatingDisabled || draftQueued} onClick={() => {
          if (!creatingDisabled && !draftQueued) startDraftReview(draft);
        }}>{draftQueued ? 'Answer already in review' : 'Review latest answer'}</Button>}
      </>}
    </form>}
    {!ticket && otherReviews.length > 0 && <details className="saved-drafts">
      <summary>Other pending reviews ({otherReviews.length})</summary>
      {otherReviews.map(item => <Button key={item.id} variant="outline" disabled={busy} onClick={() => {
        polling.current?.abort();
        showReview(item);
      }}>{item.draft?.text.trim().slice(0, 72) || item.title}</Button>)}
    </details>}
    {record && <div className="approval-card" aria-live="polite">
      <strong>{record.title}</strong><span>{record.state === 'pending' ? (record.mode === 'undo' ? `Applies in ${time}s` : record.mode === 'cross-user' ? 'Waiting for another reviewer' : 'Waiting for approval') : record.state === 'applied' ? 'Approved' : 'Cancelled'}</span>
      {record.draft && <p className="approval-draft">{record.draft.text}</p>}
      {record.state === 'pending' && <div className="approval-actions">
        {((record.mode === 'blocking' && record.isOwner) || (record.mode === 'cross-user' && !record.isOwner && ticket)) && <Button disabled={busy} onClick={() => void send({ operation: 'approve', id: record.id, reviewToken: ticket })}>Approve</Button>}
        <Button variant="outline" disabled={busy} onClick={() => void send({ operation: 'cancel', id: record.id, reviewToken: ticket })}>{record.mode === 'undo' ? 'Undo' : 'Cancel'}</Button>
        {record.reviewToken && <Button variant="outline" onClick={async () => {
          const url = new URL(location.pathname, location.origin);
          url.searchParams.set('review', `${record.id}.${record.reviewToken}`);
          try { await navigator.clipboard.writeText(url.href); setNotice('Review link copied. Open it in a separate browser session to review.'); }
          catch { setNotice(url.href); }
        }}>Copy review link</Button>}
      </div>}
    </div>}
    {!ticket && savedDrafts.length > 0 && <details className="saved-drafts" open>
      <summary>Saved drafts ({savedDrafts.length})</summary>
      {savedDrafts.map(item => <p className="approval-draft" key={item.id}>{item.text}</p>)}
    </details>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
