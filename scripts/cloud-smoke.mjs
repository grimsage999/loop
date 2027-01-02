// Real-cloud release gate for Loop (release gates 1-4).
// Runs the two-account store handoff against the live Firebase project using
// throwaway email/password accounts, under a separate appId namespace so no
// production data is touched. Deletes the test accounts afterwards, then tears
// down this run's Firestore tree with the logged-in Firebase CLI (client rules
// correctly forbid deleting a store, so the SDK cannot do it).
// Run: bun scripts/cloud-smoke.mjs   (reads VITE_FIREBASE_CONFIG from .env.production)
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { initializeApp, deleteApp } from 'firebase/app';
import {
  getFirestore, doc, getDoc, getDocs, collection, query, where, addDoc, updateDoc, setDoc, terminate,
} from 'firebase/firestore';
import { getAuth, createUserWithEmailAndPassword, deleteUser } from 'firebase/auth';
import { createStoreWithOwner, createInvite, redeemInvite, removeStoreMember, startRun, mirrorId } from '../src/lib/cloud.js';

const envLine = readFileSync(new URL('../.env.production', import.meta.url), 'utf8')
  .split('\n').find((l) => l.startsWith('VITE_FIREBASE_CONFIG='));
const config = JSON.parse(envLine.slice('VITE_FIREBASE_CONFIG='.length));
const APP = 'loop-smoke';
const PROJECT = 'loop-0pilot';
const RUN = Date.now().toString(36);
const storeId = `smoke-${RUN}`;
const results = [];
const clients = [];
let inviteToken;

function firebaseCli(args) {
  return spawnSync('bunx', ['firebase-tools', ...args], {
    cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', timeout: 180_000,
  });
}

function teardownFirestore() {
  const login = firebaseCli(['login:list']);
  if (login.status !== 0 || !/Logged in as/.test(login.stdout || '')) {
    console.warn(`WARN  Firebase CLI is not logged in — skipping teardown. artifacts/${APP}/stores/${storeId} was left behind; run \`bunx firebase-tools login\` and delete it manually.`);
    return;
  }
  const paths = [
    `artifacts/${APP}/stores/${storeId}`,
    ...clients.map((c) => `artifacts/${APP}/storeMembers/${mirrorId(storeId, c.uid)}`),
    ...(inviteToken ? [`artifacts/${APP}/storeInvites/${inviteToken}`] : []),
  ];
  for (const path of paths) {
    const segments = path.split('/');
    if (
      !path.startsWith('artifacts/loop-smoke/')
      || segments.length < 4
      || !segments.every((seg) => /^[A-Za-z0-9_-]+$/.test(seg))
    ) throw new Error(`refusing to delete outside loop-smoke: ${path}`);
    const r = firebaseCli(['firestore:delete', path, '--recursive', '--force', '--project', PROJECT]);
    if (r.status !== 0) {
      console.warn(`WARN  teardown could not delete ${path}: ${(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').pop()}`);
    }
  }
  console.log(`teardown: deleted ${paths.length} path(s) under artifacts/${APP} for ${storeId}`);
}

async function client(label) {
  const app = initializeApp(config, `${label}-${RUN}`);
  const db = getFirestore(app);
  const auth = getAuth(app);
  const cred = await createUserWithEmailAndPassword(auth, `smoke-${label}-${RUN}@loop-smoke.test`, `Sm0ke-${RUN}-pass`);
  const c = { app, db, auth, uid: cred.user.uid, label };
  clients.push(c);
  return c;
}

async function expectOk(name, fn) {
  try { const v = await fn(); results.push(['PASS', name]); return v; }
  catch (e) { results.push(['FAIL', `${name} — ${e.code || e.message}`]); return undefined; }
}
async function expectDenied(name, fn) {
  try { await fn(); results.push(['FAIL', `${name} — was allowed`]); }
  catch (e) {
    results.push([e.code === 'permission-denied' ? 'PASS' : 'FAIL', `${name} (${e.code || e.message})`]);
  }
}

