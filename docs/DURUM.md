# Proje Durumu — P01 / Minuvo

Son güncelleme 2026-12-13. main = 9ec9bd0.

- Kapalı issue'lar: #1–#18 hepsi kapalı. Bu dönemde (2026-11-29'dan beri) merge edilen PR'lar: ekip PR'ları #19–#23 (eklenti, hesaplar, export, onay), #24 (yeni tasarım), #25 ve #30 (konuşmacı ayrımı #4), #26 (package-lock düzeltmesi), #27 (pdfjs-dist 6.x), #28 (#8 Notion/Google), #29 (#9 paylaşım), #31 (#13 eşleştirme + gerçek giriş), #32 (#14 konuşmacılar arayüzde, UB-07 testi), #33 (#6 veritabanı), #34 (#11 canlıya hazırlık), #35–#37 (test düzeltmesi, #15 geçmiş toplantılar, #10 notlar/diller).
- UB-07 kapandı (yapısal düzeltme + `TranscriptStream` ResizeObserver testi).
- Açık kalanlar: #4 gerçek konuşmacı ayrımı ölçümü yapılmadı (`DIARIZATION=false`); #3'te platform betikleri ve gerçek isim eşleme eksik (ARCHITECTURE §16.4); #7–#10 ve onay (consent) için web arayüzü bağlantısı yok; `/app/integrations`, `/app/sessions/<id>`, `/report-misuse` sayfaları yok; #11 lansman kontrol listesi (DEPLOY.md §12) kullanıcı onayı bekliyor; `GET /api/sessions/:id/segments` ekleniyor.
- Gerçek servis testleri (mikrofon, Meet/Teams/Zoom) henüz yapılmadı.

## Önceki kayıtlar

Son güncelleme 2026-11-29. Dal `yeni-tasarim` (push yok). Kaldığımız yer aşağıda.

## Faz: Minuvo frontend yeniden tasarımı (devam ediyor)

