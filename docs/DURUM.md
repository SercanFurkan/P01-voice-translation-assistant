# Proje Durumu — P01 Voice Translation Meeting Assistant

Son güncelleme: 2026-11-20 (lider). Kullanım limiti nedeniyle duraklatıldı; buradan devam edilecek.

## Özet
- Faz 0 (kurulum) ✅ · Faz 1 (mimari) ✅ · Faz 2 (geliştirme) ✅ · **Faz 3 (doğrulama) ⏳ başlamadı** · Faz 4 (teslim) ⏳
- Kök `npm test`: **41 dosya, 630 test geçiyor** (mock modda, `.env` ve ağ olmadan).
- Kök `npm run typecheck`: **kırmızı**. Yalnızca `shared/` paketi kırık (aşağıda K1).
- Çalışma ağacı temiz; her şey commit'li (20 commit, push yok).
- Aktif takım üyesi: **yok** (hepsi kapatıldı).

## Kullanıcı kararları
- STT servisi: **Soniox** (`stt-rt-v6`) onaylandı. Kullanıcı bakiye yükleyecek.
- `.env.example` lider tarafından `docs/env.example`'dan kopyalandı (kullanıcı onayıyla); izin kuralı değişmedi.
- Gerekli anahtarlar: `SONIOX_API_KEY` (console.soniox.com → API Keys), `ANTHROPIC_API_KEY` (platform.claude.com → Settings → API keys). Henüz `.env` yok.

## Bitenler
| Alan | Görevler | Testler | Not |
|---|---|---|---|
| Mimari | ARCHITECTURE.md, DECISIONS.md, shared/src/protocol.ts, .env.example | — | |
| speech | S1–S5 + S6 betikleri (çalıştırılmadı) | 180 | Gerçek Soniox/Claude yolu sadece sahte sunucu/istemciyle test edildi |
| backend | B1–B6 (+ `translation.draft`) | 218 | `npm run dev`, `npm start`, `createApp` hazır |
| frontend | F1–F6 | 232 | Gerçek Chrome'da hiç denenmedi |

## Devam edenler
- Yok.

## Kalan görevler (öncelik sırasıyla)
1. **K1 – shared typecheck düzeltmesi (mekanik, haiku):** `shared/tsconfig.json` içinde `AbortSignal` bulunamıyor
   (`protocol.ts` 676, 705). Çözüm: `compilerOptions.lib`'e `"DOM"` eklemek (veya `"types": ["node"]`). Sahibi: architect.
   Kabul: kökte `npm run typecheck` yeşil.
2. **Faz 3 – QA (qa-engineer, sonnet):** `tests/` workspace + Q1 happy-path entegrasyon testi
   (createApp, MOCK_MODE, PORT=0, geçici DATA_DIR; start → partial → final → translation.final `pipelineMs < 3000` → end → dosyalar → summary.ready → REST indirme)
   ve Q2 hata senaryoları (MOCK_FAULTS ile STT kopması/replay, çeviri hata/red + retry, özet hatası + POST retry, resume snapshot, grace süresi).
   Q3 (Playwright) kullanıcı/lider onayı olmadan yok.
3. **Faz 3 – Kod incelemesi (code-reviewer, opus):** anahtar sızıntısı (`git log -p` dahil), sözleşmeye uyum, kaynak sızıntısı
   (ses akışı, soket, zamanlayıcı), hata yönetimi. Bulgular dosya:satır + önem derecesi ile.
4. Bulunan hatalar ilgili geliştiriciye geri görev (backend/speech/frontend, sonnet). Testler yeşil + kritik bulgu yok olana kadar döngü.
5. **Tarayıcıda elle kontrol (frontend raporundan):** Meet sekmesi + mikrofon 100 ms/3200 B kare üretiyor mu; video track durdurulunca ses kesiliyor mu;
   worklet dev/build'de yükleniyor mu; izin sırası (önce getDisplayMedia); macOS pencere paylaşımında `TAB_AUDIO_NOT_SHARED`; açık/koyu tema görünümü.
6. **Gerçek anahtarla doğrulama (anahtarlar gelince):** `speech/scripts/stt-smoke.ts` ve `translate-eval.ts` → gerçek gecikme ölçümü (hedef ≤ 3 sn);
   Haiku 5.5 `thinking: disabled` çağrısının 400 vermediğini teyit; Soniox `<end>/<fin>` zaman alanları.
7. **Faz 4:** README.md (backend sahibi; kurulum, `.env`, çalıştırma), final Türkçe rapor, tüm üyeleri kapat.

## Bilinen küçük notlar (hata değil)
- Mock STT yeniden bağlanınca senaryo metni baştan başlıyor (zaman çizelgesi doğru).
- Resume token sayfa yenilenince kaybolur (MVP kararı).
- UI metinleri İngilizce; Türkçe istenirse `frontend/src/ui/messages.ts` tek nokta.
- Özet zaman aşımı otomatik denenmiyor; kullanıcı "Retry summary" ile tekrarlar.

## Sıradaki adım (devam ederken)
1. architect'i **haiku** ile başlat → K1.
2. Aynı anda qa-engineer (**sonnet**, isim `qa`) ve code-reviewer (**opus**, isim `reviewer`) başlat → Faz 3.
3. Kurallar: install mutex (`until mkdir .npm-install.lock ...; rmdir .npm-install.lock`), commit'ler yalnız kendi yollarıyla
   (`git commit -m "..." -- <yollar>`), `.env` okunmaz.
