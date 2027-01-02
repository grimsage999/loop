// Firestore rules verification (Firebase Emulator Suite)
// Run: bun run test:rules
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from '@firebase/rules-unit-testing';
import { describe, test, beforeAll, afterAll, beforeEach, it, expect } from 'bun:test';
import { assertEmulatorAvailable } from './emulatorGuard.mjs';
import * as cloud from '../src/lib/cloud.js';
const removeSharedListMember = (args) => cloud.removeSharedListMember(args);
const sweepRemovedSharedMember = (args) => {
  if (typeof cloud.sweepRemovedSharedMember !== 'function') throw new Error('sweepRemovedSharedMember is not implemented');
  return cloud.sweepRemovedSharedMember(args);
};
const queueRunResponse = (...args) => {
  if (typeof cloud.queueRunResponse !== 'function') throw new Error('queueRunResponse is not implemented');
  return cloud.queueRunResponse(...args);
};
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  addDoc,
  writeBatch,
  getDocs,
  query,
  where,
} from 'firebase/firestore';
import { freshIssueSyncPatch } from '../src/lib/storeOpsLogic.ts';

let testEnv;
const APP = 'loop-test-app';

async function requireEmulator(port, label) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok && res.status !== 404 && res.status !== 200) throw new Error(`status ${res.status}`);
  } catch (err) {
    throw new Error(
      `The ${label} emulator is not reachable on port ${port}. ` +
      `These tests MUST run inside the Firebase emulator harness. ` +
      `Use: bun run test:rules (or bun run test:emulator for both suites). Raw error: ${err.message}`
    );
  }
}

const _fsCache = new Map();
function authed(uid) {
  if (!_fsCache.has(uid)) _fsCache.set(uid, testEnv.authenticatedContext(uid).firestore());
  return _fsCache.get(uid);
}
function unauthed() {
  if (!_fsCache.has('__unauthed')) _fsCache.set('__unauthed', testEnv.unauthenticatedContext().firestore());
  return _fsCache.get('__unauthed');
}
const P = (path) => `artifacts/${APP}/${path}`;

// Builds the reopen_history entry the rules require: attributed to the
// reopener and carrying the run's real prior submission.
async function reopenEntryFor(ref, uid, extra = {}) {
  const d = (await getDoc(ref)).data();
  return {
    reason: 'fix', reopened_by_uid: uid,
    previous_outcome: d.outcome ?? null,
    previous_submitted_by: d.submitted_by ?? null,
    previous_submitted_at: d.submitted_at ?? null,
    ...extra,
  };
}

async function seedStore(opts = {}) {
  const ownerId = opts.ownerId || 'owner-1';
  const sid = opts.storeId;
  // Store + owner seat + mirror must be created atomically (rules require it).
  const ownerBatch = writeBatch(authed(ownerId));
  ownerBatch.set(doc(authed(ownerId), P(`stores/${sid}`)), {
    name: opts.name || 'Store', code: opts.code || 'ST', timezone: 'America/New_York',
    owner_id: ownerId, created_at: Date.now(), created_by: ownerId,
  });
  ownerBatch.set(doc(authed(ownerId), P(`stores/${sid}/members/${ownerId}`)), {
    role: 'owner', added_by: ownerId, joined_at: Date.now(),
  });
  ownerBatch.set(doc(authed(ownerId), P(`storeMembers/${sid}_${ownerId}`)), {
    store_id: sid, uid: ownerId, role: 'owner',
  });
  await assertSucceeds(ownerBatch.commit());
  if (opts.managerId) {
    const batch = writeBatch(authed(ownerId));
    batch.set(doc(authed(ownerId), P(`stores/${sid}/members/${opts.managerId}`)), {
      role: 'manager', added_by: ownerId, joined_at: Date.now(),
    });
    batch.set(doc(authed(ownerId), P(`storeMembers/${sid}_${opts.managerId}`)), {
      store_id: sid, uid: opts.managerId, role: 'manager',
    });
    await assertSucceeds(batch.commit());
  }
  if (opts.teamIds) {
    for (const t of opts.teamIds) {
      const batch = writeBatch(authed(ownerId));
      batch.set(doc(authed(ownerId), P(`stores/${sid}/members/${t}`)), {
        role: 'team', added_by: ownerId, joined_at: Date.now(),
      });
      batch.set(doc(authed(ownerId), P(`storeMembers/${sid}_${t}`)), {
        store_id: sid, uid: t, role: 'team',
      });
      await assertSucceeds(batch.commit());
    }
  }
}

async function seedInvite(sid, creatorUid, role = 'team') {
  const inviteRef = doc(collection(authed(creatorUid), P('storeInvites')));
  await assertSucceeds(
    setDoc(inviteRef, {
      store_id: sid, role, created_by: creatorUid,
      status: 'pending', expires_at: Date.now() + 86400000,
    })
  );
  return inviteRef.id;
}

