# Taslak — avukat/kullanıcı onayı gerekir / Draft — requires legal review

> **TR:** Bu metin bir TASLAKTIR. Ekip tarafından teknik gerçeklere göre hazırlandı; hukuki inceleme yapılmadı.
> Kullanıcı veya bir avukat gözden geçirip onaylamadan yayımlanamaz. `[köşeli parantez]` içindeki yerler
> doldurulmalıdır. "Doğrulanacak" işaretli sağlayıcı bilgileri kullanıcı tarafından teyit edilmelidir.
>
> **EN:** This text is a DRAFT. The team wrote it from the technical facts; it has not been reviewed legally. It must not
> be published before the user or a lawyer has reviewed and approved it. Fill in every `[bracket]`. Provider facts
> marked "to verify" must be confirmed by the user.
>
> Sources for the technical facts: `docs/ARCHITECTURE.md` §1, §14, §16, §20, §21; `docs/DECISIONS.md` §9.6 (provider
> retention), §9.7 (backups). Written 2026-12-04 (architect). Not legal advice.

---

# Bölüm A — Türkçe

## A1. Aydınlatma metni ve gizlilik bildirimi (taslak)

**Veri sorumlusu:** [şirket/kişi adı, adres, MERSİS/vergi no], iletişim: [privacy@alanadı]. [VERBİS kaydı gerekip
gerekmediği avukatça değerlendirilecek.]

**Minuvo nedir?** Toplantılardaki konuşmaları gerçek zamanlı yazıya döken, seçilen dile çeviren ve toplantı notları
(özet, kararlar, aksiyonlar) çıkaran bir web uygulaması ve Chrome eklentisidir.

### İşlenen kişisel veriler
| Veri | Kimden | Nasıl / ne kadar |
|---|---|---|
| Ses (mikrofon ve paylaşılan sekme sesi) | Kullanıcı ve toplantıdaki diğer kişiler | Yalnızca aktarım sırasında işlenir: sunucumuzdan konuşma tanıma hizmetine akar. **Ses kaydı saklanmaz.** Bağlantı kopmalarına karşı sunucu belleğinde en fazla 10 saniyelik ara bellek tutulur |
| Döküm (transkript), çeviriler, toplantı notları, toplantı başlığı | Toplantıda konuşulanlar | Kullanıcının hesabına bağlı olarak veritabanımızda saklanır (bkz. Saklama süreleri) |
| Konuşmacı adları ve etiketleri | Kullanıcının girdiği veya toplantı platformunun gösterdiği adlar | Toplantıyla birlikte saklanır |
| Hesap verileri: ad, e-posta, parola özeti (scrypt; parolanın kendisi saklanmaz) | Kullanıcı | Hesap silinene kadar |
| Oturum çerezi, eklenti erişim anahtarları | Kullanıcı | Yalnızca özetleri (SHA-256) saklanır; çerez en çok 30 gün, eklenti anahtarı 12 saat |
| Kayıt bildirimi onayı (sürüm, zaman, yöntem) | Kullanıcı | Toplantıyla birlikte |
| Paylaşım için girilen e-posta alıcıları, Slack/webhook adresleri | Kullanıcı | Gönderim kayıtları ve hedefler; toplantı/hesap silinince silinir |
| Bağlanan Notion/Google hesabı erişim anahtarları | Kullanıcı (isteğe bağlı) | Şifrelenmiş olarak, bağlantı kesilene veya hesap silinene kadar |
| Kullanım kayıtları (toplantı başına ses dakikası, yapay zekâ token sayıları, maliyet tahmini) | Sistem | Sayısal veriler, içerik yok; 400 gün. Hesap silinince kullanıcıyla bağı kaldırılır |
| IP adresi | Cihaz | Kötüye kullanımı sınırlamak için yalnızca sunucu belleğinde, kısa süreli; **günlüklere yazılmaz** |
| Teknik günlükler | Sistem | Toplantı metni, başlık, ad, e-posta, IP içermez; [günlük saklama süresi, örn. 14 gün] |

