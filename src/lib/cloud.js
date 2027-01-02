// Loop — cloud data layer (store-scoped)
//
// Store operations live at store-scoped paths so any member can access them:
//   artifacts/{appId}/stores/{storeId}                  store document
//   artifacts/{appId}/stores/{storeId}/members/{uid}    membership (role, added_by)
//   artifacts/{appId}/stores/{storeId}/runs/{runId}     runs
//   artifacts/{appId}/stores/{storeId}/issues/{issueId} persistent issues
//   artifacts/{appId}/stores/{storeId}/templates/{id}   checklist templates
//   .../templates/{id}/versions/{n}                     immutable version history
//   artifacts/{appId}/storeInvites/{token}              invitations (token = doc ID)
//   artifacts/{appId}/storeMembers/{storeId_uid}        read-mirror so a user can
//                                                       list their own stores
//
// Personal lists/tasks stay under artifacts/{appId}/users/{uid}/...
// and are never exposed through store membership (rules-enforced).
//
// Functions accept an injected Firestore `db`, so they run against the
// emulator in tests and against production from the app.

import {
  doc,
  collection,
  addDoc,
  writeBatch,
  deleteDoc,
  getDoc,
  getDocs,
  query,
  where,
  arrayRemove,
  arrayUnion,
  updateDoc,
  onSnapshot,
  runTransaction,
} from 'firebase/firestore';
import { nextRunId } from './storeOpsLogic';

// Firestore rejects `undefined`; templates are plain JSON, so a JSON round
// trip both strips undefined fields and guarantees a deep copy.
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function templateDocData(template) {
  const data = plain(template);
  delete data.is_starter;
  return data;
}

export function storeDoc(db, appId, storeId) {
  return doc(db, 'artifacts', appId, 'stores', storeId);
}

export function memberDoc(db, appId, storeId, uid) {
  return doc(db, 'artifacts', appId, 'stores', storeId, 'members', uid);
}

export function mirrorId(storeId, uid) {
  return `${storeId}_${uid}`;
}

export function mirrorDoc(db, appId, storeId, uid) {
  return doc(db, 'artifacts', appId, 'storeMembers', mirrorId(storeId, uid));
}

export function derivePersonName({ displayName, email } = {}) {
  const cleanName = typeof displayName === 'string' ? displayName.trim() : '';
  if (cleanName) return cleanName;
  if (typeof email === 'string' && email.includes('@')) {
    const prefix = email.split('@')[0].trim();
    if (prefix) return prefix;
  }
  return 'Team member';
}

// Creates a store with the creator seeded as owner.
// One atomic batch: store doc + owner membership + read mirror.
export function createStoreWithOwner({
  db,
  appId,
  uid,
  storeId,
  payload,
  displayName = '',
  email = '',
  templates = [],
}) {
  const batch = writeBatch(db);
  const now = new Date().toISOString();
  const resolvedName = derivePersonName({ displayName, email });
  // New stores start with the current opening/closing starters saved as v1.
  for (const tpl of templates) {
    const data = { ...templateDocData(tpl), store_id: storeId, version: 1, created_at: now, created_by: uid };
    batch.set(templateDoc(db, appId, storeId, tpl.id), data);
    batch.set(templateVersionDoc(db, appId, storeId, tpl.id, 1), data);
  }
  batch.set(storeDoc(db, appId, storeId), {
    ...payload,
    owner_id: uid,
    created_by: uid,
    created_at: payload.created_at || now,
  });
  batch.set(memberDoc(db, appId, storeId, uid), {
    role: 'owner',
    added_by: uid,
    joined_at: now,
    display_name: resolvedName,
    ...(email ? { email } : {}),
  });
  batch.set(mirrorDoc(db, appId, storeId, uid), {
    store_id: storeId,
    uid,
    role: 'owner',
    display_name: resolvedName,
    ...(email ? { email } : {}),
  });
  return batch.commit();
}

export function templateDoc(db, appId, storeId, templateId) {
  return doc(db, 'artifacts', appId, 'stores', storeId, 'templates', templateId);
}

export function templateVersionDoc(db, appId, storeId, templateId, version) {
  return doc(db, 'artifacts', appId, 'stores', storeId, 'templates', templateId, 'versions', String(version));
}

// Saves `next` (version N+1) over `previous` (version N) atomically and appends
// the immutable versions/{N+1} snapshot. If `previous` is an unsaved starter,
// versions/1 is written first so the history starts at the starter.
export function saveTemplateVersion({ db, appId, storeId, previous, next }) {
  const batch = writeBatch(db);
  if (previous.is_starter) {
    batch.set(
      templateVersionDoc(db, appId, storeId, previous.id, previous.version || 1),
      { ...templateDocData(previous), store_id: storeId }
    );
  }
  const data = { ...templateDocData(next), store_id: storeId };
  batch.set(templateDoc(db, appId, storeId, next.id), data);
  batch.set(templateVersionDoc(db, appId, storeId, next.id, next.version), data);
  return batch.commit();
}