beforeAll(async () => {
  await requireEmulator(8080, 'Firestore');
  testEnv = await initializeTestEnvironment({
    projectId: 'loop-rules-test',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

beforeEach(async () => { await testEnv.clearFirestore(); });

afterAll(async () => { await testEnv.cleanup(); });

describe('personal data isolation', () => {
  it('denies unauthenticated access to personal docs', async () => {
    await assertFails(getDoc(doc(unauthed(), P('users/abc/lists/x'))));
  });
  it('denies cross-user reads of personal docs', async () => {
    await assertFails(getDoc(doc(authed('mallory'), P('users/alice/lists/x'))));
  });
});

// L5 — shared lists (personal layer; hidden by D11/L19 but still reachable by API).
describe('L5: shared lists', () => {
  const L = 'sharedLists/list1';
  const T = (id) => `sharedTasks/${id}`;
  async function seedShared() {
    const b = writeBatch(authed('alice'));
    b.set(doc(authed('alice'), P(L)), { title: 'Groceries', owner_id: 'alice', members: ['alice', 'bob'], is_shared: true });
    b.set(doc(authed('alice'), P(T('t1'))), { title: 'Milk', list_id: 'list1', members: ['alice', 'bob'], is_shared: true, completed: false });
    await assertSucceeds(b.commit());
  }

  it('L5-deny-outsider-add: a non-member cannot add a task to someone else\'s shared list', async () => {
    await seedShared();
    await assertFails(setDoc(doc(authed('mallory'), P(T('x1'))), {
      title: 'spam', list_id: 'list1', members: ['mallory', 'alice', 'bob'], is_shared: true,
    }));
    await assertFails(setDoc(doc(authed('mallory'), P(T('x2'))), {
      title: 'spam', list_id: 'list1', members: ['mallory'], is_shared: true,
    }));
  });
  it('L5-deny-add-wrong-members: a collaborator cannot add a task whose members drop the owner', async () => {
    await seedShared();
    await assertFails(setDoc(doc(authed('bob'), P(T('x3'))), {
      title: 'hidden from owner', list_id: 'list1', members: ['bob'], is_shared: true,
    }));
    await assertFails(setDoc(doc(authed('bob'), P(T('x4'))), {
      title: 'leak', list_id: 'list1', members: ['alice', 'bob', 'mallory'], is_shared: true,
    }));
  });
  it('L5-deny-task-drop-owner: a collaborator cannot remove the owner from a task', async () => {
    await seedShared();
    await assertFails(updateDoc(doc(authed('bob'), P(T('t1'))), { members: ['bob'] }));
    await assertFails(updateDoc(doc(authed('bob'), P(T('t1'))), { members: ['alice', 'bob', 'mallory'] }));
  });
  it('L5-deny-list-drop-owner: a collaborator cannot remove the owner from the list', async () => {
    await seedShared();
    await assertFails(updateDoc(doc(authed('bob'), P(L)), { members: ['bob'] }));
    await assertFails(updateDoc(doc(authed('bob'), P(L)), { owner_id: 'bob' }));
  });
  it('L5-deny-removed-collaborator: a removed collaborator cannot add or edit tasks', async () => {
    await seedShared();
    await assertSucceeds(updateDoc(doc(authed('alice'), P(L)), { members: ['alice'] }));
    await assertFails(setDoc(doc(authed('bob'), P(T('x5'))), {
      title: 'still here', list_id: 'list1', members: ['alice', 'bob'], is_shared: true,
    }));
    // t1 still carries bob until the owner's follow-up batch; the list decides.
    await assertFails(updateDoc(doc(authed('bob'), P(T('t1'))), { completed: true }));
  });
  it('L5-deny-move-task: a collaborator cannot move the owner\'s task into a list they control', async () => {
    await seedShared();
    await assertSucceeds(setDoc(doc(authed('bob'), P('sharedLists/list2')), { title: 'Mine', owner_id: 'bob', members: ['bob'], is_shared: true }));
    await assertFails(updateDoc(doc(authed('bob'), P(T('t1'))), { list_id: 'list2', members: ['bob'] }));
    await assertFails(updateDoc(doc(authed('bob'), P(T('t1'))), { list_id: 'list2' }));
    const t1 = (await getDoc(doc(authed('alice'), P(T('t1'))))).data();
    if (t1.list_id !== 'list1' || !t1.members.includes('alice')) throw new Error('task was moved');
  });
  it('L5-deny-removed-move: a removed collaborator cannot rescue a task by moving it', async () => {
    await seedShared();
    await assertSucceeds(setDoc(doc(authed('bob'), P('sharedLists/list2')), { title: 'Mine', owner_id: 'bob', members: ['bob'], is_shared: true }));
    await assertSucceeds(updateDoc(doc(authed('alice'), P(L)), { members: ['alice'] }));
    await assertFails(updateDoc(doc(authed('bob'), P(T('t1'))), { list_id: 'list2', members: ['bob'] }));
  });
  it('L5-deny-removed-delete: a removed collaborator cannot delete tasks even if the task still lists them', async () => {
    await seedShared();
    await assertSucceeds(updateDoc(doc(authed('alice'), P(L)), { members: ['alice'] }));
    await assertFails(deleteDoc(doc(authed('bob'), P(T('t1')))));
  });
  it('L5-deny-removed-read: a removed collaborator cannot read tasks even if the task still lists them', async () => {
    await seedShared();
    await assertSucceeds(updateDoc(doc(authed('alice'), P(L)), { members: ['alice'] }));
    await assertFails(getDoc(doc(authed('bob'), P(T('t1')))));
  });
  it('L5-allow-atomic-remove: owner removes a collaborator from the list and every task in one batch', async () => {
    await seedShared();
    await assertSucceeds(setDoc(doc(authed('bob'), P(T('t2'))), {
      title: 'Eggs', list_id: 'list1', members: ['alice', 'bob'], is_shared: true,
    }));
    const snap = await assertSucceeds(getDocs(query(
      collection(authed('alice'), P('sharedTasks')),
      where('list_id', '==', 'list1'),
      where('members', 'array-contains', 'alice'),
    )));
    if (snap.size !== 2) throw new Error(`expected 2 tasks, got ${snap.size}`);
    const rm = writeBatch(authed('alice'));
    rm.update(doc(authed('alice'), P(L)), { members: ['alice'] });
    snap.docs.forEach((d) => rm.update(d.ref, { members: ['alice'] }));
    await assertSucceeds(rm.commit());
    const left = await getDocs(query(
      collection(authed('bob'), P('sharedTasks')),
      where('members', 'array-contains', 'bob'),
    ));
    if (left.size !== 0) throw new Error(`removed collaborator still sees ${left.size} task(s)`);
    await assertSucceeds(getDoc(doc(authed('alice'), P(T('t1')))));
    await assertSucceeds(deleteDoc(doc(authed('alice'), P(T('t2')))));
  });
  it('L5-deny-overlap-remove-restore: overlapping removals never restore a removed collaborator', async () => {
    const b = writeBatch(authed('alice'));
    b.set(doc(authed('alice'), P(L)), { title: 'Groceries', owner_id: 'alice', members: ['alice', 'bob', 'carol'], is_shared: true });
    b.set(doc(authed('alice'), P(T('t1'))), { title: 'Milk', list_id: 'list1', members: ['alice', 'bob', 'carol'], is_shared: true });
    await assertSucceeds(b.commit());
    // Two Remove clicks from the same stale client snapshot: bob, then carol.
    const stale = ['alice', 'bob', 'carol'];
    await removeSharedListMember({ db: authed('alice'), appId: APP, listId: 'list1', ownerUid: 'alice', memberUid: 'bob', knownMembers: stale });
    await removeSharedListMember({ db: authed('alice'), appId: APP, listId: 'list1', ownerUid: 'alice', memberUid: 'carol', knownMembers: stale });
    const list = (await getDoc(doc(authed('alice'), P(L)))).data();
    if (list.members.includes('bob') || list.members.includes('carol')) {
      throw new Error(`list members after both removals: ${list.members.join(',')}`);
    }
    await assertFails(getDoc(doc(authed('bob'), P(T('t1')))));
    await assertFails(getDoc(doc(authed('carol'), P(T('t1')))));
  });
  it('L5-sweep-task-created-during-remove: a task added mid-removal is swept so list queries drop the removed user', async () => {
    await seedShared();
    // bob adds t2 after the owner's removal query ran, so the batch missed it.
    await assertSucceeds(setDoc(doc(authed('bob'), P(T('t2'))), {
      title: 'Eggs', list_id: 'list1', members: ['alice', 'bob'], is_shared: true,
    }));
    await assertSucceeds(updateDoc(doc(authed('alice'), P(L)), { members: ['alice'] }));
    await assertSucceeds(updateDoc(doc(authed('alice'), P(T('t1'))), { members: ['alice'] }));
    await sweepRemovedSharedMember({ db: authed('alice'), appId: APP, listId: 'list1', ownerUid: 'alice', memberUid: 'bob' });
    const left = await getDocs(query(
      collection(authed('bob'), P('sharedTasks')),
      where('members', 'array-contains', 'bob'),
    ));
    if (left.size !== 0) throw new Error(`removed collaborator still sees ${left.size} task(s) in list queries`);
  });
  it('L5-allow-app-paths: share, collaborator adds + completes, owner adds/removes members', async () => {
    // migrateListToShared: list + tasks in one batch.
    await seedShared();
    // Collaborator adds a task (members copied from the list) and completes one.
    await assertSucceeds(setDoc(doc(authed('bob'), P(T('t2'))), {
      title: 'Eggs', list_id: 'list1', members: ['alice', 'bob'], is_shared: true,
    }));
    await assertSucceeds(updateDoc(doc(authed('bob'), P(T('t1'))), { completed: true }));
    // handleAddShareMember: list update, then a task batch with the new members.
    await assertSucceeds(updateDoc(doc(authed('alice'), P(L)), { members: ['alice', 'bob', 'carol'] }));
    const add = writeBatch(authed('alice'));
    add.update(doc(authed('alice'), P(T('t1'))), { members: ['alice', 'bob', 'carol'] });
    add.update(doc(authed('alice'), P(T('t2'))), { members: ['alice', 'bob', 'carol'] });
    await assertSucceeds(add.commit());
    await assertSucceeds(getDoc(doc(authed('carol'), P(T('t1')))));
    // handleRemoveShareMember: list update, then tasks.
    await assertSucceeds(updateDoc(doc(authed('alice'), P(L)), { members: ['alice', 'carol'] }));
    const rm = writeBatch(authed('alice'));
    rm.update(doc(authed('alice'), P(T('t1'))), { members: ['alice', 'carol'] });
    rm.update(doc(authed('alice'), P(T('t2'))), { members: ['alice', 'carol'] });
    await assertSucceeds(rm.commit());
    // migrateListToPersonal: delete list + tasks in one batch.
    const back = writeBatch(authed('alice'));
    back.delete(doc(authed('alice'), P(T('t1'))));
    back.delete(doc(authed('alice'), P(T('t2'))));
    back.delete(doc(authed('alice'), P(L)));
    await assertSucceeds(back.commit());
  });
});

describe('store membership cannot be self-created or escalated', () => {
  it('a stranger cannot create their own membership doc', async () => {
    await seedStore({ storeId: 's1' });
    await assertFails(setDoc(doc(authed('stranger'), P('stores/s1/members/stranger')), { role: 'owner', added_by: 'stranger' }));
    await assertFails(setDoc(doc(authed('stranger'), P('stores/s1/members/stranger')), { role: 'team', added_by: 'stranger' }));
  });
  it('an existing team member cannot promote themselves', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertFails(updateDoc(doc(authed('t1'), P('stores/s1/members/t1')), { role: 'manager' }));
    await assertFails(updateDoc(doc(authed('t1'), P('stores/s1/members/t1')), { role: 'owner' }));
  });
  it('owner can create memberships; manager cannot create memberships', async () => {
    await seedStore({ storeId: 's1', managerId: 'm1' });
    await assertSucceeds(
      setDoc(doc(authed('owner-1'), P('stores/s1/members/newt')), { role: 'team', added_by: 'owner-1' })
    );
    await assertFails(
      setDoc(doc(authed('m1'), P('stores/s1/members/newt2')), { role: 'team', added_by: 'm1' })
    );
  });
  it('a member can update their own display_name on member + mirror docs without escalating role', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertSucceeds(
      updateDoc(doc(authed('t1'), P('stores/s1/members/t1')), {
        display_name: 'Taylor Brooks',
        email: 'taylor@store.example',
      })
    );
    await assertSucceeds(
      updateDoc(doc(authed('t1'), P('storeMembers/s1_t1')), {
        display_name: 'Taylor Brooks',
        email: 'taylor@store.example',
      })
    );
    // Cannot smuggle a role change alongside display_name.
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s1/members/t1')), {
        display_name: 'Taylor Brooks',
        role: 'manager',
      })
    );
    await assertFails(
      updateDoc(doc(authed('t1'), P('storeMembers/s1_t1')), {
        display_name: 'Taylor Brooks',
        role: 'manager',
      })
    );
  });
});

describe('member display_name/email self-update is narrowly scoped', () => {
  it('a member cannot update another member\'s display_name/email', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1', 't2'] });
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s1/members/t2')), { display_name: 'Spoofed' })
    );
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s1/members/t2')), { email: 'spoof@example.com' })
    );
    await assertFails(
      updateDoc(doc(authed('t1'), P('storeMembers/s1_t2')), { display_name: 'Spoofed' })
    );
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s1/members/owner-1')), { display_name: 'Spoofed' })
    );
  });
  it('a store A member cannot update a member doc in store B', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await seedStore({ storeId: 's2', ownerId: 'owner-2', teamIds: ['t2'] });
    // No seat in store B: cannot create one via the profile path.
    await assertFails(
      setDoc(doc(authed('t1'), P('stores/s2/members/t1')), { role: 'team', display_name: 'Taylor' })
    );
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s2/members/t1')), { display_name: 'Taylor' })
    );
    await assertFails(
      setDoc(doc(authed('t1'), P('storeMembers/s2_t1')), { store_id: 's2', uid: 't1', role: 'team', display_name: 'Taylor' })
    );
    // Nor any existing store B member doc.
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s2/members/t2')), { display_name: 'Taylor' })
    );
    await assertFails(
      updateDoc(doc(authed('t1'), P('storeMembers/s2_t2')), { display_name: 'Taylor' })
    );
  });
  it('a member cannot change role or any other field via the self-update path', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    const seat = doc(authed('t1'), P('stores/s1/members/t1'));
    const mirror = doc(authed('t1'), P('storeMembers/s1_t1'));
    await assertFails(updateDoc(seat, { role: 'owner' }));
    await assertFails(updateDoc(seat, { added_by: 't1' }));
    await assertFails(updateDoc(seat, { joined_at: 0 }));
    await assertFails(updateDoc(seat, { display_name: 'Taylor', is_admin: true }));
    await assertFails(updateDoc(mirror, { role: 'owner' }));
    await assertFails(updateDoc(mirror, { store_id: 's2' }));
    await assertFails(updateDoc(mirror, { uid: 'someone-else' }));
    await assertFails(updateDoc(mirror, { display_name: 'Taylor', is_admin: true }));
    // Sanity: the allowed fields alone still succeed.
    await assertSucceeds(updateDoc(seat, { display_name: 'Taylor', email: 't1@store.example' }));
    await assertSucceeds(updateDoc(mirror, { display_name: 'Taylor', email: 't1@store.example' }));
  });
});

