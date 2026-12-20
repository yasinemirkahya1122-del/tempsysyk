import PostalMime from "postal-mime";
import {
  nowSec, randomHex, sha256, safeEqualStrings, hashPassword, verifyPassword, burnPasswordCheck,
  validateUsername, validatePassword, usernameKey,
  sessionCookie, clearSessionCookie, createSession, getSession, destroySession,
  loginLockRemaining, recordLoginFailure, clearLoginFailures,
} from "./auth.js";

const DEFAULT_DOMAIN = "yksys.dpdns.org";
const MAILBOX_TTL_SECONDS = 7 * 24 * 60 * 60;
const REFRESH_COOLDOWN_SECONDS = 30;
const MAX_MESSAGES_PER_MAILBOX = 100;
const MAX_RAW_EMAIL_BYTES = 2 * 1024 * 1024;
const MAX_BODY_BYTES = 4096;
const MAX_USERS = 500;

/* ---------- yardımcılar ---------- */

function json(data, status = 200, headers = {}) {
  const h = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) v.forEach((x) => h.append(k, x)); else h.set(k, v);
  }
  return new Response(JSON.stringify(data), { status, headers: h });
}

async function readJson(request) {
  const type = request.headers.get("Content-Type") || "";
  if (!type.toLowerCase().startsWith("application/json")) return { error: "Geçersiz istek." };
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return { error: "İstek çok büyük." };
  try {
    const data = JSON.parse(text);
    return data && typeof data === "object" && !Array.isArray(data) ? { data } : { error: "Geçersiz istek." };
  } catch {
    return { error: "Geçersiz istek." };
  }
}

/* ---------- genel istek sınırı (isolate başına, "en iyi çaba") ----------
   Giriş denemeleri ayrıca D1'de KALICI olarak sınırlanır (auth.js). Genel/global sınır için
   Cloudflare Dashboard → Security → WAF → Rate limiting rules kullanın. */
const buckets = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
  }
  let b = buckets.get(key);
  if (!b || b.reset < now) {
    b = { count: 0, reset: now + windowMs };
    buckets.set(key, b);
  }
  b.count++;
  return b.count > max ? Math.ceil((b.reset - now) / 1000) : 0;
}

/* ---------- posta kutusu (kullanıcıya bağlı) ---------- */

async function newAddress(env) {
  const domain = env.MAIL_DOMAIN || DEFAULT_DOMAIN;
  for (let i = 0; i < 8; i++) {
    const digits = String(crypto.getRandomValues(new Uint32Array(1))[0] % 100000000).padStart(8, "0");
    const email = `ykmail${digits}@${domain}`;
    const exists = await env.DB.prepare("SELECT 1 FROM mailboxes WHERE email = ?").bind(email).first();
    if (!exists) return email;
  }
  throw new Error("Could not allocate a unique mailbox address");
}

function mailboxInsert(env, { id, userId, email, now, lastRefreshAt }) {
  // session_token_hash eski şemadan kalma NOT NULL sütun; artık kullanılmaz, rastgele doldurulur.
  return env.DB.prepare(
    "INSERT INTO mailboxes (id, email, session_token_hash, created_at, expires_at, last_refresh_at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, email, randomHex(32), now, now + MAILBOX_TTL_SECONDS, lastRefreshAt, userId);
}

async function getUserMailbox(env, userId) {
  return await env.DB.prepare(
    "SELECT id, email, created_at, expires_at, last_refresh_at FROM mailboxes WHERE user_id = ? AND expires_at > ?"
  ).bind(userId, nowSec()).first();
}

/** Kullanıcının geçerli kutusunu döner; yoksa (veya süresi dolmuşsa) yenisini açar. */
async function ensureUserMailbox(env, userId) {
  const existing = await getUserMailbox(env, userId);
  if (existing) return existing;
  const now = nowSec();
  const id = randomHex(16);
  const email = await newAddress(env);
  try {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM messages WHERE mailbox_id IN (SELECT id FROM mailboxes WHERE user_id = ?)").bind(userId),
      env.DB.prepare("DELETE FROM mailboxes WHERE user_id = ?").bind(userId),
      mailboxInsert(env, { id, userId, email, now, lastRefreshAt: null }),
    ]);
  } catch (e) {
    const raced = await getUserMailbox(env, userId); // eşzamanlı istek kazandıysa onu kullan
    if (raced) return raced;
    throw e;
  }
  return { id, email, created_at: now, expires_at: now + MAILBOX_TTL_SECONDS, last_refresh_at: null };
}

