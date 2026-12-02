# Salončić – obvestila

Stanje: 2026-12-02. Opisuje dejansko implementacijo (`lib/notifications`, `app/api/cron/notifications`, migraciji `20261126000008_notifications.sql` in `20261202000013_email_first_notifications.sql`).

**Od migracije 13: e-pošta je privzeti kanal, SMS je izbirna, plačljiva možnost z mesečno mejo.**

## Tok

```
rezervacija / sprememba / odpoved (ena transakcija v PostgreSQL)
   └─ _enqueue_notifications → notification_outbox (e-pošta, če je naslov; SMS samo, če ga ima salon vklopljenega in je pod mesečno mejo;
                                                  opomnik po vsakem uporabljenem kanalu)
        │
        ├─ takoj: kickOutbox() → Next.js after() → worker (največ 8 s)
        └─ vsako minuto: Vercel Cron → GET /api/cron/notifications (Bearer CRON_SECRET) → worker (40 s)
               worker: claim_notifications (SKIP LOCKED, žeton prevzema)
                       → predloga (sl) → Infobip / Resend
                       → mark_notification_sent | mark_notification_failed(retry/final)
```

Napaka ponudnika nikoli ne vpliva na rezervacijo: sporočilo ostane v outboxu in se ponovi.

## Vrste obvestil

| `template_key` | Kdaj | E-pošta | SMS (če je vklopljen) | Povezava za odpoved | »Dodaj v koledar« |
|---|---|---|---|---|---|
| `booking_confirmed` | nova rezervacija (javna ali admin) | ✓ | ✓ | ✓ | ✓ (e-pošta) |
| `booking_rescheduled` | sprememba datuma/ure (če frizer izbere »obvesti«) | ✓ | ✓ | ✓ (nov žeton) | ✓ (e-pošta) |
| `booking_cancelled` | odpoved (stranka ali frizer z »obvesti«) | ✓ | ✓ | – | – |
| `reminder` | `reminder_hours_before` (privzeto 24 h) pred terminom | ✓ | ✓ | – (telefon salona) | – |

E-poštni naslov: iz profila stranke; če ga profil nima, pa ga je stranka vpisala v javni obrazec, se shrani **na termin** (`appointments.notify_email`) in velja za vsa obvestila tega termina. Profil se iz javnega obrazca nikoli ne spreminja (identiteta ni preverjena).

### SMS – izbirno, brez nenadzorovanih stroškov
- `salon_settings.sms_enabled` (privzeto `false`) in `sms_monthly_limit` (privzeto 0). **Salon ju ne more spremeniti** (pravice na stolpcih); vklopi ju upravljavec platforme, npr. ob nakupu paketa:
  `update public.salon_settings set sms_enabled = true, sms_monthly_limit = 200 where salon_id = '…';`
- Meja se šteje v **delih sporočila** (GSM-7: 160/153 znakov, z šumniki UCS-2: 70/67), ne v sporočilih. Dve zaporni točki:
  1. ob rezervaciji (`_enqueue_notifications`, zaklep `pg_advisory_xact_lock` na salon): SMS se ustvari le, če `poraba + načrtovano (2 dela na čakajočo vrstico) + nova` ≤ meja; sicer samo e-pošta;
  2. pred pošiljanjem worker izračuna dejansko število delov in pokliče `reserve_sms_units(id, claim_token, dele)` – enkrat na vrstico (ponovitve ne štejejo znova); če bi presegel mejo ali je SMS medtem izklopljen, se sporočilo prekliče (`sms_quota`) in ni poslano.
- Dejanska poraba: `notification_outbox.sms_units` (rezervirani deli); prikaz v Nastavitve → Obvestila strankam (`admin_notification_usage`).
- Testirano: vzporedne rezervacije, ponovitve, večdelna sporočila, izklop med čakanjem (`tests/sql/97_email_first.test.sql`, `tests/unit/notifications.test.ts`).
- Brez vklopljenega SMS in brez e-pošte stranka ne prejme ničesar – potrditvena stran to pove in ponudi »Dodaj v koledar«.
- Predlog za predplačniške pakete (pozneje): tabela nakupov paketov → `sms_monthly_limit` (ali stanje paketa) se poveča ob plačilu; stanje nikoli ne gre pod nič, ker se SMS brez kvote ne ustvari.

