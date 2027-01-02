// Multi-user store collaboration — integration test against the Firebase
// emulators (auth + firestore). Exercises src/lib/cloud.js with real
// accounts: store creation, invitation, redemption, shared writes,
// waiver authorization, issue resolution, and member removal.
// Run: bun run test:integration
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { initializeApp, deleteApp } from 'firebase/app';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, getDocs,
  collection, query, where, addDoc, updateDoc, setDoc, deleteDoc, onSnapshot, disableNetwork, enableNetwork, writeBatch,
} from 'firebase/firestore';
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import {
  createStoreWithOwner, createInvite, redeemInvite, joinStoreWithInvite, removeStoreMember, mirrorId,
  saveTemplateVersion, createTemplate, deleteCustomTemplate, recentRunsQueries, listenToRun,
  listenToMemberships, syncOwnMemberDisplayNames,
  acknowledgeIssue, addIssueUpdate, resolveIssue, reopenIssue,
} from '../src/lib/cloud.js';
import * as cloud from '../src/lib/cloud.js';
import { withOpenRun } from '../src/lib/storeOpsLogic.ts';
import {
  starterTemplatesFor, resolveStoreTemplates, buildNextVersion, newCustomTemplate, duplicateTemplate,
} from '../src/lib/templates.ts';

const APP = 'loop-int-app';
const STORE = { name: 'Corner Bodega', code: 'CB-01', timezone: 'America/New_York' };

let testEnv;
const apps = [];

function makeUserClient(uid) {
  const app = initializeApp({ projectId: 'loop-int', apiKey: 'emulator-not-checked', authDomain: 'loop-int.firebaseapp.com' }, `app-${uid}`);
  apps.push(app);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  return { app, db, auth, uid, email: `${uid}@loop.test`, pass: 'passw0rd-E2E' };
}

async function signUp(client) {
  const cred = await createUserWithEmailAndPassword(client.auth, client.email, client.pass);
  return cred.user.uid;
}

