import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { initializeApp } from 'firebase/app';
import { getFirestore, connectFirestoreEmulator, doc, setDoc } from 'firebase/firestore';
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword } from 'firebase/auth';

let testEnv;
const app = initializeApp({ projectId: 'loop-int', apiKey: 'x' }, 'dbg');
const db = getFirestore(app);
connectFirestoreEmulator(db, '127.0.0.1', 8080);
const auth = getAuth(app);
connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'loop-int',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});
afterAll(async () => { await testEnv.cleanup(); });

test('auth identity debugging', async () => {
  const cred = await createUserWithEmailAndPassword(auth, 'dbg@loop.test', 'password-1a');
  const uid = cred.user.uid;
  console.log('TOKEN UID:', uid);
  try {
    await setDoc(doc(db, 'artifacts/app/stores/s1'), { name: 'X', created_by: uid });
    console.log('REAL AUTH create OK');
  } catch (e) {
    console.log('REAL AUTH create FAILED:', String(e).slice(0, 200));
  }
  const ctx = testEnv.authenticatedContext(uid);
  try {
    await setDoc(doc(ctx.firestore(), 'artifacts/app/stores/s1'), { name: 'X', created_by: uid });
    console.log('CTX create OK');
  } catch (e) {
    console.log('CTX create FAILED:', String(e).slice(0, 200));
  }
});
