// index.html で使う、暗号まわりの共通処理。
// パスコードからカギを作り、暗号化されたファイルを元に戻す。
const Vault = (() => {
  const DB_NAME = 'game-site';
  const STORE = 'keys';

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function withStore(mode, fn) {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const req = fn(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }

  // カギは「取り出し不可」の形でブラウザ内に保存する（パスコード自体は保存しない）
  const saveKey = (key) => withStore('readwrite', (s) => s.put(key, 'key'));
  const loadKey = () => withStore('readonly', (s) => s.get('key'));
  const clearKey = () => withStore('readwrite', (s) => s.delete('key'));

  async function fetchBytes(url) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async function deriveKey(passcode, baseUrl) {
    const params = await (await fetch(new URL('vault/params.json', baseUrl), { cache: 'no-cache' })).json();
    const salt = new Uint8Array(params.salt.match(/../g).map((h) => parseInt(h, 16)));
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passcode), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: params.iterations, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
  }

  // 先頭12バイトが IV、残りが暗号文。カギが違うと例外になる
  async function decryptBytes(key, bytes) {
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
  }

  async function loadManifest(key, baseUrl) {
    const plain = await decryptBytes(key, await fetchBytes(new URL('vault/manifest.bin', baseUrl)));
    return JSON.parse(new TextDecoder().decode(plain));
  }

  return { saveKey, loadKey, clearKey, deriveKey, decryptBytes, fetchBytes, loadManifest };
})();