beforeAll(async () => {
  const { assertEmulatorAvailable } = await import('./emulatorGuard.mjs');
  await assertEmulatorAvailable(8080, 'Firestore+Auth emulators (multiuser suite)');
  testEnv = await initializeTestEnvironment({
    projectId: 'loop-int',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
    auth: { host: '127.0.0.1', port: 9099 },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
  await Promise.all(apps.map(deleteApp));
});

beforeEach(async () => { await testEnv.clearFirestore(); });

describe('two-account store collaboration', () => {
  test('owner invites, member redeems, both operate one store', async () => {
    const owner = makeUserClient('owner');
    const member = makeUserClient('member');
    const ownerUid = await signUp(owner);
    const memberUid = await signUp(member);

    // Owner creates the store with their own owner seat (atomic batch).
    const storeId = 's-e2e';
    await assertSucceeds(
      createStoreWithOwner({
        db: owner.db,
        appId: APP,
        uid: ownerUid,
        storeId,
        payload: STORE,
        displayName: 'Olivia Owner',
        email: owner.email,
      })
    );

    // Owner mints an invite; the token is the unguessable doc ID.
    const token = await createInvite({ db: owner.db, appId: APP, uid: ownerUid, storeId });

    // Member redeems: membership + mirror + invite accepted in one batch.
    const inviteSnap = await assertSucceeds(getDoc(doc(member.db, 'artifacts', APP, 'storeInvites', token)));
    await assertSucceeds(
      redeemInvite({
        db: member.db,
        appId: APP,
        uid: memberUid,
        token,
        inviteData: inviteSnap.data(),
        displayName: 'Maya Member',
        email: member.email,
      })
    );

    // Member sees the store via the read mirror (list query on uid), with display_name stored.
    console.log('STEP mirrorQuery');
    const mirrorSnap = await assertSucceeds(
      getDocs(query(collection(member.db, 'artifacts', APP, 'storeMembers'), where('uid', '==', memberUid)))
    );
    expect(mirrorSnap.docs.map((d) => d.id)).toContain(mirrorId(storeId, memberUid));
    expect(mirrorSnap.docs[0].data().role).toBe('team');
    expect(mirrorSnap.docs[0].data().display_name).toBe('Maya Member');

    const memberDocSnap = await assertSucceeds(
      getDoc(doc(member.db, 'artifacts', APP, 'stores', storeId, 'members', memberUid))
    );
    expect(memberDocSnap.data().display_name).toBe('Maya Member');
    const ownerDocSnap = await assertSucceeds(
      getDoc(doc(member.db, 'artifacts', APP, 'stores', storeId, 'members', ownerUid))
    );
    expect(ownerDocSnap.data().display_name).toBe('Olivia Owner');

    // Member can read the store doc and start a run.
    const storeSnap = await assertSucceeds(getDoc(doc(member.db, 'artifacts', APP, 'stores', storeId)));
    expect(storeSnap.data().name).toBe(STORE.name);

    console.log('STEP run');
    const runRef = await assertSucceeds(
      cloud.startRun({ db: member.db, appId: APP, storeId, run: {
        store_id: storeId, type: 'closing', status: 'active', started_by: memberUid,
        operational_date: '2026-11-16', template_snapshot: { title: 'Closing' }, created_at: Date.now(),
      } })
    );

    // Member answers an item (responses subcollection).
    await assertSucceeds(
      setDoc(doc(member.db, 'artifacts', APP, 'stores', storeId, 'runs', runRef.id, 'responses', 'item1'), {
        answered: true, value: 'ok', updated_by: memberUid,
      })
    );

    // Member CANNOT authorize a waiver; owner can.
    await assertFails(
      setDoc(doc(member.db, 'artifacts', APP, 'stores', storeId, 'runs', runRef.id, 'responses', 'item2'), {
        answered: true, waived: true, waiver_reason: 'printer down',
        waiver_actor: memberUid, waiver_at: Date.now(),
      })
    );
    await assertSucceeds(
      setDoc(doc(owner.db, 'artifacts', APP, 'stores', storeId, 'runs', runRef.id, 'responses', 'item2'), {
        answered: true, waived: true, waiver_reason: 'printer down',
        waiver_actor: ownerUid, waiver_at: Date.now(),
      })
    );

    // Member reports an issue; member cannot resolve it; owner can.
    const issueRef = await assertSucceeds(
      addDoc(collection(member.db, 'artifacts', APP, 'stores', storeId, 'issues'), {
        store_id: storeId, created_by: memberUid, status: 'open', blocking: true,
        title: 'Receipt printer failing', resolution_note: '', resolved_by: null, resolved_at: null,
      })
    );
    await assertFails(
      updateDoc(doc(member.db, 'artifacts', APP, 'stores', storeId, 'issues', issueRef.id), {
        status: 'resolved', resolved_note: 'fixed it', resolved_by: memberUid, resolved_at: Date.now(),
      })
    );
    await assertSucceeds(
      updateDoc(doc(owner.db, 'artifacts', APP, 'stores', storeId, 'issues', issueRef.id), {
        status: 'resolved', resolved_note: 'belt replaced', resolved_by: ownerUid, resolved_at: Date.now(),
      })
    );

    // Owner removes the member; access is cut immediately.
    await assertSucceeds(removeStoreMember({ db: owner.db, appId: APP, storeId, uid: memberUid }));
    await assertFails(getDoc(doc(member.db, 'artifacts', APP, 'stores', storeId)));
    const mirrorAfter = await assertSucceeds(
      getDocs(query(collection(member.db, 'artifacts', APP, 'storeMembers'), where('uid', '==', memberUid)))
    );
    expect(mirrorSnap.size).toBe(1);
    expect(mirrorAfter.size).toBe(0);
  });

  test('unredeemed invite does not grant any access', async () => {
    const owner = makeUserClient('owner2');
    const stranger = makeUserClient('stranger');
    const ownerUid = await signUp(owner);
    const strangerUid = await signUp(stranger);

    const storeId = 's-e2e-2';
    await assertSucceeds(
      createStoreWithOwner({ db: owner.db, appId: APP, uid: ownerUid, storeId, payload: STORE })
    );
    await createInvite({ db: owner.db, appId: APP, uid: ownerUid, storeId });

    // Holding a token is not access: no membership, no reads.
    await assertFails(getDoc(doc(stranger.db, 'artifacts', APP, 'stores', storeId)));
    await assertFails(
      setDoc(doc(stranger.db, 'artifacts', APP, 'stores', storeId, 'members', strangerUid), {
        role: 'team', added_by: strangerUid, invite_token: 'guess', joined_at: 1,
      })
    );
  });

  // L36: the UI join path (handleRedeemInvite → joinStoreWithInvite) must work
  // for a first-time invitee, who cannot read the store doc until redeemed.
  test('L36: first-time invitee joins via the UI path with the invited role and store name', async () => {
    const owner = makeUserClient('owner-l36');
    const invitee = makeUserClient('invitee-l36');
    const ownerUid = await signUp(owner);
    const inviteeUid = await signUp(invitee);

    const storeId = 's-l36';
    await assertSucceeds(
      createStoreWithOwner({ db: owner.db, appId: APP, uid: ownerUid, storeId, payload: STORE })
    );
    const token = await createInvite({ db: owner.db, appId: APP, uid: ownerUid, storeId });

    const joined = await joinStoreWithInvite({
      db: invitee.db, appId: APP, uid: inviteeUid, token, displayName: 'Nia New', email: invitee.email,
    });
    expect(joined).toEqual({ storeId, role: 'team', storeName: STORE.name });

    const seat = await assertSucceeds(getDoc(doc(invitee.db, 'artifacts', APP, 'stores', storeId, 'members', inviteeUid)));
    expect(seat.data().role).toBe('team');
    const invite = await assertSucceeds(getDoc(doc(invitee.db, 'artifacts', APP, 'storeInvites', token)));
    expect(invite.data().status).toBe('accepted');

    // Unknown token surfaces as not-found, not a rules error.
    await expect(joinStoreWithInvite({ db: invitee.db, appId: APP, uid: inviteeUid, token: 'no-such-token' }))
      .rejects.toMatchObject({ code: 'not-found' });
  });

  // L7: two people act on the same issue from the same snapshot (the opener
  // acknowledges while the manager adds a note). Both entries must persist.
  test('L7: concurrent acknowledge + comment from stale snapshots both persist', async () => {
    const owner = makeUserClient('owner-l7');
    const member = makeUserClient('member-l7');
    const ownerUid = await signUp(owner);
    const memberUid = await signUp(member);
    const storeId = 's-l7';
    await assertSucceeds(createStoreWithOwner({ db: owner.db, appId: APP, uid: ownerUid, storeId, payload: STORE }));
    const token = await createInvite({ db: owner.db, appId: APP, uid: ownerUid, storeId });
    await joinStoreWithInvite({ db: member.db, appId: APP, uid: memberUid, token });

    const ref = await assertSucceeds(addDoc(collection(member.db, 'artifacts', APP, 'stores', storeId, 'issues'), {
      store_id: storeId, created_by: memberUid, status: 'open', blocking: true, title: 'Freezer warm',
      resolution_note: '', resolved_by: null, resolved_at: null, reopen_history: [],
      updates: [{ id: 'upd-0', author_name: 'Closer', text: 'Logged at close', created_at: '2026-12-19T03:00:00Z' }],
    }));
    const snap = (await getDoc(ref)).data();
    const issue = { id: ref.id, ...snap };

    // Both clients write from the same snapshot, in either order.
    await assertSucceeds(acknowledgeIssue({ db: member.db, appId: APP, issue, uid: memberUid, actorName: 'Opener' }));
    await assertSucceeds(addIssueUpdate({ db: owner.db, appId: APP, issue, actorName: 'Manager', text: 'Tech booked for 10am' }));
    await assertSucceeds(addIssueUpdate({ db: member.db, appId: APP, issue, actorName: 'Opener', text: 'Moved stock to cooler 2' }));

    const after = (await getDoc(ref)).data();
    expect(after.status).toBe('in_progress');
    expect(after.acknowledged_by_uid).toBe(memberUid);
    const texts = after.updates.map((u) => u.text);
    expect(texts[0]).toBe('Logged at close');
    expect(texts).toContain('Acknowledged handoff from previous shift.');
    expect(texts).toContain('Tech booked for 10am');
    expect(texts).toContain('Moved stock to cooler 2');
    expect(texts.length).toBe(4);

    // Resolve + reopen from the stale snapshot still keep every earlier entry.
    await assertSucceeds(resolveIssue({ db: owner.db, appId: APP, issue: { ...issue, status: 'in_progress' }, uid: ownerUid, actorName: 'Manager', note: 'Compressor replaced' }));
    const resolved = { id: ref.id, ...(await getDoc(ref)).data() };
    await assertSucceeds(addIssueUpdate({ db: member.db, appId: APP, issue, actorName: 'Opener', text: 'Still cold at noon' }));
    await assertSucceeds(reopenIssue({ db: owner.db, appId: APP, issue: resolved, uid: ownerUid, actorName: 'Manager', reason: 'Warm again' }));
    const final = (await getDoc(ref)).data();
    expect(final.status).toBe('open');
    expect(final.updates.length).toBe(7);
    expect(final.updates.map((u) => u.text)).toContain('Still cold at noon');
    expect(final.reopen_history.length).toBe(1);
  });

  test('L9: recent-runs queries return recent + still-open runs only, and pass rules for a team member', async () => {
    const owner = makeUserClient('owner-l9');
    const member = makeUserClient('member-l9');
    const ownerUid = await signUp(owner);
    const memberUid = await signUp(member);
    const storeId = 's-l9';
    await assertSucceeds(createStoreWithOwner({ db: owner.db, appId: APP, uid: ownerUid, storeId, payload: STORE }));
    const token = await createInvite({ db: owner.db, appId: APP, uid: ownerUid, storeId });
    await joinStoreWithInvite({ db: member.db, appId: APP, uid: memberUid, token });

    const runsCol = collection(owner.db, 'artifacts', APP, 'stores', storeId, 'runs');
    const mk = async (operational_date, submit) => {
      const id = `${storeId}_${operational_date}_closing`;
      await assertSucceeds(setDoc(doc(runsCol, id), {
        store_id: storeId, type: 'closing', status: 'in_progress', started_by: ownerUid,
        operational_date, responses: {},
      }));
      if (submit) {
        await assertSucceeds(updateDoc(doc(runsCol, id), {
          status: 'submitted', submitted_at: `${operational_date}T23:00:00Z`, submitted_by: ownerUid,
          outcome: { code: 'ready', label: 'Ready' },
        }));
      }
    };
    await mk('2026-10-01', true);
    await mk('2026-10-02', false);
    await mk('2026-12-06', true);
    await mk('2026-12-21', true);

    const cutoff = '2026-12-06';
    for (const client of [owner, member]) {
      const snaps = await Promise.all(
        recentRunsQueries({ db: client.db, appId: APP, storeId, cutoff }).map((q) => assertSucceeds(getDocs(q)))
      );
      const ids = new Set(snaps.flatMap((s) => s.docs.map((d) => d.id)));
      expect([...ids].sort()).toEqual(['s-l9_2026-10-02_closing', 's-l9_2026-12-06_closing', 's-l9_2026-12-21_closing']);
    }

    const outsider = makeUserClient('outsider-l9');
    await signUp(outsider);
    for (const q of recentRunsQueries({ db: outsider.db, appId: APP, storeId, cutoff })) {
      await assertFails(getDocs(q));
    }
  });

  // L42: same live listeners as the app. A run dated before the cutoff is on
  // screen; submitting it drops it from both queries, but it must stay loaded.
  test('L42: submitting a run older than the cutoff keeps it loaded, with answers, through reopen', async () => {
    const owner = makeUserClient('owner-l42');
    const outsider = makeUserClient('outsider-l42');
    const ownerUid = await signUp(owner);
    await signUp(outsider);
    const storeId = 's-l42';
    await assertSucceeds(createStoreWithOwner({ db: owner.db, appId: APP, uid: ownerUid, storeId, payload: STORE }));
    const runRef = doc(owner.db, 'artifacts', APP, 'stores', storeId, 'runs', 's-l42_2026-10-02_closing');
    await assertSucceeds(setDoc(runRef, {
      store_id: storeId, type: 'closing', status: 'in_progress', started_by: ownerUid,
      operational_date: '2026-10-02', responses: {}, reopen_history: [],
    }));
    await assertSucceeds(setDoc(doc(runRef, 'responses', 'item-1'), { value: 'yes', updated_by: ownerUid }));

    const waitFor = async (check) => {
      for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(check()).toBe(true);
    };
    const maps = [{}, {}];
    let openRun = null;
    const synced = () => Object.values(Object.assign({}, ...maps));
    const onScreen = () => withOpenRun(synced(), openRun, 's-l42_2026-10-02_closing').find((r) => r.id === 's-l42_2026-10-02_closing');
    const unsubs = recentRunsQueries({ db: owner.db, appId: APP, storeId, cutoff: '2026-12-06' }).map((q, i) =>
      onSnapshot(q, (s) => { maps[i] = Object.fromEntries(s.docs.map((d) => [d.id, { id: d.id, ...d.data() }])); }));
    unsubs.push(listenToRun({ db: owner.db, appId: APP, storeId, runId: 's-l42_2026-10-02_closing', onRun: (r) => { openRun = r; } }));
    try {
      await waitFor(() => synced().length === 1 && openRun !== null);

      await assertSucceeds(updateDoc(runRef, {
        status: 'submitted', submitted_at: '2026-12-28T03:00:00Z', submitted_by: ownerUid,
        outcome: { code: 'ready', label: 'Ready' },
      }));
      await waitFor(() => synced().length === 0);
      await waitFor(() => onScreen()?.status === 'submitted');
      expect(onScreen().responses['item-1'].value).toBe('yes');

      await assertSucceeds(updateDoc(runRef, {
        status: 'in_progress',
        reopen_history: [{
          reopened_at: '2026-12-28T04:00:00Z', reopened_by_uid: ownerUid, reason: 'Fix count',
          previous_outcome: { code: 'ready', label: 'Ready' },
          previous_submitted_by: ownerUid, previous_submitted_at: '2026-12-28T03:00:00Z',
        }],
      }));
      await waitFor(() => synced().length === 1 && onScreen()?.status === 'in_progress');
    } finally {
      unsubs.forEach((u) => u());
    }

    // Losing (or never having) access clears the run instead of leaving it up.
    let denied = null;
    let seen = 'unset';
    const stop = listenToRun({
      db: outsider.db, appId: APP, storeId, runId: 's-l42_2026-10-02_closing',
      onRun: (r) => { seen = r; }, onError: (e) => { denied = e.code; },
    });
    await waitFor(() => denied === 'permission-denied');
    expect(seen).toBe(null);
    stop();
  });

  // L10a: with the store's `members` listener open, a removal must still reach
  // the removed member. Same wiring as App.tsx: refresh on denial.
  for (const storeIds of [['s-l10a'], ['s-l10a', 's-l10a-2']]) {
    test(`L10a: removal reaches the member without a reload (${storeIds.length} store(s))`, async () => {
      const tag = `l10a-${storeIds.length}`;
      const owner = makeUserClient(`owner-${tag}`);
      const member = makeUserClient(`member-${tag}`);
      const ownerUid = await signUp(owner);
      const memberUid = await signUp(member);
      for (const storeId of storeIds) {
        await createStoreWithOwner({ db: owner.db, appId: APP, uid: ownerUid, storeId, payload: STORE });
        const token = await createInvite({ db: owner.db, appId: APP, uid: ownerUid, storeId });
        await joinStoreWithInvite({ db: member.db, appId: APP, uid: memberUid, token, displayName: 'Mo' });
      }
      const waitFor = async (check) => {
        for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
        expect(check()).toBe(true);
      };
      let current = [];
      const lost = [];
      const loaded = new Set();
      const memberships = listenToMemberships({
        db: member.db, appId: APP, uid: memberUid,
        onMemberships: (next, lostIds) => { current = next; lost.push(...lostIds); },
      });
      const unsubs = storeIds.map((storeId) => onSnapshot(
        collection(member.db, 'artifacts', APP, 'stores', storeId, 'members'),
        () => loaded.add(storeId),
        (err) => { if (err.code === 'permission-denied') memberships.refresh(); },
      ));
      try {
        await waitFor(() => current.length === storeIds.length && loaded.size === storeIds.length);

        // Our own display-name write is briefly pending; that is not a removal.
        await syncOwnMemberDisplayNames({
          db: member.db, appId: APP, uid: memberUid, storeIds, displayName: 'Mo Renamed',
        });
        await waitFor(() => current.every((m) => m.display_name === 'Mo Renamed'));
        expect(lost).toEqual([]);

        await removeStoreMember({ db: owner.db, appId: APP, storeId: storeIds[0], uid: memberUid });
        await waitFor(() => lost.length > 0);
        expect(lost).toEqual([storeIds[0]]);
        expect(current.map((m) => m.store_id)).toEqual(storeIds.slice(1));
      } finally {
        unsubs.forEach((u) => u());
        memberships.unsubscribe();
      }
    });
  }

  test('L10a: going offline and re-subscribing never reports a lost store', async () => {
    const owner = makeUserClient('owner-l10a-off');
    const ownerUid = await signUp(owner);
    await createStoreWithOwner({ db: owner.db, appId: APP, uid: ownerUid, storeId: 's-off', payload: STORE });
    // A second device that only ever read the membership, never wrote it.
    const phone = makeUserClient('owner-l10a-phone');
    await signInWithEmailAndPassword(phone.auth, owner.email, owner.pass);
    let current = [];
    const lost = [];
    const memberships = listenToMemberships({
      db: phone.db, appId: APP, uid: ownerUid,
      onMemberships: (next, lostIds) => { current = next; lost.push(...lostIds); },
    });
    for (let i = 0; i < 100 && !current.length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(current.length).toBe(1);
    await disableNetwork(phone.db);
    memberships.refresh();
    await new Promise((r) => setTimeout(r, 1000));
    expect(lost).toEqual([]);
    expect(current.length).toBe(1);
    await enableNetwork(phone.db);
    memberships.unsubscribe();
  });

  // Que Q8: an owner edits the closing checklist, a new run sees the new
  // items, and yesterday's submitted run is byte-for-byte unchanged.
  test('template edit creates v2; new run uses it; submitted run is untouched (Q8)', async () => {
    const owner = makeUserClient('owner-q8');
    const member = makeUserClient('member-q8');
    const ownerUid = await signUp(owner);
    const memberUid = await signUp(member);
    const storeId = 's-q8';

    // New store: starters saved as v1 in the creation batch.
    await assertSucceeds(createStoreWithOwner({
      db: owner.db, appId: APP, uid: ownerUid, storeId, payload: STORE,
      templates: starterTemplatesFor(storeId),
    }));
    const token = await createInvite({ db: owner.db, appId: APP, uid: ownerUid, storeId });
    const inviteData = (await getDoc(doc(member.db, 'artifacts', APP, 'storeInvites', token))).data();
    await assertSucceeds(redeemInvite({ db: member.db, appId: APP, uid: memberUid, token, inviteData }));

    const tplCol = (db) => collection(db, 'artifacts', APP, 'stores', storeId, 'templates');
    const loadTemplates = async (db) =>
      resolveStoreTemplates(storeId, (await getDocs(tplCol(db))).docs.map((d) => ({ ...d.data(), id: d.id })));

    const v1 = (await loadTemplates(member.db)).find((t) => t.id === 'closing');
    expect(v1.version).toBe(1);
    expect(v1.is_starter).toBe(false);
    expect((await getDoc(doc(owner.db, 'artifacts', APP, 'stores', storeId, 'templates', 'closing', 'versions', '1'))).exists()).toBe(true);

    // "Yesterday": member runs and submits the v1 closing checklist.
    const runsCol = collection(member.db, 'artifacts', APP, 'stores', storeId, 'runs');
    const yRef = await assertSucceeds(cloud.startRun({ db: member.db, appId: APP, storeId, run: {
      store_id: storeId, type: 'closing', status: 'in_progress', started_by: memberUid,
      operational_date: '2026-12-10', template_id: v1.id, template_version: v1.version,
      template_snapshot: JSON.parse(JSON.stringify(v1)), responses: {},
    } }));
    const firstItem = v1.sections[0].items[0];
    await assertSucceeds(setDoc(doc(runsCol, yRef.id, 'responses', firstItem.id), { answered: true, value: 'yes' }));
    await assertSucceeds(updateDoc(doc(runsCol, yRef.id), {
      status: 'submitted', submitted_at: '2026-12-10T23:00:00Z', submitted_by: memberUid,
      submitted_by_name: 'Member', outcome: { code: 'ready', label: 'Ready' },
    }));
    const freeze = async () => {
      const r = await getDoc(doc(owner.db, 'artifacts', APP, 'stores', storeId, 'runs', yRef.id));
      const resp = await getDocs(collection(owner.db, 'artifacts', APP, 'stores', storeId, 'runs', yRef.id, 'responses'));
      return JSON.stringify({ run: r.data(), responses: resp.docs.map((d) => [d.id, d.data()]) });
    };
    const before = await freeze();

    // A team member cannot save a new version.
    const memberDraft = { ...v1, title: 'Member edit' };
    await assertFails(saveTemplateVersion({
      db: member.db, appId: APP, storeId, previous: v1,
      next: buildNextVersion(v1, memberDraft, { uid: memberUid, name: 'M' }, '2026-12-11T10:00:00Z'),
    }));

    // Owner edits: drop the first section, add a cash-office section with a count item.
    const draft = JSON.parse(JSON.stringify(v1));
    draft.sections = [
      ...draft.sections.slice(1),
      { id: 'sec-cash', title: 'Cash office', items: [
        { id: 'cash-safe', title: 'Count the safe drop bags', response_type: 'number', min_acceptable: 2, required: true, blocking: true },
      ] },
    ];
    const v2 = buildNextVersion(v1, draft, { uid: ownerUid, name: 'Owner' }, '2026-12-11T10:00:00Z');
    await assertSucceeds(saveTemplateVersion({ db: owner.db, appId: APP, storeId, previous: v1, next: v2 }));
    // Saving the same version twice (stale editor) is rejected.
    await assertFails(saveTemplateVersion({ db: owner.db, appId: APP, storeId, previous: v1, next: v2 }));

    const current = (await loadTemplates(member.db)).find((t) => t.id === 'closing');
    expect(current.version).toBe(2);
    const v1Doc = await getDoc(doc(owner.db, 'artifacts', APP, 'stores', storeId, 'templates', 'closing', 'versions', '1'));
    const v2Doc = await getDoc(doc(owner.db, 'artifacts', APP, 'stores', storeId, 'templates', 'closing', 'versions', '2'));
    expect(v1Doc.data().sections.length).toBe(v1.sections.length);
    expect(v2Doc.data().version).toBe(2);

    // Today's run snapshots v2 and sees the new item.
    const tRef = await assertSucceeds(cloud.startRun({ db: member.db, appId: APP, storeId, run: {
      store_id: storeId, type: 'closing', status: 'in_progress', started_by: memberUid,
      operational_date: '2026-12-11', template_id: current.id, template_version: current.version,
      template_snapshot: JSON.parse(JSON.stringify(current)), responses: {},
    } }));
    const today = (await getDoc(doc(runsCol, tRef.id))).data();
    const todayIds = today.template_snapshot.sections.flatMap((s) => s.items.map((i) => i.id));
    expect(today.template_version).toBe(2);
    expect(todayIds).toContain('cash-safe');
    expect(todayIds).not.toContain(firstItem.id);

    // Yesterday's submitted run: byte-for-byte unchanged.
    const after = await freeze();
    expect(after).toBe(before);
    expect(JSON.parse(after).run.template_snapshot.sections.flatMap((s) => s.items.map((i) => i.id))).toContain(firstItem.id);
  });

  test('custom checklist and duplicate: create, edit, delete; opening/closing cannot be deleted', async () => {
    const owner = makeUserClient('owner-b2');
    const ownerUid = await signUp(owner);
    const storeId = 's-b2';
    await assertSucceeds(createStoreWithOwner({
      db: owner.db, appId: APP, uid: ownerUid, storeId, payload: STORE, templates: starterTemplatesFor(storeId),
    }));
    const actor = { uid: ownerUid, name: 'Owner' };
    const mid = newCustomTemplate({ id: 'custom-mid', title: 'Mid-day check', storeId, actor, nowIso: '2026-12-11T12:00:00Z' });
    mid.sections[0].items[0].title = 'Restrooms stocked';
    await assertSucceeds(createTemplate({ db: owner.db, appId: APP, storeId, template: mid }));
    const [opening] = starterTemplatesFor(storeId);
    const dup = duplicateTemplate(opening, { id: 'custom-dup', storeId, actor, nowIso: '2026-12-11T12:00:00Z' });
    await assertSucceeds(createTemplate({ db: owner.db, appId: APP, storeId, template: dup }));

    const saved = (await getDocs(collection(owner.db, 'artifacts', APP, 'stores', storeId, 'templates'))).docs.map((d) => ({ ...d.data(), id: d.id }));
    expect(resolveStoreTemplates(storeId, saved).map((t) => t.id)).toEqual(['opening', 'closing', 'custom-dup', 'custom-mid']);

    const midV2 = buildNextVersion(mid, { ...mid, title: 'Mid-day walk' }, actor, '2026-12-11T13:00:00Z');
    await assertSucceeds(saveTemplateVersion({ db: owner.db, appId: APP, storeId, previous: mid, next: midV2 }));

    await assertSucceeds(deleteCustomTemplate({ db: owner.db, appId: APP, storeId, templateId: 'custom-dup' }));
    await assertFails(deleteDoc(doc(owner.db, 'artifacts', APP, 'stores', storeId, 'templates', 'closing')));
  });

  test('legacy store with no saved templates: first save writes starter v1 history and v2', async () => {
    const owner = makeUserClient('owner-legacy');
    const ownerUid = await signUp(owner);
    const storeId = 's-legacy';
    // Created before B1: no templates in the batch.
    await assertSucceeds(createStoreWithOwner({ db: owner.db, appId: APP, uid: ownerUid, storeId, payload: STORE }));
    const [, starterClosing] = resolveStoreTemplates(storeId, []);
    expect(starterClosing.is_starter).toBe(true);
    const next = buildNextVersion(starterClosing, { ...starterClosing, title: 'Closing (ours)' }, { uid: ownerUid, name: 'O' }, '2026-12-11T12:00:00Z');
    await assertSucceeds(saveTemplateVersion({ db: owner.db, appId: APP, storeId, previous: starterClosing, next }));
    const base = ['artifacts', APP, 'stores', storeId, 'templates', 'closing'];
    expect((await getDoc(doc(owner.db, ...base))).data().version).toBe(2);
    expect((await getDoc(doc(owner.db, ...base, 'versions', '1'))).data().title).toBe('Store Closing');
    expect((await getDoc(doc(owner.db, ...base, 'versions', '2'))).data().title).toBe('Closing (ours)');
  });
});

describe('L10b: stale phone answers an item waived in the meantime', () => {
  test('the offline answer saves and the waiver survives', async () => {
    const owner = makeUserClient('owner-l10b');
    const member = makeUserClient('member-l10b');
    const ownerUid = await signUp(owner);
    const memberUid = await signUp(member);
    const storeId = 's-l10b';
    await assertSucceeds(createStoreWithOwner({ db: owner.db, appId: APP, uid: ownerUid, storeId, payload: STORE }));
    const token = await createInvite({ db: owner.db, appId: APP, uid: ownerUid, storeId });
    await assertSucceeds(joinStoreWithInvite({ db: member.db, appId: APP, uid: memberUid, token }));

    const runPath = ['artifacts', APP, 'stores', storeId, 'runs', 's-l10b_2026-12-12_opening'];
    await assertSucceeds(setDoc(doc(member.db, ...runPath), {
      store_id: storeId, type: 'opening', operational_date: '2026-12-12', status: 'in_progress', started_by: memberUid, created_at: Date.now(),
    }));
    const respPath = [...runPath, 'responses', 'item1'];
    const save = (client, uid, changes) => {
      const batch = writeBatch(client.db);
      cloud.queueRunResponse(batch, {
        db: client.db, appId: APP, storeId, runId: 's-l10b_2026-12-12_opening', itemId: 'item1', changes: { ...changes, updated_by: uid },
      });
      return batch.commit();
    };

    // The phone has seen the item with no waiver, then loses signal.
    expect((await getDoc(doc(member.db, ...respPath))).exists()).toBe(false);
    await disableNetwork(member.db);
    const pending = save(member, memberUid, { answered: true, value: 'yes' });

    const waiver = {
      waived: true, waiver_reason: 'Printer broken', waiver_actor: ownerUid,
      waiver_actor_name: 'Olivia Owner', waiver_at: 1767000000000,
    };
    await assertSucceeds(save(owner, ownerUid, waiver));

    await enableNetwork(member.db);
    await assertSucceeds(pending);
    const after = (await getDoc(doc(owner.db, ...respPath))).data();
    expect(after).toEqual({ ...waiver, answered: true, value: 'yes', updated_by: memberUid });
  });
});

describe('L8: two phones start the same checklist', () => {
  async function twoPhones(storeId) {
    const owner = makeUserClient(`owner-${storeId}`);
    const member = makeUserClient(`member-${storeId}`);
    const ownerUid = await signUp(owner);
    const memberUid = await signUp(member);
    await assertSucceeds(createStoreWithOwner({ db: owner.db, appId: APP, uid: ownerUid, storeId, payload: STORE }));
    const token = await createInvite({ db: owner.db, appId: APP, uid: ownerUid, storeId });
    await assertSucceeds(joinStoreWithInvite({ db: member.db, appId: APP, uid: memberUid, token }));
    const start = (client, uid, extra = {}, knownRunIds = []) => cloud.startRun({
      db: client.db, appId: APP, storeId, knownRunIds,
      run: {
        store_id: storeId, type: 'closing', template_id: 'closing', status: 'in_progress',
        operational_date: '2026-12-12', started_by: uid, started_at: new Date().toISOString(), ...extra,
      },
    });
    const runs = async () => (await getDocs(collection(owner.db, 'artifacts', APP, 'stores', storeId, 'runs'))).docs;
    return { owner, member, ownerUid, memberUid, start, runs };
  }

  test('the second start resumes the first run and leaves it unchanged', async () => {
    const { owner, member, ownerUid, memberUid, start, runs } = await twoPhones('s-l8-seq');
    const first = await start(member, memberUid);
    const second = await start(owner, ownerUid);
    expect(first).toEqual({ id: 's-l8-seq_2026-12-12_closing', resumed: false });
    expect(second).toEqual({ id: 's-l8-seq_2026-12-12_closing', resumed: true });
    const all = await runs();
    expect(all.length).toBe(1);
    expect(all[0].data().started_by).toBe(memberUid);
  });

  test('tapping Start at the same moment creates one run', async () => {
    const { owner, member, ownerUid, memberUid, start, runs } = await twoPhones('s-l8-race');
    // The losing phone waits about a second for the SDK's transaction retry.
    for (let day = 10; day < 13; day++) {
      const date = { operational_date: `2026-12-${day}` };
      const res = await Promise.all([start(member, memberUid, date), start(owner, ownerUid, date)]);
      expect(res.map((r) => r.resumed).sort()).toEqual([false, true]);
      expect(res[0].id).toBe(res[1].id);
    }
    expect((await runs()).length).toBe(3);
  }, 20000);

  test('a confirmed extra shift gets its own run, once', async () => {
    const { owner, member, ownerUid, memberUid, start, runs } = await twoPhones('s-l8-extra');
    const { id } = await start(member, memberUid);
    const res = await Promise.all([start(member, memberUid, {}, [id]), start(owner, ownerUid, {}, [id])]);
    expect(res.map((r) => r.id)).toEqual([`${id}_2`, `${id}_2`]);
    expect(res.map((r) => r.resumed).sort()).toEqual([false, true]);
    expect((await start(owner, ownerUid, {}, [id, `${id}_2`])).id).toBe(`${id}_3`);
    expect((await runs()).length).toBe(3);
  }, 20000);

  test('someone without access cannot start a run', async () => {
    const { start, runs } = await twoPhones('s-l8-out');
    const outsider = makeUserClient('outsider-l8');
    const uid = await signUp(outsider);
    await assertFails(start(outsider, uid));
    expect((await runs()).length).toBe(0);
  });
});
