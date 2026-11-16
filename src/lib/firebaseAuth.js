import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut as fbSignOut,
  sendPasswordResetEmail,
  linkWithCredential,
  EmailAuthProvider,
  updateProfile,
} from 'firebase/auth';

export function makeAuthApi(auth) {
  if (!auth) return null;
  return {
    signUp: async (email, password, displayName) => {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      if (displayName) {
        try { await updateProfile(cred.user, { displayName }); } catch (e) { /* non-fatal */ }
      }
      return cred.user;
    },
    signIn: (email, password) => signInWithEmailAndPassword(auth, email, password).then((c) => c.user),
    signOut: () => fbSignOut(auth),
    resetPassword: (email) => sendPasswordResetEmail(auth, email),
    linkAnonymous: (email, password) =>
      linkWithCredential(auth.currentUser, EmailAuthProvider.credential(email, password)).then((c) => c.user),
    currentUser: () => auth.currentUser,
    isAnonymous: () => !!auth.currentUser && auth.currentUser.isAnonymous,
  };
}