### Dodaj v koledar (.ics)
`GET /api/public/bookings/ics?t=<žeton>` – isti žeton kot povezava za ogled/odpoved; datoteka vsebuje storitev, salon, naslov, telefon salona in povezavo, nobenih osebnih podatkov. Časi v UTC, stalen UID na termin (ponoven uvoz posodobi isti vnos), opomnik 2 h prej v koledarju. Povezava je na potrditveni strani in v e-poštni potrditvi/spremembi.

Pravila:
- Opomnik se **ne načrtuje**, če je čas opomnika že mimo ali manj kot 30 min v prihodnosti (stranka je pravkar prejela potrditev). Ob pošiljanju se opomnik prekliče, če je do termina manj kot 30 min.
- Zastarela sporočila se ne pošljejo: potrditev ali sprememba za termin, ki je bil medtem odpovedan ali premaknjen (primerja se `startAt` v payloadu s terminom), in potrditev za termin, ki se je že začel (`error_message = 'obsolete: …'`, status `cancelled`).
- Brez e-poštnega naslova se e-poštno obvestilo ne ustvari.

## Predloge

`lib/notifications/templates.ts`. Čas je oblikovan z `Intl.DateTimeFormat("sl-SI", { timeZone })` v časovnem pasu salona (privzeto `Europe/Ljubljana`); testirano tudi na dneva prehoda na poletni/zimski čas.

- **SMS** (kratko, brez marketinga), npr.: `Frizerstvo Marko: termin potrjen - Mosko strizenje, cet. 3. 12. ob 10:00. Odpoved: https://…/book/manage?t=…`
  Privzeto brez šumnikov (GSM-7, 160 znakov na del). Šumnik preklopi celoten SMS v UCS-2 (70 znakov na del), kar podraži pošiljanje; `SMS_UNICODE=true` jih ohrani. Potrditev s povezavo ima približno 170–190 znakov, zato gre običajno za **2 dela SMS**.
- **E-pošta**: zadeva (npr. `Termin je potrjen – Frizerstvo Marko, čet. 3. 12. ob 10:00`), tekstovna in HTML različica (vsi podatki so escapani), gumb »Ogled ali odpoved termina«.

## Ponudniki

### SMS – izbran **Infobip** (adapter `lib/notifications/providers/infobip.ts`)

Primerjava (cene so s spletnih strani na dan 26. 11. 2026; niso pogodbene in se spreminjajo):

| Ponudnik | Cena za SI (na SMS) | Vir cene | API / dokumentacija | Poročila o dostavi | Testno okolje | Opomba |
|---|---|---|---|---|---|---|
| **Infobip** | povp. 0,1522 € (vsa omrežja; po omrežjih v portalu) | uradni cenik infobip.com/sms/pricing | REST `/sms/3/messages`, `/sms/3/logs` (48 h) | webhook ali pridobivanje | brezplačni preizkus: pošiljanje samo na lastno potrjeno številko | EU (Zagreb), lastni messageId |
| Twilio | ≈ 0,19 $ | ocena tretje strani (sent.dm); uradna stran cene ni prikazala | zelo dobra | webhook | preizkusni račun | brez idempotenčnega ključa za SMS |
| BudgetSMS | 0,079–0,183 € glede na omrežje (Telekom 0,131 €, A1 0,079 €) | uradna stran budgetsms.net | preprost HTTP API | da | ni preverjeno | manjši ponudnik |
| SMS.to, D7 | 0,023 $ / 0,14 $ (oglaševano) | njihove strani | REST | da | ni preverjeno | niso preverjeni podrobneje |

Zakaj Infobip: EU ponudnik z dolgoletno prisotnostjo v regiji, javni uradni cenik za Slovenijo, poročila o dostavi, iskanje po **lastnem messageId** v dnevnikih (to uporabljamo za zaščito pred podvojitvijo), preizkusni račun. Ni najcenejši; za nizko ceno je alternativa BudgetSMS (adapter je zamenljiv – implementira `SmsProvider`).