### Amaçlar ve hukuki sebepler [avukat değerlendirecek]
- Hizmetin sunulması (döküm, çeviri, notlar, dışa aktarma, paylaşım): sözleşmenin kurulması ve ifası (KVKK m.5/2-c;
  GDPR m.6/1-b).
- Güvenlik, kötüye kullanımın ve aşırı maliyetin önlenmesi (oran sınırları, günlük limitler): meşru menfaat
  (KVKK m.5/2-f; GDPR m.6/1-f).
- Toplantıdaki diğer kişilerin sesinin işlenmesi: kullanıcı, toplantı başlamadan katılımcıları bilgilendirdiğini
  uygulamada onaylar (kayıt bildirimi). [Katılımcılar açısından hukuki sebep ve kullanıcının veri sorumlusu/işleyen
  rolü avukatça belirlenecek.]
- Yurt dışına aktarım: bkz. aşağıda "Yurt dışına aktarım". [KVKK m.9 kapsamında hangi aktarım mekanizmasının kullanılacağı avukatça belirlenecek.]

### Saklama süreleri
- Toplantılar: kullanıcı silene kadar; sunucu ayarı `SESSION_RETENTION_DAYS` = [örn. 365] gün sonra otomatik silinir
  (toplantının bittiği günden itibaren). [Seçilen değer buraya yazılacak.]
- Kullanıcının sildiği toplantı veya hesap veritabanından hemen silinir; şifreli yedeklerde en geç [30 gün / aylık
  yedeklerde 12 ay] içinde kaybolur.
- Kullanım kayıtları: 400 gün. Günlük toplam maliyet istatistikleri kişisel veri içermez.

### Alt işleyenler (hizmet sağlayıcılar)
| Sağlayıcı | Ne için | Ne gönderilir | Konum | Saklama (sağlayıcının belgelerine göre) |
|---|---|---|---|---|
| Soniox | Konuşma tanıma | Ses akışı; kullanıcı bir sözlük seçtiyse sözlüğün terimleri (yalnız terim yazıları, çeviri ve notlar değil) | ABD; AB bölgesi talep üzerine [seçim yapılacak] | Gerçek zamanlı ses ve döküm saklanmaz, eğitimde kullanılmaz (**doğrulanacak**) |
| Anthropic (Claude API) | Çeviri, toplantı notları | Döküm metni, konuşmacı adları; sözlükten yalnız cümleyle eşleşen girdiler (terim, çeviri, not); yer imi notları (toplantı notları isteğinde) | ABD (çıkarım "global" veya ABD) | Model eğitiminde kullanılmaz; standart olarak 30 gün içinde silinir (**doğrulanacak**); kötüye kullanım şüphesiyle işaretlenen içerik 2 yıla kadar |
| [Barındırma sağlayıcısı] | Sunucu, veritabanı, yedekler | Tüm saklanan veriler | [AB bölgesi] | [sözleşmeye göre] |
| [E-posta sağlayıcısı] | Paylaşım e-postaları | Alıcı adresleri, notlar/döküm | [ ] | [ ] |
| Notion, Google | Yalnızca kullanıcı bağlarsa dışa aktarma | Seçilen toplantının notları/dökümü | Sağlayıcıya göre | Kullanıcının kendi hesabında |

