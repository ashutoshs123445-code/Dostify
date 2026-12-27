import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  initializeAuth,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  indexedDBLocalPersistence,
  inMemoryPersistence,
  setPersistence,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithCustomToken,
  signOut,
  onAuthStateChanged,
  type User,
  type UserCredential,
} from 'firebase/auth';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  getFirestore,
  doc,
  getDocFromServer,
  type Firestore,
} from 'firebase/firestore';

import firebaseConfig from '../../firebase-applet-config.json';

export { firebaseConfig };

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

let authInstance: ReturnType<typeof getAuth>;
try {
  // Use browserLocalPersistence first to avoid mobile IndexedDB lock contention & DB_TIMEOUT.
  // browserPopupRedirectResolver is required when calling signInWithPopup with initializeAuth.
  authInstance = initializeAuth(app, {
    persistence: [browserLocalPersistence, indexedDBLocalPersistence, inMemoryPersistence],
    popupRedirectResolver: browserPopupRedirectResolver,
  });
} catch {
  authInstance = getAuth(app);
}
export const auth = authInstance;

export async function signInWithGoogleSecure(): Promise<UserCredential> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    return await signInWithPopup(auth, provider, browserPopupRedirectResolver);
  } catch (err: unknown) {
    const raw = String((err as { message?: string })?.message || '');
    const code = String((err as { code?: string })?.code || '');
    if (raw.includes('DB_TIMEOUT') || code === 'auth/internal-error') {
      try {
        await setPersistence(auth, browserLocalPersistence);
        return await signInWithPopup(auth, provider, browserPopupRedirectResolver);
      } catch {
        await setPersistence(auth, inMemoryPersistence).catch(() => {});
        return await signInWithPopup(auth, provider, browserPopupRedirectResolver);
      }
    }
    throw err;
  }
}

let firestoreInstance: Firestore;
try {
  firestoreInstance = initializeFirestore(
    app,
    {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    },
    firebaseConfig.firestoreDatabaseId,
  );
} catch {
  firestoreInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}
export const db = firestoreInstance;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration (client is offline).');
      return false;
    }
    return true;
  }
}

export function friendlyFirebaseError(error: unknown): string {
  let raw = error instanceof Error ? error.message : String(error);
  try {
    if (raw.startsWith('{') && raw.includes('"error"')) {
      const parsed = JSON.parse(raw) as { error?: string };
      if (parsed.error) raw = parsed.error;
    }
  } catch {
    // keep raw
  }
  const code = (error as { code?: string })?.code || '';
  if (code === 'auth/popup-closed-by-user' || raw.includes('popup-closed-by-user')) {
    return 'Google sign-in was cancelled.';
  }
  if (code === 'auth/popup-blocked' || raw.includes('popup-blocked')) {
    return 'Popup blocked by browser. Please allow popups and try again.';
  }
  if (code === 'auth/unauthorized-domain' || raw.includes('unauthorized-domain')) {
    return 'Add this domain in Firebase Console → Authentication → Settings → Authorized domains.';
  }
  if (raw.includes('DB_TIMEOUT') || raw.includes('auth/internal-error')) {
    return 'Browser local database timed out. Storage switched to fast mode — please tap Continue with Google once more.';
  }
  if (code === 'auth/argument-error' || raw.includes('auth/argument-error')) {
    return 'Google sign-in popup could not initialize. Please refresh the page once and tap Continue with Google again.';
  }
  if (code === 'permission-denied' || raw.includes('permission-denied') || raw.includes('insufficient permissions')) {
    return 'Permission denied by Firestore rules. Please refresh the app and try again.';
  }
  if (code === 'failed-precondition' || raw.includes('requires an index')) {
    return 'Firestore index is updating. Please retry in a moment.';
  }
  if (raw.includes('Quota exceeded')) {
    return 'Firestore daily quota exceeded. It resets at midnight Pacific time.';
  }
  return raw || 'Something went wrong.';
}

export {
  GoogleAuthProvider,
  signInWithPopup,
  signInWithCustomToken,
  signOut,
  onAuthStateChanged,
  type User,
};
