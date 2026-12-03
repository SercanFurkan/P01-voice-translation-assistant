# Gece raporu: 3 Aralık 2026 (issue #8 ve #9)

Kısa özet: İki issue da bitti ve inceleme temiz.
- #8 `feat/8-oauth-integrations` dalında, #9 ise onun üstüne açılan `feat/9-share` dalında.
- `git push` yapılmadı. GitHub'da hiçbir şey değişmedi (issue, PR, pano).
- PR açıklamaları hazır: `docs/PR-8.md` (`Closes #8`) ve `docs/PR-9.md` (`Closes #9`).
- Önce #8'i birleştir, çünkü #9 onun üstüne kurulu.

## Ekip ve süreç
- **Lider (ben, opus/high):** Sözleşmeleri ben yazdım (ARCHITECTURE §18 ve §19), görevleri böldüm, her aşamada testleri kendim yeniden çalıştırdım.
- **backend (backend-developer, sonnet/medium):**
  - #8: T1–T8.
  - #9: S1–S9.
  - Hiçbir görevde iki kez başarısız olmadı, bu yüzden opus'a geçmek gerekmedi.
- **reviewer (code-reviewer, opus/high):** Her issue için ilk inceleme, düzeltmelerden sonra yeniden inceleme ve son kontrol yaptı.
- Aynı anda en fazla 2 ajan çalıştı. İkisi de kapatıldı.

## Issue #8: Notion ve Google Docs'a OAuth ile dışa aktarma
**Yapılanlar**
- **Entegrasyon çerçevesi:**
  - `integrations` ve `export_jobs` tabloları (migration 002).
  - Token'lar AES-256-GCM ile şifreleniyor (`TOKEN_ENCRYPTION_KEY`). Satır başka bir kullanıcıya kopyalanırsa çözülemiyor.
  - OAuth `state`'i kullanıcıya ve oturuma bağlı, tek kullanımlık ve 10 dakikalık.
  - Google tarafında PKCE kullanılıyor ve sadece `drive.file` izni isteniyor.
  - Bağlantı kesilince token sağlayıcıda iptal ediliyor (revoke) ve siliniyor.
- **Rotalar:**
  - `GET /api/integrations`
  - `…/:provider/connect`, `…/callback`, `DELETE`
  - `POST /api/sessions/:id/export/notion|google-docs` → 202 `{jobId}`
  - `GET /api/export-jobs/:jobId`
  - İş durumu WS'te `export.job` olarak gönderiliyor (yalnızca v3 soketlere).
