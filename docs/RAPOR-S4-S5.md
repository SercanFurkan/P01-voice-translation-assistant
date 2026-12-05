# Rapor: #10 [S4] ve #15 [S5] (2026-12-05)

İki iş paralel yürütüldü, ikisi de `fix/usage-test-date` dalının üstünde ayrı worktree'lerde:

| İş | Worktree | Dal | Durum |
|---|---|---|---|
| Hazırlık (kırık test) | ana klasör | `fix/usage-test-date` | bitti, 1 commit |
| #10 Notlar ve diller | `../p01-s4` | `feat/10-notes-languages` | bitti, inceleme onaylı, 27 commit |
| #15 Geçmiş toplantılar ekranı | `../p01-s5` | `feat/15-past-meetings` | bitti, inceleme + QA onaylı, 14 commit |

Hiçbir dal push edilmedi, GitHub'da hiçbir şey değiştirilmedi. Worktree'ler silinmedi.
PR açıklamaları: `../p01-s4/docs/PR-10.md` ("Closes #10"), `../p01-s5/docs/PR-15.md` ("Closes #15"). İkisi de
`fix/usage-test-date` dalına dayandığını ve önce o dalın birleştirilmesi gerektiğini yazıyor.

## 0. Hazırlık
- **Ortam:** makinedeki varsayılan `node` v20 (Homebrew). Proje `node:sqlite` için Node ≥ 22.13 istiyor; v20 ile test
  takımının çoğu düşüyor. Tüm işler nvm'deki **Node 22.23.5** ile yapıldı
  (`export PATH=$HOME/.nvm/versions/node/v22.23.5/bin:$PATH`). Komutları siz çalıştırırken de Node 22 kullanın.
- **Kırık test:** `backend/test/usage-recording.test.ts`, `usage_sessions.day` için sabit `'2026-12-04'` bekliyordu.
  Kod bu günü oturumun gerçek saatle başladığı anın UTC gününden (`utcDay(session.startedAt)`) alıyor. Test artık
  beklenen günü aynı kuralla hesaplıyor. Testlerdeki diğer `2026-12-` tarihleri sahte saatle (`T0`, `T_START`) çalıştığı
  için güne bağlı değil, onlara dokunulmadı.
- **Sonuç:** 192 dosya / 3147 test yeşil, typecheck yeşil. Commit `57ce8de`.

## 1. Ekip ve model seçimi
| Ajan | Rol | Model / effort | İş |
|---|---|---|---|
| s4 | backend-developer | sonnet / high | #10 |
| s5 | frontend-developer | sonnet / medium | #15 |
| reviewer | code-reviewer | opus / high | #15 incelemesi (2 tur) |
| reviewer10 | code-reviewer | opus / high | #10 incelemesi (2 tur). İlk reviewer kapatıldıktan sonra geri çağrılamadığı için yeniden başlatıldı |
| qa | qa-engineer | sonnet / medium | #15 ekran görüntüleri ve puanlama (2 tur) |

Aynı anda en fazla 3 ajan çalıştı. Hiçbir ajan aynı görevde iki kez başarısız olmadı, model yükseltmesi gerekmedi.
s4 bir kez kullanım limitine takıldı. Limit sıfırlanınca kaldığı yerden devam etti; işin hiçbir kısmı tekrarlanmadı.
Tüm ajanlar kapatıldı.

## 2. #10: Ek hedef diller, sözlük, önemli anlar, yer imleri
**Ne yapıldı.** Dört parça sırayla ve her biri ayrı küçük commit'lerle yapıldı (ayrıntı `PR-10.md`, sözleşme ARCHITECTURE §22):
1. **Ek hedef diller (en fazla 2):**
   - Her final cümle ek dillere de çevriliyor.
   - Birincil ve ek dil işlerinin ayrı bütçeleri var: ek diller birincilden slot almıyor ve ancak bekleyen birincil
     yokken başlıyor.
   - Toplantı bitişinde ek dillere sadece 1,5 sn tanınıyor.
   - Dışa aktarmada her ek dil için `> (de) …` satırı var.
2. **Sözlük:**
   - Kullanıcıya ait; REST uçları ve CSV içe/dışa aktarma var. CSV Excel için BOM ile başlıyor ve formüllere karşı
     kaçışlı.
   - Türkçe duyarlı eşleştirme yapılıyor ("İstanbul"/"istanbul", "PR'ı").
   - Eşleşen girdiler çevirmen ve not istemine sınırlandırılmış bir veri bloğu olarak gidiyor. Eşleşme yoksa istek
     bayt bayt aynı kalıyor.
   - Terimler Soniox'a `context.terms` olarak gidiyor. Sözlük yoksa başlangıç mesajı değişmiyor.