describe('submitted runs are immutable at the database level', () => {
  it('team member and owner are denied response writes on a submitted run until an owner reopens it', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    const run = doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing'));
    await assertSucceeds(setDoc(run, {
      type: 'closing', operational_date: '2026-12-12', status: 'active', store_id: 's1', started_by: 't1', created_at: Date.now(),
    }));
    await assertSucceeds(
      setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { answered: true, value: 'ok' })
    );
    await assertSucceeds(updateDoc(run, {
      status: 'submitted', submitted_at: Date.now(), submitted_by: 't1',
      submitted_by_name: 'Team One', outcome: { code: 'ready' },
    }));
    // Update of an existing response and create of a new one: denied for every role.
    for (const uid of ['t1', 'owner-1']) {
      await assertFails(
        setDoc(doc(authed(uid), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { answered: true, value: 'changed' })
      );
      await assertFails(
        updateDoc(doc(authed(uid), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { value: 'changed' })
      );
      await assertFails(
        setDoc(doc(authed(uid), P('stores/s1/runs/s1_2026-12-12_closing/responses/item2')), { answered: true, value: 'late' })
      );
    }
    // Owner reopens via the run-level path, then edits succeed.
    await assertSucceeds(updateDoc(doc(authed('owner-1'), P('stores/s1/runs/s1_2026-12-12_closing')), {
      status: 'in_progress',
      reopen_history: [await reopenEntryFor(doc(authed('owner-1'), P('stores/s1/runs/s1_2026-12-12_closing')), 'owner-1')],
    }));
    await assertSucceeds(
      updateDoc(doc(authed('owner-1'), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { value: 'corrected' })
    );
    await assertSucceeds(
      setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing/responses/item2')), { answered: true, value: 'late' })
    );
  });
  it('response writes are denied when the parent run does not exist', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertFails(
      setDoc(doc(authed('t1'), P('stores/s1/runs/ghost/responses/item1')), { answered: true })
    );
  });
});

describe('submitted runs are fully immutable (B0)', () => {
  async function seedSubmittedRun() {
    await seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1'] });
    const run = doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing'));
    await assertSucceeds(setDoc(run, {
      type: 'closing', operational_date: '2026-12-12', status: 'active', store_id: 's1', started_by: 't1', created_at: Date.now(),
      template_snapshot: { title: 'Store Closing', version: 1, sections: [] },
    }));
    await assertSucceeds(
      setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { answered: true, value: 'yes' })
    );
    await assertSucceeds(updateDoc(run, {
      status: 'submitted', submitted_at: Date.now(), submitted_by: 't1',
      submitted_by_name: 'Team One', outcome: { code: 'ready' },
    }));
  }

  it('owner and manager cannot edit a submitted run doc', async () => {
    await seedSubmittedRun();
    for (const uid of ['owner-1', 'm1', 't1']) {
      const run = doc(authed(uid), P('stores/s1/runs/s1_2026-12-12_closing'));
      await assertFails(updateDoc(run, { outcome: { code: 'not_ready' } }));
      await assertFails(updateDoc(run, { template_snapshot: { title: 'Forged', sections: [] } }));
      await assertFails(updateDoc(run, { submitted_by_name: 'Someone else' }));
      // Reopen transition cannot smuggle other edits.
      await assertFails(updateDoc(run, {
        status: 'in_progress', reopen_reason: 'fix', outcome: { code: 'forged' },
      }));
      // Status cannot move anywhere but in_progress.
      await assertFails(updateDoc(run, { status: 'active' }));
    }
  });

  it('owner and manager cannot delete a submitted run or its answers', async () => {
    await seedSubmittedRun();
    for (const uid of ['owner-1', 'm1', 't1']) {
      await assertFails(deleteDoc(doc(authed(uid), P('stores/s1/runs/s1_2026-12-12_closing'))));
      await assertFails(deleteDoc(doc(authed(uid), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1'))));
      await assertFails(
        setDoc(doc(authed(uid), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { answered: true, value: 'no' })
      );
    }
  });

  it('the owner/manager reopen transition still works, then edits are allowed', async () => {
    await seedSubmittedRun();
    // Team member cannot reopen.
    await assertFails(updateDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing')), {
      status: 'in_progress', reopen_reason: 'not allowed',
    }));
    await assertSucceeds(updateDoc(doc(authed('m1'), P('stores/s1/runs/s1_2026-12-12_closing')), {
      status: 'in_progress',
      reopen_history: [await reopenEntryFor(doc(authed('m1'), P('stores/s1/runs/s1_2026-12-12_closing')), 'm1', { reason: 'wrong count' })],
    }));
    await assertSucceeds(
      updateDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { value: 'no' })
    );
    // Re-submission locks it again.
    await assertSucceeds(updateDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing')), {
      status: 'submitted', submitted_at: Date.now(), submitted_by: 't1',
      submitted_by_name: 'Team One', outcome: { code: 'ready' },
    }));
    await assertFails(updateDoc(doc(authed('owner-1'), P('stores/s1/runs/s1_2026-12-12_closing')), { outcome: { code: 'x' } }));
  });

  it('an active run can still be deleted by the owner but never by a team member', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertSucceeds(setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_opening')), {
      type: 'opening', operational_date: '2026-12-12', status: 'active', store_id: 's1', started_by: 't1', created_at: Date.now(),
    }));
    await assertFails(deleteDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_opening'))));
    await assertSucceeds(deleteDoc(doc(authed('owner-1'), P('stores/s1/runs/s1_2026-12-12_opening'))));
  });
});