- Spec: `docs/superpowers/specs/2026-11-29-minuvo-frontend-design.md` (onaylı, §13 landing revizyonu dahil). Plan: `docs/superpowers/plans/2026-11-29-minuvo-frontend.md`. Stil kilidi: `.tastemaker/style-lock.md` (yön C, Ember Glass).
- Bitti: Task 1–11 (altyapı, demo hesaplar ve build guard, toplantı sağlayıcısı, UI kit, giriş/kayıt, uygulama kabuğu, kurulum, canlı ekran, bitiş/notlar, landing v2 three.js laptop sahnesi). Task 3 (auth sözleşmesi §14 + `docs/issues/auth-backend.md` taslağı, GitHub'a açılmadı).
- Doğrulama: `npm test` 905/905, `npm run typecheck` ve `npm run build` yeşil (2026-11-29).
- Kalan: Task 12 (yeni e2e akışı + 390/1440 ekran görüntüleri, eski `tests/e2e/explore.e2e.ts` değişecek), Task 13 (her ekran `critique-screen` ≥ 8/10), Task 14 (kod incelemesi, README).
- Kullanıcı geri bildirimi (2026-11-29 gece), yarın ilk iş:
  1. Localhost'ta gördüğü sayfa, ekip üyelerinin headless ekran görüntülerine benzemiyor; bir şey doğru çalışmıyor. Önce `npm run dev` ile açıp gerçek tarayıcıda (konsol hataları, WebGL, sayfa sayfa) neyin farklı olduğu teşhis edilecek. Olası neden: sunucu landing v2 yarım haldeyken açılmıştı; ayrıca gerçek GPU'da hiç denenmedi.
  2. Renkler daha açık olacak: stil kilidi (koyu "Ember Glass") yeniden ele alınacak, tastemaker ile açık bir palet üretilip kullanıcıya gösterilecek.
- Bilinen notlar: landing laptopu referans kadar gerçekçi değil (tuş ızgarası, çerçeve); gerçek GPU'da görsel kontrol yapılmadı. Backend'e dokunulmadı. Çalıştırma: `npm run dev` → http://localhost:5173 (mock mod).

---


Son güncelleme 2026-11-24. "Frontend Yenileme + Akıllı Notlar" fazı tamamlandı (dal `feat/notes-redesign`, push yapılmadı).

## Faz: Frontend Yenileme + Akıllı Notlar (2026-11-23/24)

- **Tasarım:** Ana referans Granola, ikincil Linear ve Vercel. Brief `docs/DESIGN-BRIEF.md`, referans görüntüleri `data/ui-research/` altında. Geist ve Literata fontları uygulamayla birlikte sunuluyor. Sistem/Açık/Koyu tema seçici eklendi. A/A+/A++ kontrolü, state'i, metinleri ve testleriyle birlikte kaldırıldı.
- **Akıllı toplantı notları (protokol v2):** `docs/ARCHITECTURE.md` §12 ve `docs/DECISIONS.md` §5'te. Yöntem hibrit:
  - Toplantı sırasında Haiku 5.5 en fazla 3 dakikada bir canlı taslak çıkarıyor (`LIVE_NOTES=true`).
  - Bitişte Opus 5.5 son notları yazıyor: özet, öne çıkanlar, kararlar, takip işleri (kim/ne/ne zaman) ve açık sorular.
  - Ek dil Haiku çevirisiyle üretiliyor.
  - Notlar `.md` olarak indirilebiliyor.
- **Not dili ve maliyet:** Not dili kurulumda seçiliyor: konuşma dili, çeviri dili ya da ikisi. Varsayılan Türkçe; dil çiftinde Türkçe yoksa çeviri dili. 60 dakikalık toplantıda notların tahmini maliyeti ≈ $0,22 (eskisi ≈ $0,34), toplantının tamamı ≈ $0,37.
- **Uyumluluk:** Eski oturumlardaki `summary.json` okunmaya devam ediyor; `/summary` uçları kaldırıldı.
- **Doğrulama (dc8d596):** `npm test` 59 dosyada 889 test geçti; `npm run typecheck` ve `npm run build` yeşil. Testler mock modda koştu, ücretli API çağrısı yapılmadı.
- **E2E:** `tests/e2e/explore.e2e.ts` sistem Chrome'u ve mock modu kullanıyor. Koşu 1440, 390 ve 320 px'te, açık ve koyu temada yapıldı. Konsol ya da ağ hatası görülmedi. Ekran görüntüleri `data/ui-review/baseline/` altında.
- **Kod incelemesi:** Kritik bulgu yok. Major ve minor bulguların hepsi düzeltildi ve tekrar incelendi.
- **UI-BUGS:** UB-01–UB-06 ve UB-08–UB-10 kapalı (closed, verified).

### Bilinen küçük sorun
- **UB-07:** 390 px'te canlı otomatik takip sırasında alttaki dock, son transkript satırının ≈ 21 px'ini örtüyor. Elle en alta kaydırınca örtüşme kalmıyor. İki düzeltme denemesi başarısız oldu ve kullanıcı kararıyla ertelendi.
  - Önerilen düzeltme: canlı ekranda transkript kaydırma alanına `padding-bottom = dock yüksekliği + güvenli boşluk` vermek ve otomatik takibin hedefini bu alanın sonuna ayarlamak.
  - Doğrulama: e2e'deki `assertDockClear` kontrolü.

### Bekleyen kullanıcı onayları
- SN6 için gerçek anahtarla notlar değerlendirmesi yapılmadı. Tahmini maliyeti ≈ $0,15; çalıştırmak kullanıcı onayı gerektiriyor (`speech/scripts/notes-eval.ts`).

---

## Önceki faz (2026-11-20)

## Özet

- Claude devrindeki **41 dosya, 630 test** yeniden çalıştırıldı ve geçti. Son birleşik koşuda **42 dosya, 661 test** geçti. Yerel soket testleri onaylanan izinle çalıştırıldı.
- `npm run typecheck` beş workspace’te, `npm run build` production derlemesinde ve `git diff --check` değişikliklerde geçti. Doğrulama Node.js 20.20.1 ve npm 10.8.2 ile yapıldı.
- Codex CLI 0.171.0 proje katmanını ve üç alt ajan sınırını yükledi. Liderin `gpt-6.2-sol` / `high` ayarı etkin turn kaydından doğrulandı. Altı uzman rolü proje TOML dosyalarında tanımlı. Bu oturumda gerçek görevler yerleşik spawn ve mesaj araçları üzerinden, görev bazlı model ve effort ile yürütüldü.
- Chrome dev ve production başlangıçlarında sentetik mikrofon gerçek AudioWorklet’e bağlandı. Her iki modda 3.200 baytlık PCM kareleri yaklaşık 100 ms aralıkla gönderildi. Tarayıcıda mock altyazı ve özet görüntülendi, REST üzerinden indirmeler alındı.

## Kullanıcı kararları
- STT servisi: **Soniox** (`stt-rt-v6`) onaylandı. Kullanıcı bakiye yükleyecek.
- `.env.example` lider tarafından `docs/env.example`'dan kopyalandı (kullanıcı onayıyla); izin kuralı değişmedi.
- Kullanıcı `SONIOX_API_KEY` ve `ANTHROPIC_API_KEY` değerlerini yerel `.env` dosyasına girdi. Uygulama yükleyicisi ikisini de okudu. Dosya `600` izinli ve Git tarafından yok sayılıyor. `MOCK_MODE=true`.

## Tamamlanan görevler

| Sahip | Sonuç | Doğrulama |
|---|---|---|
| Architect | K1 için `shared/tsconfig.json` kütüphanelerine `DOM` eklendi | Typecheck geçti |
| QA Engineer | Q1/Q2, `tests/` üzerinden gerçek yerel HTTP/WS ve mock sağlayıcılar. PCM, altyazı, çeviri, özet, indirme, replay, hata, retry, resume ve grace expiry | 6 entegrasyon testi. Mock `pipelineMs` < 3 s |
| Code Reviewer | Sözleşme, hata yönetimi, kaynak yaşam döngüsü ve Git geçmişinde olası anahtar sızıntısı incelendi | İşaretlenen eşleşmeler test fixture’larındaydı. Uygulama bulguları ilgili uzmanlara verildi |
| Backend Developer | Başlangıçta kopan soket, shutdown kabulü ve STT bağlantı temizliği, eşzamanlı pause/resume/end, başarısız yazım onarımı, kapanış nedeni ve özel portta loopback origin | 227 test |
| Frontend Developer | Geciken izinlerde capture temizliği, eşzamanlı sekme paylaşımı, başlangıç iptali ve bağlantı kopunca Stop isteğinin yeniden iletilmesi | 246 test |
| Speech Engineer | Anthropic SDK debug loglaması iki adaptörde kapatıldı | 182 test, iki sentetik HTTP hata regresyonu |
| Lead Orchestrator | [README](../README.md), workspace lockfile ve kilitli Vite/Vitest sürümlerine göre Node çalışma zamanı koşulu | Birleşik test, typecheck, build ve Chrome smoke geçti |

## Devam edenler

- Kullanıcı isteğiyle yerel sunucular kapatıldı. Yeniden başlatmak için [README](../README.md) içindeki yerel çalıştırma adımlarını kullanın. Aktif alt ajan görevi yok.

## Arayüz yenilemesi

- UI-01 Frontend Developer, UI-02 QA Engineer ve UI-03 Code Reviewer görevleri tamamlandı. Lider, ajan kullanım sınırı sonrasında son build ve tarayıcı doğrulamasını tamamladı.
- Başlangıçta Türkçe kurulum, konuşulan dil ve çeviri dili, iki yönlü çeviri, ses kaynakları ve seçime bağlı izin açıklamaları sunuluyor. Canlı dökümde orijinal ve çeviri masaüstünde yan yana, küçük ekranda aynı satır içinde alt alta. Oturum sonunda döküm, özet, kararlar ve takip işleri ayrıldı.
- Açık/koyu temalar, belirgin klavye odağı, ekran okuyucu durum bildirimleri ve sağdan sola metin desteği gözden geçirildi. İnceleme sonrası kontrol kenarlığı kontrastı, 320 px genişlikte dil adları, kesilmiş çeviri durumu ve kapanış sırasında geçersiz yeniden deneme eylemi düzeltildi. Tarayıcı simgesi eklendi ve BV-01 favicon 404 kapandı.
- Frontend **246 test**, tam paket **42 dosyada 661 test**, beş workspace typecheck ve production build geçti. Backend ve ortak protokol diff’leri yenileme öncesiyle aynı.
- Chrome 157’de son production build, yerel mock backend ile 1440 px masaüstü ve 390 px mobil genişlikte açık ve koyu temada geçti. 320 px kurulumda yatay taşma yok ve en uzun dil adları sığıyor. Klavye odağı, dil değiştirme, iki yönlü altyazı, mikrofon mute ile PCM farkı, sentetik sekme sesi, izin reddi ve yeniden paylaşım, geciken izin iptali, özet, indirme ve yeni oturum doğrulandı. Tarayıcı konsolunda hata yok.
- Kurulum, canlı çeviri, mobil koyu tema ve özet ekran görüntüleri yerel `data/ui-review/` klasöründe.

## Canlı API ön kontrolü

- Etkin lider `gpt-6.2-sol` / `high`. Sağlayıcı fabrikası ağ çağrısı olmadan Soniox STT v6, Haiku 5.5 ve Opus 5.5 canlı adaptörlerini seçebildi. Çalışan yerel uygulamada üç sağlayıcı da mock.
- Kullanıcının eklediği iki anahtarın birebir eşleşmesi için 191 çalışma dosyası ve 222 Git blob’u tarandı. Eşleşme, takip edilen özel `.env` dosyası veya Git geçmişinde özel `.env` yolu bulunmadı. Değerler çıktıya verilmedi.
- Ön kontrolün ardından `npm test` 42 dosya, 661 test geçti. Typecheck ve build başarılı.
- Kullanıcı tek ücretli oturumu 0,06 USD tahmini bütçe ve belirtilen çağrı sınırlarıyla onayladı. Sonuç aşağıda.

## Canlı API doğrulaması

20 Kasım 2026’da izole bir localhost oturumunda production build ve gerçek Chrome AudioWorklet kullanıldı. Ses kaynağı tek sentetik cümleydi. Tarayıcıdan 4,50 saniye PCM gönderildi.

| Sağlayıcı | Gerçek kullanım | Liste fiyatı tahmini |
|---|---|---|
| Soniox STT v6 | 1 WebSocket bağlantısı, açılış denemesi dahil 5,00 s, 1 final transkript | ≈ 0,00017 USD, süre üzerinden |
| Claude Haiku 5.5 | 1 HTTP 200, 148 giriş ve 31 çıkış tokenı | ≈ 0,00003 USD |
| Claude Opus 5.5 | 1 HTTP 200, 1.070 giriş ve 221 çıkış tokenı, 2.048 çıkış sınırı | ≈ 0,00870 USD |

- Tahmini toplam 0,00890 USD. Anthropic hesabı yanıtların bildirdiği token kullanımından, Soniox hesabı bağlantı süresi ve yaklaşık tarife üzerinden hesaplandı. Kesin hesap bakiyesi farkı ölçülmedi. Ücretli istek tekrarına veya model fallback’ine izin verilmedi. [Soniox fiyatları](https://soniox.com/pricing) · [Anthropic fiyatları](https://platform.claude.com/docs/en/about-claude/pricing)
- Transkript “We agreed to review the draft on Friday.” Çeviri “Taslağı cuma günü gözden geçirmeyi kararlaştırdık.” Opus özeti cuma günü taslağın incelenmesi kararını ve aksiyonunu içerdi, sorumlu kişi belirtilmedi. Yapılandırılmış özet tarayıcıda görüntülendi. Oturum tamamlandı ve Markdown/TXT transkriptleri ile Markdown özetinin indirmeleri HTTP 200 döndürdü.
- Tarayıcıda son sesli PCM bloğu ile çevirinin ilk görünümü arası yaklaşık **1,62 s**, tamamlanmış çeviri için **1,97 s**. Bu örnekte **≤ 3 s** hedefi karşılandı. Zaman damgaları AudioWorklet PCM blokları ve tarayıcıdaki görünür metnin çizim karelerinden alındı. Backend ayrı olarak 2,25 s pipeline gecikmesi raporladı.
- Canlı koşuda sağlayıcı, uygulama veya WebSocket hatası oluşmadı. Başlangıçta önceden bilinen favicon 404 görüldü. Timeout, rate limit, bağlantı kopması ve yeniden bağlanma canlıda tetiklenmedi. Bunların kapsamı mock testleridir.
- Canlı koşu sonrasında 42 dosyada 661 mock test, beş workspace’te typecheck ve production build geçti. Normal localhost uygulaması mock modda çalışıyor.

## Kalan doğrulamalar

1. Fiziksel mikrofon, gerçek Meet sekmesinin sesi ve macOS paylaşım seçicisi manuel doğrulama bekliyor. Chrome smoke testinde sentetik ses ve emüle mobil görünüm kullanıldı.
2. Canlı akış ve gecikme tek sentetik örnekle doğrulandı. Gerçek toplantı sesinde, farklı dillerde ve uzun oturumlarda gecikme ölçülmedi.

## Bilinen küçük notlar (hata değil)
- Mock STT yeniden bağlanınca senaryo metni baştan başlıyor (zaman çizelgesi doğru).
- Resume token sayfa yenilenince kaybolur (MVP kararı).
- UI metinleri İngilizce; Türkçe istenirse `frontend/src/ui/messages.ts` tek nokta.
- Özet zaman aşımı otomatik denenmiyor; kullanıcı "Retry summary" ile tekrarlar.

## Çalışma kuralları

Codex görev atamaları ve dosya sahipliği için [AGENTS.md](../AGENTS.md). Kök workspace bağımlılık değişikliklerini lider sıraya alır. Yerel `.env` içeriğine erişilmez.