// Creates a brand-new template (custom checklist or duplicate) at version 1.
export function createTemplate({ db, appId, storeId, template }) {
  const batch = writeBatch(db);
  const data = { ...templateDocData(template), store_id: storeId, version: 1 };
  batch.set(templateDoc(db, appId, storeId, template.id), data);
  batch.set(templateVersionDoc(db, appId, storeId, template.id, 1), data);
  return batch.commit();
}

// Custom checklists only (rules deny deleting the opening/closing pair).
// Version history docs are append-only and stay as an audit trail.
export function deleteCustomTemplate({ db, appId, storeId, templateId }) {
  return deleteDoc(templateDoc(db, appId, storeId, templateId));
}

// Creates a pending invitation. Returns the unguessable token (doc ID).
export function createInvite({ db, appId, uid, storeId, role = 'team', ttlMs = 7 * 86400000 }) {
  return addDoc(collection(db, 'artifacts', appId, 'storeInvites'), {
    store_id: storeId,
    role,
    created_by: uid,
    status: 'pending',
    expires_at: Date.now() + ttlMs,
  }).then((ref) => ref.id);
}

// Redeems an invitation: creates the membership + mirror and marks the
// invite accepted in one atomic batch. The invite token (doc ID) must be
// valid, pending, and unexpired — enforced again by security rules.
export function redeemInvite({
  db,
  appId,
  uid,
  token,
  inviteData,
  displayName = '',
  email = '',
}) {
  const batch = writeBatch(db);
  const now = new Date().toISOString();
  const resolvedName = derivePersonName({ displayName, email });
  batch.set(memberDoc(db, appId, inviteData.store_id, uid), {
    role: inviteData.role || 'team',
    added_by: inviteData.created_by,
    invite_token: token,
    joined_at: now,
    display_name: resolvedName,
    ...(email ? { email } : {}),
  });
  batch.set(mirrorDoc(db, appId, inviteData.store_id, uid), {
    store_id: inviteData.store_id,
    uid,
    role: inviteData.role || 'team',
    display_name: resolvedName,
    ...(email ? { email } : {}),
  });
  batch.update(doc(db, 'artifacts', appId, 'storeInvites', token), {
    status: 'accepted',
    redeemed_by: uid,
    redeemed_at: now,
  });
  return batch.commit();
}

// The UI's join-by-code path: look up the invite by token, redeem it, and
// return what the toast and store switcher need (store name is read after
// redeem, once the caller is a member). Throws { code: 'not-found' }
// for an unknown token; rules errors (permission-denied) propagate.
export async function joinStoreWithInvite({ db, appId, uid, token, displayName = '', email = '' }) {
  const inviteSnap = await getDoc(doc(db, 'artifacts', appId, 'storeInvites', token));
  if (!inviteSnap.exists()) {
    const err = new Error('invite not found');
    err.code = 'not-found';
    throw err;
  }
  const invite = inviteSnap.data();
  await redeemInvite({ db, appId, uid, token, inviteData: invite, displayName, email });
  // Read the store only after redeem: non-members are denied store reads.
  let storeName = 'the store';
  try {
    const storeSnap = await getDoc(storeDoc(db, appId, invite.store_id));
    if (storeSnap.exists() && storeSnap.data()?.name) storeName = storeSnap.data().name;
  } catch (err) {
    console.warn('Joined store but could not read its name:', err);
  }
  return { storeId: invite.store_id, role: invite.role || 'team', storeName };
}

// L9: the app listens to recent runs only, never a store's whole history.
// Two single-field queries (no composite index): runs on/after `cutoff`, and
// any still-open run regardless of date so an unfinished closing never drops
// out of view. Callers merge the two result sets by doc ID.
export function recentRunsQueries({ db, appId, storeId, cutoff }) {
  const runsCol = collection(db, 'artifacts', appId, 'stores', storeId, 'runs');
  return [
    query(runsCol, where('operational_date', '>=', cutoff)),
    query(runsCol, where('status', 'in', ['in_progress', 'active'])),
  ];
}

// L8: starts a run, or returns the one another phone already started for the
// same store, date and checklist. Pass `knownRunIds` only when the user
// confirmed an extra shift. Needs a connection: transactions fail offline.
export async function startRun({ db, appId, storeId, run, knownRunIds = [] }) {
  const id = nextRunId(run, knownRunIds);
  if (!id) throw new Error('No more runs of this checklist can be started for this date.');
  const ref = doc(db, 'artifacts', appId, 'stores', storeId, 'runs', id);
  try {
    return await runTransaction(db, async (tx) => {
      if ((await tx.get(ref)).exists()) return { id, resumed: true };
      tx.set(ref, run);
      return { id, resumed: false };
    });
  } catch (err) {
    // Losing the race can surface as a denied overwrite instead of a retry.
    if (err?.code === 'permission-denied' && (await getDoc(ref)).exists()) return { id, resumed: true };
    throw err;
  }
}

