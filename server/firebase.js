// One shared Firebase Admin app for Firestore and Authentication.
import { FIREBASE } from './config.js';

let appPromise;

function credentialFromEnv(appMod) {
  const raw = FIREBASE.serviceAccountJson;
  if (!raw) return appMod.applicationDefault();
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  try { return appMod.cert(JSON.parse(text)); } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON (or base64 of JSON).');
  }
}

export function firebaseApp() {
  return (appPromise ||= (async () => {
    const appMod = await import('firebase-admin/app');
    if (appMod.getApps().length) return appMod.getApp();
    return appMod.initializeApp({ credential: credentialFromEnv(appMod), ...(FIREBASE.projectId ? { projectId: FIREBASE.projectId } : {}) });
  })());
}

/** A readable explanation for the most common set-up mistakes. */
export function explainFirebaseError(err) {
  const msg = String(err?.message || err);
  if (/Could not load the default credentials|Unable to detect a Project Id|credential/i.test(msg)) {
    return 'Firebase credentials were not found. Set GOOGLE_APPLICATION_CREDENTIALS to your service-account key file (or FIREBASE_SERVICE_ACCOUNT_JSON) and FIREBASE_PROJECT_ID. See "Firebase setup" in the README.';
  }
  if (err?.code === 7 || /PERMISSION_DENIED/.test(msg)) return 'Firebase refused the request (permission denied). Check that Cloud Firestore is enabled for the project and that the service account has the "Cloud Datastore User" (or Firebase Admin) role.';
  if (err?.code === 5 || /NOT_FOUND/.test(msg)) return 'Cloud Firestore does not exist in this Firebase project yet. Open the Firebase console, choose Build → Firestore Database and create the database (Native mode).';
  return msg;
}
