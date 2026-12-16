// Firebase Authentication in the browser (email + password).
// The Firebase SDK is loaded only when the server says sign-in is required, so the no-login local app never downloads it.
// The settings come from the server (GET /api/auth/me → firebase), so nothing needs to be baked in at build time.
let fb = null; // { auth, mod }

export async function initFirebase(config) {
  if (fb) return fb;
  const [{ initializeApp }, mod] = await Promise.all([import('firebase/app'), import('firebase/auth')]);
  const app = initializeApp(config);
  // initializeAuth (not getAuth) keeps the bundle small; the popup resolver is what "Continue with Google" needs.
  const auth = mod.initializeAuth(app, { persistence: [mod.indexedDBLocalPersistence, mod.browserLocalPersistence], popupRedirectResolver: mod.browserPopupRedirectResolver });
  await auth.authStateReady(); // resolves once a remembered session has been restored
  fb = { auth, mod };
  return fb;
}

export const firebaseUser = () => fb?.auth.currentUser || null;

/** A fresh-enough ID token for the API, or null when signed out. The SDK refreshes it automatically. */
export async function getIdToken() {
  const user = fb?.auth.currentUser;
  return user ? user.getIdToken() : null;
}

export async function signIn(email, password) {
  await fb.mod.signInWithEmailAndPassword(fb.auth, email, password);
}

export async function signInWithGoogle() {
  const provider = new fb.mod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  await fb.mod.signInWithPopup(fb.auth, provider);
}

export async function signUp({ name, email, password }) {
  const { user } = await fb.mod.createUserWithEmailAndPassword(fb.auth, email, password);
  if (name) {
    await fb.mod.updateProfile(user, { displayName: name });
    await user.getIdToken(true); // so the server sees the name in the token it verifies
  }
}

export const signOutUser = async () => { if (fb) await fb.mod.signOut(fb.auth); };
export const sendReset = (email) => fb.mod.sendPasswordResetEmail(fb.auth, email);

export async function changePassword(currentPassword, newPassword) {
  const user = fb.auth.currentUser;
  if (!user?.email) throw new Error('Sign in again to change your password.');
  await fb.mod.reauthenticateWithCredential(user, fb.mod.EmailAuthProvider.credential(user.email, currentPassword));
  await fb.mod.updatePassword(user, newPassword);
}

const MESSAGES = {
  'auth/invalid-credential': 'Email or password is incorrect.',
  'auth/wrong-password': 'Email or password is incorrect.',
  'auth/user-not-found': 'Email or password is incorrect.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/email-already-in-use': 'An account with this email already exists.',
  'auth/weak-password': 'Use a password of at least 8 characters.',
  'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
  'auth/user-disabled': 'This account has been disabled.',
  'auth/network-request-failed': 'Could not reach Firebase. Check your connection and try again.',
  'auth/operation-not-allowed': 'Email/password sign-in is not switched on in this Firebase project. Enable it under Authentication → Sign-in method.',
  'auth/requires-recent-login': 'Sign in again, then retry.',
  'auth/popup-blocked': 'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.',
  'auth/popup-closed-by-user': 'The Google sign-in window was closed before it finished.',
  'auth/cancelled-popup-request': 'The Google sign-in window was closed before it finished.',
  'auth/account-exists-with-different-credential': 'An account with this email already exists with a different sign-in method. Sign in with your email and password instead.',
  'auth/unauthorized-domain': 'This address is not an authorised domain for Firebase sign-in. Add it under Authentication → Settings → Authorized domains.',
};
/** Turn a Firebase error into a sentence a person can act on. */
export const authMessage = (err) => MESSAGES[err?.code] || err?.message || 'Something went wrong. Try again.';