// L42: follows one run (document + responses) whatever its date or status, so
// the run on screen survives leaving the recentRunsQueries result set. Calls
// onRun(run) once both parts have loaded, onRun(null) if the run is gone or
// access is lost. Returns an unsubscribe function.
export function listenToRun({ db, appId, storeId, runId, onRun, onError }) {
  const runRef = doc(db, 'artifacts', appId, 'stores', storeId, 'runs', runId);
  let run;
  let responses;
  const publish = () => {
    if (run === undefined || responses === undefined) return;
    onRun(run && { ...run, responses: { ...(run.responses || {}), ...responses } });
  };
  const fail = (err) => {
    onRun(null);
    onError?.(err);
  };
  const unsubs = [
    onSnapshot(runRef, (snap) => {
      run = snap.exists() ? { id: snap.id, ...snap.data() } : null;
      publish();
    }, fail),
    onSnapshot(collection(runRef, 'responses'), (snap) => {
      responses = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
      publish();
    }, fail),
  ];
  return () => unsubs.forEach((u) => u());
}

// L10a: follows the caller's own memberships (storeMembers mirror). Calls
// onMemberships(memberships, lostStoreIds) on every change.
// - A store counts as lost only when the server says its mirror is gone. An
//   offline (cache-only) snapshot, or our own display-name write still in
//   flight, never drops a store.
// - A mirror that is only a local pending write (store just created, invite
//   just redeemed) is held back until the server commits it.
// Call refresh() when a store's `members` listener is denied: the mirror
// deletion can fail to arrive on the existing listener after a removal, and
// re-subscribing gets the current answer from the server.
export function listenToMemberships({ db, appId, uid, onMemberships, onError }) {
  const mine = query(collection(db, 'artifacts', appId, 'storeMembers'), where('uid', '==', uid));
  let known = new Map();
  let unsub = () => {};
  const subscribe = () => {
    unsub = onSnapshot(mine, { includeMetadataChanges: true }, (snap) => {
      const next = new Map();
      snap.docs.forEach((d) => {
        if (!d.metadata.hasPendingWrites) next.set(d.id, { id: d.id, ...d.data() });
        else if (known.has(d.id)) next.set(d.id, known.get(d.id));
      });
      const missing = [...known.keys()].filter((id) => !next.has(id));
      if (missing.length && snap.metadata.fromCache) return;
      const lostStoreIds = missing.map((id) => known.get(id).store_id);
      known = next;
      onMemberships([...next.values()], lostStoreIds);
    }, onError);
  };
  subscribe();
  return {
    refresh: () => { unsub(); subscribe(); },
    unsubscribe: () => unsub(),
  };
}

// Removes a member: deletes membership + mirror in one batch (owner/manager only).
export function removeStoreMember({ db, appId, storeId, uid }) {
  const batch = writeBatch(db);
  batch.delete(memberDoc(db, appId, storeId, uid));
  batch.delete(mirrorDoc(db, appId, storeId, uid));
  return batch.commit();
}

// Changes a member's role (owner only) and keeps the mirror in sync.
export function changeMemberRole({ db, appId, storeId, uid, role }) {
  const batch = writeBatch(db);
  batch.update(memberDoc(db, appId, storeId, uid), { role });
  batch.update(mirrorDoc(db, appId, storeId, uid), { role });
  return batch.commit();
}

// Refreshes a member's own display_name across their store memberships & mirrors (e.g. after sign-up profile update).
export function syncOwnMemberDisplayNames({ db, appId, uid, storeIds = [], displayName = '', email = '' }) {
  if (!uid || !storeIds.length) return Promise.resolve();
  const resolvedName = derivePersonName({ displayName, email });
  const batch = writeBatch(db);
  storeIds.forEach((storeId) => {
    batch.update(memberDoc(db, appId, storeId, uid), {
      display_name: resolvedName,
      ...(email ? { email } : {}),
    });
    batch.update(mirrorDoc(db, appId, storeId, uid), {
      display_name: resolvedName,
      ...(email ? { email } : {}),
    });
  });
  return batch.commit();
}

