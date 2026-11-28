# UI-BUGS — mock-modunda tıklama keşfi (Faz A)

- **Tarih:** 2026-11-23
- **Ortam:** macOS, sistem Chrome (`channel: 'chrome'`, headed), Playwright (Node kütüphanesi), yalnızca `MOCK_MODE=true` — ücretli API çağrısı yok.
- **Betik:** `tests/e2e/explore.e2e.ts` (vitest `tests/test/**/*.test.ts` dışında kalır, `npm test` bunu çalıştırmaz).
- **Çalıştırma:**
  ```bash
  npm run build -w frontend                     # frontend/dist gerekli
  npx tsx tests/e2e/explore.e2e.ts              # tüm senaryolar
  npx tsx tests/e2e/explore.e2e.ts main narrow  # seçili senaryolar
  ```
  Senaryolar: `main`, `narrow`, `translate-fail`, `summary-fail`, `stt-drop`, `keyboard`, `denied`. Betik her senaryo için kendi backend'ini (`MOCK_MODE=true`, `ALLOWED_ORIGINS` kendi portuna göre) başlatıp kapatır.
- **Mock hataları (`MOCK_FAULTS`):** `{"translateFailEvery":2}` (çeviri hatası + Tekrar dene), `{"summaryError":"SUMMARY_FAILED"}` (özet hatası), `{"sttDropAfterMs":5000}` (STT kopması/yeniden bağlanma).
- **Chrome bayrakları:** `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --auto-accept-this-tab-capture --auto-select-desktop-capture-source="Entire screen" --enable-features=GetDisplayMediaSetAutoSelectAllScreens`. Bu bayraklarla `getDisplayMedia` (sekme sesi) otomatik başarılı oluyor ("Sekme sesi açık" görünür).
- **Mikrofon reddi:** `denied` senaryosunda aynı bayraklar + `addInitScript` ile yalnızca-ses `getUserMedia` çağrısı `NotAllowedError` ile reddedilir (gerçek izin reddi ile sekme seçicisi birlikte otomatikleştirilemedi; bkz. Notlar).
- **Viewport / tema:** 1440, 390, 320 px; açık/koyu tema `colorScheme` emülasyonu ile.
- **Ekran görüntüleri:** `data/ui-bugs/UB-XX-*.png`, her ekran/durum için `data/ui-bugs/baseline/`.

## Özet

Toplam 4 kayıt: kritik 0, major 1 (doğrulama gerekli, büyük olasılıkla mock kaynaklı), minor 3.
Konsol hatası, 4xx/5xx istek, kırık indirme, isimsiz buton, 320/390 px yatay taşma **bulunmadı**. İndirmelerin (canlı + bitiş, md/txt/özet) hepsi 200, `Content-Disposition: attachment`, boş olmayan gövde.

## Hatalar