3. **Önemli anlar:**
   - Notlarda zaman çizelgesi var (final ≤ 15, canlı ≤ 8).
   - Zamanı model değil kod, ilk kaynak cümleden hesaplıyor.
   - Markdown/TXT'de "Önemli anlar" / "Key moments" bölümü çıkıyor; eski notlar eskisi gibi görünüyor.
4. **Yer imleri:**
   - v3 `moment.mark` mesajına `moment.added` ile cevap veriliyor.
   - SQLite'ta saklanıyor, REST uçları var. Oturum başına 100, saniyede 1 sınırı uygulanıyor.
   - Her yer imi notlarda tam bir `[bookmark]` anı oluyor.
   - Toplantı silme, hesap silme ve süre dolumu ile siliniyor; hesap dışa aktarmasında yer alıyor.

**Testler.** 215 dosya / **3508 test** yeşil (başlangıç 3147, +361). `npm ci`, `npm test`, `npm run typecheck` ve
`npm run build` yeşil. Testlerde ağ ya da gerçek API çağrısı yok. Frontend ve extension'a dokunulmadı.

**İnceleme bulguları ve düzeltmeleri.**
- **1. tur: 1 kritik, 0 major, 7 minor, 5 nit.**
  - **Kritik:** Ek dil işleri, aynı anda yapılabilen çevirilerin birini hariç hepsini tutabiliyordu. Bu durumda
    birincil çeviriler tek slotta sıra bekliyordu. "Birincil hiç beklemez" adlı test aslında yalnızca sırayı
    kanıtlıyordu, 2 ek dilli gecikme testi de yük olmadığı için kendiliğinden geçiyordu.
  - **Kritik bulgunun düzeltmesi:** Ayrı bütçeler kuruldu. Yeni gecikme testinde ek diller yavaşken art arda 5 cümle
    gönderiliyor. Eski kuyrukta bu test ≈ 3,2 sn ile kırılıyor, yenisinde ≈ 1,6 sn. Reviewer bunu ayrıca bağımsız bir
    simülasyonla doğruladı.
  - **Minor:**
    - Sözlük eşleşmesi önemli anların metnini kapsamıyordu.
    - Çok kelimeli bir terim iki ayrı metin sınırında eşleşiyordu.
    - CSV'de BOM yoktu.
    - Toplantı bitişinde ek diller notları geciktirebiliyordu.
    - v2 istemciye ek dil notları sızabiliyordu. Bunu düzeltirken gerçek bir hata da bulundu: yeniden bağlanmada
      oturumun anlık görüntüsü, sunucu oturum ayarlarını bilmeden gönderiliyordu.
    - Gizlilik dokümanı eksikti.
  - **Nit:**
    - CSV kaçışında tek tırnakla başlayan değerler kayboluyordu.
    - Görünmez karakterler kaçış kodu yerine düz yazılmıştı.
    - Birleşen anların kaynak sırası yanlıştı.
    - Bir zamanlama testi yük altında düşebiliyordu.
    - Origin kontrolü kaynak aramasından sonra yapılıyordu.
  - **Yapılmayan:** Yer imi silinmesi açık ekrana anlık bildirilmiyor. Bu dokümana yazıldı; bildirim eklemek protokol
    değişikliği gerektirir.
- **2. tur: onay** (`6f7392d`).

## 3. #15: Geçmiş toplantılar ekranı
**Ne yapıldı.** Yalnızca `frontend/` ve `docs/` değişti:
- `/app/meetings` sayfası:
  - Liste ve "Load more" sayfalama var.
  - Tarih ve dil filtreleri var; 390 px'te bunlar açılır bir "Filters" bölümünde.
  - Arama sonuçlarında vurgulu parça ve zaman damgası gösteriliyor.
  - Yeniden adlandırma ve onaylı silme yapılabiliyor; canlı toplantıda 409 sebebi gösteriliyor.