function publicMailbox(m) {
  return {
    email: m.email,
    expires_at: m.expires_at,
    last_refresh_at: m.last_refresh_at ?? null,
    cooldown_seconds: REFRESH_COOLDOWN_SECONDS,
    now: nowSec(),
  };
}

/* ---------- hesaplar ---------- */

const publicUser = (u) => ({ id: u.id, username: u.username, role: u.role });

/** Yönetici hesabı: kullanıcı adı wrangler.jsonc'tan, şifre Worker Secret'ından (ADMIN_PASSWORD) gelir. */
async function loginAdmin(env, password) {
  if (!env.ADMIN_PASSWORD) {
    console.error("ADMIN_PASSWORD secret tanımlı değil; yönetici girişi kapalı.");
    await burnPasswordCheck(password);
    return null;
  }
  if (!(await safeEqualStrings(password, env.ADMIN_PASSWORD))) { await burnPasswordCheck(password); return null; }
  const name = env.ADMIN_USERNAME;
  const now = nowSec();
  let row = await env.DB.prepare("SELECT id, username, role, disabled, password_hash FROM users WHERE username = ?").bind(name).first();
  if (!row) {
    const id = randomHex(16);
    await env.DB.prepare(
      "INSERT OR IGNORE INTO users (id, username, username_key, password_hash, role, disabled, created_at, password_changed_at) VALUES (?, ?, ?, ?, 'admin', 0, ?, ?)"
    ).bind(id, name, usernameKey(name), await hashPassword(password), now, now).run();
    row = await env.DB.prepare("SELECT id, username, role, disabled, password_hash FROM users WHERE username = ?").bind(name).first();
  } else if (!(await verifyPassword(password, row.password_hash))) {
    // Secret döndürülmüş: kayıtlı özet güncellenir ve eski oturumlar kapatılır.
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?").bind(await hashPassword(password), now, row.id),
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(row.id),
    ]);
  }
  if (!row || row.role !== "admin" || row.disabled) return null;
  return row;
}

async function handleLogin(request, env, ip) {
  const parsed = await readJson(request);
  if (parsed.error) return json({ error: parsed.error }, 400);
  const { username, password } = parsed.data;
  if (typeof username !== "string" || typeof password !== "string" || !username || !password || username.length > 64 || password.length > 128) {
    return json({ error: "Kullanıcı adı veya şifre hatalı." }, 401);
  }

  const wait = await loginLockRemaining(env, ip, username);
  if (wait > 0) return json({ error: "Çok fazla hatalı deneme. Daha sonra tekrar dene." }, 429, { "Retry-After": String(wait) });

  let user = null;
  if (env.ADMIN_USERNAME && username === env.ADMIN_USERNAME) {
    user = await loginAdmin(env, password);
  } else {
    const row = await env.DB.prepare("SELECT id, username, role, disabled, password_hash FROM users WHERE username = ?").bind(username).first();
    if (!row) await burnPasswordCheck(password);
    else if (await verifyPassword(password, row.password_hash)) {
      if (row.disabled) return json({ error: "Bu hesap devre dışı bırakılmış." }, 403); // şifre doğru → kullanıcı tespiti riski yok
      user = row;
    }
  }

  if (!user) {
    await recordLoginFailure(env, ip, username);
    return json({ error: "Kullanıcı adı veya şifre hatalı." }, 401);
  }

  await clearLoginFailures(env, ip, username);
  const { token, csrf } = await createSession(env, user.id);
  await env.DB.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").bind(nowSec(), user.id).run();
  await ensureUserMailbox(env, user.id);
  return json({ user: publicUser(user), csrf }, 200, { "Set-Cookie": sessionCookie(token) });
}