// Removes a collaborator from a shared list: the list and every task on it
// (queried from Firestore, not client state) drop the member in one batch.
// arrayRemove is evaluated server-side, so two overlapping removals built from
// the same stale client snapshot can't write a removed member back.
// After the batch, a sweep catches any task a collaborator created between
// the query and the commit (rules can't per-doc get() on `list` queries).
export async function removeSharedListMember({ db, appId, listId, ownerUid, memberUid }) {
  const snap = await getDocs(sharedListTasksQuery(db, appId, listId, ownerUid));
  const batch = writeBatch(db);
  batch.update(doc(db, 'artifacts', appId, 'sharedLists', listId), {
    members: arrayRemove(memberUid),
    updated_at: new Date().toISOString(),
  });
  snap.docs.forEach((d) => batch.update(d.ref, { members: arrayRemove(memberUid) }));
  await batch.commit();
  try {
    await sweepRemovedSharedMember({ db, appId, listId, ownerUid, memberUid });
  } catch (err) {
    // The removal itself committed; a failed sweep only leaves the narrow
    // list-query window described in firestore.rules.
    console.error('Shared-list sweep failed after removal:', err);
  }
}

// Re-runs the list's task query and drops memberUid from any task that still
// carries it. Safe to call repeatedly; returns how many tasks it fixed.
export async function sweepRemovedSharedMember({ db, appId, listId, ownerUid, memberUid }) {
  const snap = await getDocs(sharedListTasksQuery(db, appId, listId, ownerUid));
  const stale = snap.docs.filter((d) => (d.data().members || []).includes(memberUid));
  if (!stale.length) return 0;
  const batch = writeBatch(db);
  stale.forEach((d) => batch.update(d.ref, { members: arrayRemove(memberUid) }));
  await batch.commit();
  return stale.length;
}

function sharedListTasksQuery(db, appId, listId, ownerUid) {
  return query(
    collection(db, 'artifacts', appId, 'sharedTasks'),
    where('list_id', '==', listId),
    where('members', 'array-contains', ownerUid)
  );
}

// L10b: saves one checklist answer inside the caller's batch. Only the changed
// fields are sent, as a merge, so a phone that has not yet seen a waiver (stale
// or offline) cannot erase it by answering the item.
export function queueRunResponse(batch, { db, appId, storeId, runId, itemId, changes }) {
  batch.set(
    doc(db, 'artifacts', appId, 'stores', storeId, 'runs', runId, 'responses', itemId),
    changes,
    { merge: true }
  );
}

// Issue handoff writes (L7). Each takes the issue as the caller last saw it
// (`issue`) and appends one entry to its history with arrayUnion, which the
// server applies to the current document: two people acting on the same
// stale snapshot both keep their entry (rules make history append-only).
export function issueDoc(db, appId, storeId, issueId) {
  return doc(db, 'artifacts', appId, 'stores', storeId, 'issues', issueId);
}

function appendIssueHistory(entry) {
  return arrayUnion(entry);
}

export function acknowledgeIssue({ db, appId, issue, uid, actorName, now = new Date().toISOString() }) {
  return updateDoc(issueDoc(db, appId, issue.store_id, issue.id), {
    status: issue.status === 'open' ? 'in_progress' : issue.status,
    acknowledged_by: actorName,
    acknowledged_by_uid: uid,
    acknowledged_at: now,
    updates: appendIssueHistory({
      id: `upd-ack-${Date.now()}`,
      author_name: actorName,
      text: 'Acknowledged handoff from previous shift.',
      created_at: now,
    }),
  });
}

export function addIssueUpdate({ db, appId, issue, actorName, text, now = new Date().toISOString() }) {
  return updateDoc(issueDoc(db, appId, issue.store_id, issue.id), {
    updates: appendIssueHistory({
      id: `upd-${Date.now()}`,
      author_name: actorName,
      text,
      created_at: now,
    }),
  });
}

export function resolveIssue({ db, appId, issue, uid, actorName, note, nowMs = Date.now() }) {
  return updateDoc(issueDoc(db, appId, issue.store_id, issue.id), {
    status: 'resolved',
    resolved_by: uid,
    resolved_by_name: actorName,
    resolved_at: nowMs,
    resolved_note: note,
    resolution_note: note,
    updates: appendIssueHistory({
      id: `upd-res-${nowMs}`,
      author_name: actorName,
      text: `Resolved: ${note}`,
      created_at: new Date(nowMs).toISOString(),
    }),
  });
}

export function reopenIssue({ db, appId, issue, uid, actorName, reason, now = new Date().toISOString() }) {
  return updateDoc(issueDoc(db, appId, issue.store_id, issue.id), {
    status: 'open',
    resolved_by: null,
    resolved_by_name: null,
    resolved_at: null,
    reopened_reason: reason,
    reopen_history: appendIssueHistory({
      reopened_at: now,
      reopened_by: actorName,
      reopened_by_uid: uid,
      reason,
      previous_resolved_at: issue.resolved_at ?? null,
      previous_resolution_note: issue.resolution_note || issue.resolved_note || null,
    }),
    updates: appendIssueHistory({
      id: `upd-reopen-${Date.now()}`,
      author_name: actorName,
      text: `Reopened issue: ${reason}`,
      created_at: now,
    }),
  });
}
