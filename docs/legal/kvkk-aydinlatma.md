---
status: draft
updated: 2026-12-25
title: KVKK Aydınlatma Metni
---

# Kişisel Verilerin İşlenmesine İlişkin Aydınlatma Metni

**Hukuki inceleme için taslaktır (plan A4-04). Yürürlükte değildir.** Köşeli parantez içindekiler şirket kuruluşuna
(plan A4-01) ve avukat görüşüne bağlıdır. VERBİS kayıt yükümlülüğü avukatla birlikte değerlendirilecektir.

6698 sayılı Kişisel Verilerin Korunması Kanunu ("KVKK") uyarınca veri sorumlusu sıfatıyla [şirket unvanı, adresi,
MERSİS no] ("Presign") olarak aşağıdaki bilgileri sunarız.

## 1. İşlenen kişisel veriler ve amaçları

- **Cüzdan adresi ve incelemesini istediğiniz işlem veya mesaj:** İmzalamadan önce ne yapacağını analiz etmek için.
  Henüz gönderilmemiş bir işlem herkese açık veri değildir. Simülasyon için blokzincir verisi sağlayıcımıza iletilir.
  Saklanmaz; analiz bellekte yapılır ve dakikalar içinde süresi dolan mühürlü belirteçlere yalnızca özet değerler
  (hash) yazılır. Tarayıcı eklentisini kullanıyorsanız, bir site imza istediğinde işlemin veya mesajın tamamı, cüzdan
  adresiniz, cüzdanınızın adı ve sitenin adresi inceleme sayfası üzerinden bize gönderilir.
- **Cüzdan sahipliği kanıtı:** Cüzdanınız hiçbir transfere yetki vermeyen tek seferlik bir mesajı imzalar. Doğrulanan
  adres 12 saat süreyle bir çerezde tutulur.
- **IP adresi:** Kötüye kullanımı sınırlamak için, en fazla bir saat süren bir istek sayacının parçası olarak ve
  barındırma sağlayıcısının kayıtlarında [saklama süresi]. Bu kayıtlarda sorguladığınız cüzdan, token veya işlem
  imzasını içeren istek adresi de yer alır.
- **Yapay zekâ açıklaması istediğiniz bulgular:** Yalnızca siz istediğinizde, açıklama üretmek için Anthropic'e,
  yedek olarak Google'a gönderilir.
- **Watchtower (Telegram):** Sohbet kimliği ve izlenen adresler. İzleme kaldırılana veya sohbetten `/forget`
  gönderilene kadar tutulur. Bir alarmda "Gördüm"e basarsanız adınız yalnızca o sohbette görünür; Presign saklamaz.

## 2. Hukuki sebepler

- Hizmetin sunulması için veri işlemenin zorunlu olması (KVKK m. 5/2-c).
- Hizmetin güvenliği ve kötüye kullanımın önlenmesi için veri sorumlusunun meşru menfaati (m. 5/2-f).
- [Avukat değerlendirmesine göre gereken diğer sebepler.]

## 3. Aktarım

Veriler, hizmeti sunmamıza yardım eden sağlayıcılara aktarılır: barındırma (Vercel, Railway), ortak depo (Upstash),
blokzincir verisi (Helius), yapay zekâ (Anthropic, Google), token ve program kontrolleri (RugCheck, OtterSec),
mesajlaşma (Telegram). Bu sağlayıcıların bir kısmı yurt dışındadır. Yurt dışına aktarım KVKK m. 9 uyarınca
[standart sözleşme ve Kurul'a bildirim / diğer mekanizma; avukatla teyit] ile yapılır. Ayrıntılı liste
`docs/legal/data-inventory.md` dosyasındadır.

## 4. Toplama yöntemi

Veriler, hizmeti kullandığınızda elektronik ortamda, sizin sağladığınız bilgilerden ve herkese açık blokzincir
verisinden toplanır.

## 5. Haklarınız (KVKK m. 11)

Kişisel verilerinizin işlenip işlenmediğini öğrenme, bilgi talep etme, düzeltilmesini veya silinmesini isteme,
aktarıldığı üçüncü kişileri öğrenme, itiraz etme ve zararın giderilmesini talep etme haklarına sahipsiniz.
Başvurularınızı [e-posta / adres] üzerinden iletebilirsiniz. Blokzincire yazılmış veriler Presign tarafından
değiştirilemez veya silinemez.

## 6. Çerezler

Yalnızca güvenlik incelemesi için zorunlu iki çerez kullanılır: `presign_sid` (oturum, 12 saat) ve `presign_wallet`
(doğrulanmış cüzdan, 12 saat). Analiz veya reklam çerezi yoktur.