/* ---------- yönetim ---------- */

async function handleAdmin(request, env, url, session) {
  const { pathname: path } = url;
  const method = request.method;

  if (path === "/api/admin/users" && method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT id, username, role, disabled, created_at, last_login_at FROM users ORDER BY role = 'admin' DESC, created_at DESC LIMIT ?"
    ).bind(MAX_USERS).all();
    return json({ users: rows.results || [] });
  }

  if (path === "/api/admin/users" && method === "POST") {
    const parsed = await readJson(request);
    if (parsed.error) return json({ error: parsed.error }, 400);
    const { username, password } = parsed.data;
    const bad = validateUsername(username) || validatePassword(password, username);
    if (bad) return json({ error: bad }, 400);
    if (usernameKey(username) === usernameKey(env.ADMIN_USERNAME || "")) return json({ error: "Bu kullanıcı adı ayrılmış." }, 409);
    const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
    if ((total?.n || 0) >= MAX_USERS) return json({ error: "Kullanıcı sınırına ulaşıldı." }, 409);
    const id = randomHex(16);
    const now = nowSec();
    try {
      await env.DB.prepare(
        "INSERT INTO users (id, username, username_key, password_hash, role, disabled, created_at, password_changed_at) VALUES (?, ?, ?, ?, 'user', 0, ?, ?)"
      ).bind(id, username, usernameKey(username), await hashPassword(password), now, now).run();
    } catch (e) {
      if (String(e?.message || e).includes("UNIQUE")) return json({ error: "Bu kullanıcı adı zaten var." }, 409);
      throw e;
    }
    await ensureUserMailbox(env, id);
    return json({ user: { id, username, role: "user", disabled: 0, created_at: now, last_login_at: null } }, 201);
  }

  const m = path.match(/^\/api\/admin\/users\/([a-f0-9]{32})(?:\/(disable|enable|password))?$/);
  if (!m) return json({ error: "Not found." }, 404);
  const [, targetId, action] = m;
  const target = await env.DB.prepare("SELECT id, username, role, disabled FROM users WHERE id = ?").bind(targetId).first();
  if (!target) return json({ error: "Kullanıcı bulunamadı." }, 404);
  const isAdminAccount = target.role === "admin";

  if (!action && method === "DELETE") {
    if (isAdminAccount) return json({ error: "Yönetici hesabı silinemez." }, 403);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM messages WHERE mailbox_id IN (SELECT id FROM mailboxes WHERE user_id = ?)").bind(targetId),
      env.DB.prepare("DELETE FROM mailboxes WHERE user_id = ?").bind(targetId),
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(targetId),
      env.DB.prepare("DELETE FROM users WHERE id = ? AND role = 'user'").bind(targetId),
    ]);
    return json({ ok: true });
  }

  if ((action === "disable" || action === "enable") && method === "POST") {
    if (isAdminAccount) return json({ error: "Yönetici hesabı devre dışı bırakılamaz." }, 403);
    const disable = action === "disable" ? 1 : 0;
    const stmts = [env.DB.prepare("UPDATE users SET disabled = ? WHERE id = ?").bind(disable, targetId)];
    if (disable) stmts.push(env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(targetId));
    await env.DB.batch(stmts);
    return json({ ok: true, disabled: disable });
  }

  if (action === "password" && method === "POST") {
    if (isAdminAccount) return json({ error: "Yönetici şifresi yalnızca Cloudflare Secret (ADMIN_PASSWORD) ile değiştirilir." }, 403);
    const parsed = await readJson(request);
    if (parsed.error) return json({ error: parsed.error }, 400);
    const bad = validatePassword(parsed.data.password, target.username);
    if (bad) return json({ error: bad }, 400);
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?").bind(await hashPassword(parsed.data.password), nowSec(), targetId),
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(targetId), // eski oturumlar kapanır
    ]);
    return json({ ok: true });
  }

  return json({ error: "Not found." }, 404);
}

