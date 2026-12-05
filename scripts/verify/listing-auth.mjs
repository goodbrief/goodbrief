// Browser-only session double for the offline Listings sign-in and reload test.
const user = { uid: "fixture-reader", emailVerified: true };
const listeners = new Set();
export const getCurrentUser = () => sessionStorage.getItem("fixture-session") ? user : null;
export const getIdToken = async () => getCurrentUser()?.uid ?? null;
export function onAuthStateChanged(_auth, notify) {
  listeners.add(notify);
  notify(getCurrentUser());
  return () => listeners.delete(notify);
}
export const auth = {
  get currentUser() { return getCurrentUser(); },
  onIdTokenChanged(notify) { return onAuthStateChanged(this, notify); },
};
export async function signInWithEmailAndPassword() {
  sessionStorage.setItem("fixture-session", "1");
  for (const notify of listeners) notify(user);
  return { user };
}
function unused() { throw new Error("Unexpected authentication operation"); }
export { unused as createUserWithEmailAndPassword, unused as signOut, unused as sendPasswordResetEmail,
  unused as sendEmailVerification, unused as updatePassword };
