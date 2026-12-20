/* Kimlik doğrulama yardımcıları: parola özeti (PBKDF2), oturum, CSRF, giriş hız sınırı. */

const enc = new TextEncoder();

export const PBKDF2_ITERATIONS = 100000; // Cloudflare Workers WebCrypto PBKDF2 üst sınırı
export const SESSION_COOKIE = "__Host-ykmail_sid"; // __Host-: Secure + Path=/ + Domain yok olmak zorunda
export const SESSION_IDLE_SECONDS = 24 * 60 * 60;       // boşta kalma süresi
export const SESSION_ABSOLUTE_SECONDS = 7 * 24 * 60 * 60; // mutlak ömür
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

const LOGIN_WINDOW = 15 * 60; // sn
const LOCK_SECONDS = 15 * 60;
const LIMITS = { ipu: 5, ip: 20, u: 30 }; // pencere başına izin verilen başarısız deneme

export const nowSec = () => Math.floor(Date.now() / 1000);

/* ---------- ikili / kodlama ---------- */
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function randomHex(bytes = 32) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return toHex(data);
}

export async function sha256(value) {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(value)));
}

/** Sabit zamanlı karşılaştırma (uzunluk farkı da dahil tüm baytlara bakar). */
export function timingSafeEqualBytes(a, b) {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}
export async function safeEqualStrings(a, b) {
  const [ha, hb] = await Promise.all([sha256(`a:${a}`), sha256(`a:${b}`)]);
  return timingSafeEqualBytes(enc.encode(ha), enc.encode(hb));
}

/* ---------- parola özeti ---------- */
async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await derive(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$sha256$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(bits)}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, algo, iterStr, saltB64, hashB64] = String(stored).split("$");
    const iterations = Number(iterStr);
    if (scheme !== "pbkdf2" || algo !== "sha256" || !Number.isInteger(iterations) || iterations < 1 || iterations > PBKDF2_ITERATIONS) return false;
    const expected = unb64(hashB64);
    const actual = await derive(password, unb64(saltB64), iterations);
    return timingSafeEqualBytes(actual, expected);
  } catch {
    return false;
  }
}

let dummyHash = null;
/** Var olmayan kullanıcıda da aynı maliyette PBKDF2 çalıştırır (zamanlama farkından kullanıcı tespitini önler). */
export async function burnPasswordCheck(password) {
  dummyHash ||= await hashPassword("ykmail-dummy-password");
  await verifyPassword(password, dummyHash);
}

/* ---------- doğrulama kuralları ---------- */
// Harf/rakamla başlar ve biter; ortada harf, rakam, boşluk, . _ - olabilir. Kırpma/dönüştürme YAPILMAZ.
const USERNAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{1,62}[\p{L}\p{N}]$/u;

export function validateUsername(value) {
  if (typeof value !== "string") return "Kullanıcı adı gerekli.";
  if (!USERNAME_RE.test(value)) return "Kullanıcı adı 3–64 karakter olmalı; harf/rakamla başlayıp bitmeli; yalnızca harf, rakam, boşluk, nokta, tire ve alt çizgi içerebilir.";
  if (value.includes("  ")) return "Kullanıcı adında art arda boşluk olamaz.";
  return null;
}
export const usernameKey = (u) => u.normalize("NFKC").toLowerCase();

export function validatePassword(value, username = "") {
  if (typeof value !== "string") return "Şifre gerekli.";
  if (value.length < PASSWORD_MIN) return `Şifre en az ${PASSWORD_MIN} karakter olmalı.`;
  if (value.length > PASSWORD_MAX) return `Şifre en fazla ${PASSWORD_MAX} karakter olabilir.`;
  if (/[\u0000-\u001f]/.test(value)) return "Şifre geçersiz karakter içeriyor.";
  if (username && value.toLowerCase() === String(username).toLowerCase()) return "Şifre kullanıcı adıyla aynı olamaz.";
  return null;
}