/* ---------- HTTP ---------- */

async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;
  const mutating = method !== "GET" && method !== "HEAD";

  // CSRF katman 1: yazma isteklerinde Origin aynı origin olmak ZORUNDA (eksikse de reddedilir).
  if (mutating) {
    const origin = request.headers.get("Origin");
    const site = request.headers.get("Sec-Fetch-Site");
    if (origin !== url.origin || (site && site !== "same-origin")) return json({ error: "Forbidden." }, 403);
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  let wait = limited(`all:${ip}`, 180, 60_000);
  if (!wait && method === "POST" && path === "/api/mailbox/refresh") wait = limited(`refresh:${ip}`, 10, 60_000);
  if (!wait && method === "POST" && path.startsWith("/api/admin/")) wait = limited(`admin:${ip}`, 60, 60_000);
  if (wait) return json({ error: "Too many requests." }, 429, { "Retry-After": String(wait) });

  if (path === "/api/health" && method === "GET") return json({ ok: true, service: "yk-mail-receiver" });

  if (path === "/api/auth/login" && method === "POST") return await handleLogin(request, env, ip);

  // --- buradan sonrası oturum ister ---
  const session = await getSession(request, env);
  if (!session) {
    const res = { error: "Giriş yapmalısın." };
    return json(res, 401, path === "/api/auth/me" ? {} : { "Set-Cookie": clearSessionCookie() });
  }

  // CSRF katman 2: oturuma bağlı token (X-CSRF-Token), sabit zamanlı karşılaştırma.
  if (mutating) {
    const sent = request.headers.get("X-CSRF-Token") || "";
    if (!(await safeEqualStrings(sent, session.csrf))) return json({ error: "Forbidden." }, 403);
  }

  if (path === "/api/auth/me" && method === "GET") return json({ user: session.user, csrf: session.csrf });

  if (path === "/api/auth/logout" && method === "POST") {
    await destroySession(env, session.sid);
    return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie() });
  }

  if (path.startsWith("/api/admin/")) {
    // Yetki HER istekte sunucuda, oturumdaki (D1'den okunan) rolden kontrol edilir.
    if (session.user.role !== "admin") return json({ error: "Forbidden." }, 403);
    return await handleAdmin(request, env, url, session);
  }

  // Posta kutusu: kutu her zaman OTURUMDAKİ kullanıcıdan türetilir; istemciden kutu/kullanıcı kimliği alınmaz.
  const userId = session.user.id;

  if (path === "/api/mailbox" && method === "POST") {
    return json(publicMailbox(await ensureUserMailbox(env, userId)));
  }

  if (path === "/api/mailbox" && method === "GET") {
    const mailbox = await getUserMailbox(env, userId);
    if (!mailbox) return json({ error: "Posta kutusu bulunamadı." }, 404);
    const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM messages WHERE mailbox_id = ?").bind(mailbox.id).first();
    return json({ ...publicMailbox(mailbox), message_count: count?.total || 0 });
  }

  if (path === "/api/mailbox/refresh" && method === "POST") {
    const mailbox = await ensureUserMailbox(env, userId);
    const now = nowSec();
    const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM messages WHERE mailbox_id = ?").bind(mailbox.id).first();
    if (!count || Number(count.total) < 1) {
      return json({ error: "You can refresh the address after receiving at least one email." }, 409);
    }
    if (mailbox.last_refresh_at && now - mailbox.last_refresh_at < REFRESH_COOLDOWN_SECONDS) {
      return json({ error: "Please wait before refreshing again." }, 429, {
        "Retry-After": String(REFRESH_COOLDOWN_SECONDS - (now - mailbox.last_refresh_at)),
      });
    }
    const id = randomHex(16);
    const email = await newAddress(env);
    // Tek atomik batch: eski mesajlar + eski kutu silinir, yeni kutu (bekleme süresini taşıyarak) açılır.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM messages WHERE mailbox_id = ?").bind(mailbox.id),
      env.DB.prepare("DELETE FROM mailboxes WHERE id = ? AND user_id = ?").bind(mailbox.id, userId),
      mailboxInsert(env, { id, userId, email, now, lastRefreshAt: now }),
    ]);
    return json(publicMailbox({ email, expires_at: now + MAILBOX_TTL_SECONDS, last_refresh_at: now }));
  }

  if (path === "/api/messages" && method === "GET") {
    const mailbox = await ensureUserMailbox(env, userId);
    const result = await env.DB.prepare(
      "SELECT id, sender, subject, received_at FROM messages WHERE mailbox_id = ? ORDER BY received_at DESC LIMIT 100"
    ).bind(mailbox.id).all();
    return json({ messages: result.results || [], mailbox: publicMailbox(mailbox) });
  }

  const messageMatch = path.match(/^\/api\/messages\/([a-f0-9]{32})$/i);
  if (messageMatch && method === "GET") {
    const mailbox = await getUserMailbox(env, userId);
    if (!mailbox) return json({ error: "Message not found." }, 404);
    const message = await env.DB.prepare(
      "SELECT id, sender, subject, body_text, received_at FROM messages WHERE id = ? AND mailbox_id = ?"
    ).bind(messageMatch[1].toLowerCase(), mailbox.id).first();
    if (!message) return json({ error: "Message not found." }, 404);
    return json({ message });
  }

  return json({ error: "Not found." }, 404);
}

