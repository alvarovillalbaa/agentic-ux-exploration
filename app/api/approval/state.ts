import { randomBytes, randomUUID } from 'node:crypto';

export type Mode = 'blocking' | 'undo' | 'cross-user' | 'auto';
export type ApprovalDraft = { id: string; text: string };
export type Approval = { id: string; mode: Mode; title: string; owner: string; token: string; deadline: number | null; state: 'pending' | 'applied' | 'cancelled'; reviewed?: string; draft?: ApprovalDraft };

export function parseApprovalDraft(value: unknown): ApprovalDraft {
  if (!value || typeof value !== 'object' || !('id' in value) || !('text' in value) || typeof value.id !== 'string' ||
      !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value.id) || typeof value.text !== 'string' || !value.text.trim() || value.text.length > 12_000) {
    throw new Error('Choose an answer between 1 and 12,000 characters.');
  }
  return { id: value.id, text: value.text };
}

export function createApproval(owner: string, mode: Mode, title: string, now = Date.now(), draft?: ApprovalDraft): Approval {
  return { id: randomUUID(), mode, title, owner, token: randomBytes(24).toString('hex'),
    deadline: mode === 'undo' ? now + 12_000 : null, state: mode === 'auto' ? 'applied' : 'pending', ...(draft ? { draft: { ...draft } } : {}) };
}

function settle(approval: Approval, now: number) {
  if (approval.mode === 'undo' && approval.state === 'pending' && approval.deadline !== null && now >= approval.deadline) approval.state = 'applied';
}

export function publicRecord(approval: Approval, principal: string, now = Date.now()) {
  settle(approval, now);
  const { owner, token, reviewed, ...rest } = approval;
  return { ...rest, isOwner: owner === principal, reviewed: Boolean(reviewed), reviewToken: owner === principal && approval.mode === 'cross-user' ? token : undefined };
}

export type ApprovalRecord = ReturnType<typeof publicRecord>;

export function decide(approval: Approval, identity: string, operation: unknown, token: unknown, now = Date.now()) {
  settle(approval, now);
  const owner = approval.owner === identity;
  const reviewer = !owner && approval.token === token && approval.mode === 'cross-user';
  if (approval.state !== 'pending' || (!owner && !reviewer)) return 409;
  if (operation === 'cancel') approval.state = 'cancelled';
  else if (operation === 'approve' && (reviewer || owner && approval.mode === 'blocking')) approval.state = 'applied';
  else return 403;
  approval.reviewed = identity;
  return 200;
}
