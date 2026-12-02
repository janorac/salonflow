# Salončić – varnost

Stanje: po Fazi 7 (2026-11-26). Dokument opisuje **dejansko implementirano** stanje; kar še ni narejeno, je označeno kot odprto.

> Lokalni testi (unit, SQL na PostgreSQL 16 s posnemanimi Supabase vlogami, HTTP/UI testi proti posnemanemu Supabase) **ne dokazujejo produkcijske varnosti**. Pred produkcijo je obvezen pregled na pravem Supabase projektu (glej kontrolni seznam).

## Model groženj in zaščite

| Grožnja | Zaščita (implementirano) | Test |
|---|---|---|
| Uporabnik salona A bere/piše podatke salona B | RLS na vseh tabelah (`is_salon_member`, `has_salon_role`); sestavljeni FK `(salon_id, id)`; SECURITY DEFINER funkcije preverijo vlogo z `auth.uid()` | SQL 10/20/30/40/50 |
| Član dveh salonov premakne zapis v drug salon | Sprožilec `prevent_tenant_change` na 14 tabelah: `salon_id` in `id` sta nespremenljiva (RLS `WITH CHECK` tega sam ne prepreči) | SQL 50 |
| Anonimni obiskovalec bere stranke/rezervacije | `anon` nima nobene pravice na tabelah in funkcijah v `public` (preverjeno v katalogu) | SQL 10, 50 |
| Ponarejena cena/trajanje/status | `appointments`, `visits`, `notification_outbox`, `audit_logs`, `salon_memberships` niso neposredno zapisljive za `authenticated`; cena in trajanje se vedno prebereta iz `services`/`customer_service_preferences` v bazi; odjemalec ju ne more poslati | SQL 10, 50; unit |
| Nedovoljene spremembe statusa | Stroga pravila prehodov: `confirmed → in_progress / no_show (šele po začetku)`, `in_progress → confirmed`; `completed`, `cancelled`, `no_show` so končni | SQL 50 |
| Uporabnik si poviša vlogo | `salon_memberships` brez pisalnih pravic za `authenticated`. **Upravljanje članov še ne obstaja** (člane je trenutno mogoče dodati le prek SQL/`service_role`) | SQL 10 |
| Dvojna rezervacija (race) | Zaklep vrstice frizerja v vseh funkcijah, ki spreminjajo čas (enoten vrstni red: frizer → termin) + exclusion constraint | `concurrency.sh` (10 vzporednih → 1) |
| Podvojena zahteva / sočasni zahtevi z istim ključem | `idempotency_key` (unikaten po salonu); preverjanje pod zaklepom; `unique_violation` na ključu vrne obstoječo rezervacijo; `lib/booking` ob neuspešnem predpreverjanju ponovno preveri ključ | `concurrency.sh` (8 vzporednih → 1 termin, 1 stranka, isti id), unit, API |
| Osirotele stranke ob neuspešni rezervaciji | Nova stranka + rezervacija v eni transakciji (`admin_create_appointment_new_customer`) | SQL 50, unit, API |
| Ugibanje povezave za odpoved | 32 bajtov naključnega žetona, v bazi samo SHA-256; enaka napaka za neveljaven/že odpovedan termin | SQL 10 |
| Zloraba SECURITY DEFINER | Vse imajo `search_path = ''`, popolnoma kvalificirana imena; notranje funkcije `_*` niso izvršljive za `authenticated`; `public_*` in outbox le `service_role` (preverjeno v katalogu) | SQL 50 |
| Javno naročanje | Strežnik vsili `pub:` ključ, privzeto trajanje, ceno; odgovori brez notranjih ID-jev, varnostnega časa in osebnih podatkov; enotno sporočilo za neveljaven/porabljen žeton (ni enumeracije) | SQL 60, `public_test.py` |
| Žeton za odpoved | 256-bitni naključni žeton, v bazi le SHA-256; strani `no-referrer` + `noindex`; replay ga ne vrne ponovno | SQL 60 |
| Zloraba javnega obrazca | Rate limit (IP 10/h, telefon 5/h, branje 300/5 min, odpoved 30/h – nastavljivo z env), honeypot, obvezna potrditev obvestila | `public_test.py`, concurrency.sh |
| Zloraba cron endpointa | `GET /api/cron/notifications` zahteva `Authorization: Bearer $CRON_SECRET` (primerjava v konstantnem času); brez skrivnosti (ali < 16 znakov) vrne 503; odgovor brez osebnih podatkov | unit `cron-route`, HTTP |
| Branje žetonov za odpoved iz outboxa | `payload` ni berljiv za `authenticated` (pravice po stolpcih); žeton se odstrani ob vsakem končnem stanju sporočila | SQL 70 |
| Dvojna obdelava obvestil | `claim_notifications` s `SKIP LOCKED` + `claim_token`; izid zapiše le imetnik prevzema | SQL 70, concurrency.sh (4 workerji) |
| Osebni podatki v logih | worker logira le id, kanal, predlogo, maskiranega prejemnika; `redact()` odstrani žetone, telefonske številke, e-naslove, ključe; napake ponudnikov se shranijo očiščene | unit, `test:ui` (pregled strežniškega loga) |
| Uhajanje skrivnosti | `SUPABASE_SECRET_KEY` le v `lib/supabase/admin.ts` z `import "server-only"`; nikoli `NEXT_PUBLIC_`; uporabljata ga samo javni strežniški del (`lib/api/public.ts`, `app/book/*`) in worker obvestil. `INFOBIP_API_KEY`, `RESEND_API_KEY`, `CRON_SECRET` le v strežniških modulih (`server-only`). `test:ui` preveri, da nobene od teh skrivnosti ni v brskalniškem paketu | pregled kode |
| CSRF – Admin API | Pisalne zahteve s piškotkom zahtevajo `Origin` iste domene (ali `Sec-Fetch-Site: same-origin`); Bearer žetoni niso izpostavljeni CSRF | API |
| CSRF – Server Actions | Vgrajena zaščita Next.js (primerjava `Origin` in `Host`) | – (zanašamo se na ogrodje) |
| Napačen/tuj salon v `X-Salon-Id` | Uporabi se samo salon, katerega član je uporabnik; sicer `403 no_salon` | API |
| Predpomnjenje zasebnih odgovorov | `Cache-Control: no-store`; Route Handlerji se vedno izvedejo ob zahtevi (`connection()`) | API |
| Zloraba API telesa | JSON ≤ 64 KB, `Content-Type` obvezen, Zod validacija | API |
| Uhajanje internih napak | Neznane napake → `500` s splošnim sporočilom; podrobnosti le v strežniškem logu | unit |
| Realtime razkrije podatke | Zasebni broadcast kanal `salon:<id>:calendar` s sporočili samo `{table, op, id}`; branje dovoli RLS na `realtime.messages` (`calendar_topic_allowed`) le članom salona; odjemalci ne morejo pošiljati (ni INSERT politike) | SQL 30 (emulacija) |
| XSS | React escaping; brez `dangerouslySetInnerHTML` | pregled kode |
| SQL injection | Samo parametrizirani klici supabase-js/RPC; iskalni filtri PostgREST so očiščeni posebnih znakov (`lib/customers/search.ts`) | unit |