**Ni preverjeno na pravem računu:** dostava v vsa slovenska omrežja, točna oblika odgovora `GET /sms/3/logs` in sprejem lastnega `messageId` v API v3 (dokumentacija to opisuje, a v tej seji ni bilo poverilnic). Pred produkcijo pošljite preizkusni SMS (glej »Nastavitev«).

### E-pošta – izbran **Resend** (adapter `lib/notifications/providers/resend.ts`)

`POST /emails` z glavo `Idempotency-Key` (Resend ključ hrani 24 ur in istega e-sporočila ne pošlje dvakrat). Domena pošiljatelja mora biti potrjena (SPF/DKIM). Zamenljiv (`EmailProvider`).

### Stanja obvestila (prikaz pri terminu)

| Stanje v aplikaciji | Pomen | Vir |
|---|---|---|
| V čakalni vrsti | `pending`/`processing` | outbox |
| Poslano | ponudnik je sprejel (`sent`) | worker |
| Dostavljeno | strežnik prejemnika je sprejel | Resend webhook `email.delivered` |
| Ni dostavljeno | `failed` ali webhook `bounced` / `complained` / `failed` / `suppressed` | worker / webhook |
| Preklicano | zastarelo, odpovedano, brez kvote | outbox |

Webhook `POST /api/webhooks/resend`: preverjanje podpisa Svix (HMAC-SHA256, `RESEND_WEBHOOK_SECRET`, okno 5 min), iskanje po `provider_message_id`, stanje se nikoli ne poslabša nazaj na »zamuja«. Za SMS (Infobip) poročila o dostavi niso implementirana.

## Worker in zanesljivost

- **Prevzem:** `claim_notifications(limit, kanali, lock_seconds)` – `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`; vsak prevzem dobi nov `claim_token`. Samo imetnik žetona lahko zapiše `sent`/`failed`. Test: 4 vzporedni workerji, 40 sporočil → vsako prevzeto natanko enkrat.
- **Ponovitve:** največ `max_attempts` (5) poskusov; čakanje 1, 2, 4, 8 … min (največ 1 h) ali `Retry-After` ponudnika. Trajna napaka (neveljavna številka, zavrnjeno sporočilo, 4xx razen 401/403/408/409/429) → takoj končni `failed`. Napaka avtentikacije (401/403) se ponavlja (konfiguracijo je mogoče popraviti).
- **Časovne omejitve:** vsak klic ponudniku ima 10 s; cron obdeluje največ 40 s (`maxDuration` 60 s); zaklep velja 300 s, zato ga med delom ne prevzame nihče drug. Prevzem po izteku zaklepa šteje kot nov poskus; če poskusov ni več, sporočilo postane končni `failed`.
- **Kanal brez ponudnika** se ne prevzema – sporočila počakajo, dokler ponudnik ni nastavljen.

### Natanko enkrat ni mogoče zagotoviti

Pošiljanje je **vsaj enkrat** (at-least-once). Kritičen primer: ponudnik sporočilo sprejme, worker pa odpove (časovna omejitev, izpad funkcije, napaka baze) **preden** zapiše uspeh. Sporočilo ostane `processing` ali `failed` in se ponovi. Kako se podvojitev prepreči:

| Kanal | Zaščita | Preostalo tveganje |
|---|---|---|
| E-pošta | isti `Idempotency-Key` (`salonflow-outbox/<id vrstice>`) pri vseh poskusih → Resend ne pošlje drugič | ponovitev po > 24 h (praktično ne, ker je največji razmik 1 h × 5 poskusov) |
| SMS | Infobip nima idempotenčnega ključa. `messageId` = id vrstice; pred vsako **ponovitvijo** worker pogleda `GET /sms/3/logs?messageId=…`; če je sporočilo že sprejeto, ga označi kot poslano brez ponovnega pošiljanja | če dnevnik še ne vsebuje sporočila (zakasnitev) ali iskanje ne uspe, se SMS pošlje znova → stranka lahko prejme **dva enaka SMS** |

Testirano (`tests/ui/notifications_test.py`): ponudnik sprejme, odgovor se izgubi → ponovitev ne pošlje drugega SMS in ne druge e-pošte.

## Varnost in zasebnost

