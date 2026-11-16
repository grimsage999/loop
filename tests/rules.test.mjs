// Firestore rules verification (Firebase Emulator Suite)
// Run: bun run test:rules
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from '@firebase/rules-unit-testing';
import { describe, test, beforeAll, afterAll, beforeEach, it } from 'bun:test';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  addDoc,
  writeBatch,
} from 'firebase/firestore';

let testEnv;
const APP = 'loop-test-app';

const authed = (uid) => testEnv.authenticatedContext(uid).firestore();
const unauthed = () => testEnv.unauthenticatedContext().firestore();
const P = (path) => `artifacts/${APP}/${path}`;

async function seedStore(opts = {}) {
  const ownerId = opts.ownerId || 'owner-1';
  const sid = opts.storeId;
  await assertSucceeds(
    setDoc(doc(authed(ownerId), P(`stores/${sid}`)), {
      name: opts.name || 'Store', code: opts.code || 'ST', timezone: 'America/New_York',
      owner_id: ownerId, created_at: Date.now(), created_by: ownerId,
    })
  );
  await assertSucceeds(
    setDoc(doc(authed(ownerId), P(`stores/${sid}/members/${ownerId}`)), {
      role: 'owner', added_by: ownerId, joined_at: Date.now(),
    })
  );
  if (opts.managerId) {
    await assertSucceeds(
      setDoc(doc(authed(ownerId), P(`stores/${sid}/members/${opts.managerId}`)), {
        role: 'manager', added_by: ownerId, joined_at: Date.now(),
      })
    );
  }
  if (opts.teamIds) {
    for (const t of opts.teamIds) {
      await assertSucceeds(
        setDoc(doc(authed(ownerId), P(`stores/${sid}/members/${t}`)), {
          role: 'team', added_by: ownerId, joined_at: Date.now(),
        })
      );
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
});

describe('store isolation (A vs B)', () => {
  it('a store A member cannot read or write store B documents', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await seedStore({ storeId: 's2', ownerId: 'owner-2' });
    await assertFails(getDoc(doc(authed('t1'), P('stores/s2'))));
    await assertFails(
      setDoc(doc(authed('t1'), P('stores/s2/runs/r1')), { status: 'active', store_id: 's2', created_by: 't1' })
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
  it('a team member can create an issue and resolve it with a note', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertSucceeds(
      setDoc(doc(authed('t1'), P('stores/s1/issues/i1')), {
        title: 'Printer failing', status: 'open', blocking: true, store_id: 's1', created_by: 't1',
      })
    );
    // A member can assign the issue to themselves (status unchanged).
    await assertSucceeds(
      updateDoc(doc(authed('t1'), P('stores/s1/issues/i1')), { assignee_name: 't1' })
    );
    // Resolution without attribution is rejected.
    await assertFails(
      updateDoc(doc(authed('t1'), P('stores/s1/issues/i1')), {
        status: 'resolved', resolution_note: 'fixed',
      })
    );
    // Resolution with actor + note + timestamp is accepted.
    await assertSucceeds(
      updateDoc(doc(authed('t1'), P('stores/s1/issues/i1')), {
        status: 'resolved', resolved_note: 'fixed', resolved_at: Date.now(), resolved_by: 't1',
      })
    );
  });
  it('a team member cannot authorize a waiver on a run response', async () => {
    await seedStore({ storeId: 's1', teamIds: ['t1'] });
    await assertSucceeds(
      setDoc(doc(authed('t1'), P('stores/s1/runs/r1')), {
        type: 'opening', status: 'active', store_id: 's1', created_by: 't1', created_at: Date.now(),
      })
    );
    await assertFails(
      setDoc(doc(authed('t1'), P('stores/s1/runs/r1/responses/item1')), {
        waived: true, waiver_reason: 'because',
      })
    );
    await assertSucceeds(
      setDoc(doc(authed('owner-1'), P('stores/s1/runs/r1/responses/item1')), {
        answered: true, value: 'no', waived: true,
        waiver_reason: 'because', waiver_actor: 'owner-1', waiver_at: Date.now(),
      })
    );
    // A waiver without attribution is rejected even for the owner.
    await assertFails(
      setDoc(doc(authed('owner-1'), P('stores/s1/runs/r1/responses/item2')), {
        waived: true, waiver_reason: 'because',
      })
    );
  });
});

describe('invitation flow', () => {
  it('owner creates an invite; a stranger can redeem exactly their own membership in one batch', async () => {
    await seedStore({ storeId: 's1' });
    const token = await seedInvite('s1', 'owner-1');
    const invitee = authed('invitee');
    const batch = writeBatch(invitee);
    batch.set(doc(invitee, P('stores/s1/members/invitee')), {
      role: 'team', added_by: 'invitee', invite_token: token, joined_at: Date.now(),
    });
    batch.update(doc(invitee, P(`storeInvites/${token}`)), {
      status: 'accepted', redeemed_by: 'invitee',
    });
    await assertSucceeds(batch.commit());
  });
  it('an invitee cannot redeem an invite into an elevated role', async () => {
    await seedStore({ storeId: 's1' });
    const token = await seedInvite('s1', 'owner-1');
    const invitee = authed('invitee');
    const batch = writeBatch(invitee);
    batch.set(doc(invitee, P('stores/s1/members/invitee')), {
      role: 'manager', added_by: 'invitee', invite_token: token, joined_at: Date.now(),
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
      setDoc(doc(authed('t1'), P('stores/s1/runs/r9')), { status: 'active', store_id: 's1', created_by: 't1' })
    );
  });
});
