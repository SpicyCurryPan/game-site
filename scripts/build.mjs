// src/ のファイルをパスコードで暗号化し、公開用フォルダ docs/ を作るスクリプト。
// 使い方: npm run build   （パスコードは .env の GAME_SITE_PASSCODE か環境変数から読む）
import { readFile, writeFile, readdir, mkdir, rm, cp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const publicDir = path.join(root, 'public');
const outDir = path.join(root, 'docs');
const vaultDir = path.join(outDir, 'vault');
const paramsFile = path.join(vaultDir, 'params.json');

const ITERATIONS = 600000; // パスコードの総当たりを遅くするための回数
const MIN_LENGTH = 6;
const RECOMMENDED_LENGTH = 12;

const { subtle } = globalThis.crypto;
const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const toHex = (bytes) => Buffer.from(bytes).toString('hex');

// .env を簡易的に読み込む（すでに環境変数があればそちらを優先）
async function loadDotEnv() {
  const envFile = path.join(root, '.env');
  if (!existsSync(envFile)) return;
  for (const line of (await readFile(envFile, 'utf8')).split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

async function listFiles(dir, base = dir) {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue; // .DS_Store などは除外
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...(await listFiles(full, base)));
    else result.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return result;
}

async function deriveKey(passcode, salt) {
  const material = await subtle.importKey('raw', new TextEncoder().encode(passcode), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
}

async function encrypt(key, data) {
  const iv = randomBytes(12);
  const cipher = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
  const out = new Uint8Array(iv.length + cipher.length);
  out.set(iv);
  out.set(cipher, iv.length);
  return out;
}

async function main() {
  await loadDotEnv();
  const passcode = process.env.GAME_SITE_PASSCODE;
  if (!passcode) {
    console.error('パスコードが設定されていません。.env に GAME_SITE_PASSCODE=... を書いてください（.env.example を参照）。');
    process.exit(1);
  }
  if (passcode.length < MIN_LENGTH) {
    console.error(`パスコードが短すぎます。${MIN_LENGTH}文字以上にしてください（12文字以上を推奨）。`);
    process.exit(1);
  }
  if (passcode.length < RECOMMENDED_LENGTH) {
    console.warn(`注意: パスコードが${RECOMMENDED_LENGTH}文字未満のため、総当たりで破られやすくなっています。`);
  }

  // salt は前回のものを使い回す（ログイン済みの人が毎回ログインし直さなくて済むように）
  let salt;
  if (existsSync(paramsFile)) {
    const old = JSON.parse(await readFile(paramsFile, 'utf8'));
    if (old.iterations === ITERATIONS) salt = Buffer.from(old.salt, 'hex');
  }
  salt ??= randomBytes(16);

  const key = await deriveKey(passcode, salt);

  // 出力先を作り直す
  await rm(outDir, { recursive: true, force: true });
  await mkdir(vaultDir, { recursive: true });
  await cp(publicDir, outDir, { recursive: true });
  await writeFile(path.join(outDir, '.nojekyll'), '');

  // src/ の各ファイルをランダムな名前で暗号化して保存
  const files = {};
  for (const rel of await listFiles(srcDir)) {
    const id = toHex(randomBytes(16));
    files[rel] = id;
    await writeFile(path.join(vaultDir, `${id}.bin`), await encrypt(key, await readFile(path.join(srcDir, rel))));
  }

  // ファイル名の対応表も暗号化（ゲーム名などが外から分からないように）
  const manifest = new TextEncoder().encode(JSON.stringify({ files, builtAt: new Date().toISOString() }));
  await writeFile(path.join(vaultDir, 'manifest.bin'), await encrypt(key, manifest));
  await writeFile(paramsFile, JSON.stringify({ salt: toHex(salt), iterations: ITERATIONS }, null, 2) + '\n');

  console.log(`完了: ${Object.keys(files).length} ファイルを暗号化して docs/ に出力しました。`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