- `/app/account` sayfası: tüm verinin dışa aktarılması ve hesap silme (şifre tekrar sorulur, açıkça onaylanır).
- Her istek için yükleniyor, boş ve hata durumu var; 503 durumunda sakin bir "burada kullanılamıyor" mesajı çıkıyor.
- Ortak `Dialog` bileşeni artık kapanınca odağı açan butona geri veriyor (önceden `<body>`'ye düşüyordu).

**Testler.** 198 dosya / **3243 test** yeşil (başlangıç 3147, +96). `npm ci`, `npm test`, `npm run typecheck` ve
`npm run build` yeşil. Production build'de demo ya da mock kodu yok.

**İnceleme bulguları ve düzeltmeleri.**
- **1. tur: 0 kritik, 2 major, 7 minor, 7 nit.**
  - **Major 1:** Tarih filtresi UTC gününe göre çalışıyor, satırlar ise yerel saatte gösteriliyordu. İstanbul'da her
    gün 00:00–03:00 arası yanlış filtreleniyordu. Artık yerel gün sınırları gönderiliyor (İstanbul saat dilimiyle
    testli).
  - **Major 2:** "a" gibi kısa bir sorgu sonsuz bir hata ve "Tekrar dene" döngüsüne giriyordu. Artık satır içi
    "en az 2 harf/rakam" uyarısı çıkıyor ve istek gönderilmiyor.
  - **Minor:**
    - Geri/ileri tuşları arama kutusunu güncellemiyordu.
    - Değişmeyen otomatik başlıkta Enter'a basınca başlık kalıcı olarak kaydediliyordu.
    - 409 hatası, sunucu mesajının metnine bakılarak ayrılıyordu.
    - Demo modda silinen hesap geri geliyordu.
    - İndirme bağlantısı erken iptal ediliyordu.
    - Silmeden sonra klavye odağı kayboluyordu.
    - Bazı testler kendiliğinden geçiyordu.
  - Nit'lerin hepsi düzeltildi.
- **2. tur: onay.** Kalan tek uç durum (1000 ve 9999 yılları) da düzeltildi.

**Ekran puanları** (QA, headless Chromium, 10 üzerinden, 10 eşit ağırlıklı ölçüt):

| Ekran | 1. tur | 2. tur (final) |
|---|---|---|
| Liste 1440 | 9,0 | 9,0 |
| Liste 390 | 7,5 | **9,0** |
| Load more | 8,5 | 8,5 |
| Arama + vurgu | 9,0 | 9,0 |
| Arama sonuç yok | 8,5 | 8,5 |
| Kısa sorgu uyarısı | 7,5 | **8,0** |
| Filtreli boş | 8,5 | 9,0 |
| Boş / hata / 503 durumları | 8,5 | 8,5 |
| Yeniden adlandırma + doğrulama hatası | 8,5 | 8,5 |
| Silme onayı | 8,0 | 9,0 |
| Hesap bölümü | 9,0 | 9,0 |
| Hesap silme onayı | 8,0 | 9,0 |

1. turda QA'nın bulduğu sorunlar:
- Diyalog kapanınca odak geri dönmüyordu.
- Kısa sorgu uyarısında eski sonuçlar ekranda kalıyordu.
- 390 px'te filtreler ilk ekranı dolduruyordu.

Üçü de düzeltildi; final turda tüm ekranlar ≥ 8. Ek kontrollerin sonuçları:
- 390 ve 1440 px'te yatay taşma yok.
- 390 px'te 44 px'in altında dokunma alanı yok.
- "istanbul" araması "İstanbul", "Istanbul" ve "ISTANBUL" geçen yerleri doğru vurguluyor.
- Konsolda hata yok, arama sorgusu loglanmıyor.

**Görüntü yolları** (`../p01-s5` içinde):
- Geliştiricinin çekimleri: `docs/screenshots/15/*.png` (28 adet, `<ekran>-<390|1440>-light.png`).
- QA çekimleri ve raporu: `docs/screenshots/15/qa/` (`QA-REPORT.md`, 1. ve 2. tur tabloları).
- Çekim scripti: `frontend/scripts/shoot-meetings.mjs`.

## 4. Verdiğim kararlar
1. **Node 22 kullanıldı.** Varsayılan v20 projeyi çalıştıramıyor.
2. **Test düzeltmesi:** Sabit tarih yerine kodun kendi kuralı (`utcDay(startedAt)`) kullanıldı. Testin saatini
   sabitlemek mümkün değildi, çünkü oturum gerçek saatle başlıyor.
3. **Yer imleri SQLite'ta** tutuluyor (görevdeki kural; #6'nın veritabanı mevcut).
4. **Soniox `context.terms` bağlandı.** Resmi dokümanla doğrulananlar:
   - üst düzey `context` nesnesi,
   - `terms` dizisi,
   - en fazla 8.000 token,
   - oturum başında bir kez gönderilmesi.

   Doğrulanamayanlar: ham WebSocket anahtar yolu ile tanıma kalitesine ve fiyata etkisi. Bunlar **"unverified"**
   olarak yazıldı (DECISIONS §10.1). Değişiklik küçük ve eklemeli olduğu için bu işe alındı. Gerçek servisle deneme
   yapılmadı, çünkü para harcatıyor ve veri gönderiyor.
