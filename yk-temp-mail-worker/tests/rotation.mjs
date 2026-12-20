// 2. aşama: Yönetici Secret'ı döndürme ve eksik Secret. Önce `node tests/run.mjs` çalışmış olmalı (aynı yerel D1'i kullanır).
import { spawn, spawnSync } from "node:child_process";
import { rmSync, writeFileSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const PORT = 8799, BASE = `http://localhost:${PORT}`, STATE = ".wrangler/test-state", WR = ["node_modules/wrangler/bin/wrangler.js"];
const ADMIN_NAME = "Yasin Emir KAHYA";
const meta = JSON.parse(readFileSync(".wrangler/test-meta.json", "utf8"));
let pass = 0, fail = 0;
const ok = (c, n, x = "") => { if (c) { pass++; console.log("  ✓", n); } else { fail++; console.log("  ✗ FAIL:", n, x); } };
const sql = (q) => JSON.parse(spawnSync("node", [...WR, "d1", "execute", "yk-temp-mail-db", "--local", `--persist-to=${STATE}`, "--json", `--command=${q}`], { encoding: "utf8" }).stdout)[0].results;
async function login(ip, username, password) {
  const r = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "CF-Connecting-IP": ip, Origin: BASE, "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) });
  const cookie = (r.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("__Host-"))?.split(";")[0];
  return { status: r.status, cookie };
}
let dev = null;
const stop = () => { try { if (dev) process.kill(-dev.pid, "SIGKILL"); } catch {} dev = null; };
process.on("exit", stop);
async function startDev() {
  dev = spawn("node", [...WR, "dev", "--local", `--port=${PORT}`, `--persist-to=${STATE}`, "--show-interactive-dev-session=false"], { stdio: "ignore", detached: true });
  for (let i = 0; i < 120; i++) { try { if ((await fetch(BASE + "/api/health")).ok) return; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  process.exit(2);
}

console.log("\nYönetici Secret'ı döndürme / eksik Secret");
const NEW_PASS = "N" + randomBytes(12).toString("hex") + "?y";
const before = sql("SELECT COUNT(*) n FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role='admin')")[0].n;
ok(before >= 1, "döndürmeden önce admin'in açık oturumu var", String(before));
const oldHash = sql("SELECT password_hash h FROM users WHERE role='admin'")[0].h;
try {
  writeFileSync(".dev.vars", `ADMIN_PASSWORD=${NEW_PASS}\n`); await startDev();
  ok((await login("10.1.0.1", ADMIN_NAME, meta.adminPass)).status === 401, "Secret değişince eski admin şifresi geçersiz");
  const n = await login("10.1.0.2", ADMIN_NAME, NEW_PASS); ok(n.status === 200, "yeni Secret ile admin girişi");
  ok(sql("SELECT COUNT(*) n FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role='admin')")[0].n === 1, "eski admin oturumları kapandı (yalnızca yeni oturum kaldı)");
  ok(sql("SELECT COUNT(*) n FROM users WHERE role='admin'")[0].n === 1, "yinelenen admin satırı oluşmadı");
  const newHash = sql("SELECT password_hash h FROM users WHERE role='admin'")[0].h;
  ok(newHash !== oldHash && /^pbkdf2\$sha256\$100000\$/.test(newHash) && !newHash.includes(NEW_PASS), "kayıtlı özet güncellendi; yeni şifre düz metin saklanmadı");
  const mb = await (await fetch(BASE + "/api/mailbox", { headers: { Cookie: n.cookie } })).json();
  ok(mb.email === meta.adminMailbox, "admin posta kutusu Secret döndürmeden etkilenmedi");
  stop(); rmSync(".dev.vars", { force: true }); await startDev();
  ok((await login("10.1.0.3", ADMIN_NAME, NEW_PASS)).status === 401, "ADMIN_PASSWORD tanımlı değilse admin girişi kapalı");
  ok((await login("10.1.0.4", ADMIN_NAME, "")).status === 401, "boş şifre ile admin girişi yok");
} finally { stop(); rmSync(".dev.vars", { force: true }); rmSync(".wrangler/test-meta.json", { force: true }); }
console.log(`\n${pass} geçti, ${fail} başarısız`);
process.exit(fail ? 1 : 0);