## Pravice po vlogah (dejansko stanje)

| Vir | owner | manager | employee |
|---|---|---|---|
| Profil salona (ime, naslov, kontakt) | beri/piši | beri | beri |
| Nastavitve naročanja, storitve, urnik, izjeme | beri/piši | beri/piši | beri |
| Stranke, posebne nastavitve | beri/piši/briši* | beri/piši/briši* | beri/piši |
| Rezervacije (samo prek funkcij) | vse | vse | vse |
| Blokade | dodaj/briši | dodaj/briši | dodaj |
| Člani salona | beri (upravljanje še ni implementirano) | beri | beri |
| Outbox, audit log | beri | beri | – |

\* Brisanje stranke je mogoče le, če nima rezervacij; zabeleži se v audit log.

## Audit log (implementirano)

- ustvarjanje salona;
- spremembe tedenskega urnika;
- premik/zamenjava storitve termina;
- ročna sprememba cene ob zaključku obiska;
- brisanje stranke;
- izvoz podatkov stranke (GDPR);
- anonimizacija stranke (na zahtevo ali po politiki hrambe, z razlogom `request`/`retention`).

Ni še: spremembe vlog (upravljanje članov ne obstaja).

## GDPR

- Zbiramo le: ime, priimek, telefon, (neobvezno) e-pošto, opombe frizerja.
- Privolitev za trženje je ločeno polje (`marketing_consent`, `marketing_consent_at`); javni obrazec zahteva potrditev obvestila o obdelavi (besedilo nastavljivo v Nastavitvah, sicer privzeto) in ponuja ločeno, neobvezno privolitev za trženje.
- **Pravica do dostopa / prenosljivosti:** na strani stranke »Varstvo podatkov (GDPR) → Izvozi podatke stranke« (JSON: podatki stranke, posebne nastavitve, vsi termini z obiski, poslana obvestila; brez notranjih žetonov). Le lastnik/vodja, zabeleženo v audit log. API: `GET /api/admin/customers/:id/export`.
- **Pravica do izbrisa:** »Odstrani osebne podatke« (`admin_anonymize_customer`, lastnik/vodja, nepovratno). Odstrani ime, telefon, e-pošto, opombe, privolitev za trženje, posebne nastavitve, opombe k terminom in obiskom, žetone za odpoved, prejemnike in vsebino obvestil; neposlana obvestila prekliče. Ostanejo datumi, storitve, cene in trajanja (brez osebe) za statistiko. Zavrne se, če ima stranka prihodnji termin (najprej ga je treba odpovedati). Ista telefonska številka pozneje ustvari nov profil. `anonymized_at` lahko nastavi le funkcija (sprožilec).
- **Roki hrambe** (`apply_data_retention`, dnevni cron `/api/cron/maintenance`, samo `service_role`):
  - stranka brez termina v zadnjih *N* mesecih se anonimizira – *N* nastavi salon v Nastavitvah (12–120, privzeto **24**);
  - prejemnik in vsebina obvestil se odstranita po **90 dneh**;
  - audit log se hrani **36 mesecev**; zapisi omejevalnika 2 dni.
