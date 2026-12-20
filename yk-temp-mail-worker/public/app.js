/* YK TEMP MAIL — istemci. Oturum belirteci yalnızca HttpOnly çerezde; JS hiçbir zaman görmez.
   CSRF belirteci yalnızca bellekte tutulur (localStorage/sessionStorage'a yazılmaz). */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const el = { addr: $("addr"), copy: $("copyBtn"), refresh: $("refreshBtn"), renew: $("renewBtn"), renewText: $("renewText"), hint: $("renewHint"),
    list: $("msgList"), empty: $("empty"), loading: $("loading"), count: $("count"), inbox: $("inbox"), card: $("addrCard"),
    live: $("livePill"), liveText: $("liveText"), expiry: $("expiryPill"), expiryText: $("expiryText"),
    rEmpty: $("readerEmpty"), rBody: $("readerBody"), rSubject: $("rSubject"), rFrom: $("rFrom"), rDate: $("rDate"), rText: $("rBody"),
    code: $("codeBox"), codeVal: $("codeVal"), codeCopy: $("codeCopy"), back: $("backBtn"), dlg: $("confirm"), toasts: $("toasts"),
    vLogin: $("loginView"), vMail: $("mailView"), vAdmin: $("adminView"), userChip: $("userChip"), userName: $("userName"), adminBtn: $("adminBtn"), logoutBtn: $("logoutBtn"),
    loginForm: $("loginForm"), loginUser: $("loginUser"), loginPass: $("loginPass"), loginMsg: $("loginMsg"), loginBtn: $("loginBtn"), loginCard: $("loginCard"),
    createForm: $("createForm"), newUser: $("newUser"), newPass: $("newPass"), createMsg: $("createMsg"), createBtn: $("createBtn"), userList: $("userList"), userCount: $("userCount"),
    aDlg: $("adminDlg"), aForm: $("adminDlgForm"), aTitle: $("adminDlgTitle"), aText: $("adminDlgText"), aField: $("adminDlgField"), aPass: $("adminDlgPass"), aErr: $("adminDlgErr"), aOk: $("adminDlgOk") };

  const TITLE = document.title;
  const S = { mb: null, skew: 0, msgs: [], known: null, active: null, loading: false, busy: false, cdTimer: 0, unseen: 0, sig: null, user: null, csrf: null, view: "login", users: [] };
  // "Okundu" bilgisi yalnızca kimliksiz mesaj kimlikleri tutar ve KULLANICIYA ÖZEL anahtarla saklanır (ortak cihazda karışmaz).
  let readKey = "", readSet = new Set();
  const loadRead = () => { readKey = "ykmail_read_" + S.user.id; readSet = new Set(); try { readSet = new Set(JSON.parse(localStorage.getItem(readKey) || "[]")); } catch {} };
  const saveRead = () => { try { if (readKey) localStorage.setItem(readKey, JSON.stringify([...readSet].slice(-300))); } catch {} };
  const nowS = () => Date.now() / 1000 + S.skew;

  /* ---- API ---- */
  async function api(path, method = "GET", body) {
    const headers = { Accept: "application/json" };
    if (method !== "GET") headers["X-CSRF-Token"] = S.csrf || "";
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res;
    try { res = await fetch(path, { method, credentials: "same-origin", headers, body: body === undefined ? undefined : JSON.stringify(body) }); }
    catch { throw Object.assign(new Error("network"), { status: 0 }); }
    let data = null; try { data = await res.json(); } catch {}
    if (!res.ok) throw Object.assign(new Error(data?.error || "error"), { status: res.status, retry: Number(res.headers.get("Retry-After")) || 0, server: data?.error || "" });
    return data;
  }
  const errText = (e) => e.status === 0 ? "Bağlantı kurulamadı. İnternetini kontrol et."
    : e.status === 409 ? "Yeni adres için önce bir e-posta gelmeli."
    : e.status === 429 ? `Çok hızlı denedin. ${e.retry ? e.retry + " sn sonra " : ""}tekrar dene.`
    : e.status === 401 ? "Oturum süresi doldu." : e.status === 403 ? "Bu işlem için yetkin yok." : "Bir hata oluştu. Biraz sonra tekrar dene.";

  /* ---- bildirim ---- */
  function toast(text, kind = "") {
    const t = document.createElement("div"); t.className = "toast " + kind; t.textContent = text; el.toasts.append(t);
    while (el.toasts.children.length > 3) el.toasts.firstChild.remove();
    setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 300); }, 3800);
  }
  function setLive(state, text) { el.live.classList.toggle("on", state === "on"); el.live.classList.toggle("err", state === "err"); el.liveText.textContent = text; }

  /* ---- posta kutusu ---- */
  function setMailbox(m, animate) {
    S.skew = m.now - Date.now() / 1000;
    const changed = !S.mb || S.mb.email !== m.email;
    S.mb = m;
    if (changed) {
      el.addr.textContent = m.email;
      if (animate !== false) { el.addr.classList.remove("pop"); void el.addr.offsetWidth; el.addr.classList.add("pop"); }
    }
    el.copy.disabled = false; el.expiry.hidden = false;
    updateExpiry(); updateRenew();
    return changed;
  }
  function updateExpiry() {
    if (!S.mb) return;
    const left = Math.max(0, S.mb.expires_at - nowS()), d = Math.floor(left / 86400), h = Math.floor(left % 86400 / 3600), m = Math.floor(left % 3600 / 60);
    el.expiryText.textContent = (d ? `${d} gün ${h} sa` : h ? `${h} sa ${m} dk` : `${m} dk`) + " kaldı";
  }
  const cooldownLeft = () => S.mb?.last_refresh_at ? Math.max(0, Math.ceil(S.mb.last_refresh_at + S.mb.cooldown_seconds - nowS())) : 0;
  function updateRenew() {
    const cd = cooldownLeft(), has = S.msgs.length > 0;
    el.renew.disabled = !S.mb || !has || cd > 0 || S.busy;
    el.renewText.textContent = cd > 0 ? `Yeni adres (${cd} sn)` : "Yeni adres";
    el.hint.textContent = !S.mb ? "" : !has ? "Yeni adres, ilk e-posta geldikten sonra açılır."
      : cd > 0 ? `Tekrar yenilemek için ${cd} saniye beklemelisin.` : "Adres, sen yenileyene kadar değişmez.";
    clearInterval(S.cdTimer);
    if (cd > 0) S.cdTimer = setInterval(() => { updateRenew(); }, 1000);
  }

  // Posta kutusu sunucuda oturumdaki kullanıcıdan türetilir; yoksa/süresi dolmuşsa yenisi açılır.
  async function init() { setMailbox(await api("/api/mailbox", "POST")); }

  /* ---- liste ---- */
  const rtf = new Intl.RelativeTimeFormat("tr", { numeric: "auto" });
  const dfmt = new Intl.DateTimeFormat("tr-TR", { dateStyle: "long", timeStyle: "short" });
  function rel(ts) {
    const s = Math.round(nowS() - ts);
    if (s < 45) return "az önce"; if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
    if (s < 86400) return rtf.format(-Math.round(s / 3600), "hour");
    return new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "short" }).format(ts * 1000);
  }
  function render(fresh = new Set()) {
    const frag = document.createDocumentFragment();
    for (const m of S.msgs) {
      const li = document.createElement("li"), b = document.createElement("button");
      b.type = "button"; b.className = "msg" + (readSet.has(m.id) ? "" : " unread") + (m.id === S.active ? " active" : "") + (fresh.has(m.id) ? " fresh" : "");
      b.dataset.id = m.id;
      const top = document.createElement("div"); top.className = "m-top";
      const f = document.createElement("span"); f.className = "m-from"; f.textContent = m.sender || "(bilinmeyen)";
      const t = document.createElement("span"); t.className = "m-time"; t.dataset.ts = m.received_at; t.textContent = rel(m.received_at);
      top.append(f, t);
      const s = document.createElement("div"); s.className = "m-sub"; s.textContent = m.subject || "(Konu yok)";
      b.append(top, s); li.append(b); frag.append(li);
    }
    el.list.replaceChildren(frag);
    el.count.textContent = S.msgs.length;
    el.empty.hidden = S.msgs.length > 0; el.list.hidden = !S.msgs.length;
  }

  // Gelen kutusu YALNIZCA sayfa açılışında bir kez ve Yenile butonuna basılınca yüklenir. Otomatik sorgu yok.
  async function load(manual, retried) {
    if (S.loading) return;
    S.loading = true; el.refresh.disabled = true; el.refresh.querySelector(".ic").classList.add("spinning");
    try {
      const d = await api("/api/messages");
      el.loading.hidden = true; setLive("on", "Son kontrol " + new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" }));
      const changedAddr = S.mb && S.mb.email !== d.mailbox.email;
      if (changedAddr) { // başka sekmede adres yenilendi
        S.known = null; closeReader(true); S.unseen = 0; document.title = TITLE; toast("Adres başka bir sekmede yenilendi.");
      }
      setMailbox(d.mailbox, changedAddr);
      const ids = new Set(d.messages.map(m => m.id)), first = S.known === null;
      const fresh = new Set(d.messages.filter(m => !first && !S.known.has(m.id)).map(m => m.id));
      const sig = d.messages.map(m => m.id).join();
      S.msgs = d.messages; S.known = ids;
      for (const id of [...readSet]) if (!ids.has(id)) readSet.delete(id);
      if (sig !== S.sig || fresh.size) { S.sig = sig; render(fresh); }
      if (fresh.size) onNewMail(fresh.size);
      updateRenew();
      if (manual) toast(fresh.size ? `${fresh.size} yeni e-posta` : "Yeni e-posta yok", fresh.size ? "mail" : "");
    } catch (e) {
      el.loading.hidden = true;
      if (e.status === 401) { sessionExpired(); return; }
      setLive("err", e.status === 429 ? "Yavaşlatıldı" : "Bağlantı yok");
      toast(errText(e), "err");
    } finally { S.loading = false; el.refresh.disabled = false; el.refresh.querySelector(".ic").classList.remove("spinning"); }
  }
  function onNewMail(n) {
    toast(n > 1 ? `${n} yeni e-posta geldi` : "Yeni e-posta geldi", "mail");
    navigator.vibrate?.(40); window.YKScene?.pulse(el.card);
    if (document.hidden) { S.unseen += n; document.title = `(${S.unseen}) ${TITLE}`; }
  }

  // Yalnızca yerel metin güncellemesi (ağ isteği yok): kalan süre ve "x dk önce" etiketleri.
  setInterval(() => { if (document.hidden) return; updateExpiry(); el.list.querySelectorAll(".m-time").forEach(n => n.textContent = rel(+n.dataset.ts)); }, 30000);

  /* ---- okuyucu ---- */
  const URL_RE = /https?:\/\/[^\s<>"'\])}]+/g;
  function linkify(node, text) {
    let i = 0;
    for (const m of text.matchAll(URL_RE)) {
      let url = m[0].replace(/[.,;:!?]+$/, "");
      node.append(text.slice(i, m.index));
      const a = document.createElement("a"); a.href = url; a.textContent = url; a.target = "_blank"; a.rel = "noopener noreferrer nofollow ugc";
      node.append(a); i = m.index + url.length;
    }
    node.append(text.slice(i));
  }
  function findCode(text) {
    const s = text.slice(0, 1500);
    const m = s.match(/(?:kod|code|doğrulama|dogrulama|verification|otp|passcode|pin)[^\d\n]{0,45}\b(\d{4,8})\b/i) || s.match(/\b(\d{4,8})\b[^\n]{0,30}(?:kod|code)/i);
    return m ? m[1] : null;
  }
  async function openMsg(id) {
    S.active = id; readSet.add(id); saveRead();
    el.list.querySelectorAll(".msg").forEach(b => { b.classList.toggle("active", b.dataset.id === id); if (b.dataset.id === id) b.classList.remove("unread"); });
    el.rEmpty.hidden = true; el.rBody.hidden = false;
    el.rSubject.textContent = "Yükleniyor…"; el.rFrom.textContent = el.rDate.textContent = "…"; el.rText.textContent = ""; el.code.hidden = true;
    if (matchMedia("(max-width:900px)").matches) { el.inbox.dataset.view = "read"; if (history.state?.r !== 1) history.pushState({ r: 1 }, ""); scrollTo({ top: el.inbox.offsetTop - 70, behavior: "smooth" }); }
    try {
      const { message: m } = await api("/api/messages/" + encodeURIComponent(id));
      if (S.active !== id) return;
      el.rSubject.textContent = m.subject || "(Konu yok)"; el.rFrom.textContent = m.sender || "(bilinmeyen)";
      el.rDate.textContent = dfmt.format(m.received_at * 1000);
      const body = m.body_text || "(Bu e-postanın metin içeriği yok.)";
      el.rText.replaceChildren(); linkify(el.rText, body);
      const code = findCode(`${m.subject || ""}\n${body}`); el.code.hidden = !code; if (code) el.codeVal.textContent = code;
    } catch (e) { el.rSubject.textContent = "E-posta açılamadı"; el.rText.textContent = errText(e); }
  }
  function closeReader(silent) {
    S.active = null; el.inbox.dataset.view = "list"; el.rBody.hidden = true; el.rEmpty.hidden = false;
    el.list.querySelectorAll(".msg.active").forEach(b => b.classList.remove("active"));
    if (!silent && history.state?.r === 1) history.back();
  }
  addEventListener("popstate", () => { if (S.active) closeReader(true); });
  el.list.addEventListener("click", (e) => { const b = e.target.closest(".msg"); if (b) openMsg(b.dataset.id); });
  el.back.addEventListener("click", () => closeReader());

  /* ---- kopyalama ---- */
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch { const t = document.createElement("textarea"); t.value = text; t.setAttribute("readonly", ""); t.style.cssText = "position:fixed;opacity:0"; document.body.append(t); t.select();
      let ok = false; try { ok = document.execCommand("copy"); } catch {} t.remove(); return ok; }
  }
  function flash(btn, label) {
    const span = btn.querySelector("span") || btn, old = span.textContent; btn.classList.add("ok"); span.textContent = label;
    setTimeout(() => { btn.classList.remove("ok"); span.textContent = old; }, 1600);
  }
  el.copy.addEventListener("click", async () => {
    if (!S.mb) return;
    if (await copyText(S.mb.email)) { flash(el.copy, "Kopyalandı!"); toast("E-posta adresi kopyalandı"); } else toast("Kopyalanamadı. Adrese uzun basıp kopyala.", "err");
  });
  el.codeCopy.addEventListener("click", async () => { if (await copyText(el.codeVal.textContent)) { flash(el.codeCopy, "Kopyalandı!"); toast("Kod kopyalandı"); } });
  el.refresh.addEventListener("click", () => { if (!S.mb) { location.reload(); return; } load(true); });

  /* ---- yenileme ---- */
  el.renew.addEventListener("click", () => { if (!el.renew.disabled) el.dlg.showModal(); });
  el.dlg.addEventListener("close", async () => {
    if (el.dlg.returnValue !== "ok") return;
    S.busy = true; el.renew.disabled = true; el.renewText.textContent = "Oluşturuluyor…";
    try {
      const m = await api("/api/mailbox/refresh", "POST");
      S.known = new Set(); S.msgs = []; S.sig = ""; closeReader(true); render();
      setMailbox(m, true); toast("Yeni adres hazır. Eski adres ve mesajları silindi.", "mail"); window.YKScene?.pulse(el.card);
    } catch (e) { toast(errText(e), "err"); if (e.status === 429 || e.status === 409) await load(); }
    finally { S.busy = false; updateRenew(); }
  });

  /* ---- 3D eğim (yalnızca fare/kalem; dokunmatikte CSS ile süzülür) ---- */
  let tiltRaf = 0;
  el.card.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    cancelAnimationFrame(tiltRaf);
    tiltRaf = requestAnimationFrame(() => {
      const r = el.card.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      el.card.classList.add("moving");
      el.card.style.setProperty("--ry", ((x - .5) * 14).toFixed(2) + "deg"); el.card.style.setProperty("--rx", ((.5 - y) * 10).toFixed(2) + "deg");
      el.card.style.setProperty("--gx", x * 100 + "%"); el.card.style.setProperty("--gy", y * 100 + "%");
    });
  });
  el.card.addEventListener("pointerleave", () => { el.card.classList.remove("moving"); el.card.style.setProperty("--rx", "0deg"); el.card.style.setProperty("--ry", "0deg"); });

  /* ---- 3D eğim (giriş kartı) ---- */
  let tiltRaf2 = 0;
  el.loginCard.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    cancelAnimationFrame(tiltRaf2);
    tiltRaf2 = requestAnimationFrame(() => {
      const r = el.loginCard.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height, c = el.loginCard;
      c.classList.add("moving"); c.style.setProperty("--ry", ((x - .5) * 10).toFixed(2) + "deg"); c.style.setProperty("--rx", ((.5 - y) * 8).toFixed(2) + "deg");
      c.style.setProperty("--gx", x * 100 + "%"); c.style.setProperty("--gy", y * 100 + "%");
    });
  });
  el.loginCard.addEventListener("pointerleave", () => { const c = el.loginCard; c.classList.remove("moving"); c.style.setProperty("--rx", "0deg"); c.style.setProperty("--ry", "0deg"); });

  /* ---- görünümler ---- */
  function show(view) {
    S.view = view;
    el.vLogin.hidden = view !== "login"; el.vMail.hidden = view !== "mail"; el.vAdmin.hidden = view !== "admin";
    const authed = view !== "login";
    el.userChip.hidden = el.logoutBtn.hidden = !authed;
    el.adminBtn.hidden = !(authed && S.user?.role === "admin");
    el.live.hidden = view !== "mail";
    el.adminBtn.textContent = view === "admin" ? "Posta kutusu" : "Yönetim";
    if (view !== "mail") el.expiry.hidden = true; else if (S.mb) el.expiry.hidden = false;
    document.title = view === "admin" ? "Yönetim — " + TITLE : TITLE;
  }

  // Oturum kapanınca / süresi dolunca: tüm kullanıcı verisini bellekten ve DOM'dan temizle.
  function clearUserState() {
    clearInterval(S.cdTimer);
    S.mb = null; S.msgs = []; S.known = null; S.active = null; S.sig = null; S.unseen = 0; S.csrf = null; S.user = null; S.users = [];
    readKey = ""; readSet = new Set();
    el.addr.replaceChildren(); el.list.replaceChildren(); el.count.textContent = "0"; el.userList.replaceChildren();
    el.rBody.hidden = true; el.rEmpty.hidden = false; el.rText.textContent = ""; el.rSubject.textContent = ""; el.inbox.dataset.view = "list";
    el.copy.disabled = el.renew.disabled = true; el.userName.textContent = ""; el.createMsg.textContent = "";
    el.newUser.value = el.newPass.value = el.loginPass.value = "";
    if (el.dlg.open) el.dlg.close("cancel"); if (el.aDlg.open) el.aDlg.close("cancel");
  }
  function showLogin(message) {
    clearUserState(); show("login");
    el.loginMsg.textContent = message || ""; el.loginBtn.disabled = false;
    setTimeout(() => el.loginUser.focus(), 50);
  }
  function sessionExpired() { showLogin("Oturum süresi doldu. Lütfen tekrar giriş yap."); }

  async function enterApp(user, csrf) {
    S.user = user; S.csrf = csrf; loadRead();
    el.userName.textContent = user.username;
    show("mail");
    el.loading.hidden = false; el.empty.hidden = true; el.list.hidden = true; setLive("", "Bağlanıyor…");
    try { await init(); await load(); }
    catch (e) {
      if (e.status === 401) return sessionExpired();
      el.loading.hidden = true; el.addr.textContent = "Bağlanılamadı"; setLive("err", "Bağlantı yok"); toast(errText(e), "err"); el.refresh.disabled = false;
    }
  }

  /* ---- giriş / çıkış ---- */
  el.loginForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const username = el.loginUser.value, password = el.loginPass.value; // kullanıcı adı KIRPILMAZ / dönüştürülmez
    if (!username || !password) { el.loginMsg.textContent = "Kullanıcı adı ve şifre gerekli."; return; }
    el.loginBtn.disabled = true; el.loginMsg.textContent = "";
    try {
      const d = await api("/api/auth/login", "POST", { username, password });
      el.loginPass.value = ""; el.loginUser.value = "";
      await enterApp(d.user, d.csrf);
    } catch (e) {
      el.loginPass.value = "";
      el.loginMsg.textContent = e.status === 429 ? `Çok fazla hatalı deneme.${e.retry ? " " + Math.ceil(e.retry / 60) + " dk sonra" : " Daha sonra"} tekrar dene.`
        : e.status === 0 ? errText(e) : (e.server && e.status !== 500 ? e.server : "Giriş yapılamadı. Biraz sonra tekrar dene.");
      el.loginBtn.disabled = false; el.loginPass.focus();
    }
  });
  el.logoutBtn.addEventListener("click", async () => {
    try { await api("/api/auth/logout", "POST"); } catch {}
    showLogin("");
  });
  el.adminBtn.addEventListener("click", () => {
    if (S.user?.role !== "admin") return;
    if (S.view === "admin") { show("mail"); return; }
    show("admin"); loadUsers();
  });

  /* ---- yönetim paneli (arayüz yalnızca kolaylık; yetki sunucuda kontrol edilir) ---- */
  const fdate = (ts) => ts ? new Intl.DateTimeFormat("tr-TR", { dateStyle: "medium", timeStyle: "short" }).format(ts * 1000) : "hiç";
  function renderUsers() {
    const frag = document.createDocumentFragment();
    for (const u of S.users) {
      const li = document.createElement("li"); li.className = "u-row";
      const info = document.createElement("div"); info.className = "u-info";
      const name = document.createElement("div"); name.className = "u-name"; name.textContent = u.username;
      if (u.role === "admin") { const b = document.createElement("span"); b.className = "badge"; b.textContent = "YÖNETİCİ"; name.append(b); }
      if (u.disabled) { const b = document.createElement("span"); b.className = "badge off"; b.textContent = "DEVRE DIŞI"; name.append(b); }
      const meta = document.createElement("div"); meta.className = "u-meta"; meta.textContent = `Oluşturulma: ${fdate(u.created_at)} · Son giriş: ${fdate(u.last_login_at)}`;
      info.append(name, meta); li.append(info);
      if (u.role !== "admin") {
        const acts = document.createElement("div"); acts.className = "u-actions";
        const mk = (label, act, cls = "") => { const b = document.createElement("button"); b.type = "button"; b.className = "btn ghost small " + cls; b.textContent = label; b.dataset.act = act; b.dataset.id = u.id; return b; };
        acts.append(mk("Şifre sıfırla", "pw"), mk(u.disabled ? "Etkinleştir" : "Devre dışı bırak", u.disabled ? "enable" : "disable"), mk("Sil", "del", "danger"));
        li.append(acts);
      }
      frag.append(li);
    }
    el.userList.replaceChildren(frag); el.userCount.textContent = S.users.length;
  }
  async function loadUsers() {
    try { S.users = (await api("/api/admin/users")).users; renderUsers(); }
    catch (e) { if (e.status === 401) return sessionExpired(); if (e.status === 403) { show("mail"); } toast(errText(e), "err"); }
  }
  el.createForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    el.createMsg.className = "form-msg"; el.createMsg.textContent = ""; el.createBtn.disabled = true;
    try {
      await api("/api/admin/users", "POST", { username: el.newUser.value, password: el.newPass.value });
      el.createMsg.className = "form-msg ok"; el.createMsg.textContent = `“${el.newUser.value}” hesabı oluşturuldu.`;
      el.newUser.value = el.newPass.value = ""; await loadUsers();
    } catch (e) {
      if (e.status === 401) return sessionExpired();
      el.createMsg.textContent = e.server && e.status < 500 ? e.server : errText(e);
    } finally { el.createBtn.disabled = false; }
  });

  // Genel onay penceresi: action başarısız olursa pencere açık kalır ve hata gösterilir.
  function ask({ title, text, password = false, okLabel = "Tamam", action }) {
    el.aTitle.textContent = title; el.aText.textContent = text; el.aField.hidden = !password; el.aPass.value = ""; el.aErr.textContent = ""; el.aOk.textContent = okLabel;
    el.aDlg._action = action; el.aDlg.showModal(); if (password) el.aPass.focus();
  }
  el.aOk.addEventListener("click", async (ev) => {
    ev.preventDefault();
    const action = el.aDlg._action; if (!action) return;
    el.aOk.disabled = true; el.aErr.textContent = "";
    try { await action(el.aPass.value); el.aPass.value = ""; el.aDlg.close("ok"); }
    catch (e) { if (e.status === 401) { el.aDlg.close("cancel"); return sessionExpired(); } el.aErr.textContent = e.server && e.status < 500 ? e.server : errText(e); }
    finally { el.aOk.disabled = false; }
  });
  el.aDlg.addEventListener("close", () => { el.aPass.value = ""; el.aDlg._action = null; });
  el.userList.addEventListener("click", (ev) => {
    const b = ev.target.closest("button[data-act]"); if (!b) return;
    const u = S.users.find((x) => x.id === b.dataset.id); if (!u) return;
    const done = async (msg) => { toast(msg, "mail"); await loadUsers(); };
    if (b.dataset.act === "pw") ask({ title: "Şifre sıfırla", text: `“${u.username}” için yeni şifre belirle. Açık oturumları kapatılır.`, password: true, okLabel: "Şifreyi değiştir",
      action: async (p) => { await api(`/api/admin/users/${u.id}/password`, "POST", { password: p }); await done("Şifre sıfırlandı"); } });
    else if (b.dataset.act === "disable") ask({ title: "Hesap devre dışı bırakılsın mı?", text: `“${u.username}” artık giriş yapamaz ve açık oturumları kapanır. Verileri silinmez; istediğin zaman tekrar etkinleştirebilirsin.`, okLabel: "Devre dışı bırak",
      action: async () => { await api(`/api/admin/users/${u.id}/disable`, "POST"); await done("Hesap devre dışı bırakıldı"); } });
    else if (b.dataset.act === "enable") api(`/api/admin/users/${u.id}/enable`, "POST").then(() => done("Hesap etkinleştirildi")).catch((e) => e.status === 401 ? sessionExpired() : toast(errText(e), "err"));
    else if (b.dataset.act === "del") ask({ title: "Hesap kalıcı olarak silinsin mi?", text: `“${u.username}” hesabı, posta kutusu, tüm mesajları ve oturumları kalıcı olarak silinir. Bu işlem geri alınamaz.`, okLabel: "Evet, sil",
      action: async () => { await api(`/api/admin/users/${u.id}`, "DELETE"); await done("Hesap silindi"); } });
  });

  /* ---- başlat: önce oturum var mı bak; yoksa giriş ekranı ---- */
  (async () => {
    try { const d = await api("/api/auth/me"); await enterApp(d.user, d.csrf); }
    catch (e) { if (e.status === 401) showLogin(""); else { showLogin(errText(e)); } }
  })();
})();
