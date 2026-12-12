// Everything is kept on the phone, in the browser's own storage (IndexedDB). Takes are saved in 1-second pieces while
// you record, so a crash, a dead battery or a closed tab loses at most about a second.
let dbp = null;
function open() {
  return (dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open("booth", 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore("kv"); d.createObjectStore("takes", { keyPath: "id" }); d.createObjectStore("chunks");
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => { dbp = null; rej(r.error); };
  }));
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function run(name, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(name, mode); let v;
    const p = fn(t.objectStore(name));
    if (p && p.then) p.then((x) => (v = x), rej);
    t.oncomplete = () => res(v);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error("storage write was cancelled"));
  });
}
const range = (id) => IDBKeyRange.bound(`${id}:`, `${id}:￿`);
export const kvGet = (k) => run("kv", "readonly", (s) => req(s.get(k)));
export const kvSet = (k, v) => run("kv", "readwrite", (s) => { s.put(v, k); });
export const putTake = (m) => run("takes", "readwrite", (s) => { s.put(m); });
export const listTakes = () => run("takes", "readonly", (s) => req(s.getAll()));
export const putChunk = (id, seq, frame, data) => run("chunks", "readwrite", (s) => { s.put({ frame, data }, `${id}:${String(seq).padStart(6, "0")}`); });
export const takeChunks = (id) => run("chunks", "readonly", (s) => req(s.getAll(range(id))));
export async function deleteTake(id) {
  await run("chunks", "readwrite", (s) => { s.delete(range(id)); });
  await run("takes", "readwrite", (s) => { s.delete(id); });
}