describe('reopened runs keep their history (B0 bypass fix)', () => {
  const NOT_READY = { code: 'not_ready', label: 'Not ready' };
  const SUB_AT = '2026-12-12T22:00:00.000Z';
  const SUB2_AT = '2026-12-12T23:00:00.000Z';
  async function seed() {
    await seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1'] });
    const run = doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing'));
    await assertSucceeds(setDoc(run, {
      type: 'closing', operational_date: '2026-12-12', status: 'active', store_id: 's1', started_by: 't1', created_at: Date.now(),
      template_id: 'closing', template_version: 1,
      template_snapshot: { title: 'Store Closing', version: 1, sections: [] },
    }));
    await assertSucceeds(setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { answered: true, value: 'yes' }));
    await assertSucceeds(updateDoc(run, {
      status: 'submitted', submitted_at: SUB_AT, submitted_by: 't1',
      submitted_by_name: 'Team One', outcome: NOT_READY,
    }));
  }
  const runRef = (uid) => doc(authed(uid), P('stores/s1/runs/s1_2026-12-12_closing'));
  const entry = (extra = {}) => ({
    reason: 'fix count', reopened_by_name: 'Boss', reopened_by_uid: 'owner-1',
    previous_outcome: NOT_READY, previous_submitted_by: 't1', previous_submitted_at: SUB_AT, ...extra,
  });
  async function reopen(uid = 'owner-1') {
    await assertSucceeds(updateDoc(runRef(uid), { status: 'in_progress', reopen_history: [entry({ reopened_by_uid: uid })] }));
  }

  it('probe 1: reopen without a history entry is denied', async () => {
    await seed();
    for (const uid of ['owner-1', 'm1']) {
      await assertFails(updateDoc(runRef(uid), { status: 'in_progress', reopen_reason: 'no trace' }));
      await assertFails(updateDoc(runRef(uid), { status: 'in_progress', reopen_history: [] }));
    }
  });

  it('reopen must record the real previous outcome and append exactly one entry', async () => {
    await seed();
    await assertFails(updateDoc(runRef('owner-1'), {
      status: 'in_progress', reopen_history: [entry({ previous_outcome: { code: 'ready' } })],
    }));
    await assertFails(updateDoc(runRef('owner-1'), { status: 'in_progress', reopen_history: [entry(), entry()] }));
    await assertFails(updateDoc(runRef('t1'), { status: 'in_progress', reopen_history: [entry({ reopened_by_uid: 't1' })] }));
  });

  it('reopen entries are attributed: real reopener uid, real prior submitter and time', async () => {
    await seed();
    await assertFails(updateDoc(runRef('m1'), { status: 'in_progress', reopen_history: [entry({ reopened_by_uid: 'owner-1' })] }));
    await assertFails(updateDoc(runRef('m1'), { status: 'in_progress', reopen_history: [entry({ reopened_by_uid: 'm1', previous_submitted_by: 'm1' })] }));
    await assertFails(updateDoc(runRef('m1'), { status: 'in_progress', reopen_history: [entry({ reopened_by_uid: 'm1', previous_submitted_at: SUB2_AT })] }));
    const noUid = entry(); delete noUid.reopened_by_uid;
    await assertFails(updateDoc(runRef('owner-1'), { status: 'in_progress', reopen_history: [noUid] }));
    await assertSucceeds(updateDoc(runRef('m1'), { status: 'in_progress', reopen_history: [entry({ reopened_by_uid: 'm1' })] }));
  });

  it('reopen bookkeeping and run type are locked after the reopen', async () => {
    await seed();
    await reopen();
    for (const uid of ['owner-1', 'm1']) {
      await assertFails(updateDoc(runRef(uid), { type: 'opening' }));
      await assertFails(updateDoc(runRef(uid), { reopen_reason: 'rewritten' }));
      await assertFails(updateDoc(runRef(uid), { reopened_by: 'someone-else' }));
      await assertFails(updateDoc(runRef(uid), { reopened_by_name: 'Someone Else' }));
      await assertFails(updateDoc(runRef(uid), { reopened_at: 1 }));
      await assertFails(updateDoc(runRef(uid), { started_by_name: 'Someone Else' }));
      await assertFails(updateDoc(runRef(uid), { started_at: '2020-01-01T00:00:00.000Z' }));
    }
  });

  it('a run submitted without a timestamp and then reopened still cannot be deleted', async () => {
    await seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1'] });
    const ref = doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing'));
    await assertSucceeds(setDoc(ref, {
      type: 'closing', operational_date: '2026-12-12', status: 'in_progress', store_id: 's1', started_by: 't1', submitted_at: null, reopen_history: [],
    }));
    await assertSucceeds(setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing/responses/a')), { answered: true }));
    await assertSucceeds(updateDoc(ref, { status: 'submitted', submitted_by: 't1', outcome: NOT_READY }));
    await assertSucceeds(updateDoc(doc(authed('m1'), P('stores/s1/runs/s1_2026-12-12_closing')), {
      status: 'in_progress',
      reopen_history: [entry({ reopened_by_uid: 'm1', previous_submitted_at: null })],
    }));
    for (const uid of ['owner-1', 'm1']) {
      await assertFails(deleteDoc(doc(authed(uid), P('stores/s1/runs/s1_2026-12-12_closing/responses/a'))));
      await assertFails(deleteDoc(doc(authed(uid), P('stores/s1/runs/s1_2026-12-12_closing'))));
    }
  });

  it('probe 2: answers on a reopened run can be overwritten but not deleted', async () => {
    await seed();
    await reopen();
    for (const uid of ['owner-1', 'm1']) {
      await assertFails(deleteDoc(doc(authed(uid), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1'))));
    }
    await assertSucceeds(updateDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { value: 'no' }));
  });

  it('probe 3: outcome, template snapshot and authorship are locked after reopen', async () => {
    await seed();
    await reopen();
    for (const uid of ['owner-1', 'm1']) {
      await assertFails(updateDoc(runRef(uid), { outcome: { code: 'ready' } }));
      await assertFails(updateDoc(runRef(uid), { template_snapshot: { title: 'Forged', version: 9, sections: [] } }));
      await assertFails(updateDoc(runRef(uid), { template_version: 9 }));
      await assertFails(updateDoc(runRef(uid), { submitted_by: uid }));
      await assertFails(updateDoc(runRef(uid), { started_by: uid }));
      await assertFails(updateDoc(runRef(uid), { submitted_at: 1 }));
    }
  });

  it('probe 4: a reopened (ever-submitted) run cannot be deleted', async () => {
    await seed();
    await reopen();
    for (const uid of ['owner-1', 'm1', 't1']) {
      await assertFails(deleteDoc(runRef(uid)));
    }
  });

  it('probe 5/6: a second reopen must keep the first entry; history cannot be truncated', async () => {
    await seed();
    await reopen('m1');
    await assertFails(updateDoc(runRef('m1'), { reopen_history: [] }));
    await assertFails(updateDoc(runRef('owner-1'), { reopen_history: [entry({ reason: 'rewritten' })] }));
    // Resubmit, then a second reopen must preserve entry #1 verbatim.
    await assertSucceeds(updateDoc(runRef('t1'), {
      status: 'submitted', submitted_at: SUB2_AT, submitted_by: 't1', submitted_by_name: 'Team One',
      outcome: { code: 'ready' },
    }));
    const second = entry({ reopened_by_uid: 'm1', previous_outcome: { code: 'ready' }, previous_submitted_at: SUB2_AT });
    await assertFails(updateDoc(runRef('m1'), {
      status: 'in_progress',
      reopen_history: [entry({ reopened_by_uid: 'm1', reason: 'rewritten' }), second],
    }));
    await assertSucceeds(updateDoc(runRef('m1'), {
      status: 'in_progress',
      reopen_history: [entry({ reopened_by_uid: 'm1' }), second],
    }));
  });

  it('probe 7: resubmitting is the real app path and leaves a permanent trace', async () => {
    await seed();
    await reopen();
    await assertSucceeds(updateDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { value: 'corrected' }));
    // Resubmission must be attributed to the actor writing it.
    await assertFails(updateDoc(runRef('owner-1'), {
      status: 'submitted', submitted_at: Date.now(), submitted_by: 't1', submitted_by_name: 'Team One',
      outcome: { code: 'ready' },
    }));
    await assertSucceeds(updateDoc(runRef('m1'), {
      status: 'submitted', submitted_at: Date.now(), submitted_by: 'm1', submitted_by_name: 'Manager',
      outcome: { code: 'ready' },
    }));
    const snap = await getDoc(runRef('owner-1'));
    if (snap.data().reopen_history.length !== 1) throw new Error('history lost');
    if (snap.data().reopen_history[0].previous_outcome.code !== 'not_ready') throw new Error('prior outcome lost');
  });

  it('a legacy run reopened before this fix (submitted_at, no history) stays undeletable', async () => {
    await seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1'] });
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, P('stores/s1/runs/legacy')), {
        type: 'closing', operational_date: '2026-12-12', status: 'in_progress', store_id: 's1', started_by: 't1', created_at: Date.now(),
        submitted_at: Date.now() - 86400000, submitted_by: 't1', outcome: NOT_READY,
      });
      await setDoc(doc(db, P('stores/s1/runs/legacy/responses/item1')), { answered: true, value: 'yes' });
    });
    for (const uid of ['owner-1', 'm1']) {
      await assertFails(deleteDoc(doc(authed(uid), P('stores/s1/runs/legacy/responses/item1'))));
      await assertFails(deleteDoc(doc(authed(uid), P('stores/s1/runs/legacy'))));
    }
  });

  it('a manager cannot flip a run to submitted outside the attributed submit path', async () => {
    await seed();
    await reopen();
    // Un-reopening by status alone (keeping the stale outcome) is denied.
    await assertFails(updateDoc(runRef('m1'), { status: 'submitted' }));
    await seedStore({ storeId: 's2', ownerId: 'owner-2', teamIds: ['t2'] });
    await assertSucceeds(setDoc(doc(authed('t2'), P('stores/s2/runs/s2_2026-12-12_closing')), {
      type: 'closing', operational_date: '2026-12-12', status: 'active', store_id: 's2', started_by: 't2', created_at: Date.now(),
    }));
    await assertFails(updateDoc(doc(authed('owner-2'), P('stores/s2/runs/s2_2026-12-12_closing')), { status: 'submitted' }));
  });

  it('a never-submitted run (app shape: submitted_at null) can still be abandoned by owner/manager', async () => {
    await seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1'] });
    await assertSucceeds(setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_opening')), {
      type: 'opening', operational_date: '2026-12-12', status: 'in_progress', store_id: 's1', started_by: 't1', created_at: Date.now(),
      submitted_at: null, submitted_by_name: null, outcome: null, reopen_history: [],
    }));
    await assertSucceeds(setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_opening/responses/a')), { answered: true }));
    await assertSucceeds(deleteDoc(doc(authed('m1'), P('stores/s1/runs/s1_2026-12-12_opening/responses/a'))));
    await assertSucceeds(deleteDoc(doc(authed('m1'), P('stores/s1/runs/s1_2026-12-12_opening'))));
  });
});

// L4 — verified covered by L1 (2026-12-13); locked in here so it stays covered.
describe('L4: submitted outcome is locked without a reopen write', () => {
  it('L4: manager cannot change outcome of a submitted run without a reopen write', async () => {
    await seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1'] });
    const RUN = P('stores/s1/runs/s1_2026-12-12_closing');
    await assertSucceeds(setDoc(doc(authed('t1'), RUN), {
      type: 'closing', operational_date: '2026-12-12', status: 'active', store_id: 's1', started_by: 't1', created_at: Date.now(),
    }));
    await assertSucceeds(updateDoc(doc(authed('t1'), RUN), {
      status: 'submitted', submitted_at: 1000, submitted_by: 't1', outcome: { code: 'not_ready' },
    }));
    for (const uid of ['m1', 'owner-1']) {
      // Outcome only.
      await assertFails(updateDoc(doc(authed(uid), RUN), { outcome: { code: 'ready' } }));
      // Outcome + re-attribution, posing as a fresh submission.
      await assertFails(updateDoc(doc(authed(uid), RUN), {
        status: 'submitted', submitted_at: 2000, submitted_by: uid, outcome: { code: 'ready' },
      }));
      // Outcome smuggled into the reopen write itself.
      await assertFails(updateDoc(doc(authed(uid), RUN), {
        status: 'in_progress', reopen_reason: 'fix', outcome: { code: 'ready' },
        reopen_history: [await reopenEntryFor(doc(authed(uid), RUN), uid)],
      }));
    }
    const after = (await getDoc(doc(authed('m1'), RUN))).data();
    if (after.outcome.code !== 'not_ready' || after.status !== 'submitted') throw new Error('outcome changed');
    // Legitimate path: reopen (recording the prior outcome), then resubmit.
    await assertSucceeds(updateDoc(doc(authed('m1'), RUN), {
      status: 'in_progress', reopen_reason: 'fix',
      reopen_history: [await reopenEntryFor(doc(authed('m1'), RUN), 'm1')],
    }));
    await assertSucceeds(updateDoc(doc(authed('m1'), RUN), {
      status: 'submitted', submitted_at: 3000, submitted_by: 'm1', outcome: { code: 'ready' },
    }));
  });
});