- **Notion:** Saf blok oluşturucu (özet, kararlar, aksiyonlar to-do olarak, transkript toggle içinde). Notion limitleri kodda karşılanıyor: 100 blok, 2.000 karakter, 500 KB ve yaklaşık 3 istek/sn. 429'da `Retry-After`'a uyuluyor. 401'de bağlantı "yeniden bağlan" durumuna düşüyor.
- **Google Docs:** #7'nin HTML'i Drive multipart yüklemesiyle gönderiliyor ve Google Doc'a dönüştürülüyor. 401'de token yenilenip bir kez tekrar deneniyor, olmazsa `INTEGRATION_AUTH_FAILED`. 429/5xx'te geri çekilmeli tekrar deneniyor.
- **Yeni hata kodları:** `INTEGRATION_NOT_CONNECTED`, `INTEGRATION_AUTH_FAILED`, `EXPORT_FAILED`.
- **Bağımlılık:** Yeni bağımlılık yok (Node'un `fetch` ve `crypto` modülleri yetti).

**Testler:** #8 dalında `npm ci`, `npm test` (127 dosya, 1953 test), typecheck ve build yeşil. Testlerde gerçek ağ yok: Notion ve Google için 127.0.0.1'de sahte sunucular kullanıldı.

**İnceleme:** İlk tur 1 önemli ve 7 küçük bulgu verdi. Hepsi düzeltildi; ikinci tur CLEAN. Sonra iki küçük not da kapatıldı.
- **Önemli bulgu:** `Retry-After` için üst sınır yoktu. Notion "1 saat bekle" derse iş, tüm kullanıcıların ortak 2 iş yuvasından birini 1 saat tutacaktı. Düzeltme: bekleme en fazla 30 sn; daha uzun isteniyorsa iş beklemeden "tekrar denenebilir" hatayla bitiyor.
- **Küçük bulgular:**
  - Token yenilemesi ile yeniden bağlanma arasındaki yarış compare-and-swap ile çözüldü.
  - Çok büyük bir Notion bloğuna yanlışlıkla `toggle` alanı ekleniyordu; düzeltildi.
  - Yanıttan gelen id'ler URL'ye girmeden önce doğrulanıyor.
  - Sonuç linki yalnızca `https:` olabiliyor.
  - Google 403 hız sınırı artık tekrar deneniyor.
  - Geçersiz `OAUTH_REDIRECT_BASE_URL` entegrasyonları kapatıyor.
  - Beklenmedik hatalar içerik yazılmadan loglanıyor.

## Issue #9: E-posta, Slack ve imzalı webhook ile paylaşım
**Yapılanlar**
- **E-posta:** `POST /api/sessions/:id/email` → 202 `{jobId}`.
  - En fazla 20 alıcı; adresler doğrulanıyor ve tekrarlar ayıklanıyor.
  - Konu veya mesajda satır sonu ya da kontrol karakteri reddediliyor (header injection koruması).
  - Konu tr/en yerelleştirildi.
  - HTML ve düz metin gövde, `notes-<lang>.md` eki, istenirse transkript ve PDF ekleri.
  - Altbilgide "Sent by … using Minuvo", onay metni sürümü ve kötüye kullanım bildirme linki var.
  - SMTP için `nodemailer` kullanılıyor (DECISIONS §4'e eklendi). Uzak sunucularda STARTTLS zorunlu.
  - Limitler: kullanıcı başına saatte 10, günde 50; oturum başına en fazla 3 gönderim.
  - Gönderim kaydında alıcılar yalnızca HMAC özeti olarak duruyor; gövde saklanmıyor.
- **Hedefler:** `POST/GET/DELETE /api/destinations`.
  - Slack webhook URL'si yalnızca `hooks.slack.com/services/…` olabiliyor.
  - URL'ler şifreli saklanıyor ve maskeli gösteriliyor.
  - Webhook secret'ı yalnızca bir kez gösteriliyor.
- **Teslimat:**
  - Birincil `notes.ready` geldiğinde `autoSend` açıksa otomatik gönderiliyor (not sürümü başına bir kez). Manuel gönderim: `POST /api/sessions/:id/share`.
  - Slack mesajı Block Kit ile oluşturuluyor; transkript içermiyor. Limitler: section 3.000, header 150 karakter (docs.slack.dev'de kontrol edildi, kaynaklar PR'da). `<!channel>` gibi etiketlemeler kaçışlanıyor.
  - Webhook istekleri `X-Minuvo-Signature: sha256=HMAC(secret, timestamp.body)` ile imzalanıyor. Doğrulama rehberi `docs/webhooks.md`'de.
  - Zaman aşımı 5 sn. Tekrar denemeler 1 sn, 5 sn ve 30 sn sonra yapılıyor. 4xx'te tekrar yok (429 hariç), yönlendirme takip edilmiyor.
- **SSRF koruması:**
  - Yalnızca https kabul ediliyor.
  - DNS çözülüyor; özel, loopback, link-local, metadata (169.254.169.254) ve IPv6 karşılıkları engelleniyor.
  - Bağlantı doğrulanan IP'ye sabitleniyor, böylece DNS rebinding işe yaramıyor.

**Testler:** #9 dalında `npm ci`, `npm test`, typecheck ve build yeşil (son sayılar en alttaki "Son doğrulama" bölümünde). Testlerde gerçek ağ yok: sahte SMTP ve sahte HTTP sunucuları kullanıldı, DNS enjekte edildi.

**İnceleme:** İlk tur 2 önemli, 4 küçük bulgu ve 4 not verdi. Hepsi düzeltildi; ikinci tur CLEAN. Kalan küçük maddeler de kapatıldı.
1. **Teslimatlar ortak iş kuyruğunu tıkıyordu.** Cevap vermeyen 10 webhook, herkesin Notion ve e-posta işlerini dakikalarca bekletebiliyordu. Kararım: Slack/webhook teslimatları ayrı bir kuyrukta çalışıyor (4 yuva, kullanıcı başına en fazla 2). Fazlası reddedilmiyor, bekliyor; kullanıcı başına toplam en fazla 30 teslimat bekleyebiliyor.
2. **SMTP'de STARTTLS zorunlu değildi.** Ağdaki biri SMTP parolasını ve toplantı notlarını açık metin olarak okuyabilirdi. Düzeltme: `requireTLS` açıldı.
3. **Diğer düzeltmeler:**
   - Yeniden başlatmada yarım kalan gönderim kayıtları artık temizleniyor.
   - DNS süresi de zaman aşımına dahil.
   - Slack yedek metni kaçışlanıyor.
   - Eksik IPv6 aralıkları eklendi.
   - Bozuk `SMTP_URL` artık sunucuyu düşürmüyor, yalnızca e-postayı kapatıyor.

## Verdiğim kararlar ve gerekçeleri
- **Node 22 kurulumu.** Makinede yalnızca Node 18 ve 20 vardı. Proje Node ≥ 22.13 istiyor (`node:sqlite`); main dalında bile `npm test` Node 20'de 27 dosyada kırılıyordu. Ücretsiz ve geri alınabilir olduğu için `nvm install 22` ile v22.23.5'i kurdum. Varsayılan Node değişmedi (nvm default hâlâ 18). Testleri sen de çalıştıracaksan: `nvm use 22`.
- **Sözleşmeleri ben yazdım.** Ekipte architect yoktu; ARCHITECTURE §18 ve §19'u lider olarak ben yazdım. Uygulamada ortaya çıkan farklar §18.9 ve §19.8'de.
- **Sağlayıcı adları `notion` ve `google-docs`.** İleride Google Takvim ayrı bir sağlayıcı satırı ve ayrı bir onay ekranı olacak; izinler hiç birleştirilmiyor.
- **WS bildirimi yalnızca v3'te.** `export.job` mesajı v3 soketlere gidiyor; web uygulaması (v2) durumu GET ile sorguluyor. Böylece frontend'in exhaustive switch'i bozulmadı.
- **Webhook konfigürasyonu.** Sağlayıcı adresleri env'den değil, yalnızca test kodundan değiştirilebiliyor. Webhook testlerindeki "loopback'e izin ver" seçeneği de sadece koddan açılabiliyor; reviewer bunu onayladı.
- **E-posta alıcıları.** Tek bir e-posta gidiyor ve tüm alıcılar `To:` satırında, yani alıcılar birbirini görüyor. Toplantı katılımcıları için olağan bir durum; gizlilik metni #11'de bunu kapsamalı.
- **E-posta mesajı tek paragraf.** Satır sonu içeremiyor; kabul kriterindeki "message içinde \r\n reddedilsin" maddesi bunu gerektiriyor.
- **Otomatik gönderim dili.** Yalnızca dili boş olan ya da birincil not diliyle aynı olan hedeflere gidiyor; diğer diller manuel gönderiliyor.

## Açık kalanlar
- **`/.env.example` güncellenmedi.** Ajanların ve benim bu dosyaya yazma iznim yok (izin kuralı engelledi, etrafından dolaşmadım). Yapılacak: `cp docs/env.example .env.example`, ardından commit. Yeni değişkenler:
  - `TOKEN_ENCRYPTION_KEY`, `OAUTH_REDIRECT_BASE_URL`
  - `NOTION_CLIENT_ID/SECRET`, `GOOGLE_OAUTH_CLIENT_ID/SECRET`
  - `SMTP_URL`, `EMAIL_FROM`
  - `EMAIL_RATE_LIMIT_PER_HOUR/DAY`
- **Gerçek hesaplarla deneme yapılmadı.** Gerçek anahtar olmadığı için Notion ve Google OAuth, HTML'in gerçekten Google Doc'a dönüşmesi, gerçek SMTP, Slack ve webhook alıcısı denenmedi. Tüm testler sahte sunucularla.
- **Google `drive.file` doğrulaması.** Bu iznin Google'daki OAuth doğrulama kategorisi kamuya açılmadan önce kontrol edilmeli. Test modunda yalnızca eklediğin test kullanıcıları bağlanabilir.
- **Henüz olmayan sayfalar.** Callback'in yönlendirdiği `/app/integrations` sayfası, e-postadaki `/report-misuse` linki ve `/app/sessions/<id>` hedefi yok; bunlar frontend ve #11 işi.
- **Tek süreç sınırı.** OAuth state'i ve bazı limitler bellekte tutuluyor, bu yüzden sistem tek sunucu sürecinde çalışıyor. Birden fazla sunucu için #11'de paylaşılan depo gerekecek.
- **#11 için notlar:**
  - Gönderim sağlayıcısı (SES, Postmark, Resend…).
  - SPF, DKIM ve DMARC.
  - Gizlilik metni.
  - Kötüye kullanım: bir hesap günde 50 × 20 e-posta gönderebiliyor; kayıt sınırlaması gerekli.
- **Diğer:**
  - Notion sayfasında "key moments" bölümü yok (#10 henüz yok).
  - E-posta metinleri yalnızca tr/en; diğer diller İngilizce etiketle gidiyor.

## `.env`'e girmen gereken anahtarlar (adım adım)
Önce `.env.example`'ı güncelle (yukarıda). Sonra `.env`'e şunları ekle. Hiçbiri para gerektirmiyor.

### 1. TOKEN_ENCRYPTION_KEY (zorunlu, kendin üretirsin)
```
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```
Çıkan değeri `TOKEN_ENCRYPTION_KEY=` satırına yaz. Bu anahtar kaybolur veya değişirse kayıtlı tüm bağlantılar okunamaz; kullanıcıların yeniden bağlanması gerekir. Yedeğini güvenli bir yerde tut.
`OAUTH_REDIRECT_BASE_URL=http://localhost:8787` (yerelde böyle kalabilir).

### 2. Notion (NOTION_CLIENT_ID, NOTION_CLIENT_SECRET)
1. https://www.notion.so/profile/integrations adresine git ve "New integration" de.
2. Tip olarak **Public** seç. OAuth sadece public integration'da var.
3. İstenen bilgileri doldur: şirket adı, web sitesi, gizlilik ve kullanım şartları linki, destek e-postası. Geliştirme için kendi bilgilerin yeterli.
4. **Redirect URI** alanına tam olarak şunu yaz: `http://localhost:8787/api/integrations/notion/callback`
5. Capabilities: "Read content" (paylaşılan ilk sayfayı bulmak için) ve "Insert content" açık olsun.
6. Kaydet. "Configuration" sekmesindeki **OAuth Client ID** değerini `NOTION_CLIENT_ID`'ye, **OAuth Client Secret** değerini `NOTION_CLIENT_SECRET`'a yaz.
7. Deneme: uygulamada Notion'a bağlanırken izin ekranında bir sayfa seç. Dışa aktarma o sayfanın altına yeni bir sayfa oluşturur.

### 3. Google Docs (GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET)
1. https://console.cloud.google.com adresinde yeni bir proje oluştur (ör. "Minuvo Dev").
2. "APIs & Services → Library" altında **Google Drive API**'yi bul ve "Enable" de.
3. "Google Auth Platform" (eski adıyla OAuth consent screen) ayarları:
   - Uygulama adı ve destek e-postası.
   - Audience: **External**, durum: **Testing**.
   - "Test users" listesine kendi Google hesabını ekle.
4. "Data access" altında scope olarak `https://www.googleapis.com/auth/drive.file` ekle.
5. "Clients → Create client" ile client oluştur:
   - Tip: **Web application**.
   - "Authorized redirect URIs" alanına tam olarak şunu yaz: `http://localhost:8787/api/integrations/google-docs/callback`
6. Çıkan **Client ID** değerini `GOOGLE_OAUTH_CLIENT_ID`'ye, **Client secret** değerini `GOOGLE_OAUTH_CLIENT_SECRET`'a yaz.

Test modunda yalnızca eklediğin test kullanıcıları bağlanabilir. Kamuya açmadan önce Google'ın uygulama doğrulaması gerekir (#11).

### 4. E-posta (isteğe bağlı: SMTP_URL, EMAIL_FROM)
- `SMTP_URL=smtp://kullanici:parola@smtp.saglayici.com:587`. Uzak sunucularda STARTTLS zorunlu. Parolada özel karakter varsa URL-encode et.
- `EMAIL_FROM="Minuvo <notlar@alanadin.com>"`
- Geliştirmede ücretsiz bir test SMTP'si (ör. Mailtrap) ya da kendi sağlayıcının SMTP bilgileri kullanılabilir. Kalıcı sağlayıcı seçimi #11'e bırakıldı, çünkü para gerektirebilir.
- Slack ve webhook için `.env` gerekmiyor. Webhook URL'leri kullanıcılar tarafından uygulama içinden ekleniyor.

## Son doğrulama
Bu bölüm en son çalıştırmanın sonuçlarıdır (Node 22.23.5).
- `feat/8-oauth-integrations` (son commit `f536c10`): `npm ci`, `npm test` (127 dosya, 1953 test), `npm run typecheck`, `npm run build` yeşil.
- `feat/9-share` (son commit `51266e1`, artı bu rapor ve doküman commit'i): `npm ci`, `npm test` (134 dosya, 2205 test), `npm run typecheck`, `npm run build` yeşil. `npm audit --omit=dev` 0 açık gösteriyor.
- Main'deki 1826 testten bu yana 379 yeni test eklendi. Hepsi ağsız çalışıyor.
- Reviewer'ın son kararı iki issue için de **CLEAN**.
- Reviewer'ın son kontrolden kalan küçük notu açık bırakıldı, §19.8'de "Known gap" olarak kayıtlı:
  - Sorun: Notlar, kuyrukta bekleyen bir otomatik teslimat sırasında yeniden üretilirse alıcı yeni sürümü iki kez alabilir.
  - Etkisi: Engelleyici değil. Yalnızca aynı içeriğin çift gönderimine yol açıyor; güvenlik etkisi yok.
  - Neden şimdi yapılmadı: Haftalık limiti korumak için tek bir küçük düzeltme için yeni ajan açmadım.

## Sabah yapman gerekenler
1. `cp docs/env.example .env.example` komutunu çalıştır ve commit'le.
2. Yukarıdaki adımlarla `.env`'e anahtarları gir.
3. İki dalı incele.
4. PR'ları aç. Açıklamalar `docs/PR-8.md` ve `docs/PR-9.md`'de hazır. #9'un PR'ı `feat/8-oauth-integrations`'ı hedef almalı ya da #8 birleştikten sonra açılmalı.
5. Testleri Node 22 ile çalıştır: `nvm use 22`.
