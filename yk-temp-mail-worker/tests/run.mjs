// Uçtan uca güvenlik/izolasyon testleri: gerçek Worker (wrangler dev --local) + gerçek D1 (yerel SQLite) + gerçek e-posta işleyicisi.
// Çalıştırma: npm test   (Linux / macOS / WSL gerekir)
import { spawn, spawnSync } from "node:child_process";
import { rmSync, writeFileSync, mkdirSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";

const PORT = 8799, BASE = `http://localhost:${PORT}`, STATE = ".wrangler/test-state";
const ADMIN_NAME = "Yasin Emir KAHYA";
const ADMIN_PASS = "T" + randomBytes(12).toString("hex") + "!x";   // yalnızca bu test için rastgele
const WR = ["node_modules/wrangler/bin/wrangler.js"];

let pass = 0, fail = 0;
const ok = (cond, name, extra = "") => { if (cond) { pass++; console.log("  ✓", name); } else { fail++; console.log("  ✗ FAIL:", name, extra); } };
const section = (t) => console.log("\n" + t);

function wr(args) { return spawnSync("node", [...WR, ...args], { encoding: "utf8" }); }
function sql(q) {
  const r = wr(["d1", "execute", "yk-temp-mail-db", "--local", `--persist-to=${STATE}`, "--json", `--command=${q}`]);
  try { return JSON.parse(r.stdout)[0].results; } catch { throw new Error("sql failed: " + q + "\n" + r.stdout + r.stderr); }
}

class Client {
  constructor(ip) { this.ip = ip; this.cookie = null; this.csrf = null; this.lastSetCookie = []; }
  async req(path, { method = "GET", body, headers = {}, origin = BASE, csrf = this.csrf, raw = false, noCookie = false } = {}) {
    const h = { "CF-Connecting-IP": this.ip, ...headers };
    if (origin && method !== "GET") h.Origin = origin;
    if (csrf && method !== "GET") h["X-CSRF-Token"] = csrf;
    if (this.cookie && !noCookie) h.Cookie = this.cookie;
    let b;
    if (body !== undefined) { h["Content-Type"] = "application/json"; b = JSON.stringify(body); }
    const res = await fetch(BASE + path, { method, headers: h, body: b, redirect: "manual" });
    const sc = res.headers.getSetCookie?.() ?? [];
    this.lastSetCookie = sc;
    const m = sc.find((c) => c.startsWith("__Host-ykmail_sid="));
    if (m) { const v = m.split(";")[0].split("=")[1]; this.cookie = v ? "__Host-ykmail_sid=" + v : null; }
    const text = await res.text();
    let data = null; try { data = JSON.parse(text); } catch {}
    return { status: res.status, data, text, headers: res.headers };
  }
  async login(username, password) {
    const r = await this.req("/api/auth/login", { method: "POST", body: { username, password } });
    if (r.status === 200) this.csrf = r.data.csrf;
    return r;
  }
}

async function sendMail(to, subject, text) {
  const eml = `From: Sender <sender@example.com>\r\nTo: ${to}\r\nSubject: ${subject}\r\nMessage-ID: <${randomBytes(6).toString("hex")}@example.com>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${text}\r\n`;
  const r = await fetch(`${BASE}/cdn-cgi/handler/email?from=sender@example.com&to=${encodeURIComponent(to)}`, { method: "POST", body: eml });
  return { status: r.status, text: await r.text() };
}

/* ---------- ortam ---------- */
rmSync(STATE, { recursive: true, force: true }); mkdirSync(".wrangler", { recursive: true });
writeFileSync(".dev.vars", `ADMIN_PASSWORD=${ADMIN_PASS}\n`);

section("Migration (eski veriyle)");
// Eski sürümü taklit et: yalnızca 0001 + sahipsiz eski veri
let r = wr(["d1", "execute", "yk-temp-mail-db", "--local", `--persist-to=${STATE}`, "--file=migrations/0001_initial.sql"]);
ok(r.status === 0, "0001 uygulandı", r.stderr);
sql("INSERT INTO mailboxes (id,email,session_token_hash,created_at,expires_at) VALUES ('legacymb1','ykmail00000001@yksys.dpdns.org','h',1,9999999999)");
sql("INSERT INTO messages (id,mailbox_id,sender,subject,body_text,received_at) VALUES ('legacymsg1','legacymb1','old@x.com','eski','eski mesaj',1)");
r = wr(["d1", "migrations", "apply", "yk-temp-mail-db", "--local", `--persist-to=${STATE}`]);
ok(r.status === 0 && /0002_auth\.sql/.test(r.stdout + r.stderr), "0002 migration uygulandı", r.stderr + r.stdout);
ok(sql("SELECT COUNT(*) n FROM messages WHERE id='legacymsg1'")[0].n === 1, "eski mesaj migration sonrası duruyor");
ok(sql("SELECT COUNT(*) n FROM mailboxes WHERE id='legacymb1'")[0].n === 1, "eski posta kutusu migration sonrası duruyor");
r = wr(["d1", "migrations", "apply", "yk-temp-mail-db", "--local", `--persist-to=${STATE}`]);
ok(r.status === 0, "migration tekrar çalıştırılınca hata vermiyor (idempotent)");

let dev = null, devLog = "";
const stop = () => { try { if (dev) process.kill(-dev.pid, "SIGKILL"); } catch {} dev = null; };   // tüm süreç grubu (workerd dahil)
process.on("exit", stop);
async function startDev() {
  devLog = "";
  dev = spawn("node", [...WR, "dev", "--local", `--port=${PORT}`, `--persist-to=${STATE}`, "--test-scheduled", "--show-interactive-dev-session=false"], { stdio: ["ignore", "pipe", "pipe"], detached: true });
  dev.stdout.on("data", (d) => devLog += d); dev.stderr.on("data", (d) => devLog += d);
  for (let i = 0; i < 120; i++) { try { if ((await fetch(BASE + "/api/health")).ok) return; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  console.log(devLog); process.exit(2);
}
await startDev();

try {
  const anon = new Client("10.0.0.1");

  section("Genel / kayıt yok");
  ok((await anon.req("/api/health")).data?.ok === true, "health çalışıyor");
  const idx = await fetch(BASE + "/"); const html = (await idx.text()).toLowerCase();
  ok(idx.status === 200 && html.includes('id="loginform"'), "ana sayfa giriş formunu içeriyor");
  ok(!/kay[ıi]t ol|kaydol|üye ol|uye ol|üyelik|register|sign.?up|create an account/.test(html), "ana sayfada kayıt/üye ol seçeneği yok");
  const js = (await (await fetch(BASE + "/app.js")).text()).toLowerCase();
  ok(!/api\/(register|signup|auth\/register)/.test(js), "istemci kodunda herkese açık kayıt çağrısı yok");
  for (const p of ["/api/register", "/api/signup", "/api/auth/register", "/api/users", "/api/auth/signup"]) {
    const a = await anon.req(p, { method: "POST", body: { username: "hacker", password: "hackerhacker1" } });
    ok([401, 404].includes(a.status), `herkese açık hesap oluşturma yok: POST ${p} → ${a.status}`);
  }
  ok(sql("SELECT COUNT(*) n FROM users")[0].n === 0, "hiçbir istek kullanıcı oluşturmadı");

  section("Giriş yapmadan erişim");
  for (const p of ["/api/mailbox", "/api/messages", "/api/messages/" + "a".repeat(32), "/api/admin/users", "/api/auth/me"]) {
    ok((await anon.req(p)).status === 401, `401: GET ${p.slice(0, 28)}`);
  }
  ok((await anon.req("/api/mailbox", { method: "POST" })).status === 401, "401: POST /api/mailbox");
  const forged = new Client("10.0.0.1"); forged.cookie = "__Host-ykmail_sid=" + "a".repeat(64);
  ok((await forged.req("/api/messages")).status === 401, "uydurma oturum çerezi reddedilir");

  section("Yönetici girişi");
  let a = await anon.login("yasin emir kahya", ADMIN_PASS); ok(a.status === 401, "kullanıcı adı büyük/küçük harf farkıyla giriş yapılamaz");
  a = await anon.login(ADMIN_NAME + " ", ADMIN_PASS); ok(a.status === 401, "kullanıcı adı sonundaki boşluk farkıyla giriş yapılamaz");
  a = await anon.login(ADMIN_NAME, "yanlis-sifre-123"); ok(a.status === 401 && a.data.error === "Kullanıcı adı veya şifre hatalı.", "yanlış admin şifresi reddedilir");
  const unknown = await anon.login("yok boyle biri", "yanlis-sifre-123");
  ok(unknown.data.error === a.data.error, "bilinmeyen kullanıcı ile yanlış şifre aynı mesajı verir (kullanıcı tespiti yok)");
  ok((await anon.login("' OR 1=1 --", "x' OR '1'='1")).status === 401, "SQL enjeksiyon denemesi giriş sağlamaz");
  const admin = new Client("10.0.0.2");
  a = await admin.login(ADMIN_NAME, ADMIN_PASS);
  ok(a.status === 200 && a.data.user.username === ADMIN_NAME && a.data.user.role === "admin", "admin doğru kullanıcı adı + Secret şifresiyle giriş yapar", a.text);
  const sc = admin.lastSetCookie.find((c) => c.startsWith("__Host-ykmail_sid="));
  ok(/;\s*HttpOnly/i.test(sc) && /;\s*Secure/i.test(sc) && /;\s*SameSite=Strict/i.test(sc) && /;\s*Path=\//i.test(sc) && !/Domain=/i.test(sc), "çerez: HttpOnly + Secure + SameSite=Strict + Path=/ (__Host- önekli, Domain yok)", sc);
  ok(!JSON.stringify(a.data).includes(admin.cookie.split("=")[1]), "oturum token'ı JSON gövdesinde dönmüyor");
  const rows = sql("SELECT username, role, password_hash FROM users");
  ok(rows.length === 1 && rows[0].username === ADMIN_NAME && rows[0].role === "admin", "admin kullanıcı adı birebir saklandı (büyük/küçük harf + boşluklar)");
  ok(/^pbkdf2\$sha256\$100000\$/.test(rows[0].password_hash) && !rows[0].password_hash.includes(ADMIN_PASS), "şifre PBKDF2 özeti olarak saklanır, düz metin değil");
  const tok = admin.cookie.split("=")[1];
  const sess = sql("SELECT token_hash, csrf_token FROM sessions");
  ok(sess.length === 1 && sess[0].token_hash !== tok && sess[0].token_hash.length === 64, "D1'de oturum token'ının kendisi değil SHA-256 özeti var");
  const meA = await admin.req("/api/auth/me"); ok(meA.status === 200 && meA.data.csrf === admin.csrf, "/api/auth/me oturumu ve CSRF belirtecini döner");
  const srcHit = spawnSync("grep", ["-rIl", "--include=*.js", "--include=*.jsonc", "--include=*.html", "-e", ADMIN_PASS, "src", "public", "wrangler.jsonc"], { encoding: "utf8" });
  ok(srcHit.stdout.trim() === "", "admin şifresi kaynak kodda/yapılandırmada geçmiyor");

  section("CSRF / Origin");
  const mk = (extra) => admin.req("/api/admin/users", { method: "POST", body: { username: "csrf-test", password: "gucluSifre123" }, ...extra });
  ok((await mk({ csrf: "" })).status === 403, "CSRF belirteci olmadan → 403");
  ok((await mk({ csrf: "0".repeat(48) })).status === 403, "yanlış CSRF belirteci → 403");
  ok((await mk({ origin: "https://evil.example" })).status === 403, "başka Origin → 403");
  ok((await mk({ origin: null })).status === 403, "Origin yok → 403");
  ok((await admin.req("/api/auth/login", { method: "POST", body: { username: "a", password: "b" }, origin: "https://evil.example" })).status === 403, "giriş isteği başka Origin'den → 403");
  ok((await admin.req("/api/auth/logout", { method: "POST", csrf: "" })).status === 403, "çıkış CSRF'siz → 403");
  ok(sql("SELECT COUNT(*) n FROM users WHERE username='csrf-test'")[0].n === 0, "reddedilen isteklerden kullanıcı oluşmadı");

  section("Admin: kullanıcı oluşturma ve doğrulama");
  const create = (u, p) => admin.req("/api/admin/users", { method: "POST", body: { username: u, password: p } });
  ok((await create("ali", "kisa")).status === 400, "kısa şifre reddedilir");
  ok((await create("ali", "ali")).status === 400, "şifre politikası: kısa");
  ok((await create(" ali", "gucluSifre123")).status === 400, "başında boşluklu kullanıcı adı reddedilir (kırpılmaz)");
  ok((await create("a<b>", "gucluSifre123")).status === 400, "özel karakterli kullanıcı adı reddedilir");
  ok((await create("ali veli", "ali veli")).status === 400, "şifre = kullanıcı adı reddedilir");
  ok((await create("yasin emir kahya", "gucluSifre123")).status === 409, "admin adının büyük/küçük harf varyantı ayrılmıştır");
  ok((await create(ADMIN_NAME, "gucluSifre123")).status === 409, "admin adı ile hesap açılamaz");
  const PW_A = "alice-Sifresi-2026", PW_B = "bob-Sifresi-2026";
  let c = await create("Alice Demo", PW_A); ok(c.status === 201 && c.data.user.username === "Alice Demo", "Alice Demo oluşturuldu (büyük/küçük harf + boşluk korunur)", c.text);
  const aliceId = c.data.user.id;
  ok((await create("alice demo", "baska-Sifre-12345")).status === 409, "aynı adın farklı harf boyutu reddedilir (taklit/çakışma)");
  c = await create("Bob", PW_B); ok(c.status === 201, "Bob oluşturuldu"); const bobId = c.data.user.id;
  const list = await admin.req("/api/admin/users");
  ok(list.status === 200 && list.data.users.length === 3 && list.data.users.every((u) => !("password_hash" in u)), "admin kullanıcıları listeler (şifre özeti dönmez)");

  section("Yetkilendirme: normal kullanıcı admin API'sine erişemez");
  const alice = new Client("10.0.0.3"), bob = new Client("10.0.0.4");
  ok((await alice.login("Alice Demo", PW_A)).status === 200, "Alice giriş yaptı");
  ok((await bob.login("Bob", PW_B)).status === 200, "Bob giriş yaptı");
  ok((await alice.req("/api/admin/users")).status === 403, "Alice: GET /api/admin/users → 403");
  ok((await alice.req("/api/admin/users", { method: "POST", body: { username: "x-user", password: "gucluSifre123" } })).status === 403, "Alice: kullanıcı oluşturamaz → 403");
  ok((await alice.req(`/api/admin/users/${bobId}`, { method: "DELETE" })).status === 403, "Alice: Bob'u silemez → 403");
  ok((await alice.req(`/api/admin/users/${bobId}/password`, { method: "POST", body: { password: "yeni-sifre-12345" } })).status === 403, "Alice: Bob'un şifresini sıfırlayamaz → 403");
  ok((await alice.req(`/api/admin/users/${bobId}/disable`, { method: "POST" })).status === 403, "Alice: Bob'u devre dışı bırakamaz → 403");
  ok(sql("SELECT COUNT(*) n FROM users")[0].n === 3, "yetkisiz istekler veriyi değiştirmedi");

  section("Posta kutusu izolasyonu");
  const mbA = (await alice.req("/api/mailbox", { method: "POST" })).data, mbB = (await bob.req("/api/mailbox", { method: "POST" })).data, mbAdmin = (await admin.req("/api/mailbox", { method: "POST" })).data;
  ok(mbA.email && mbB.email && mbAdmin.email && new Set([mbA.email, mbB.email, mbAdmin.email]).size === 3, "her kullanıcının ayrı adresi var (admin dahil)");
  ok(sql("SELECT COUNT(*) n FROM mailboxes WHERE user_id IS NOT NULL")[0].n === 3, "kullanıcı başına tek posta kutusu");
  ok((await alice.req("/api/mailbox", { method: "POST" })).data.email === mbA.email, "POST /api/mailbox tekrar çağrılınca aynı kutuyu döner");
  let m = await sendMail(mbA.email, "Alice'e özel", "Doğrulama kodu: 482913"); ok(m.status === 200, "Alice'in adresine e-posta alındı", m.text);
  const aMsgs = (await alice.req("/api/messages")).data.messages;
  ok(aMsgs.length === 1 && aMsgs[0].subject === "Alice'e özel", "Alice kendi mesajını görür");
  ok((await bob.req("/api/messages")).data.messages.length === 0, "Bob, Alice'in mesajını listede göremez");
  ok((await admin.req("/api/messages")).data.messages.length === 0, "Admin de kendi kutusu dışında mesaj listelemez");
  ok((await bob.req("/api/messages/" + aMsgs[0].id)).status === 404, "Bob, Alice'in mesaj ID'sini bilse bile 404 alır");
  ok((await admin.req("/api/messages/" + aMsgs[0].id)).status === 404, "Admin de başka kullanıcının mesajını normal API'den okuyamaz (404)");
  ok((await alice.req("/api/messages/" + aMsgs[0].id)).data.message.body_text.includes("482913"), "Alice kendi mesajını açar");
  ok((await alice.req("/api/messages/" + aMsgs[0].id + "' OR '1'='1")).status === 404, "mesaj ID'sine enjeksiyon 404");
  ok((await alice.req("/api/messages?mailbox_id=" + (sql("SELECT id FROM mailboxes WHERE email='" + mbB.email + "'")[0].id))).data.messages.length === 1, "istemci mailbox_id gönderse bile yok sayılır (yine kendi kutusu)");
  ok(JSON.stringify((await bob.req("/api/mailbox")).data).includes(mbA.email) === false, "Bob'un kutu bilgisinde Alice'in adresi yok");
  // Bob'un oturumu Alice'in verisine çerez değiştirilerek de ulaşamaz
  const swap = new Client("10.0.0.4"); swap.cookie = bob.cookie; swap.csrf = bob.csrf;
  ok((await swap.req("/api/messages")).data.messages.length === 0, "oturum kimliği sunucuda çözülür; istemci kullanıcı belirtemez");
  m = await sendMail("ykmail99999999@yksys.dpdns.org", "x", "y"); ok(m.status !== 200 || /reject|rejected|does not exist/i.test(m.text), "bilinmeyen adrese e-posta reddedilir", m.status + m.text);
  m = await sendMail("ykmail00000001@yksys.dpdns.org", "x", "y"); ok(m.status !== 200 || /reject|does not exist/i.test(m.text), "sahipsiz eski kutu artık posta almaz");
  ok(sql("SELECT COUNT(*) n FROM messages WHERE mailbox_id='legacymb1'")[0].n === 1, "eski veri hâlâ duruyor (silinmedi)");

  section("Adres yenileme (mevcut özellik)");
  ok((await bob.req("/api/mailbox/refresh", { method: "POST" })).status === 409, "mesaj yokken yeni adres reddedilir (eski kural korundu)");
  const oldAddr = mbA.email;
  let rf = await alice.req("/api/mailbox/refresh", { method: "POST" });
  ok(rf.status === 200 && rf.data.email !== oldAddr, "Alice yeni adres aldı");
  ok((await alice.req("/api/messages")).data.messages.length === 0, "yenilemede eski mesajlar silindi");
  m = await sendMail(oldAddr, "eski", "x"); ok(m.status !== 200 || /reject|does not exist/i.test(m.text), "eski adres artık posta almaz");
  m = await sendMail(rf.data.email, "yeni", "merhaba"); ok(m.status === 200, "yeni adres posta alır");
  rf = await alice.req("/api/mailbox/refresh", { method: "POST" }); ok(rf.status === 429, "30 sn bekleme süresi çalışıyor (429)");
  ok((await bob.req("/api/messages")).data.messages.length === 0 && (await bob.req("/api/mailbox")).data.email === mbB.email, "Alice'in yenilemesi Bob'u etkilemedi");

  section("Giriş hız sınırı");
  const brute = new Client("10.9.9.9");
  for (let i = 0; i < 5; i++) await brute.login("Bob", "yanlis-deneme-" + i);
  const locked = await brute.login("Bob", PW_B);
  ok(locked.status === 429 && Number(locked.headers.get("Retry-After")) > 0, "5 hatadan sonra DOĞRU şifre bile 429 (Retry-After var)", locked.text);
  const other = new Client("10.9.9.8"); ok((await other.login("Bob", PW_B)).status === 200, "başka IP'den Bob normal girer (yalnızca saldıran IP+kullanıcı kilitlendi)");
  ok(sql("SELECT COUNT(*) n FROM login_attempts")[0].n >= 3, "sayaçlar D1'de kalıcı");
  const ok1 = new Client("10.9.9.7"); await ok1.login("Bob", "x1"); await ok1.login("Bob", "x2");
  ok((await ok1.login("Bob", PW_B)).status === 200 && sql("SELECT COUNT(*) n FROM login_attempts WHERE key LIKE 'ipu:10.9.9.7%'")[0].n === 0, "başarılı girişte IP+kullanıcı sayacı sıfırlanır");

  section("Devre dışı bırakma / etkinleştirme");
  ok((await admin.req(`/api/admin/users/${aliceId}/disable`, { method: "POST" })).status === 200, "admin Alice'i devre dışı bıraktı");
  ok((await alice.req("/api/messages")).status === 401, "Alice'in açık oturumu hemen geçersiz");
  const al2 = new Client("10.0.0.30"); const d = await al2.login("Alice Demo", PW_A); ok(d.status === 403, "devre dışı hesap giremez (403)");
  const al3 = new Client("10.0.0.31"); ok((await al3.login("Alice Demo", "yanlis-sifre-999")).status === 401, "yanlış şifrede devre dışı bilgisi sızmaz (401)");
  m = await sendMail(rf.data.email, "x", "y"); ok(m.status !== 200 || /reject|does not exist/i.test(m.text), "devre dışı kullanıcının adresi posta almaz");
  ok((await admin.req(`/api/admin/users/${aliceId}/enable`, { method: "POST" })).status === 200, "tekrar etkinleştirildi");
  ok((await al2.login("Alice Demo", PW_A)).status === 200, "etkinleştirilince giriş yapabilir");
  ok((await al2.req("/api/messages")).data.messages.length === 1, "verileri korunmuştu (mesaj duruyor)");

  section("Şifre sıfırlama");
  ok((await admin.req(`/api/admin/users/${bobId}/password`, { method: "POST", body: { password: "kisa" } })).status === 400, "zayıf yeni şifre reddedilir");
  ok((await admin.req(`/api/admin/users/${bobId}/password`, { method: "POST", body: { password: "bob-YENI-Sifre-2026" } })).status === 200, "admin Bob'un şifresini sıfırladı");
  ok((await bob.req("/api/messages")).status === 401, "Bob'un eski oturumu kapandı");
  ok((await new Client("10.0.0.40").login("Bob", PW_B)).status === 401, "eski şifre artık geçersiz");
  const bob2 = new Client("10.0.0.41"); ok((await bob2.login("Bob", "bob-YENI-Sifre-2026")).status === 200, "yeni şifre ile giriş yapılır");

  section("Admin hesabı korumaları");
  const adminId = sql("SELECT id FROM users WHERE role='admin'")[0].id;
  ok((await admin.req(`/api/admin/users/${adminId}`, { method: "DELETE" })).status === 403, "admin hesabı silinemez");
  ok((await admin.req(`/api/admin/users/${adminId}/disable`, { method: "POST" })).status === 403, "admin hesabı devre dışı bırakılamaz");
  ok((await admin.req(`/api/admin/users/${adminId}/password`, { method: "POST", body: { password: "yeni-admin-sifre-1" } })).status === 403, "admin şifresi API ile değiştirilemez (yalnızca Secret)");
  ok((await admin.req(`/api/admin/users/${"0".repeat(32)}`, { method: "DELETE" })).status === 404, "olmayan kullanıcı → 404");
  ok((await admin.req("/api/mailbox")).status === 200, "admin normal kullanıcı paneline (kendi posta kutusu) erişebilir");

  section("Hesap silme");
  const bobMb = sql(`SELECT id, email FROM mailboxes WHERE user_id='${bobId}'`)[0];
  await sendMail(bobMb.email, "silinecek", "x");
  ok(sql(`SELECT COUNT(*) n FROM messages WHERE mailbox_id='${bobMb.id}'`)[0].n === 1, "silmeden önce Bob'un 1 mesajı var");
  ok((await admin.req(`/api/admin/users/${bobId}`, { method: "DELETE" })).status === 200, "admin Bob'u sildi");
  ok(sql(`SELECT (SELECT COUNT(*) FROM users WHERE id='${bobId}') u, (SELECT COUNT(*) FROM mailboxes WHERE user_id='${bobId}') m, (SELECT COUNT(*) FROM messages WHERE mailbox_id='${bobMb.id}') g, (SELECT COUNT(*) FROM sessions WHERE user_id='${bobId}') s`)
    .every((x) => x.u === 0 && x.m === 0 && x.g === 0 && x.s === 0), "kullanıcı + posta kutusu + mesajlar + oturumlar silindi");
  ok((await bob2.req("/api/messages")).status === 401, "silinen kullanıcının oturumu geçersiz");
  ok((await new Client("10.0.0.42").login("Bob", "bob-YENI-Sifre-2026")).status === 401, "silinen kullanıcı giriş yapamaz");
  m = await sendMail(bobMb.email, "x", "y"); ok(m.status !== 200 || /reject|does not exist/i.test(m.text), "silinen kullanıcının adresi posta almaz");
  ok((await al2.req("/api/messages")).data.messages.length === 1, "diğer kullanıcının verisi etkilenmedi");
  ok((await new Client("10.0.0.43").login("Bob", "x")).status === 401, "silinen hesabın adı tekrar kullanılabilir olsa da eski veri geri gelmez");

  section("Çıkış ve oturum");
  ok((await al2.req("/api/auth/logout", { method: "POST" })).status === 200, "çıkış yapıldı");
  ok((await al2.req("/api/messages")).status === 401, "çıkıştan sonra aynı istemci erişemez");
  const adm2 = new Client("10.0.0.51"); await adm2.login(ADMIN_NAME, ADMIN_PASS);
  const stale = new Client("10.0.0.52"); stale.cookie = adm2.cookie; stale.csrf = adm2.csrf;   // "çalınmış" çerez kopyası
  const adm2Hash = createHash("sha256").update(adm2.cookie.split("=")[1]).digest("hex");
  ok(sql(`SELECT COUNT(*) n FROM sessions WHERE token_hash='${adm2Hash}'`)[0].n === 1, "oturum kaydı D1'de");
  await adm2.req("/api/auth/logout", { method: "POST" });
  ok((await stale.req("/api/auth/me")).status === 401, "çıkıştan sonra çalıntı çerez kopyası sunucuda geçersiz");
  ok(sql(`SELECT COUNT(*) n FROM sessions WHERE token_hash='${adm2Hash}'`)[0].n === 0, "oturum kaydı D1'den silindi");
  ok((await admin.req("/api/auth/me")).status === 200, "diğer cihazdaki admin oturumu etkilenmedi");

  section("Zamanlanmış temizlik");
  sql("UPDATE sessions SET expires_at = 1 WHERE user_id IN (SELECT id FROM users WHERE username='Alice Demo')");
  const cron = await fetch(`${BASE}/cdn-cgi/handler/scheduled`); ok(cron.status === 200, "cron işleyicisi çalışır", String(cron.status));
  ok(sql("SELECT COUNT(*) n FROM sessions WHERE expires_at <= strftime('%s','now')")[0].n === 0, "süresi dolan oturumlar temizlendi");
  ok(sql("SELECT COUNT(*) n FROM users")[0].n === 2, "cron kullanıcıları silmedi");

  writeFileSync(".wrangler/test-meta.json", JSON.stringify({ adminPass: ADMIN_PASS, adminMailbox: mbAdmin.email }));
} finally {
  stop();
  rmSync(".dev.vars", { force: true });
}
console.log(`\n${pass} geçti, ${fail} başarısız`);
process.exit(fail ? 1 : 0);