| ID | Önem | Ekran | Adımlar | Beklenen | Gerçekleşen | Ekran görüntüsü | Şüpheli dosya | Status |
|----|------|-------|---------|----------|-------------|-----------------|---------------|--------|
| UB-01 | major (mock kaynaklı olabilir — doğrulanmalı) | Canlı / Bitti, STT kopması | `MOCK_FAULTS={"sttDropAfterMs":5000}` ile başlat, ~11 sn bekle, bitir | ARCHITECTURE §8 / B6: kopma sonrası replay'de kayıp/çift final yok; döküm ve özette aynı cümle tekrar etmez | 00:00 "Herkese günaydın…" cümlesi 00:03'te ikinci kez final olarak geliyor; çeviri, özet maddeleri ve "Konuşma bölümü" sayısı da yinelenen cümleyi içeriyor. Not: `MockSttProvider` her yeni akışta `sentenceIndex`'i 0'dan başlatıyor, yani replay edilen sesi yeni akış "baştan" tanıyor → büyük olasılıkla mock artefaktı; gerçek Soniox ile doğrulanmadı | `data/ui-bugs/UB-01-stt-reconnect-duplicate-segment.png` | `speech/src/stt/mock/mock-stt-provider.ts` (veya `backend/src/session/stt-supervisor.ts` replay/dedupe) | **closed (verified)** — `tests/test/stt-drop.test.ts` + tarayıcıda `stt-drop` senaryosu (5 bölüm, yinelenen cümle yok), 2026-11-24 |
| UB-02 | minor | Bitti → Özet, takip işleri tablosu, 390 px | Oturumu bitir, 390 px'te "Takip işleri" tablosuna bak | "Belirtilmedi" kelimesi bütün kalır | `table-layout: fixed` + 3 eşit sütun yüzünden "Belirtilmed / i" ortadan bölünüyor (Sorumlu ve Son tarih sütunları) | `data/ui-bugs/UB-02-summary-table-midword-wrap-390.png` | `frontend/src/ui/styles.css` (`table { table-layout: fixed }`), `SummaryPanel.tsx` | **closed (verified)** — 390/320 px'te tablo kart düzenine geçti, hücre taşması/bölünmesi yok (narrow senaryosu), 2026-11-24 |
| UB-03 | minor | Bitti, döküm kutusu (390 ve 320 px) | Oturumu bitir, aşağı kaydır | Biten toplantıda döküm sayfa ile birlikte akar | Döküm `max-height: 59vh` (≈470 px) ile iç kaydırma alanı; sayfa kaydırması içinde ikinci bir kaydırma (iç içe scroll), son cümleler kesik görünüyor | `data/ui-bugs/UB-03-finished-transcript-nested-scroll.png` | `frontend/src/ui/styles.css` (`.transcript`, `.transcript-wrap--finished`) | **closed (verified)** — bitmiş ekranda döküm sayfayla birlikte akıyor (`<details>`, iç kaydırma yok; baseline/ended-390-*.png), 2026-11-24 |
| UB-04 | minor | Tüm ekranlar | Üst çubuğa bak | Görev tanımındaki "tema değiştirme" kontrolü | Arayüzde tema düğmesi yok; tema yalnızca `prefers-color-scheme`'i izliyor (kullanıcı elle değiştiremez). Tasarım kararı olabilir | `data/ui-bugs/UB-04-no-theme-toggle.png` | `frontend/src/App.tsx` (header), `styles.css` | **closed (verified)** — üst çubukta Görünüm (Sistem/Açık/Koyu) seçici var, `data-theme` değişiyor ve yenilemede kalıyor (main senaryosu), 2026-11-24 |
| UB-05 | orta (erişilebilirlik) | Canlı, 320–390 px (<48rem) | 390 px'te canlı oturumu başlat, araç çubuğundaki İndir düğmesine bak (erişilebilirlik ağacı) | Her düğmenin erişilebilir adı olur ("İndir") | `.btn__label { display: none }` yüzünden yalnızca ikonlu **İndir** düğmesinin adı kalmıyor (`aria-label`/`title` yok); ekran okuyucu "düğme" okur. Mikrofon ve Canlı notlar düğmelerinde `title` var, bu yüzden sorun yalnızca İndir'de | `data/ui-bugs/UB-05-download-button-unnamed-390.png` | `frontend/src/ui/DownloadMenu.tsx` (tetikleyiciye `aria-label={copy.live.download}`) | **closed (verified, 2026-11-24)** — 320/390 px'te erişilebilirlik denetimi adsız düğme bulmuyor (notes + narrow senaryoları) |
| UB-06 | düşük | Bitti → Notlar ("İki dilde"), çeviri başarısız | `notesTranslateError` ile iki dilde bitir; ikinci sütundaki hata kartına bak | Hata kartındaki düğme "Tekrar dene" (`copy.notes.retryLanguage`) ve yalnızca o dili yeniden dener | Düğme "Notları tekrar oluştur" yazıyor; başlıktaki "Notları yeniden oluştur" (tüm notlar) ile karışıyor. Ayrıca bu başlık düğmesi kenarlıksız düz metin gibi görünüyor (btn--ghost) | `data/ui-bugs/UB-06-notes-retry-label-1440.png` | `frontend/src/ui/NotesPanel.tsx` (`Failure` etiketi), `copy.ts` | **closed (verified, 2026-11-24)** — ikinci dil hata kartı artık `copy.notes.retryLanguage` ("Tekrar dene") kullanıyor (kod: `NotesPanel.tsx`); notes-translate-fail senaryosunda yeniden deneme çalışıyor |
| UB-07 | düşük | Canlı, 390 px | Canlı oturumda transkript uzayınca en alta kaydır | Son döküm satırı yüzen araç çubuğunun üstünde okunur | Yüzen dock son satırın alt kısmını ("Cümle tamamlanınca çevrilecek") kısmen örtüyor (e2e ile doğrulandı: dock y=720–784, son satır y=626–741; en sona kaydırınca örtme yok, yalnızca canlı takipte) | `data/ui-review/baseline/live-notes-390-light.png` | `frontend/src/ui/styles.css` (`.dock`, transkript alt boşluğu) | **closed (verified, 2026-11-29)** — Kök neden: dökümün kaydırma kutusu sabit `100dvh - appbar - 11rem` yüksekliğindeydi; 390 px'te başlık iki satıra kırılıp kulaklık bandı eklenince kutu ekranın 54 px altına taşıyor, dock payı ekran dışında kalıyordu. Ayrıca dock satır kırınca (1440 notlar açık: 114 px, 320: 69 px) `--dock-h` (64 px) payı yetmiyordu. Düzeltme: `.live-session` ekran yüksekliğini dolduran flex sütun, döküm kalan alanı alıyor; yığılmış canlı notlar oturumun dışına alındı; alt boşluk ve "En yeni satıra git" dock'un ölçülen yüksekliğini (`--dock-block`, `use-dock-height.ts`) kullanıyor; kutu yeniden boyutlanınca takip sona sabitleniyor. `assertDockClear` 390 açık/koyu OK; ölçüm: son satır dock'un 33–37 px üstünde (1440/390/320) |
| UB-08 | major | Kurulum, 390 px | 390×844'te kurulum ekranını aç, aşağı kaydır | "Not dili" seçici sabit "Çeviriyi başlat" düğmesinin altında kalmaz | Sticky başlat düğmesi (`.setup-form__footer`) Not dili segmented kontrolünü örtüyor (e2e ile doğrulandı: kontrol ekran altına kaydırılınca y=751–793, düğme y=780–832) | `data/ui-review/baseline/setup-390-light.png` | `frontend/src/ui/styles.css` (`.setup-form__footer` sticky), `SetupPanel.tsx` | **closed (verified, 2026-11-24)** — 390×844'te Not dili kontrolü başlat düğmesiyle kesişmiyor (hem scrollIntoView hem block:end ölçümü; `assertSetupCtaClear`) |
| UB-09 | minor | Bitti → Notlar "İki dilde", 1440 px | İki dilde bitir, Takip işleri tablosuna bak | "İş" sütunu okunur genişlikte | İki sütunlu görünümde "İş" sütunu daralıyor, metin kelime kelime kırılıyor (e2e ölçümü: sütun başlığı 29 px) | `data/ui-bugs/UB-06-notes-retry-label-1440.png` (tablo solda görünür) | `frontend/src/ui/styles.css` (`.actions-table`) | **closed (verified, 2026-11-24)** — eylem maddeleri kart düzeninde, 1440 "İki dilde" görünümünde 320 px genişlikte (`assertTaskColumnWide`; baseline/ended-1440-*.png) |
| UB-10 | minor | Tüm ekranlar | Sayfa yüklenince Tab ile "Ana içeriğe geç" bağlantısına odaklan | Bağlantı sayfanın üstüne biner, düzen kaymaz | Odaklanan bağlantı başlığın üstünde yer kaplayıp başlığı aşağı itiyor. **QA notu:** e2e bounding-box ölçümünde başlık kayması bulunamadı (1440 px, Tab ile odak); hata görsel/elle doğrulanmalı, `assertSkipLinkOverlays` şu an geçiyor | — | `frontend/src/ui/styles.css` (skip link), `App.tsx` | **closed (verified, 2026-11-24)** — gerçek viewport'ta Tab ile odakta başlık kaymıyor; tam sayfa ekran görüntüsündeki görünüm artefakt (`assertSkipLinkOverlays` geçiyor) |