/* ---------- e-posta gövdesi ---------- */

function htmlToText(html) {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/api/")) return await handleApi(request, env, url);
      return env.ASSETS ? await env.ASSETS.fetch(request) : json({ error: "Not found." }, 404);
    } catch (error) {
      console.error("YK Mail API error:", error);
      return json({ error: "Internal server error." }, 500);
    }
  },

  async email(message, env) {
    try {
      if (message.rawSize > MAX_RAW_EMAIL_BYTES) {
        message.setReject("Message too large.");
        return;
      }
      const recipient = (message.to || "").trim().toLowerCase();
      // Yalnızca etkin bir kullanıcıya ait, süresi dolmamış kutular posta kabul eder.
      const mailbox = await env.DB.prepare(
        "SELECT m.id FROM mailboxes m JOIN users u ON u.id = m.user_id WHERE m.email = ? AND m.expires_at > ? AND u.disabled = 0"
      ).bind(recipient, nowSec()).first();
      if (!mailbox) {
        message.setReject("This temporary mailbox does not exist or has expired.");
        return;
      }
      const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM messages WHERE mailbox_id = ?").bind(mailbox.id).first();
      if ((count?.total || 0) >= MAX_MESSAGES_PER_MAILBOX) {
        message.setReject("Mailbox is full.");
        return;
      }

      const parsed = await PostalMime.parse(message.raw);
      const bodyText = parsed.text || (parsed.html ? htmlToText(parsed.html) : "");

      await env.DB.prepare(
        "INSERT INTO messages (id, mailbox_id, sender, subject, body_text, body_html, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).bind(
        randomHex(16),
        mailbox.id,
        String(parsed.from?.address || message.from || "").slice(0, 320),
        String(parsed.subject || "(No subject)").slice(0, 998),
        String(bodyText).slice(0, 100000),
        null,
        nowSec()
      ).run();
    } catch (error) {
      console.error("YK Mail receive error:", error);
      message.setReject("Temporary mail processing failed.");
    }
  },

  // Günlük temizlik: süresi dolmuş kutular/mesajlar/oturumlar ve eski giriş denemesi kayıtları.
  async scheduled(_event, env) {
    const now = nowSec();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM messages WHERE mailbox_id IN (SELECT id FROM mailboxes WHERE expires_at <= ?)").bind(now),
      env.DB.prepare("DELETE FROM mailboxes WHERE expires_at <= ?").bind(now),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
      env.DB.prepare("DELETE FROM login_attempts WHERE locked_until <= ? AND window_start < ?").bind(now, now - 86400),
    ]);
  },
};
