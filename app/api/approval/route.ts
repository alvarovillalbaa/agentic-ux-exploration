import { randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { createApproval, decide, parseApprovalDraft, publicRecord, type Approval } from './state';

const approvals = new Map<string, Approval>();

async function actor() {
  const jar = await cookies();
  let id = jar.get('turn-lab-actor')?.value;
  if (!id || !/^[a-f0-9]{48}$/.test(id)) {
    id = randomBytes(24).toString('hex');
    jar.set('turn-lab-actor', id, { httpOnly: true, sameSite: 'strict', path: '/', maxAge: 43200 });
  }
  return id;
}

export async function GET(request: Request) {
  const identity = await actor();
  const query = new URL(request.url).searchParams;
  const action = approvals.get(query.get('id') ?? '');
  if (!action || (action.owner !== identity && action.token !== query.get('reviewToken'))) return Response.json({ error: 'Approval is unavailable.' }, { status: 404 });
  return Response.json(publicRecord(action, identity), { headers: { 'cache-control': 'no-store' } });
}

export async function POST(request: Request) {
  if (request.headers.get('origin') !== new URL(request.url).origin) return Response.json({ error: 'Open the lab to record a decision.' }, { status: 403 });
  const identity = await actor();
  let form;
  try { form = await request.json(); }
  catch { return Response.json({ error: 'Submit a valid decision.' }, { status: 400 }); }
  if (!form || typeof form !== 'object') return Response.json({ error: 'Submit a valid decision.' }, { status: 400 });
  if (form.operation === 'create') {
    if (!['blocking', 'undo', 'cross-user', 'auto'].includes(form.mode) || typeof form.title !== 'string' || !form.title.trim() || form.title.length > 100) {
      return Response.json({ error: 'Choose a review mode and enter an action title.' }, { status: 400 });
    }
    if (approvals.size >= 300) return Response.json({ error: 'The lab approval workspace is full.' }, { status: 429 });
    let draft;
    try { draft = form.draft === undefined ? undefined : parseApprovalDraft(form.draft); }
    catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
    const approval = createApproval(identity, form.mode, form.title, Date.now(), draft);
    approvals.set(approval.id, approval);
    return Response.json(publicRecord(approval, identity), { status: 201 });
  }
  const approval = approvals.get(form.id);
  if (!approval) return Response.json({ error: 'Approval is unavailable.' }, { status: 404 });
  const status = decide(approval, identity, form.operation, form.reviewToken);
  if (status !== 200) return Response.json({ error: status === 409 ? 'This decision is unavailable.' : 'This actor cannot approve in the selected mode.' }, { status });
  return Response.json(publicRecord(approval, identity));
}