### Yurt dışına aktarım
Ses Soniox'a, metin Anthropic'e gönderilir; her ikisi de ABD merkezli hizmetlerdir. [Barındırma AB'de olacaktır.]
[KVKK m.9 (yeterlilik kararı, uygun güvenceler/standart sözleşme ve Kurul'a bildirim, veya istisnai açık rıza) ve GDPR
Bölüm V (SCC/DPF) kapsamındaki dayanak avukatça yazılacak.]

### Haklarınız
KVKK m.11 ve GDPR m.15–22 kapsamındaki haklar (bilgi alma, erişim, düzeltme, silme, itiraz, taşınabilirlik vb.).
Uygulama içinde: toplantı silme, hesabı silme, tüm verilerimi indirme (JSON). Diğer talepler: [privacy@alanadı].
Şikâyet: Kişisel Verileri Koruma Kurumu / ilgili AB denetim makamı.

### Güvenlik
HTTPS (HSTS), parolalar scrypt ile, oturum ve eklenti anahtarları yalnızca özet olarak saklanır; entegrasyon anahtarları
AES ile şifrelenir; günlüklerde toplantı metni ve IP adresi yoktur; günlük şifreli yedek; erişim yalnızca yetkili
yöneticilerde.

### Çocuklar
Hizmet [18] yaşın altındakilere yönelik değildir.

### Değişiklikler
Bu bildirim değiştiğinde [tarih] güncellenir ve önemli değişiklikler uygulama içinde duyurulur.

## A2. Kullanım koşulları — taslak ana hatlar
1. Hizmetin tanımı; yapay zekâ çıktılarının (döküm, çeviri, notlar) hatalı olabileceği, önemli kararlar için
   doğrulanması gerektiği.
2. Hesap: doğru bilgi, parolanın gizliliği, eklenti eşleştirme.
3. **Kayıt ve katılımcıların bilgilendirilmesi:** kullanıcı, toplantıdaki herkesin dökümden haberdar olmasından ve
   yürürlükteki hukuka uymaktan sorumludur; uygulamadaki kayıt bildirimi onayı bu beyanın parçasıdır.
4. Kabul edilebilir kullanım: hukuka aykırı dinleme/kayıt yok, kötüye kullanım ve otomatik yük bindirme yok.
5. Adil kullanım limitleri: aynı anda [2] toplantı, günde [480] dakika; sunucu kapasitesi dolduğunda yeni toplantılar
   ertesi gün 00:00 UTC'ye kadar başlatılamayabilir.
6. Erişilebilirlik: garanti yoktur; bakım sırasında süren toplantılar sona erebilir (döküm korunur).
7. İçerik sahipliği: toplantı içerikleri kullanıcıya aittir; Minuvo yalnızca hizmeti sunmak için işler.
8. Üçüncü taraf entegrasyonları (Notion, Google, Slack, e-posta): kullanıcının talebiyle gönderilir; o hizmetlerin
   koşulları geçerlidir.
9. Ücretlendirme: [ücretsiz / ileride ücretli plan]. 
10. Fesih ve hesap silme.
11. Sorumluluğun sınırlandırılması, uygulanacak hukuk ve yetkili mahkeme: [avukat yazacak].

---

# Part B — English

## B1. Privacy notice (draft)

**Controller:** [company/person, address, registration no.], contact: [privacy@domain]. [Whether a VERBİS
registration (Turkey) and an EU representative are needed: lawyer to decide.]

**What Minuvo is:** a web app and Chrome extension that transcribes meetings in real time, translates them into a
chosen language and writes meeting notes (summary, decisions, action items).

### Personal data we process
| Data | About whom | How / how long |
|---|---|---|
| Voice (microphone and shared tab audio) | The user and other meeting participants | Processed in transit only: streamed from our server to the speech-recognition provider. **Audio is never stored.** At most 10 seconds are buffered in server memory to bridge connection drops |
| Transcript, translations, meeting notes, meeting title | What is said in the meeting | Stored in our database, linked to the user's account (see Retention) |
| Speaker names and labels | Names the user enters or the meeting platform shows | Stored with the meeting |
| Account data: name, email, password hash (scrypt; the password itself is never stored) | The user | Until the account is deleted |
| Session cookie, extension tokens | The user | Only hashes (SHA-256) are stored; cookie ≤ 30 days, extension token 12 h |
| Recording-notice confirmation (version, time, method) | The user | With the meeting |
| Email recipients, Slack/webhook URLs entered for sharing | The user | Delivery records and destinations; deleted with the meeting/account |
| Access tokens of connected Notion/Google accounts | The user (optional) | Encrypted, until disconnected or the account is deleted |
| Usage records (audio minutes, AI token counts, cost estimate per meeting) | System | Numbers only, no content; 400 days; unlinked from the person when the account is deleted |
| IP address | Device | Only in server memory, briefly, to limit abuse; **never written to logs** |
| Technical logs | System | No meeting text, titles, names, emails or IPs; [log retention, e.g. 14 days] |

### Purposes and legal bases [lawyer to confirm]
- Providing the service (transcription, translation, notes, export, sharing): performance of a contract (GDPR
  Art. 6(1)(b); KVKK Art. 5(2)(c)).
- Security, abuse and cost protection (rate limits, daily limits): legitimate interests (GDPR Art. 6(1)(f); KVKK
  Art. 5(2)(f)).
- Voices of other participants: before starting, the user confirms in the app that participants were informed
  (recording notice). [Legal basis for participants and the user's role (controller/processor): lawyer to decide.]
- International transfers: see "International transfers" below.

### Retention
- Meetings: until the user deletes them; the server setting `SESSION_RETENTION_DAYS` = [e.g. 365] deletes them
  automatically that many days after the meeting ended. [Insert the chosen value.]
- A meeting or account the user deletes is removed from the database immediately; it disappears from encrypted
  backups within [30 days / 12 months for monthly copies].
- Usage records: 400 days. Daily server cost totals contain no personal data.

### Sub-processors
| Provider | Purpose | Data sent | Location | Retention (per provider documentation) |
|---|---|---|---|---|
| Soniox | Speech recognition | Audio stream; the terms of the glossary when the user chose one (term texts only, not translations or notes) | US; EU region on request [decision pending] | Real-time audio and transcripts not stored, not used for training (**to verify**) |
| Anthropic (Claude API) | Translation, meeting notes | Transcript text, speaker names; only the glossary entries that match a sentence (term, translation, note); bookmark notes (in the meeting-notes request) | US (inference "global" or US) | Not used for training; standard deletion within 30 days (**to verify**); content flagged for misuse up to 2 years |
| [Hosting provider] | Server, database, backups | All stored data | [EU region] | [per contract] |
| [Email provider] | Share emails | Recipient addresses, notes/transcript | [ ] | [ ] |
| Notion, Google | Export, only if the user connects them | Notes/transcript of the chosen meeting | Provider's | In the user's own account |

### International transfers
Audio goes to Soniox and text to Anthropic, both US-based services. [Hosting will be in the EU.] [Transfer mechanism
under GDPR Chapter V (SCCs / Data Privacy Framework) and KVKK Art. 9 (adequacy, appropriate safeguards with standard
contracts notified to the Authority, or explicit consent for occasional transfers): lawyer to write.]

### Your rights
Rights under GDPR Arts. 15–22 and KVKK Art. 11 (information, access, rectification, erasure, objection, portability,
etc.). In the app: delete a meeting, delete the account, download all my data (JSON, including usage records). Other
requests: [privacy@domain]. Complaints: the competent EU supervisory authority / the Turkish Personal Data Protection
Authority (KVKK).

### Security
HTTPS with HSTS; passwords hashed with scrypt; session and extension tokens stored as hashes only; integration tokens
encrypted with AES; no meeting text or IP addresses in logs; daily encrypted backups; access limited to authorised
administrators.

### Children
The service is not directed at people under [18].

### Changes
Dated [date]; material changes are announced in the app.

## B2. Terms of use — draft outline
1. Service description; AI output (transcripts, translations, notes) can be wrong and must be checked before relying
   on it.
2. Account: accurate data, keep the password secret, extension pairing.
3. **Recording and informing participants:** the user is responsible for informing everyone in the meeting and for
   complying with applicable law; the in-app recording notice confirmation is part of that statement.
4. Acceptable use: no unlawful interception or recording, no abuse or automated load.
5. Fair-use limits: [2] meetings at a time, [480] minutes per day; when server capacity is reached, new meetings may
   not start until 00:00 UTC.
6. Availability: no guarantee; maintenance may end running meetings (transcripts are kept).
7. Ownership: meeting content belongs to the user; Minuvo processes it only to provide the service.
8. Third-party integrations (Notion, Google, Slack, email): sent at the user's request; their terms apply.
9. Pricing: [free / paid plans later].
10. Termination and account deletion.
11. Limitation of liability, governing law, jurisdiction: [lawyer to write].
