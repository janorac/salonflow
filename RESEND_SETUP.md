# Salončić – nastavitev e-pošte (Resend)

Cilj: Salončić pošilja potrditve, opomnike, spremembe in odpovedi z vašega naslova (npr. `Salončić <obvestila@mail.saloncic.si>`), Resend pa nam sporoča, ali je bilo sporočilo dostavljeno.

Kar potrebujete: račun pri Resend (brezplačni paket zadošča za pilot), domeno, do katere imate dostop do DNS (npr. pri ponudniku, kjer ste jo kupili), dostop do Vercel projekta `salonflow`.

> Ključev ne pošiljajte v klepet. Vse vnesete neposredno v Resend in Vercel.

## 1. Domena v Resend

1. Prijava na <https://resend.com> → **Domains** → **Add Domain**.
2. Vpišite **poddomeno**, ne glavne domene – npr. `mail.saloncic.si`. Resend priporoča poddomeno: ne vpliva na obstoječo pošto glavne domene in ima ločen ugled pošiljatelja.
3. Regija: **Ireland (eu-west-1)** – podatki ostanejo v EU.
4. Resend prikaže zapise DNS. Običajno so to:

| Vrsta | Ime (host) | Vrednost | Prioriteta |
|---|---|---|---|
| MX | `send.mail` | `feedback-smtp.eu-west-1.amazonses.com` (kopirajte iz Resend) | 10 |
| TXT | `send.mail` | `"v=spf1 include:amazonses.com ~all"` | – |
| TXT | `resend._domainkey.mail` | `p=MIGfMA0…` (dolg ključ, kopirajte iz Resend) | – |

   Vrednosti **vedno kopirajte iz Resend** (zgornje so le oblika). Pri večini ponudnikov DNS v polje *ime* vpišete brez glavne domene (`send.mail`, ne `send.mail.saloncic.si`).
5. Priporočeno še DMARC (enkrat za glavno domeno, če ga še nimate):

| Vrsta | Ime | Vrednost |
|---|---|---|
| TXT | `_dmarc` | `"v=DMARC1; p=none; rua=mailto:dmarc@saloncic.si"` |

   Ko pošiljanje nekaj tednov deluje brez težav, lahko `p=none` zamenjate s `p=quarantine`.
6. V Resend kliknite **Verify DNS Records**. Preverjanje navadno traja do 15 minut (lahko do 72 ur). Stanje mora biti **Verified**.

## 2. API ključ

Resend → **API Keys** → **Create API Key**:
- ime: `saloncic-staging` (za pilot pozneje ločen ključ `saloncic-pilot`);
- pravica: **Sending access**, domena: `mail.saloncic.si`.

Ključ se prikaže samo enkrat – takoj ga vnesite v Vercel (korak 4).

## 3. Webhook za status dostave

Resend → **Webhooks** → **Add Webhook**:
- URL: `https://<naslov Previewa ali produkcije>/api/webhooks/resend`
  (za staging: `https://salonflow-git-staging-yani-ed6e.vercel.app/api/webhooks/resend` – glej opombo o zaščiti spodaj);
- dogodki: `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained`, `email.failed`.

Po shranjevanju odprite webhook in kopirajte **Signing secret** (`whsec_…`).

**Zaščita Previewa:** Vercel Preview je zaščiten s prijavo (Deployment Protection), zato Resend do njega ne pride. Za preizkus na stagingu v Vercelu → Settings → Deployment Protection → **Protection Bypass for Automation** ustvarite skrivnost in jo dodajte v URL webhooka kot `?x-vercel-protection-bypass=<skrivnost>`. Za produkcijo (lastna domena) to ni potrebno.

## 4. Vercel → Settings → Environment Variables

Za okolje **Preview** (in pozneje **Production**, z ločenimi vrednostmi):

| Ime | Vrednost | Vrsta |
|---|---|---|
| `RESEND_API_KEY` | ključ iz koraka 2 (`re_…`) | Sensitive |
| `EMAIL_FROM` | `Salončić <obvestila@mail.saloncic.si>` | Plain |
| `RESEND_WEBHOOK_SECRET` | `whsec_…` iz koraka 3 | Sensitive |
| `NEXT_PUBLIC_SITE_URL` | javni naslov aplikacije (za povezave v e-pošti), npr. `https://salonflow-git-staging-yani-ed6e.vercel.app` | Plain |
| `NOTIFICATIONS_SEND_IMMEDIATELY` | na Previewu je zdaj `false` – spremenite v `true` ali spremenljivko izbrišite (pošiljanje takoj po rezervaciji; sicer le ob cron opravilu) | Plain |

Že nastavljeno: `CRON_SECRET`, `SUPABASE_SECRET_KEY`, Supabase URL in ključ.

SMS (`INFOBIP_*`) **ne** nastavljajte, dokler ne odobrite plačljivih SMS.

Po spremembi spremenljivk je potreben nov deploy (Vercel → Deployments → zadnji Preview → **Redeploy**), ali pa mi sporočite in ga sprožim s potiskom v vejo `staging`.

## 5. Preverjanje (to naredim jaz, ko poročate, da je nastavljeno)

1. Rezervacija na stagingu z vašim e-naslovom → potrditev mora prispeti v nekaj sekundah; v koledarju (podrobnosti termina) se stanje spremeni iz »V čakalni vrsti« v »Poslano« in nato »Dostavljeno«.
2. Sprememba termina → e-pošta »Termin je spremenjen«; star opomnik se prekliče, nov se načrtuje.
3. Odpoved (stranka in frizer) → e-pošta o odpovedi; opomnik se prekliče.
4. Opomnik: rezervacija ~24 h + nekaj minut vnaprej → opomnik prispe ob načrtovanem času (cron).
5. Neveljaven naslov (`bounced@resend.dev`) → stanje »Ni dostavljeno«.
6. Podvajanje: ponovljen klic workerja ne pošlje drugega sporočila (Resend `Idempotency-Key`).
7. Datoteka .ics v Apple Calendar, Google Calendar in Outlook.

## Stroški

Resend Free: 3.000 e-sporočil na mesec, 100 na dan, 1 domena (stanje cenika preverite na resend.com/pricing). Za pilot z enim salonom zadošča; ob več salonih paket Pro.
