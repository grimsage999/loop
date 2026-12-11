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
  collection, query, where, addDoc, updateDoc, setDoc,
} from 'firebase/firestore';
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signOut } from 'firebase/auth';
import { createStoreWithOwner, createInvite, redeemInvite, removeStoreMember, mirrorId } from '../src/lib/cloud.js';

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
      addDoc(collection(member.db, 'artifacts', APP, 'stores', storeId, 'runs'), {
        store_id: storeId, type: 'closing', status: 'active', started_by: memberUid,
        operational_date: '2026-11-16', template_snapshot: { title: 'Closing' }, created_at: Date.now(),
      })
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
});
