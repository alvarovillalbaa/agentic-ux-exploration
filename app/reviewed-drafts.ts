import type { ApprovalDraft, ApprovalRecord } from './api/approval/state';

const legacyKey = 'turn-lab-reviewed-drafts';
const draftPrefix = `${legacyKey}:`;
const reviewPrefix = 'turn-lab-draft-review:';

function parseStored(value: string | null): unknown {
  if (value === null) return;
  try { return JSON.parse(value); }
  catch { return; }
}

function isDraft(value: unknown): value is ApprovalDraft {
  return value !== null && typeof value === 'object' && 'id' in value && typeof value.id === 'string' &&
    'text' in value && typeof value.text === 'string';
}

export function mergeReviewedDrafts(saved: ApprovalDraft[], incoming: ApprovalDraft[]) {
  const byId = new Map(saved.map(draft => [draft.id, draft]));
  for (const draft of incoming) {
    if (!byId.has(draft.id)) byId.set(draft.id, draft);
  }
  return byId.size > saved.length ? [...byId.values()] : saved;
}

export function addApprovedDraft(saved: ApprovalDraft[], record: ApprovalRecord) {
  const draft = record.draft;
  if (!draft || !record.isOwner || record.state !== 'applied' || saved.some(item => item.id === draft.id)) return saved;
  return [...saved, draft];
}

export function isReviewedDraftKey(key: string | null) {
  return key === null || key === legacyKey || key.startsWith(draftPrefix);
}

export function loadReviewedDrafts(storage: Pick<Storage, 'getItem' | 'key' | 'length'>) {
  const legacy = parseStored(storage.getItem(legacyKey));
  const stored: ApprovalDraft[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(draftPrefix)) continue;
    const value = parseStored(storage.getItem(key));
    if (isDraft(value) && key === draftPrefix + value.id) stored.push(value);
  }
  return mergeReviewedDrafts([], [...(Array.isArray(legacy) ? legacy.filter(isDraft) : []), ...stored]);
}

export function persistApprovedDraft(storage: Pick<Storage, 'getItem' | 'setItem'>, record: ApprovalRecord) {
  const [draft] = addApprovedDraft([], record);
  if (!draft) return;
  const key = draftPrefix + draft.id;
  const stored = parseStored(storage.getItem(key));
  if (!isDraft(stored) || stored.id !== draft.id) storage.setItem(key, JSON.stringify(draft));
}

export function trackedDraftReviewIds(storage: Pick<Storage, 'key' | 'length'>) {
  const ids: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key?.startsWith(reviewPrefix)) ids.push(key.slice(reviewPrefix.length));
  }
  return ids;
}

export function forgetDraftReview(storage: Pick<Storage, 'removeItem'>, id: string) {
  storage.removeItem(reviewPrefix + id);
}

export function syncDraftReview(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, record: ApprovalRecord) {
  if (!record.isOwner) return;
  if (record.state === 'pending') {
    storage.setItem(reviewPrefix + record.id, '1');
    return;
  }
  persistApprovedDraft(storage, record);
  forgetDraftReview(storage, record.id);
}
