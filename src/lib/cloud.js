// Loop — cloud data layer (store-scoped)
//
// Store operations live at store-scoped paths so any member can access them:
//   artifacts/{appId}/stores/{storeId}                  store document
//   artifacts/{appId}/stores/{storeId}/members/{uid}    membership (role, added_by)
//   artifacts/{appId}/stores/{storeId}/runs/{runId}     runs
//   artifacts/{appId}/stores/{storeId}/issues/{issueId} persistent issues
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
} from 'firebase/firestore';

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
}) {
  const batch = writeBatch(db);
  const now = new Date().toISOString();
  const resolvedName = derivePersonName({ displayName, email });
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