/* ---------- çerez ---------- */
export function readCookie(request, name) {
  const cookie = request.headers.get("Cookie") || "";
  for (const part of cookie.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}
export const sessionCookie = (token) =>
  `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_ABSOLUTE_SECONDS}`;
export const clearSessionCookie = () =>
  `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;

/* ---------- oturum ---------- */
export async function createSession(env, userId) {
  const now = nowSec();
  const token = randomHex(32);
  const csrf = randomHex(24);
  await env.DB.prepare(
    "INSERT INTO sessions (id, token_hash, user_id, csrf_token, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(randomHex(16), await sha256(token), userId, csrf, now, now, now + SESSION_IDLE_SECONDS).run();
  return { token, csrf };
}

/** Geçerli oturumu ve kullanıcıyı döner; yoksa / süresi dolmuşsa / hesap devre dışıysa null. */
export async function getSession(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const now = nowSec();
  const row = await env.DB.prepare(
    `SELECT s.id AS sid, s.csrf_token, s.created_at, s.last_seen_at, u.id AS user_id, u.username, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0`
  ).bind(await sha256(token), now).first();
  if (!row) return null;
  if (row.created_at + SESSION_ABSOLUTE_SECONDS <= now) {
    await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(row.sid).run();
    return null;
  }
  if (now - row.last_seen_at > 300) { // her istekte yazma yapma
    await env.DB.prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?")
      .bind(now, Math.min(now + SESSION_IDLE_SECONDS, row.created_at + SESSION_ABSOLUTE_SECONDS), row.sid).run();
  }
  return { sid: row.sid, csrf: row.csrf_token, user: { id: row.user_id, username: row.username, role: row.role } };
}

export async function destroySession(env, sid) {
  await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sid).run();
}

/* ---------- giriş hız sınırı (D1'de kalıcı) ---------- */
async function keysFor(ip, username) {
  const u = (await sha256(`u:${usernameKey(String(username).slice(0, 200))}`)).slice(0, 32);
  return [
    { key: `ipu:${ip}|${u}`, max: LIMITS.ipu },
    { key: `ip:${ip}`, max: LIMITS.ip },
    { key: `u:${u}`, max: LIMITS.u },
  ];
}

/** Kilitliyse kalan saniyeyi, değilse 0 döner. */
export async function loginLockRemaining(env, ip, username) {
  const keys = await keysFor(ip, username);
  const now = nowSec();
  const marks = keys.map(() => "?").join(",");
  const row = await env.DB.prepare(`SELECT MAX(locked_until) AS until FROM login_attempts WHERE key IN (${marks}) AND locked_until > ?`)
    .bind(...keys.map((k) => k.key), now).first();
  return row?.until ? row.until - now : 0;
}

export async function recordLoginFailure(env, ip, username) {
  const keys = await keysFor(ip, username);
  const now = nowSec();
  const sql = `INSERT INTO login_attempts (key, failures, window_start, locked_until) VALUES (?, 1, ?, 0)
    ON CONFLICT(key) DO UPDATE SET
      failures = CASE WHEN window_start + ? < ? THEN 1 ELSE failures + 1 END,
      window_start = CASE WHEN window_start + ? < ? THEN ? ELSE window_start END,
      locked_until = CASE WHEN (CASE WHEN window_start + ? < ? THEN 1 ELSE failures + 1 END) >= ? THEN ? ELSE locked_until END`;
  await env.DB.batch(keys.map(({ key, max }) =>
    env.DB.prepare(sql).bind(key, now, LOGIN_WINDOW, now, LOGIN_WINDOW, now, now, LOGIN_WINDOW, now, max, now + LOCK_SECONDS)));
}

export async function clearLoginFailures(env, ip, username) {
  const [first] = await keysFor(ip, username);
  await env.DB.prepare("DELETE FROM login_attempts WHERE key = ?").bind(first.key).run();
}