describe('store templates (B1/B2)', () => {
  const tpl = (over = {}) => ({
    store_id: 's1', kind: 'closing', title: 'Store Closing', version: 1,
    sections: [{ id: 'sec-1', title: 'Floor', items: [{ id: 'i1', title: 'Lock doors', response_type: 'yes_no' }] }],
    ...over,
  });
  // Mirrors cloud.js createTemplate: template + matching versions/{n} in one batch.
  const createTpl = (uid, path, data) => {
    const b = writeBatch(authed(uid));
    b.set(doc(authed(uid), P(path)), data);
    b.set(doc(authed(uid), P(`${path}/versions/${data.version}`)), data);
    return b.commit();
  };

  it('team members can read templates but cannot create, edit or delete them', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertSucceeds(createTpl('owner-1', 'stores/s1/templates/closing', tpl()));
    await assertSucceeds(getDoc(doc(authed('t1'), P('stores/s1/templates/closing'))));
    await assertFails(createTpl('t1', 'stores/s1/templates/custom-x', tpl({ kind: 'custom' })));
    await assertFails(updateDoc(doc(authed('t1'), P('stores/s1/templates/closing')), { title: 'Hacked', version: 2 }));
    await assertFails(setDoc(doc(authed('t1'), P('stores/s1/templates/closing/versions/2')), tpl({ version: 2 })));
    await assertSucceeds(createTpl('owner-1', 'stores/s1/templates/custom-x', tpl({ kind: 'custom' })));
    await assertFails(deleteDoc(doc(authed('t1'), P('stores/s1/templates/custom-x'))));
  });

  it('owner and manager save a new version: version must bump by exactly one', async () => {
    await seedStore({ storeId: 's1', managerId: 'm1' });
    await assertSucceeds(createTpl('owner-1', 'stores/s1/templates/closing', tpl()));
    const save = (uid, version) => {
      const b = writeBatch(authed(uid));
      b.update(doc(authed(uid), P('stores/s1/templates/closing')), { version, title: `Closing v${version}` });
      b.set(doc(authed(uid), P(`stores/s1/templates/closing/versions/${version}`)), tpl({ version }));
      return b.commit();
    };
    await assertSucceeds(save('m1', 2));
    await assertSucceeds(save('owner-1', 3));
    await assertFails(save('owner-1', 3)); // no bump
    await assertFails(save('owner-1', 5)); // skips a version
    // Version history is append-only.
    await assertFails(setDoc(doc(authed('owner-1'), P('stores/s1/templates/closing/versions/2')), tpl({ version: 2, title: 'rewritten' })));
    await assertFails(deleteDoc(doc(authed('owner-1'), P('stores/s1/templates/closing/versions/2'))));
    // A version doc ahead of the template is rejected.
    await assertFails(setDoc(doc(authed('owner-1'), P('stores/s1/templates/closing/versions/9')), tpl({ version: 9 })));
    // Kind and store are fixed.
    await assertFails(updateDoc(doc(authed('owner-1'), P('stores/s1/templates/closing')), { version: 4, kind: 'custom' }));
    // A template bump must ship its matching version doc in the same batch.
    await assertFails(updateDoc(doc(authed('owner-1'), P('stores/s1/templates/closing')), { version: 4, title: 'no history' }));
    // The version doc for the current version must match the template's sections.
    const forged = writeBatch(authed('owner-1'));
    forged.update(doc(authed('owner-1'), P('stores/s1/templates/closing')), { version: 4 });
    forged.set(doc(authed('owner-1'), P('stores/s1/templates/closing/versions/4')), tpl({ version: 4, sections: [] }));
    await assertFails(forged.commit());
  });

  it('only custom checklists can be deleted', async () => {
    await seedStore({ storeId: 's1' });
    await assertSucceeds(createTpl('owner-1', 'stores/s1/templates/closing', tpl()));
    await assertSucceeds(createTpl('owner-1', 'stores/s1/templates/custom-mid', tpl({ kind: 'custom', title: 'Mid-day' })));
    await assertFails(deleteDoc(doc(authed('owner-1'), P('stores/s1/templates/closing'))));
    await assertSucceeds(deleteDoc(doc(authed('owner-1'), P('stores/s1/templates/custom-mid'))));
  });

  it('store creation can seed v1 templates in the same atomic batch', async () => {
    const b = writeBatch(authed('new-owner'));
    b.set(doc(authed('new-owner'), P('stores/s9')), {
      name: 'New', code: 'N1', timezone: 'America/New_York', owner_id: 'new-owner',
      created_at: Date.now(), created_by: 'new-owner',
    });
    b.set(doc(authed('new-owner'), P('stores/s9/members/new-owner')), { role: 'owner', added_by: 'new-owner', joined_at: Date.now() });
    b.set(doc(authed('new-owner'), P('storeMembers/s9_new-owner')), { store_id: 's9', uid: 'new-owner', role: 'owner' });
    b.set(doc(authed('new-owner'), P('stores/s9/templates/opening')), tpl({ store_id: 's9', kind: 'opening' }));
    b.set(doc(authed('new-owner'), P('stores/s9/templates/opening/versions/1')), tpl({ store_id: 's9', kind: 'opening' }));
    await assertSucceeds(b.commit());
    // A stranger cannot seed templates into someone else's store.
    await assertFails(createTpl('stranger', 'stores/s9/templates/custom-z', tpl({ store_id: 's9', kind: 'custom' })));
  });

  it('a store A owner cannot write templates in store B', async () => {
    await seedStore({ storeId: 's1' });
    await seedStore({ storeId: 's2', ownerId: 'owner-2' });
    await assertFails(createTpl('owner-1', 'stores/s2/templates/custom-x', tpl({ store_id: 's2', kind: 'custom' })));
    await assertFails(createTpl('owner-1', 'stores/s2/templates/custom-y', tpl({ store_id: 's1', kind: 'custom' })));
  });
  it('template history cannot be forged (create, recreate, backfill)', async () => {
    await seedStore({ storeId: 's1' });
    // A template without its version snapshot is rejected.
    await assertFails(setDoc(doc(authed('owner-1'), P('stores/s1/templates/custom-a')), tpl({ kind: 'custom' })));
    // Delete + recreate under the same id cannot reuse or overwrite the old history.
    await assertSucceeds(createTpl('owner-1', 'stores/s1/templates/custom-b', tpl({ kind: 'custom' })));
    await assertSucceeds(deleteDoc(doc(authed('owner-1'), P('stores/s1/templates/custom-b'))));
    await assertFails(createTpl('owner-1', 'stores/s1/templates/custom-b', tpl({ kind: 'custom', sections: [] })));
    await assertFails(setDoc(doc(authed('owner-1'), P('stores/s1/templates/custom-b')), tpl({ kind: 'custom', sections: [{ id: 'x', title: 'Forged', items: [] }] })));
    // Bumping onto a stale or mismatched snapshot is rejected too.
    await assertFails(setDoc(doc(authed('owner-1'), P('stores/s1/templates/custom-b')), tpl({ kind: 'custom', version: 2 })));
    // An existing template's earlier versions cannot be backfilled.
    await assertSucceeds(createTpl('owner-1', 'stores/s1/templates/custom-c', tpl({ kind: 'custom', version: 3 })));
    await assertFails(setDoc(doc(authed('owner-1'), P('stores/s1/templates/custom-c/versions/1')), tpl({ kind: 'custom', version: 1, sections: [] })));
    await assertFails(setDoc(doc(authed('owner-1'), P('stores/s1/templates/custom-c/versions/2')), tpl({ kind: 'custom', version: 2 })));
  });

  it('a legacy template without its version doc cannot get a forged current snapshot', async () => {
    await seedStore({ storeId: 's1' });
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), P('stores/s1/templates/closing')), tpl({ version: 2 }));
    });
    await assertFails(setDoc(doc(authed('owner-1'), P('stores/s1/templates/closing/versions/2')),
      tpl({ version: 2, sections: [{ id: 'x', title: 'Forged', items: [] }] })));
    await assertSucceeds(setDoc(doc(authed('owner-1'), P('stores/s1/templates/closing/versions/2')), tpl({ version: 2 })));
  });

  it('first save of an unsaved starter writes starter v1 + v2 in one batch', async () => {
    await seedStore({ storeId: 's1' });
    const starter = tpl({ version: 1, sections: [{ id: 'sec-0', title: 'Starter', items: [] }] });
    const next = tpl({ version: 2 });
    const b = writeBatch(authed('owner-1'));
    b.set(doc(authed('owner-1'), P('stores/s1/templates/closing/versions/1')), starter);
    b.set(doc(authed('owner-1'), P('stores/s1/templates/closing')), next);
    b.set(doc(authed('owner-1'), P('stores/s1/templates/closing/versions/2')), next);
    await assertSucceeds(b.commit());
    // Skipping more than one starter version is not allowed.
    const b2 = writeBatch(authed('owner-1'));
    b2.set(doc(authed('owner-1'), P('stores/s1/templates/opening/versions/1')), tpl({ kind: 'opening', version: 1 }));
    b2.set(doc(authed('owner-1'), P('stores/s1/templates/opening')), tpl({ kind: 'opening', version: 3 }));
    b2.set(doc(authed('owner-1'), P('stores/s1/templates/opening/versions/3')), tpl({ kind: 'opening', version: 3 }));
    await assertFails(b2.commit());
  });
});


describe('store isolation (A vs B)', () => {
  it('a store A member cannot read or write store B documents', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await seedStore({ storeId: 's2', ownerId: 'owner-2' });
    await assertFails(getDoc(doc(authed('t1'), P('stores/s2'))));
    await assertFails(
      setDoc(doc(authed('t1'), P('stores/s2/runs/s2_2026-12-12_closing')), { type: 'closing', operational_date: '2026-12-12', status: 'active', store_id: 's2', started_by: 't1' })
    );
    await assertFails(
      setDoc(doc(authed('t1'), P('stores/s2/issues/i1')), { title: 'x', store_id: 's2', created_by: 't1' })
    );
  });
  it('an unauthenticated user cannot read store content', async () => {
    await seedStore({ storeId: 's1' });
    await assertFails(getDoc(doc(unauthed(), P('stores/s1'))));
  });
});

describe('issue ownership and protected transitions', () => {
  it('a team member can create an issue; only owner/manager can resolve or reopen it', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertSucceeds(
      setDoc(doc(authed('t1'), P('stores/s1/issues/i1')), {
        title: 'Printer failing', status: 'open', blocking: true, store_id: 's1', created_by: 't1',
      })
    );
    // A member can assign/update workaround when status is unchanged.
    await assertSucceeds(
      updateDoc(doc(authed('t1'), P('stores/s1/issues/i1')), { assignee_name: 'Alex Rivera' })
    );
    // Resolution without attribution is rejected.
    await assertFails(
      updateDoc(doc(authed('owner-1'), P('stores/s1/issues/i1')), {
        status: 'resolved', resolution_note: 'fixed',
      })
    );
    // Resolution is manager/owner-only per the deployed security rules.
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s1/issues/i1')), {
        status: 'resolved', resolved_note: 'fixed', resolved_at: Date.now(), resolved_by: 't1',
      })
    );
    // Owner can resolve the issue.
    await assertSucceeds(
      updateDoc(doc(authed('owner-1'), P('stores/s1/issues/i1')), {
        status: 'resolved', resolved_note: 'replaced unit', resolved_at: Date.now(), resolved_by: 'owner-1',
      })
    );
    // Team member cannot reopen a resolved issue; owner can.
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s1/issues/i1')), {
        status: 'open', reopened_reason: 'still broken',
      })
    );
    await assertSucceeds(
      updateDoc(doc(authed('owner-1'), P('stores/s1/issues/i1')), {
        status: 'open', reopened_reason: 'came loose again',
      })
    );
  });
  it('a team member cannot authorize a waiver on a run response', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertSucceeds(
      setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_opening')), {
        type: 'opening', operational_date: '2026-12-12', status: 'active', store_id: 's1', started_by: 't1', created_at: Date.now(),
      })
    );
    await assertFails(
      setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_opening/responses/item1')), {
        waived: true, waiver_reason: 'because',
      })
    );
    await assertSucceeds(
      setDoc(doc(authed('owner-1'), P('stores/s1/runs/s1_2026-12-12_opening/responses/item1')), {
        answered: true, value: 'no', waived: true,
        waiver_reason: 'because', waiver_actor: 'owner-1', waiver_at: Date.now(),
      })
    );
    // A waiver without attribution is rejected even for the owner.
    await assertFails(
      setDoc(doc(authed('owner-1'), P('stores/s1/runs/s1_2026-12-12_opening/responses/item2')), {
        waived: true, waiver_reason: 'because',
      })
    );
  });
});