- E-pošta, vpisana ob javni rezervaciji za profil brez e-pošte, se shrani le na termin (`notify_email`), vključena je v izvoz in odstranjena ob anonimizaciji.
- Plačljivih SMS salon ne more vklopiti sam (pravice na stolpcih `salon_settings`); mesečna meja prepreči nenadzorovane stroške.
- Roki so tehnična privzeta vrednost, ne pravni nasvet; salon kot upravljavec jih prilagodi svoji evidenci dejavnosti obdelave. Računovodski podatki (računi, davčna blagajna) niso v Salončiću.

## Odprta tveganja (pred produkcijo)

1. **Rate limiting** je implementiran za javne endpointe in javne Server Actions (na IP in na telefonsko številko). Admin API ga še nima (zaščiten s prijavo). Omejevalnik se ob napaki baze odpre (namerno). IP se bere iz `x-real-ip`/`x-forwarded-for`, kar je zanesljivo le za Vercelovim proxyjem.
2. **Pravi Supabase delno preizkušen** (staging, `STAGING_VERIFICATION.md`): RLS, pravice, rezervacije in outbox na PostgreSQL 17 delujejo. Še ne preizkušeno: Auth (piškotki, `getClaims`), PostgREST (vgnezdene poizvedbe), Realtime politika na `realtime.messages` in prejemanje `realtime.send` na zasebnem kanalu so testirani le z emulacijo/posnemanjem.
3. Blokado je mogoče ustvariti čez obstoječo rezervacijo (namerno – z opozorilom); neposreden INSERT/UPDATE v `blocked_times` mimo `admin_add_blocked_time` ne zaklene vrstice frizerja (invariante to ne krši, ker so prekrivanja blokad z rezervacijami dovoljena).
4. Upravljanje članov in vlog ter audit sprememb vlog ne obstaja.
5. Monitoring, backup (PITR) in pogodba o obdelavi (DPA) z Infobip in Resend niso urejeni. Resend: preverite lokacijo obdelave podatkov (EU) pred produkcijo.
6. Obvestila so »vsaj enkrat«: pri SMS je v redkih primerih mogoča podvojitev (glej `NOTIFICATIONS.md`). Poročila o dostavi: Resend webhook s preverjanjem podpisa Svix; za SMS niso implementirana.

## Pred produkcijo (kontrolni seznam)

- [x] Migracije uporabljene na staging projektu (`salonflow-staging`, 2026-11-26); Security Advisor brez napak, opozorila pregledana (`STAGING_VERIFICATION.md`)
- [x] Varnostni/RLS/outbox preizkus na staging bazi (`tests/staging/verify.sql`: 45/46; Realtime dostava še ni preverjena)
- [ ] Ročni preizkus prijave, koledarja in Realtime (dve napravi, dva salona)
- [x] Rate limiting aktiven (javni del; vrednosti preveriti v produkciji)
- [ ] Backup (PITR) vklopljen
- [ ] Monitoring napak in outbox (število `failed`)
- [ ] Pogodba o obdelavi podatkov s SMS/e-poštnim ponudnikom
- [ ] `CRON_SECRET`, `INFOBIP_*`, `RESEND_API_KEY`, `EMAIL_FROM`, `NEXT_PUBLIC_SITE_URL` nastavljeni; preizkusni SMS in e-pošta prispeta; cron teče (paket Pro ali zunanji razporejevalnik)
