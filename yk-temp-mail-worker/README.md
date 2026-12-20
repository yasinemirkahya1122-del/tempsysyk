# YK TEMP MAIL

Geçici e-posta servisi. **Herkese açık kayıt yoktur**: siteye yalnızca yöneticinin oluşturduğu hesaplarla girilir.
Web arayüzü ve API aynı Worker'dan, aynı origin üzerinden yayınlanır.

- Mail alanı: `yksys.dpdns.org` · Worker: `yk-mail-receiver` · D1: `yk-temp-mail-db` (binding `DB`)
- Email Routing, DNS ve mevcut e-posta alma altyapısına **dokunulmaz**.
- Gelen kutusu **otomatik sorgulanmaz**; yalnızca sayfa açılışında bir kez ve **Yenile** düğmesine basılınca yüklenir.

## Nasıl çalışır

| Konu | Uygulama |
|---|---|
| Giriş | Site açılınca giriş ekranı gelir (kullanıcı adı + şifre). Kayıt/üye ol ekranı ve herkese açık hesap oluşturma API'si **yoktur**. |
| Oturum | Sunucu tarafında (D1 `sessions`) tutulur. Çerez `__Host-ykmail_sid`: **HttpOnly, Secure, SameSite=Strict, Path=/**, Domain yok. D1'de token'ın kendisi değil SHA-256 özeti saklanır. Boşta 24 saat, mutlak 7 gün. |
| Parola | PBKDF2-SHA256 (100.000 iterasyon: Workers WebCrypto üst sınırı), kullanıcı başına rastgele tuz, sabit zamanlı karşılaştırma. Düz metin saklanmaz. |
| CSRF | (1) Yazma isteklerinde `Origin` aynı origin olmak zorunda, (2) oturuma bağlı `X-CSRF-Token` zorunlu, (3) `SameSite=Strict` çerez. Token yalnızca bellekte tutulur. |
| Hız sınırı | Başarısız girişler D1'de kalıcı sayılır: IP+kullanıcı başına 5, IP başına 20, kullanıcı başına 30 hata / 15 dk → 15 dk kilit (`429` + `Retry-After`). Kilitliyken doğru şifre bile kabul edilmez. |
| Yetki | Admin uçları (`/api/admin/*`) her istekte sunucuda, D1'den okunan oturum rolüyle denetlenir. Posta kutusu **her zaman oturumdaki kullanıcıdan** türetilir; istemci kutu/kullanıcı kimliği gönderemez. |
| İzolasyon | Kullanıcı başına tek posta kutusu (`mailboxes.user_id`, benzersiz). Mesaj sorguları daima `id AND mailbox_id` ile yapılır; başkasının mesajı `404` döner. Admin de normal API'de yalnızca kendi kutusunu görür. |
| SQL | Tüm sorgular parametreli (`prepare().bind()`). |
| Kullanıcı adı | Birebir saklanır (büyük/küçük harf ve boşluklar korunur, kırpılmaz). Girişte tam eşleşme gerekir. Çakışmayı önlemek için küçük harfli bir kopya benzersiz tutulur (`Ali` varken `ali` açılamaz). |

### Yönetici yetkileri
Giriş yapınca üst çubukta **Yönetim** düğmesi çıkar: yeni hesap oluşturma (kullanıcı adı + şifre), kullanıcı listesi, **devre dışı bırak / etkinleştir**, **şifre sıfırla** (kullanıcının açık oturumları kapanır), **sil**.
Admin ayrıca kendi posta kutusunu normal kullanıcı gibi kullanır.

- **Devre dışı**: giriş yapamaz, açık oturumları kapanır, adresi posta almaz; verileri silinmez, tekrar etkinleştirilebilir.
- **Silme**: kullanıcı + posta kutusu + tüm mesajlar + oturumlar tek atomik işlemde kalıcı silinir.
- Admin hesabı API ile silinemez, devre dışı bırakılamaz, şifresi API ile değiştirilemez.

## İlk yönetici hesabının güvenli kurulumu

Yönetici **kullanıcı adı** `wrangler.jsonc` içinde `ADMIN_USERNAME` olarak tam şu şekilde tanımlıdır: `Yasin Emir KAHYA` (kimlik bilgisidir, gizli değil).
Yönetici **şifresi** koda yazılmaz, sohbette paylaşılmaz; yalnızca **Cloudflare Worker Secret** olarak girilir:

```powershell
npx.cmd wrangler secret put ADMIN_PASSWORD
```

Komut şifreyi gizli bir istemde sorar (ekrana yazılmaz, shell geçmişine girmez). Güçlü, benzersiz, en az 16 karakterlik bir şifre seçin.

Nasıl devreye girer:
1. Secret ayarlandıktan sonra `Yasin Emir KAHYA` + bu şifreyle ilk girişte admin satırı D1'de otomatik oluşturulur (şifrenin PBKDF2 özetiyle).
2. Admin şifresi **her zaman Secret'tır**. Değiştirmek için `wrangler secret put ADMIN_PASSWORD` komutunu tekrar çalıştırın; sonraki girişte kayıtlı özet güncellenir ve adminin eski oturumları kapanır. (Secret güncellemesi için yeniden `deploy` gerekmez.)
3. `ADMIN_PASSWORD` tanımlı değilse yönetici girişi **kapalıdır** (varsayılan/boş şifre yoktur).
4. Başka bir kullanıcı `Yasin Emir KAHYA` adını (veya büyük/küçük harf varyantını) alamaz.

> Yerel geliştirmede Secret yerine `.dev.vars` dosyası kullanılır (`ADMIN_PASSWORD=...`). Dosya `.gitignore` içindedir; paylaşmayın ve commit'lemeyin.

## Yayınlama (PowerShell) — sıra önemlidir

```powershell
npm.cmd install
npx.cmd wrangler login

# 0) (Önerilir) Yedek al:
npx.cmd wrangler d1 export yk-temp-mail-db --remote --output=yedek.sql

# 1) Migration'ları uygula (ÖNCE bu; yeni Worker yeni tabloları bekler).
#    0001 zaten var olan şemayı değiştirmez (IF NOT EXISTS); 0002 yeni tablolar/sütun ekler, veri silmez.
npx.cmd wrangler d1 migrations apply yk-temp-mail-db --remote

# 2) Yönetici şifresini Secret olarak ayarla (istemde yazın):
npx.cmd wrangler secret put ADMIN_PASSWORD

# 3) Worker + web arayüzünü yayınla:
npx.cmd wrangler deploy
```

Site: `https://yk-mail-receiver.yasinemirkahya.workers.dev` · Sağlık: `/api/health`

> Email Routing → Catch-all → **Send to a Worker → yk-mail-receiver** ayarı aynı kalmalıdır.

### Mevcut veriye etkisi
- Eski anonim posta kutuları ve mesajları migration'da **silinmez**; ancak sahipsiz oldukları için artık kimse erişemez ve **posta kabul etmezler**. Süreleri dolunca günlük cron temizler.
- Her kullanıcının kutusu ilk girişte (veya admin hesabı açınca) otomatik oluşturulur.
- Adres yenileme, mesaj görüntüleme, manuel Yenile ve e-posta alma özellikleri korunmuştur.

## Test

```bash
npm test      # Linux / macOS / WSL (testler grep ve süreç grubu kullanır; yerel PowerShell'de değil)
```

Gerçek Worker (`wrangler dev --local`), gerçek yerel D1 ve gerçek e-posta işleyicisiyle çalışır; 133 kontrol içerir: migration (eski veri korunumu), kayıt olmaması, yetkisiz erişim, çerez bayrakları, CSRF/Origin, SQL enjeksiyon denemeleri, hız sınırı, iki kullanıcı arasında mesaj/kutu/oturum izolasyonu, normal kullanıcının admin API'sine erişememesi, devre dışı bırakma, şifre sıfırlama, silme (kutu+mesaj+oturum), çıkış, Secret döndürme ve cron temizliği.
Testler yalnızca yerel geçici D1 kullanır (`.wrangler/test-state`), canlı veriye dokunmaz.

## Yerel çalıştırma

```powershell
echo ADMIN_PASSWORD=yerel-deneme-sifresi-123 > .dev.vars
npx.cmd wrangler d1 migrations apply yk-temp-mail-db --local
npx.cmd wrangler dev
```

## Ücretsiz plan ve sınırlar
- Workers Free: günde 100.000 **API** isteği (statik dosyalar sayılmaz). Arayüzde otomatik yenileme yoktur.
- Genel istek sınırı isolate başınadır ("en iyi çaba"); **giriş denemesi sınırı D1'de kalıcıdır**. Ek koruma için Cloudflare → Security → WAF → Rate limiting rules ile `/api/auth/login` için kural eklemeniz önerilir.
- Giriş kilidi kullanıcı başına 30 hatada da devreye girer; dağıtık bir saldırı yöneticinin hesabını geçici kilitleyebilir (15 dk). Bu kasıtlı bir ödünleşimdir.
- Parola iterasyonu Workers WebCrypto sınırı olan 100.000'dir; bu yüzden uzun, benzersiz şifre kullanın (en az 10, admin için ≥16 önerilir).
- Pages'te ayrı yayınlarsanız çerez farklı site sayılıp engellenir; arayüz bu yüzden Worker ile birlikte (Workers Static Assets) yayınlanır.

## Dosyalar
`migrations/0001_initial.sql` (eski şema) · `migrations/0002_auth.sql` (kullanıcı/oturum/hız sınırı) · `src/auth.js` (parola, oturum, hız sınırı) · `src/worker.js` (API + e-posta alma + cron) · `public/` (arayüz) · `tests/` (uçtan uca testler)