## Ölçümler

- Mock uçtan uca gecikme (WS `translation.final.pipelineMs`): 7–84 ms (320/390 px oturumlarında örnekler 19, 7, 15 / 84, 79, 84 / 75, 68, 71 ms). Durum çubuğunda ipucu: "Son satırda konuşmadan çeviriye 0,1 sn". Mock çeviri gecikmesizdir; gerçek 3 sn hedefi bu testle doğrulanamaz.
- Oturum başlatma → canlı: ~0,2–0,6 sn.

## Notlar / gözlemler (hata değil)

- Çeviri hatası: "Tekrar dene" bağlantısı tıklanıyor; `translateFailEvery=2` her ikinci çağrıyı başarısız kıldığı için denemeden sonra da başarısız satır kaldı (beklenen mock davranışı). Oturum bitince başarısız çeviri satırlarında Tekrar dene gösterilmiyor (tasarım gereği, yalnız canlıda).
- Özet hatası (`summaryError`, kalıcı): "Özeti tekrar oluştur" tıklanıyor, hata kalıcı olduğundan buton yeniden görünüyor; döküm indirmeleri hata sırasında çalışıyor.
- STT kopması: durum hapı "Konuşma tanıma: Yeniden bağlanıyor…" → "Dinliyor" doğru; ayrı banner çıkmadı (ARCH §8 ile uyumlu, <30 sn).
- Mikrofon reddi: kırmızı banner + "Tekrar dene" ve "Yalnızca sekme sesini kullan" çalışıyor; tab-only mikrofonsuz canlı oturum başlatıyor (mikrofon düğmesi yok, doğru).
- Gerçek izin reddi (fake-ui bayrağı olmadan) + tab-only akışında Chrome ekran paylaşım seçicisi otomasyonla geçilemedi ("Ses erişimi bekleniyor…" + "Başlatmayı iptal et" görünür kaldı) — ortam/otomasyon sınırı, uygulama hatası sayılmadı; yerine `getUserMedia` enjeksiyonu kullanıldı.
- Küçük hedef boyutu (<24 px) uyarısı üretilmedi; kontrast görsel olarak incelendi (açık/koyu, 1440/390/320), okunmaz metin görülmedi.