// L3 — issue integrity. State machine (docs/IMPLEMENTATION-LOG.md role table +
// App.tsx issue handlers): created `open`; any member acknowledges
// open -> in_progress; owner/manager resolves open|in_progress -> resolved with
// an attributed note; owner/manager reopens resolved -> open with a reason.
describe('L3: issue integrity', () => {
  const ISSUE = 'stores/s1/issues/i1';
  async function seedIssue(status = 'open') {
    await seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1'] });
    await assertSucceeds(setDoc(doc(authed('t1'), P(ISSUE)), {
      title: 'Freezer warm', status: 'open', blocking: true, store_id: 's1', created_by: 't1',
      assignee_name: 'Sam', owner_name: 'Sam', resolution_note: '', resolved_note: '',
    }));
    if (status === 'resolved') {
      await assertSucceeds(updateDoc(doc(authed('m1'), P(ISSUE)), {
        status: 'resolved', resolved_note: 'serviced', resolution_note: 'serviced',
        resolved_at: Date.now(), resolved_by: 'm1',
      }));
    }
  }

  it('L3-deny-create-resolved: nobody can create an issue already resolved', async () => {
    await seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1'] });
    for (const uid of ['t1', 'm1', 'owner-1']) {
      await assertFails(setDoc(doc(authed(uid), P(`stores/s1/issues/r-${uid}`)), {
        title: 'x', status: 'resolved', store_id: 's1', created_by: uid,
        resolved_note: 'n', resolved_at: Date.now(), resolved_by: uid,
      }));
    }
  });
  it('L3-deny-create-other-status: issues are born open (not in_progress or arbitrary)', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertFails(setDoc(doc(authed('t1'), P('stores/s1/issues/a')), {
      title: 'x', status: 'in_progress', store_id: 's1', created_by: 't1',
    }));
    await assertFails(setDoc(doc(authed('t1'), P('stores/s1/issues/b')), {
      title: 'x', status: 'archived', store_id: 's1', created_by: 't1',
    }));
  });
  it('L3-deny-team-title-resolved: team cannot change the title of a resolved issue', async () => {
    await seedIssue('resolved');
    await assertFails(updateDoc(doc(authed('t1'), P(ISSUE)), { title: 'Nothing happened' }));
  });
  it('L3-deny-team-note-resolved: team cannot change the resolution note of a resolved issue', async () => {
    await seedIssue('resolved');
    await assertFails(updateDoc(doc(authed('t1'), P(ISSUE)), { resolution_note: 'rewritten' }));
    await assertFails(updateDoc(doc(authed('t1'), P(ISSUE)), { resolved_note: 'rewritten' }));
    await assertFails(updateDoc(doc(authed('t1'), P(ISSUE)), { resolved_by: 't1' }));
  });
  it('L3-deny-team-assignee-resolved: team cannot change the assignee of a resolved issue', async () => {
    await seedIssue('resolved');
    await assertFails(updateDoc(doc(authed('t1'), P(ISSUE)), { assignee_name: 'Someone else' }));
    await assertFails(updateDoc(doc(authed('t1'), P(ISSUE)), { owner_name: 'Someone else' }));
  });
  it('L3-deny-reopen-to-other: reopen goes resolved -> open only', async () => {
    await seedIssue('resolved');
    await assertFails(updateDoc(doc(authed('m1'), P(ISSUE)), { status: 'in_progress', reopened_reason: 'r' }));
    await assertFails(updateDoc(doc(authed('m1'), P(ISSUE)), { status: 'archived', reopened_reason: 'r' }));
  });
  it('L3-deny-backwards-ack: in_progress cannot move back to open or to an unknown status', async () => {
    await seedIssue('open');
    await assertSucceeds(updateDoc(doc(authed('t1'), P(ISSUE)), { status: 'in_progress' }));
    await assertFails(updateDoc(doc(authed('t1'), P(ISSUE)), { status: 'open' }));
    await assertFails(updateDoc(doc(authed('m1'), P(ISSUE)), { status: 'archived' }));
  });
  it('L3-allow-response-on-resolved-link: a team member can still save an answer linked to a resolved issue', async () => {
    // CodeRabbit repro: count logged -> issue created -> manager resolves while
    // the run is active -> team corrects the count. The app now strips the
    // protected fields (issueSyncPatch), so the response batch must pass.
    await seedIssue('resolved');
    await assertSucceeds(setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing')), {
      type: 'closing', operational_date: '2026-12-12', status: 'active', store_id: 's1', started_by: 't1', created_at: Date.now(),
    }));
    const db = authed('t1');
    const b = writeBatch(db);
    b.update(doc(db, P(ISSUE)), { linked_run_ids: ['s1_2026-12-12_closing'], workaround: '', blocking: true });
    b.set(doc(db, P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { answered: true, value: 2, linked_issue_id: 'i1' });
    await assertSucceeds(b.commit());
    // The unstripped batch (old app behavior) is the one the lock rejects.
    const bad = writeBatch(db);
    bad.update(doc(db, P(ISSUE)), { title: 'Bags (Count: 2)' });
    bad.set(doc(db, P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { answered: true, value: 3, linked_issue_id: 'i1' });
    await assertFails(bad.commit());
  });
  it('L3-allow-response-stale-cache: cache says open, server says resolved, the answer still saves', async () => {
    // Que repro: the manager resolves the issue before the team member's
    // listener updates. The app must read the server status before building
    // the patch, so the batch (and Retry) never carries protected fields.
    await seedIssue('resolved');
    await assertSucceeds(setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing')), {
      type: 'closing', operational_date: '2026-12-12', status: 'active', store_id: 's1', started_by: 't1', created_at: Date.now(),
    }));
    const db = authed('t1');
    const issRef = doc(db, P(ISSUE));
    const staleCachedStatus = 'open';
    const save = async (value) => {
      const b = writeBatch(db);
      b.update(issRef, await freshIssueSyncPatch(
        staleCachedStatus,
        async () => (await getDoc(issRef)).data()?.status,
        { title: `Bags (Count: ${value})`, description: 'Bags', owner_name: 'Sam', assignee_name: 'Sam',
          linked_run_ids: ['s1_2026-12-12_closing'], workaround: '', blocking: true },
      ));
      b.set(doc(db, P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { answered: true, value, linked_issue_id: 'i1' });
      return b.commit();
    };
    await assertSucceeds(save(2));
    await assertSucceeds(save(3));
    const issue = (await getDoc(issRef)).data();
    if (issue.title !== 'Freezer warm') throw new Error(`resolved title changed: ${issue.title}`);
    const resp = (await getDoc(doc(db, P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')))).data();
    if (resp.value !== 3) throw new Error('response not saved');
  });
  it('L3-deny-resolve-from-unknown: an issue with a legacy status cannot be resolved', async () => {
    await seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1'] });
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), P('stores/s1/issues/legacy')), {
        title: 'Old', status: 'archived', store_id: 's1', created_by: 't1',
      });
    });
    for (const uid of ['m1', 'owner-1']) {
      await assertFails(updateDoc(doc(authed(uid), P('stores/s1/issues/legacy')), {
        status: 'resolved', resolved_note: 'n', resolved_at: Date.now(), resolved_by: uid,
      }));
    }
  });
  it('L3-allow-lifecycle: open -> ack -> resolve -> reopen, and team can still note an active issue', async () => {
    await seedIssue('open');
    await assertSucceeds(updateDoc(doc(authed('t1'), P(ISSUE)), { assignee_name: 'Alex', updates: [{ text: 'on it' }] }));
    await assertSucceeds(updateDoc(doc(authed('t1'), P(ISSUE)), { status: 'in_progress', acknowledged_by: 't1' }));
    await assertSucceeds(updateDoc(doc(authed('m1'), P(ISSUE)), {
      status: 'resolved', resolved_note: 'fixed', resolution_note: 'fixed', resolved_at: Date.now(), resolved_by: 'm1',
    }));
    // Managers may still correct a resolved issue's details; team may add a note.
    await assertSucceeds(updateDoc(doc(authed('m1'), P(ISSUE)), { resolution_note: 'fixed (compressor)' }));
    await assertSucceeds(updateDoc(doc(authed('t1'), P(ISSUE)), { updates: [{ text: 'on it' }, { text: 'confirmed cold' }] }));
    await assertSucceeds(updateDoc(doc(authed('owner-1'), P(ISSUE)), {
      status: 'open', reopened_reason: 'warm again', resolved_by: null, resolved_at: null,
    }));
  });
});

// L7 — issue history is append-only: entries can be added, never rewritten
// or removed, by any role.
describe('L7: issue history is append-only', () => {
  const ISSUE = 'stores/s1/issues/h1';
  const E1 = { id: 'u1', author_name: 'Closer', text: 'Logged at close', created_at: 'a' };
  const E2 = { id: 'u2', author_name: 'Opener', text: 'Seen', created_at: 'b' };
  async function seed(extra = {}) {
    await seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1'] });
    await assertSucceeds(setDoc(doc(authed('t1'), P(ISSUE)), {
      title: 'Freezer warm', status: 'open', store_id: 's1', created_by: 't1', updates: [E1, E2], ...extra,
    }));
  }
  it('L7-deny-truncate-updates: nobody can drop history entries', async () => {
    await seed();
    for (const uid of ['t1', 'm1', 'owner-1']) {
      await assertFails(updateDoc(doc(authed(uid), P(ISSUE)), { updates: [] }));
      await assertFails(updateDoc(doc(authed(uid), P(ISSUE)), { updates: [E1] }));
    }
  });
  it('L7-deny-rewrite-updates: nobody can edit an existing entry', async () => {
    await seed();
    for (const uid of ['t1', 'm1', 'owner-1']) {
      await assertFails(updateDoc(doc(authed(uid), P(ISSUE)), {
        updates: [E1, { ...E2, text: 'Never saw it' }, { id: 'u3', text: 'x' }],
      }));
    }
  });
  it('L7-deny-rewrite-reopen-history: reopen_history keeps its old entries', async () => {
    await seed({ reopen_history: [{ reason: 'r1', reopened_by_uid: 'm1' }] });
    await assertFails(updateDoc(doc(authed('m1'), P(ISSUE)), { reopen_history: [] }));
    await assertFails(updateDoc(doc(authed('owner-1'), P(ISSUE)), { reopen_history: [{ reason: 'edited', reopened_by_uid: 'm1' }] }));
  });
  it('L7-deny-delete-updates-field: deleting the history field is denied', async () => {
    await seed();
    await assertFails(updateDoc(doc(authed('m1'), P(ISSUE)), { updates: null }));
  });
  it('L7-allow-append: any member appends; a new issue may start with history', async () => {
    await seed();
    await assertSucceeds(updateDoc(doc(authed('t1'), P(ISSUE)), { updates: [E1, E2, { id: 'u3', text: 'on it' }] }));
    await assertSucceeds(updateDoc(doc(authed('m1'), P(ISSUE)), { assignee_name: 'Sam' }));
  });
});

