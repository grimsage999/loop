// Loop — Email/password authentication.
// Chosen as the single permanent sign-in method: zero external services,
// works with the Firestore emulator, and supports preserving an anonymous
// session's UID via linkWithCredential (no data migration on upgrade).
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut as fbSignOut,
  updateProfile,
  linkWithCredential,
  EmailAuthProvider,
} from 'firebase/auth';

export async function signUpEmail({ auth, email, password, displayName }) {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  if (displayName) {
    await updateProfile(cred.user, { displayName });
  }
  return cred.user;
}

export async function signInEmail({ auth, email, password }) {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function linkGuestToEmail({ auth, email, password, displayName }) {
  const cred = EmailAuthProvider.credential(email, password);
  const user = await linkWithCredential(auth.currentUser, cred);
  if (displayName) {
    await updateProfile(user, { displayName });
  }
  return user;
}

export { fbSignOut as signOutUser };