## Coverage

| Kontrol | Durum / sonuç |
|---------|---------------|
| Konuşulan dil select (10 dil) @1440/390 | OK |
| Çeviri dili select | OK |
| Dilleri değiştir (swap) | OK |
| Aynı dil seçimi → Başlat devre dışı + mesaj | OK |
| İki yönlü çeviri anahtarı | OK |
| Mikrofon / Toplantı sekmesi anahtarları (input + etikete tıklama) | OK |
| Hiç kaynak seçili değil → doğrulama | OK |
| Tema anahtarı | not reachable: UI'da yok (UB-04); açık/koyu `colorScheme` emülasyonuyla test edildi |
| Yazı boyutu A / A+ / A++ / A+++ (aria-pressed, data-font) @1440/390 | OK |
| Çeviriyi başlat (fare, Enter) | OK |
| Başlatmayı iptal et (başlatma sırasında görünüyor) | görüntülendi; tıklanmadı (not tested) |
| Mikrofon sessize al / aç | OK |
| Sekme sesini paylaş (yeniden paylaş) | not reachable: sekme sesi açık olduğu için düğme görünmüyor |
| Canlı indir .md / .txt | OK (200, attachment, gövde dolu, indirme olayı) |
| "En yeni satıra git" | OK |
| Çeviri "Tekrar dene" | OK (tıklanıyor; bkz. Notlar) |
| Bitir ve özetle / "Bitiriliyor…" durumu | OK |
| Bitti: Dökümü indir .md / .txt | OK |
| Bitti: Özeti indir (.md) | OK |
| Özeti tekrar oluştur | OK |
| Yeni toplantı | OK |
| Banner kapat (✕) | OK (mic reddi bannerı; STT kopmada banner yok) |
| Banner "Tekrar dene" / "Yalnızca sekme sesini kullan" | OK |
| Mikrofon izni reddi yolu | OK (enjekte `NotAllowedError`) |
| Klavye: Tab sırası, görünür odak, Space ile anahtar, Enter ile başlat, Escape, bitişte odak başlığa | OK |
| 1440 / 390 / 320 px yatay taşma (kurulum, canlı, bitti) | OK (taşma yok); UB-02, UB-03 düzen kusurları |
| Konsol hataları / 4xx-5xx / isimsiz kontrol | Yok |
| STT kopma/yeniden bağlanma | UB-01 |


## Faz D doğrulaması (2026-11-24)

- Betik: `tests/e2e/explore.e2e.ts`; tüm senaryolar koştu (main, notes, translate-fail, notes-fail, notes-translate-fail, live-notes-fail, stt-drop, narrow, keyboard, denied). `notes` senaryosu 1440/390 × açık/koyu, not dili Türkçe/İngilizce/İki dilde, tema seçici, canlı not paneli ve aç/kapa, indirmeler (canlı menü, döküm md/txt, notlar md) dahil.
- Konsol hatası ve 4xx/5xx yok; tüm indirmeler 200 + attachment; tıklayınca iniyor.
- Yeni hata: UB-05, UB-06. Eski UB-01..UB-04 kapandı.
- Mock gecikme (`pipelineMs`) medyanı 12–75 ms; gerçek 3 sn hedefi mock ile ölçülemez.
- Ekran görüntüleri: `data/ui-review/baseline/` (ör. `ended-390-dark.png`, `live-notes-1440-light.png`, `setup-notes-both-390.png`, `theme-dark-Koyu.png`); ham hata görüntüleri `data/ui-review/raw-*.png`.


## Son yeniden doğrulama (2026-11-24)

Tam `explore.e2e.ts` koşusu (1440/390 × açık/koyu, notes, not dili, tema): açık tek hata UB-07. Konsol/ağ hatası yok. Root: `npm test` 59 dosya / 889 test geçti, `npm run typecheck` ve `npm run build` yeşil. Ekran görüntüleri `data/ui-review/baseline/` (üzerine yazıldı).