5. **Kuyrukta ayrı bütçeler:** Bunun bedeli, aynı anda en fazla 5 API çağrısı yapılabilmesi (önceden 3). Birincil
   çevirinin ≤ 3 sn hedefi öncelikli tutuldu; takas ARCHITECTURE §22.1 ve DECISIONS §2'de yazılı.
6. **Koyu tema icat edilmedi.** Tasarım sistemi yalnızca açık tema ("Ember Light", `color-scheme: light`). Koyu
   sistem tercihiyle alınan görüntüler açık temadakilerle bayt bayt aynı çıktı, bu yüzden yalnızca açık tema
   dosyaları tutuldu.
7. **Tasarım skill'leri:** CLAUDE.md'de geçen `tastemaker` ve `designer-skills` (`critique-screen`) bu makinede
   kurulu değil. Yerine şunlar kullanıldı:
   - `frontend-design`
   - `taste-skill` (AI görünümü yasak listesi)
   - Vercel `web-design-guidelines`

   Puanlama QA'nın 10 ölçütlü rubriğiyle yapıldı. Efekt eklenmedi. Playwright MCP sunucusu bağlanamadı (ENOENT);
   ekran görüntüleri projede kurulu `playwright` paketiyle headless alındı.
8. **"Closes #15" kullanıldı.** Issue'nun kabul kriterlerinin hepsi karşılanıyor. Kapsamdaki "arama sonucu toplantıyı
   o cümlede açar" maddesi, backend'de eksik bir uç yüzünden yalnızca kısmen çalışıyor. Bu sınırlama PR'da açıkça
   yazılı.
9. **Arayüz metni İngilizce.** Uygulamanın arayüz dili İngilizce (`UI_LANG = 'en'`); yeni ekranlar da buna uyuyor.

## 5. Açık kalanlar / sonraki işler
- **Segment ucu (backend):** Geçmiş toplantının cümlelerini veren bir uç (`GET /api/sessions/:id/segments`) yok.
  Bu yüzden arama sonucu, toplantı aynı sekmede bitmediyse cümleye kaydıramıyor; yerine "mm:ss konumunda" notu
  gösteriliyor. Uç eklenince frontend'de `loadEnded`'e küçük bir bağlantı yeterli (ARCHITECTURE §20.16).
- **Soniox gerçek servis değerlendirmesi:** Türkçe isimler ve ürün terimleriyle, `terms` açık ve kapalı karşılaştırma.
  Para harcatacağı için onayınızı bekliyor.
- **#10 arayüzü:** Yer imi butonu, sözlük ekranları ve ek dil seçimi issue gereği kapsam dışıydı; ayrı frontend/extension
  işi.
- **#10 sınırları (§22'de yazılı):**
  - PDF/DOCX/Notion/ZIP dışa aktarmaları yalnızca birincil çeviriyi gösteriyor.
  - Ek dil çevirileri aramada yok.
  - Yer imi silinmesi açık ekrana anlık bildirilmiyor.
- **Koyu tema:** İstenirse ayrı bir tasarım işi.
- **QA'nın engelleyici olmayan önerileri (#15):**
  - Kısa sorgu uyarısında 390 px'te "Clear search" butonu metin kutusunu daraltıyor.
  - Liste boşken "Filters" satırı gizlenebilir.
- **Yük altında düşebilen zamanlama testleri:** Bunlar tek başına ve makine boşken koşturulduğunda geçiyor.
  - Önceden var olan test: `backend/test/rate-limiter.test.ts` "1 000 000 hits". İki worktree aynı anda tam test
    koşturduğunda bir kez 10 sn sınırını aştı.
  - #10'un yeni testi: art arda 5 cümleli gecikme testi. Ölçüm payı yaklaşık 0,6–0,8 sn.
- **Birleştirme sırası:** `fix/usage-test-date` → `feat/10-notes-languages` ve `feat/15-past-meetings`.
  - Bu iki dal aynı dosyalara dokunmuyor. İstisna: ikisi de `docs/ARCHITECTURE.md`'ye (#15 §20.16, #10 §22) ve
    `docs/DECISIONS.md`'ye ekleme yapıyor. Eklemeler farklı bölümlerde olduğu için çakışma küçük ve elle çözülebilir
    olmalı.
  - #10'un commit'lerinin bir kısmında ortak yazar satırı "Claude Sonnet 5.5". Bu commit'leri Sonnet modeli yazdı;
    geçmiş yeniden yazılmadı.