describe('invitation flow', () => {
  it('owner creates an invite; a stranger can redeem exactly their own membership in one batch', async () => {
    await seedStore({ storeId: 's1' });
    const token = await seedInvite('s1', 'owner-1');
    const invitee = authed('invitee');
    const batch = writeBatch(invitee);
    batch.set(doc(invitee, P('stores/s1/members/invitee')), {
      role: 'team', added_by: 'owner-1', invite_token: token, joined_at: Date.now(),
    });
    batch.set(doc(invitee, P(`storeMembers/s1_invitee`)), {
      store_id: 's1', uid: 'invitee', role: 'team',
    });
    batch.update(doc(invitee, P(`storeInvites/${token}`)), {
      status: 'accepted', redeemed_by: 'invitee', redeemed_at: Date.now(),
    });
    await assertSucceeds(batch.commit());
  });
  it('an invitee cannot redeem an invite into an elevated role', async () => {
    await seedStore({ storeId: 's1' });
    const token = await seedInvite('s1', 'owner-1');
    const invitee = authed('invitee');
    const batch = writeBatch(invitee);
    batch.set(doc(invitee, P('stores/s1/members/invitee')), {
      role: 'manager', added_by: 'owner-1', invite_token: token, joined_at: Date.now(),
    });
    batch.set(doc(invitee, P(`storeMembers/s1_invitee`)), {
      store_id: 's1', uid: 'invitee', role: 'manager',
    });
    batch.update(doc(invitee, P(`storeInvites/${token}`)), {
      status: 'accepted', redeemed_by: 'invitee',
    });
    await assertFails(batch.commit());
    // And no partial state may remain from the failed batch.
    await assertFails(getDoc(doc(authed('invitee'), P('stores/s1'))));
  });
  it('a team member cannot create invites', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertFails(
      addDoc(collection(authed('t1'), P('storeInvites')), {
        store_id: 's1', role: 'manager', created_by: 't1',
        status: 'pending', expires_at: Date.now() + 86400000,
      })
    );
  });
});

describe('removed members lose access immediately', () => {
  it('after owner deletes the member doc, the ex-member cannot read or write', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertSucceeds(deleteDoc(doc(authed('owner-1'), P('stores/s1/members/t1'))));
    await assertFails(getDoc(doc(authed('t1'), P('stores/s1'))));
    await assertFails(
      setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing')), { type: 'closing', operational_date: '2026-12-12', status: 'active', store_id: 's1', started_by: 't1' })
    );
  });
});

describe('run submission and transitions', () => {
  it('a team member can submit an active run but cannot tamper with other fields', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    const runData = { type: 'closing', operational_date: '2026-12-12', status: 'active', store_id: 's1', started_by: 't1', created_at: Date.now() };
    await assertSucceeds(setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing')), runData));
    // A plain (non-waiver) response by a team member is allowed.
    await assertSucceeds(
      setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing/responses/item1')), { answered: true, value: 'ok' })
    );
    // Submission with only submission fields is allowed for any member.
    await assertSucceeds(
      updateDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing')), {
        status: 'submitted', submitted_at: Date.now(), submitted_by: 't1',
        submitted_by_name: 'Team One', outcome: { code: 'ready_with_issues' },
      })
    );
    // Tampering with unrelated fields during "submission" is rejected.
    await assertSucceeds(setDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing_2')), runData));
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing_2')), {
        status: 'submitted', submitted_at: Date.now(), submitted_by: 't1',
        submitted_by_name: 'Team One', outcome: { code: 'ready' },
        template_snapshot: { forged: true },
      })
    );
    // A team member cannot reopen a submitted run.
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s1/runs/s1_2026-12-12_closing')), {
        status: 'in_progress', reopen_reason: 'not manager',
      })
    );
    // The owner cannot reopen without leaving a history entry...
    await assertFails(
      updateDoc(doc(authed('owner-1'), P('stores/s1/runs/s1_2026-12-12_closing')), {
        status: 'in_progress', reopen_reason: 'correcting an entry',
      })
    );
    // ...and can reopen with one that records the prior outcome.
    await assertSucceeds(
      updateDoc(doc(authed('owner-1'), P('stores/s1/runs/s1_2026-12-12_closing')), {
        status: 'in_progress', reopen_reason: 'correcting an entry',
        reopen_history: [await reopenEntryFor(doc(authed('owner-1'), P('stores/s1/runs/s1_2026-12-12_closing')), 'owner-1')],
      })
    );
  });

  it('acknowledging moves open to in_progress without resolving', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertSucceeds(
      setDoc(doc(authed('t1'), P('stores/s1/issues/i9')), {
        title: 'Printer failing', status: 'open', blocking: true, store_id: 's1', created_by: 't1',
      })
    );
    await assertSucceeds(
      updateDoc(doc(authed('t1'), P('stores/s1/issues/i9')), {
        status: 'in_progress', acknowledged_by: 't1', acknowledged_at: Date.now(),
      })
    );
    // Acknowledge must not be able to smuggle a resolution.
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s1/issues/i9')), {
        status: 'resolved', acknowledged_by: 't1', acknowledged_at: Date.now(),
      })
    );
  });
});

// L2 — invites: get-not-list, single-use redemption.
describe('L2: invites are get-only and single-use', () => {
  function redeemBatch(uid, token, { flip = true, redeemedBy = uid } = {}) {
    const db = authed(uid);
    const b = writeBatch(db);
    b.set(doc(db, P(`stores/s1/members/${uid}`)), {
      role: 'team', added_by: 'owner-1', invite_token: token, joined_at: Date.now(),
    });
    b.set(doc(db, P(`storeMembers/s1_${uid}`)), { store_id: 's1', uid, role: 'team' });
    if (flip) {
      b.update(doc(db, P(`storeInvites/${token}`)), {
        status: 'accepted', redeemed_by: redeemedBy, redeemed_at: Date.now(),
      });
    }
    return b.commit();
  }

  it('L2-deny-list: a signed-in non-member cannot list storeInvites', async () => {
    await seedStore({ storeId: 's1' });
    await seedInvite('s1', 'owner-1');
    await assertFails(getDocs(collection(authed('stranger'), P('storeInvites'))));
    await assertFails(getDocs(query(collection(authed('stranger'), P('storeInvites')), where('store_id', '==', 's1'))));
  });
  it('L2-allow-get: a signed-in invitee can still get an invite by its token', async () => {
    await seedStore({ storeId: 's1' });
    const token = await seedInvite('s1', 'owner-1');
    const snap = await assertSucceeds(getDoc(doc(authed('invitee'), P(`storeInvites/${token}`))));
    if (snap.data().store_id !== 's1') throw new Error('invite preview returned the wrong store');
  });
  it('L2-deny-noflip: a membership created without flipping the invite to accepted is denied', async () => {
    await seedStore({ storeId: 's1' });
    const token = await seedInvite('s1', 'owner-1');
    await assertFails(redeemBatch('invitee', token, { flip: false }));
    await assertFails(getDoc(doc(authed('invitee'), P('stores/s1'))));
  });
  it('L2-deny-flip-for-other: the invite must be accepted by the redeeming user', async () => {
    await seedStore({ storeId: 's1' });
    const token = await seedInvite('s1', 'owner-1');
    await assertFails(redeemBatch('invitee', token, { redeemedBy: 'someone-else' }));
  });
  it('L2-deny-second-redeem: a second redemption of the same token is denied', async () => {
    await seedStore({ storeId: 's1' });
    const token = await seedInvite('s1', 'owner-1');
    await assertSucceeds(redeemBatch('invitee', token));
    await assertFails(redeemBatch('second', token));
    await assertFails(redeemBatch('second', token, { flip: false }));
    await assertFails(getDoc(doc(authed('second'), P('stores/s1'))));
  });
  it('L2-deny-reuse-without-flip: two people cannot share one token by skipping the flip', async () => {
    await seedStore({ storeId: 's1' });
    const token = await seedInvite('s1', 'owner-1');
    await assertFails(redeemBatch('first', token, { flip: false }));
    await assertFails(redeemBatch('second', token, { flip: false }));
  });
  it('L2-deny-concurrent-redeem: two people racing one token — exactly one wins, the loser gets nothing', async () => {
    await seedStore({ storeId: 's1' });
    const token = await seedInvite('s1', 'owner-1');
    const results = await Promise.allSettled([redeemBatch('racer-a', token), redeemBatch('racer-b', token)]);
    const won = results.filter((r) => r.status === 'fulfilled').length;
    if (won !== 1) throw new Error(`expected exactly one winner, got ${won}`);
    const loserResult = results.find((r) => r.status === 'rejected');
    if (!/permission|PERMISSION_DENIED/i.test(String(loserResult.reason?.code || loserResult.reason))) {
      throw new Error(`loser failed for the wrong reason: ${loserResult.reason}`);
    }
    const winner = results[0].status === 'fulfilled' ? 'racer-a' : 'racer-b';
    const loser = winner === 'racer-a' ? 'racer-b' : 'racer-a';
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      const invite = (await getDoc(doc(db, P(`storeInvites/${token}`)))).data();
      if (invite.status !== 'accepted' || invite.redeemed_by !== winner) throw new Error('invite does not name the winner');
      if (!(await getDoc(doc(db, P(`stores/s1/members/${winner}`)))).exists()) throw new Error('winner has no membership');
      if (!(await getDoc(doc(db, P(`storeMembers/s1_${winner}`)))).exists()) throw new Error('winner has no mirror');
      if ((await getDoc(doc(db, P(`stores/s1/members/${loser}`)))).exists()) throw new Error('loser got a membership');
      if ((await getDoc(doc(db, P(`storeMembers/s1_${loser}`)))).exists()) throw new Error('loser got a mirror');
    });
  });
  it('L2-allow-redeem: the real single-batch redemption still works', async () => {
    await seedStore({ storeId: 's1' });
    const token = await seedInvite('s1', 'owner-1');
    await assertSucceeds(redeemBatch('invitee', token));
    await assertSucceeds(getDoc(doc(authed('invitee'), P('stores/s1'))));
  });
});