- API ključi le v strežniških spremenljivkah; `lib/notifications/*` uvaža `server-only`; `test:ui` preveri, da nobena skrivnost (Supabase, cron, Infobip, Resend) ni v brskalniškem paketu in da v strežniškem logu ni žetonov ali skrivnosti.
- Cron endpoint: brez `CRON_SECRET` (ali krajšega od 16 znakov) vrne 503; primerjava v konstantnem času; samo GET; odgovor brez osebnih podatkov.
- Outbox: anon nima dostopa; lastnik/vodja vidita status, **ne pa `payload`** (v njem je lahko žeton za odpoved); funkcije workerja le `service_role`.
- Žeton za odpoved: v payloadu samo potrditve/spremembe; odstrani se, ko je sporočilo poslano, trajno neuspešno ali preklicano. Nikoli se ne zapiše v log (`redact()` odstrani žetone, e-naslove, telefonske številke, ključe; prejemnik je maskiran `+386…456`).
- Besedilo napak ponudnika se shrani očiščeno (brez telefonskih številk in e-naslovov).

## Nastavitev

1. **Infobip:** račun → API key (obseg `sms:message:send` in branje dnevnikov), osnovni URL računa, pošiljatelj. V preizkusnem računu lahko pošiljate le na svojo potrjeno številko.
2. **Resend:** potrdite domeno, ustvarite API ključ (pošiljanje).
3. **Vercel → Project → Settings → Environment Variables** (Production): `INFOBIP_BASE_URL`, `INFOBIP_API_KEY`, `INFOBIP_SENDER`, `RESEND_API_KEY`, `EMAIL_FROM`, `CRON_SECRET` (npr. `openssl rand -hex 32`), `NEXT_PUBLIC_SITE_URL` (javni URL, potreben za povezavo za odpoved), `SUPABASE_SECRET_KEY`.
4. **Vercel Cron:** `vercel.json` trenutno vsebuje **dnevni** urnik (`17 5 * * *`, UTC). Z dnevnim cronom se potrditve, spremembe in odpovedi pošljejo takoj (`after()`), **opomniki pa le enkrat na dan** – opomnik »24 h prej« je zato lahko poslan do ~24 h prepozno ali prezgodaj. Za pilot je nujen pogostejši urnik (glej spodaj), ker paket Hobby zavrne namestitev z vsakominutnim cronom (preverjeno 26. 11. 2026: `cron_jobs_limits_reached`). Na paketu Pro ga spremenite v `* * * * *`. Vercel ob vsakem klicu doda `Authorization: Bearer $CRON_SECRET`. Cron teče samo za produkcijske namestitve.
   - **Izbrano za Hobby:** GitHub Actions `notifications-tick.yml` vsakih 10 min (brezplačno, javni repozitorij). GitHub → Settings → Secrets and variables → Actions: `APP_URL` (npr. `https://saloncic.si`), `CRON_SECRET` (enaka vrednost kot v Vercel); za zaščiten Preview še `VERCEL_PROTECTION_BYPASS`. Brez skrivnosti se opravilo preskoči. Ročni zagon: Actions → notifications-tick → Run workflow. GitHub ustavi urnike v repozitoriju brez commitov 60 dni.
   - Na **Hobby** paketu Vercel dovoli cron največ enkrat na dan (z odstopanjem do ene ure) – deploy z vsakominutnim urnikom ne bo uspel. Možnosti: Pro paket (na minuto), zunanji razporejevalnik (npr. Supabase `pg_cron` + `pg_net`, ki kliče endpoint z isto glavo), ali urnik spremenite na dnevni in se zanašate na takojšnje pošiljanje (opomniki bi bili tedaj netočni – ne priporočam).
5. Preizkus: ustvarite rezervacijo na svojo številko → SMS mora prispeti v nekaj sekundah; `curl -H "Authorization: Bearer $CRON_SECRET" https://<domena>/api/cron/notifications` vrne povzetek.

## Odprto

- Webhook za poročila o dostavi Infobip (SMS) ni implementiran; za e-pošto (Resend) je.
- Nadzorna plošča/obvestilo frizerju o neuspelih obvestilih (`notification_outbox_stats()` obstaja, UI še ne).
- ~~Pravila hrambe outboxa~~ – 90 dni, `apply_data_retention` (privzeto dry-run).
