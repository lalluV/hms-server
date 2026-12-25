// In-browser stand-in for Firestore so attendance/holiday saves never reach the real project.
const K = "__fsmock"; const all = () => JSON.parse(localStorage.getItem(K) || "{}");
export const getFirestore = () => ({ mock: true });
export const doc = (_db, ...p) => ({ path: p.join("/") });
export const getDoc = async (r) => { const d = all()[r.path]; return { exists: () => d !== undefined, data: () => d }; };
export const updateDoc = async (r, v) => { const a = all(); (a.__writes ||= []).push({ path: r.path, v }); a[r.path] = { ...a[r.path], ...v }; localStorage.setItem(K, JSON.stringify(a)); console.log("FSMOCK write " + r.path); };