// L10b — a waiver is written once. Answering a waived item keeps the waiver as
// history; no role can edit, replace or remove it, including its author.
describe('L10b: waiver kept when a waived item is answered', () => {
  const RUN = 'stores/s1/runs/s1_2026-12-12_opening';
  const RESP = `${RUN}/responses/item1`;
  const WAIVER = {
    waived: true, waiver_reason: 'Printer broken', waiver_actor: 'm1',
    waiver_actor_name: 'Mia Manager', waiver_at: 1767000000000,
  };
  const waiverOf = (data) => Object.fromEntries(Object.keys(WAIVER).map((k) => [k, data[k]]));

  async function seedRun() {
    await seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1'] });
    const b = writeBatch(authed('owner-1'));
    b.set(doc(authed('owner-1'), P('stores/s1/members/m2')), { role: 'manager', added_by: 'owner-1', joined_at: Date.now() });
    b.set(doc(authed('owner-1'), P('storeMembers/s1_m2')), { store_id: 's1', uid: 'm2', role: 'manager' });
    await assertSucceeds(b.commit());
    await assertSucceeds(setDoc(doc(authed('t1'), P(RUN)), {
      type: 'opening', operational_date: '2026-12-12', status: 'in_progress', store_id: 's1', started_by: 't1', created_at: Date.now(),
    }));
  }
  async function seedWaived() {
    await seedRun();
    await assertSucceeds(setDoc(doc(authed('m1'), P(RESP)), { ...WAIVER, updated_by: 'm1' }));
  }
  function appWrite(uid, changes) {
    const db = authed(uid);
    const batch = writeBatch(db);
    queueRunResponse(batch, {
      db, appId: APP, storeId: 's1', runId: 's1_2026-12-12_opening', itemId: 'item1',
      changes: { ...changes, updated_by: uid },
    });
    return batch.commit();
  }
  const stored = async () => (await getDoc(doc(authed('owner-1'), P(RESP)))).data();

  for (const uid of ['t1', 'm2', 'owner-1', 'm1']) {
    it(`L10b-answer-${uid}: can answer a waived item and the waiver is unchanged`, async () => {
      await seedWaived();
      await assertSucceeds(appWrite(uid, { answered: true, value: 'yes' }));
      const data = await stored();
      expect(data.answered).toBe(true);
      expect(data.updated_by).toBe(uid);
      expect(waiverOf(data)).toEqual(WAIVER);
    });
  }
  it('L10b-problem: team can report a problem on a waived item and the waiver is unchanged', async () => {
    await seedWaived();
    await assertSucceeds(appWrite('t1', { answered: true, value: 'no', report_problem_open: true }));
    await assertSucceeds(appWrite('t1', { issue_note: 'Still jammed' }));
    const data = await stored();
    expect(data.value).toBe('no');
    expect(data.issue_note).toBe('Still jammed');
    expect(waiverOf(data)).toEqual(WAIVER);
  });
  it('L10b-deny-rewaive: neither another manager nor the author can replace a waiver', async () => {
    await seedWaived();
    for (const uid of ['m2', 'owner-1', 'm1']) {
      await assertFails(setDoc(doc(authed(uid), P(RESP)), {
        waived: true, waiver_reason: 'mine now', waiver_actor: uid, waiver_actor_name: uid, waiver_at: Date.now(),
      }));
    }
  });
  for (const uid of ['t1', 'm1', 'm2', 'owner-1']) {
    it(`L10b-deny-overwrite-${uid}: an overwrite that drops the waiver is denied`, async () => {
      await seedWaived();
      await assertFails(setDoc(doc(authed(uid), P(RESP)), { answered: true, value: 'yes', updated_by: uid }));
    });
    it(`L10b-deny-delete-${uid}: a waived response cannot be deleted`, async () => {
      await seedWaived();
      await assertFails(deleteDoc(doc(authed(uid), P(RESP))));
    });
  }
  // One field at a time, so dropping any single field from the rule fails here.
  for (const [field, value] of Object.entries({
    waived: false, waiver_reason: 'edited', waiver_actor: 'm2', waiver_actor_name: 'Someone Else', waiver_at: 1,
  })) {
    it(`L10b-deny-edit-${field}: no role can change only ${field}`, async () => {
      await seedWaived();
      for (const uid of ['t1', 'm1', 'm2', 'owner-1']) {
        await assertFails(updateDoc(doc(authed(uid), P(RESP)), { [field]: value }));
      }
    });
  }
  it('L10b-deny-team-create: team cannot plant any waiver field on an unwaived response', async () => {
    await seedRun();
    await assertFails(setDoc(doc(authed('t1'), P(RESP)), { ...WAIVER, waiver_actor: 't1' }));
    for (const [field, value] of Object.entries(WAIVER)) {
      await assertFails(setDoc(doc(authed('t1'), P(RESP)), { answered: true, value: 'yes', [field]: value }));
    }
  });
  // Each write breaks exactly one requirement of a new waiver.
  for (const [name, bad] of Object.entries({
    'not-true': { waived: 'yes' }, 'empty-reason': { waiver_reason: '' },
    'other-actor': { waiver_actor: 'm2' }, 'text-time': { waiver_at: 'today' },
  })) {
    it(`L10b-deny-new-${name}: a manager cannot record a malformed waiver`, async () => {
      await seedRun();
      await assertFails(setDoc(doc(authed('m1'), P(RESP)), { ...WAIVER, ...bad }));
      await assertSucceeds(setDoc(doc(authed('m1'), P(RESP)), WAIVER));
    });
  }
  it('L10b-delete-unwaived: a manager can still delete a response with no waiver', async () => {
    await seedRun();
    await assertSucceeds(appWrite('t1', { answered: true, value: 'yes' }));
    await assertSucceeds(deleteDoc(doc(authed('m1'), P(RESP))));
  });
  it('L10b-submitted-locked: a waived item on a submitted run stays locked for every role', async () => {
    await seedWaived();
    await assertSucceeds(updateDoc(doc(authed('t1'), P(RUN)), {
      status: 'submitted', submitted_by: 't1', submitted_at: Date.now(), outcome: { code: 'ready_with_issues' },
    }));
    for (const uid of ['t1', 'm1', 'm2', 'owner-1']) {
      await assertFails(updateDoc(doc(authed(uid), P(RESP)), { answered: true, value: 'yes' }));
    }
  });
  it('L10b-non-member: a non-member cannot answer a waived item', async () => {
    await seedWaived();
    await assertFails(updateDoc(doc(authed('stranger'), P(RESP)), { answered: true, value: 'yes' }));
  });
});

// L8 — one run per store + date + type. The run ID is the slot, so a second
// create for the same slot is an update of an existing run and is denied.
describe('L8: duplicate runs are denied by the rules', () => {
  const DATE = '2026-12-12';
  const run = (uid, extra = {}) => ({
    type: 'closing', status: 'in_progress', store_id: 's1', started_by: uid,
    operational_date: DATE, template_id: 'closing', started_at: `${DATE}T22:00:00Z`, ...extra,
  });
  const at = (uid, id) => doc(authed(uid), P(`stores/s1/runs/s1_${id}`));
  const seed = () => seedStore({ storeId: 's1', managerId: 'm1', teamIds: ['t1', 't2'] });

  it('a run under a random ID is denied for every role', async () => {
    await seed();
    for (const uid of ['t1', 'm1', 'owner-1']) {
      await assertFails(addDoc(collection(authed(uid), P('stores/s1/runs')), run(uid)));
    }
  });
  it('the slot ID is accepted once; a second start cannot overwrite it', async () => {
    await seed();
    await assertSucceeds(setDoc(at('t1', `${DATE}_closing`), run('t1')));
    for (const uid of ['t2', 'm1', 'owner-1']) {
      await assertFails(setDoc(at(uid, `${DATE}_closing`), run(uid)));
    }
    await assertSucceeds(setDoc(at('t2', `${DATE}_opening`), run('t2', { type: 'opening', template_id: 'opening' })));
  });
  it('the ID must match the date and type inside the run', async () => {
    await seed();
    await assertFails(setDoc(at('t1', '2026-12-13_closing'), run('t1')));
    await assertFails(setDoc(at('t1', `${DATE}_opening`), run('t1')));
  });
  it('the ID must carry the store it belongs to', async () => {
    await seed();
    const raw = (id) => doc(authed('t1'), P(`stores/s1/runs/${id}`));
    await assertFails(setDoc(raw(`${DATE}_closing`), run('t1')));
    await assertFails(setDoc(raw(`s2_${DATE}_closing`), run('t1')));
  });
  it('the date must be a YYYY-MM-DD string', async () => {
    await seed();
    await assertFails(setDoc(at('t1', 'tonight_closing'), run('t1', { operational_date: 'tonight' })));
  });
  it('unknown run types are denied', async () => {
    await seed();
    await assertFails(setDoc(at('t1', `${DATE}_closing-b`), run('t1', { type: 'closing-b' })));
  });
  it('custom checklists get one slot per template and cannot take the closing slot', async () => {
    await seed();
    const custom = (id) => run('t1', { type: 'custom', template_id: id });
    await assertSucceeds(setDoc(at('t1', `${DATE}_custom-a`), custom('custom-a')));
    await assertSucceeds(setDoc(at('t1', `${DATE}_custom-b`), custom('custom-b')));
    await assertFails(setDoc(at('t1', `${DATE}_custom`), custom('custom-a')));
    await assertFails(setDoc(at('t1', `${DATE}_closing`), custom('closing')));
    await assertFails(setDoc(at('t1', `${DATE}_opening`), custom('opening')));
  });
  it('an extra shift needs the first run to exist and a suffix from _2 to _9', async () => {
    await seed();
    await assertFails(setDoc(at('t1', `${DATE}_closing_2`), run('t1')));
    await assertSucceeds(setDoc(at('t1', `${DATE}_closing`), run('t1')));
    await assertSucceeds(setDoc(at('t1', `${DATE}_closing_2`), run('t1')));
    for (const bad of ['_1', '_10', '_x', '2']) {
      await assertFails(setDoc(at('t1', `${DATE}_closing${bad}`), run('t1')));
    }
  });
  it('a manager cannot move a run to another date', async () => {
    await seed();
    await assertSucceeds(setDoc(at('t1', `${DATE}_closing`), run('t1')));
    await assertFails(updateDoc(at('m1', `${DATE}_closing`), { operational_date: '2026-12-13' }));
    await assertSucceeds(updateDoc(at('m1', `${DATE}_closing`), { shift_label: 'Late closing' }));
  });
});