try {
  const owner = await client('owner');
  const member = await client('member');
  const outsider = await client('outsider');
  results.push(['PASS', 'three real email/password accounts created']);

  await expectOk('owner creates store (store + owner seat + mirror, one batch)', () =>
    createStoreWithOwner({ db: owner.db, appId: APP, uid: owner.uid, storeId,
      payload: { name: 'Smoke Test Bodega', code: 'SM-01', timezone: 'America/New_York' } }));

  const token = await expectOk('owner creates invite', () =>
    createInvite({ db: owner.db, appId: APP, uid: owner.uid, storeId }));
  inviteToken = token;

  const inviteSnap = await expectOk('member previews invite', () =>
    getDoc(doc(member.db, 'artifacts', APP, 'storeInvites', token)));
  await expectOk('member redeems invite (atomic batch)', () =>
    redeemInvite({ db: member.db, appId: APP, uid: member.uid, token, inviteData: inviteSnap.data() }));

  await expectOk('member lists the store via mirror', async () => {
    const s = await getDocs(query(collection(member.db, 'artifacts', APP, 'storeMembers'), where('uid', '==', member.uid)));
    if (!s.docs.some((d) => d.id === mirrorId(storeId, member.uid))) throw new Error('store missing from mirror');
  });
  await expectOk('member reads store doc', () => getDoc(doc(member.db, 'artifacts', APP, 'stores', storeId)));

  await expectDenied('outsider cannot read the store', () =>
    getDoc(doc(outsider.db, 'artifacts', APP, 'stores', storeId)));
  const today = new Date().toISOString().slice(0, 10);
  const closingRun = (uid) => ({
    store_id: storeId, type: 'closing', status: 'active', started_by: uid,
    operational_date: today, template_snapshot: { title: 'Closing' }, created_at: Date.now(),
  });
  await expectDenied('outsider cannot write a run', () =>
    startRun({ db: outsider.db, appId: APP, storeId, run: closingRun(outsider.uid) }));

  const runRef = await expectOk('member starts a closing run', () =>
    startRun({ db: member.db, appId: APP, storeId, run: closingRun(member.uid) }));
  await expectOk('owner starting the same closing resumes the member\'s run', async () => {
    const r = await startRun({ db: owner.db, appId: APP, storeId, run: closingRun(owner.uid) });
    if (!r.resumed || r.id !== runRef.id) throw new Error('a second run was created');
  });
  await expectDenied('a duplicate run under a random ID is denied', () =>
    addDoc(collection(member.db, 'artifacts', APP, 'stores', storeId, 'runs'), closingRun(member.uid)));

  await expectDenied('member cannot authorize a waiver', () =>
    setDoc(doc(member.db, 'artifacts', APP, 'stores', storeId, 'runs', runRef.id, 'responses', 'item2'), {
      answered: true, waived: true, waiver_reason: 'printer down', waiver_actor: member.uid, waiver_at: Date.now(),
    }));

  const issueRef = await expectOk('member reports a blocking issue at close', () =>
    addDoc(collection(member.db, 'artifacts', APP, 'stores', storeId, 'issues'), {
      store_id: storeId, created_by: member.uid, status: 'open', blocking: true,
      title: 'Receipt printer failing', resolution_note: '', resolved_by: null, resolved_at: null,
    }));

  await expectOk('owner sees the issue next session (cross-account handoff)', async () => {
    const s = await getDoc(doc(owner.db, 'artifacts', APP, 'stores', storeId, 'issues', issueRef.id));
    if (s.data()?.title !== 'Receipt printer failing') throw new Error('issue not visible to owner');
  });
  await expectDenied('member cannot resolve the issue', () =>
    updateDoc(doc(member.db, 'artifacts', APP, 'stores', storeId, 'issues', issueRef.id), {
      status: 'resolved', resolved_note: 'x', resolved_by: member.uid, resolved_at: Date.now(),
    }));
  await expectOk('owner resolves the issue with a note', () =>
    updateDoc(doc(owner.db, 'artifacts', APP, 'stores', storeId, 'issues', issueRef.id), {
      status: 'resolved', resolved_note: 'belt replaced', resolved_by: owner.uid, resolved_at: Date.now(),
    }));

  await expectOk('owner removes the member', () =>
    removeStoreMember({ db: owner.db, appId: APP, storeId, uid: member.uid }));
  await expectDenied('removed member loses access immediately', () =>
    getDoc(doc(member.db, 'artifacts', APP, 'stores', storeId)));
} catch (e) {
  results.push(['FAIL', `harness error — ${e.code || e.message}`]);
} finally {
  for (const c of clients) {
    try { await deleteUser(c.auth.currentUser); } catch { results.push(['WARN', `could not delete ${c.label} account`]); }
    await terminate(c.db).catch(() => {});
    await deleteApp(c.app).catch(() => {});
  }
  try { teardownFirestore(); } catch (e) { console.warn(`WARN  teardown skipped — ${e.message}`); }
}

for (const [s, n] of results) console.log(`${s}  ${n}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.filter(([s]) => s === 'PASS').length} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
