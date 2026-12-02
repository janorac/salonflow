# Salončić – načrt implementacije

Stanje: **2026-12-02** (Faza 8)

| Faza | Vsebina | Stanje |
|---|---|---|
| 1 | Next.js 16, TS, Tailwind 4, UI komponente, Supabase klienti, `proxy.ts`, prijava/registracija/odjava, onboarding salona, ogrodje navigacije, dashboard z dejanskimi podatki | ✅ |
| 2 | Migracije, RLS, sestavljeni FK, exclusion constraint, poslovne funkcije, outbox, seed, SQL testi | ✅ |
| 5 (jedro) | `lib/availability` – algoritem prostih terminov + unit testi (DST, odmori, najava) | ✅ (vnaprej, ker je kritičen) |
| 3 | Upravljanje salona: storitve (CRUD, deaktivacija, vrstni red), stranke (iskanje, zgodovina, posebne nastavitve, predlog trajanja), tedenski urnik s kopiranjem med dnevi, dopust/prazniki/posebni dnevi, blokade, nastavitve salona in naročanja | ✅ |
| 4 | ✅ Koledar: dnevni/tedenski pogled, kartice (varnostni čas ločeno), klik na prost termin → rezervacija, podrobnosti, premik, odpoved, Realtime | ✅ |
| 5 | ✅ `lib/booking` (celoten življenjski cikel rezervacije), `lib/admin/*` (stranke, storitve, urnik, Pregled), Admin API `/api/admin/*` (glej `API.md`), enotna Zod validacija, 409/422 obravnava, idempotenca. `GET /api/admin/analytics` dodan v Fazi 8 | ✅ |
| 6 | ✅ Javna stran `/book/[slug]` (3 koraki, mobilno), potrditvena/odpovedna stran `/book/manage?t=…`, `/api/public/*`, rate limiting v bazi, varna odpoved z žetonom, obvestilo o obdelavi podatkov. Uporablja **isti** `lib/availability` (način `public`) in iste SQL funkcije kot admin. Preverjeno lokalno; na pravem Supabase še ne | ✅ lokalno |
| 7 | ✅ Outbox worker (Vercel Cron + takojšnje pošiljanje prek `after()`), žetoni prevzema, ponovitve z eksponentnim čakanjem, zastarela sporočila se ne pošljejo, SMS adapter (Infobip), e-poštni adapter (Resend), slovenske predloge (SMS + HTML/tekst). Glej `NOTIFICATIONS.md`. Preverjeno lokalno s posnemanimi ponudniki; pravi Infobip/Resend in pravi Supabase še nista preizkušena | ✅ lokalno |
| 8 | ⏳ ✅ staging (migracije 1–11), Vercel Preview, Realtime na pravem Supabase, sočasnost s pravimi hkratnimi zahtevami (`STAGING_VERIFICATION.md`). ✅ lokalno, čaka migraciji 12 in 13 na stagingu: statistika, GDPR izvoz/anonimizacija/hramba, indeksi FK; e-pošta kot privzeti kanal, e-poštni opomnik, »Dodaj v koledar« (.ics), SMS izbirno z mesečno mejo. ✅ Nova vizualna identiteta Salončić in centraliziran design system. Ostalo: test s frizerjem, pravi Resend/Infobip | |

## Testna pokritost obveznih scenarijev (§15)

| # | Scenarij | Kje | Stanje |
|---|---|---|---|
| 1 | Sočasna rezervacija istega termina | `tests/sql/concurrency.sh` (10 vzporednih odjemalcev → 1 uspe) | ✅ |
| 2 | Rezervacija med odmorom | SQL (`SF409`) + unit | ✅ |
| 3 | Izven delovnega časa | unit (`isSlotAvailable`) | ✅ |
| 4 | Individualno trajanje | SQL (admin 20 min, javno 30+5) + unit | ✅ |
| 5 | Sprememba privzetega trajanja ne spremeni zgodovine | SQL | ✅ |
| 6 | Odpoved sprosti termin | SQL | ✅ |
| 7 | Salon A → podatki salona B | SQL (RLS, FK, funkcije) | ✅ |
| 8 | SMS ponudnik ne deluje | SQL 10/70, unit (worker), HTTP (`notifications_test.py`: ponudnik ne deluje → rezervacija ostane, ponovitev po okrevanju) | ✅ |
| 9 | Podvojena zahteva | SQL (`idempotency_key`) | ✅ |
| 10 | Poletni/zimski čas | unit | ✅ |
| 11 | Brez e-pošte ni e-poštnega obvestila | SQL 10/70, HTTP | ✅ |
| 12 | Neznanec ne pride do podatkov strank | SQL (anon brez pravic, javni podatki brez PII) | ✅ |

## Tehnična revizija pred Fazo 6

Pregledano: `lib/booking`, `lib/availability`, `lib/api`, `lib/admin`, vsi `/api/admin/*`, vse Server Actions, migracije 1–5, RLS in privilegiji (tudi v sistemskem katalogu migrirane baze), Realtime funkcije/politike, vsi testi; dokumentacija primerjana s kodo. Popravki so v migraciji `20261125000006_audit_fixes.sql` in v kodi.

| # | Ugotovitev | Resnost | Popravek |
|---|---|---|---|
| R1 | `authenticated` je lahko spremenil `salon_id`/`id` zapisov; član dveh salonov bi lahko premaknil npr. stranko v drug salon (RLS preveri le novi salon) | visoka (izolacija) | sprožilec `prevent_tenant_change` na 14 tabelah |
| R2 | Sočasni zahtevi z istim `idempotency_key`: druga je lahko pri predpreverjanju videla prvo rezervacijo in vrnila **409** namesto prvotne rezervacije | srednja | `lib/booking` ponovno preveri ključ po neuspešnem predpreverjanju; `_create_appointment` ob `unique_violation` na ključu vrne replay |
| R3 | Admin je lahko rezerviral **neaktivno** storitev | nizka | preverjanje v `admin_create_appointment` |
| R4 | Nova stranka je nastala v **ločeni zahtevi** pred rezervacijo → osirotele stranke ob 409/422; ob sočasnih ponovitvah brez telefona tudi podvojene stranke | srednja | `admin_create_appointment_new_customer` (stranka + rezervacija v eni transakciji, ključ preverjen pod zaklepom pred vstavljanjem stranke) |
| R5 | `admin_update_appointment` je zaklepal termin pred frizerjem (obraten vrstni red kot ostale funkcije) | nizka (preventivno; zastoja nisem uspel reproducirati) | enoten vrstni red: frizer → termin |
| R6 | `admin_set_appointment_status` je dovolil `no_show → confirmed/in_progress` (ponovna aktivacija brez preverjanja blokad) in `no_show` pred začetkom termina | srednja | končni avtomat; `completed`, `cancelled`, `no_show` so končni |
| R7 | Ponovna odpoved je vrnila napako (422) – neprijazno za ponovljene zahteve | nizka | idempotentna odpoved (brez drugega obvestila) |
| R8 | Brisanje stranke (osebni podatki) ni bilo zabeleženo, čeprav je dokumentacija to trdila | nizka | sprožilec v `audit_logs` |
| R9 | Preslikava napak: FK (`23503`), CHECK (`23514`), neveljavne vrednosti (`22P02`, `22007`…), zastoj (`40P01`/`40001`) in `PGRST116` so vračali **500** | srednja | razširjen `lib/booking/errors.ts` |
| R10 | Rezervno osveževanje koledarja: po prekinitvi Realtime zamujene spremembe niso bile ponovno naložene ob ponovni povezavi/vrnitvi na zavihek | nizka | osvežitev po ponovni naročnini, ob `visibilitychange` in `online` |
| R11 | Admin API je za stranke vračal `snake_case`, drugje `camelCase` | nizka (API pogodba) | enotni DTO v `lib/admin/customers.ts` |
| R12 | Ni bilo prikaza napak (napaka je pokazala privzeto stran Next.js) | nizka | `app/(dashboard)/error.tsx` |
| D1 | `SECURITY.md` je trdil, da obstajajo upravljanje članov, audit sprememb vlog, izvoz GDPR in pravice za statistiko – nič od tega ni implementirano | dokumentacija | `SECURITY.md` napisan po dejanskem stanju |

Preverjeno brez ugotovitev: vse SECURITY DEFINER funkcije imajo `search_path = ''`; `anon` nima pravic na nobeni funkciji/tabeli; notranje `_*` funkcije niso izvršljive za `authenticated`; `public_*` in outbox le `service_role`; RLS na vseh tabelah; CSRF in `X-Salon-Id` pri Admin API; Realtime politika le za člane; ohranjanje posnetka pri premiku; ponovni izračun ob zamenjavi storitve.

## Faza 6 – odločitve

1. **En rezervacijski sistem.** Javni tok kliče `computeAvailableSlots`/`isSlotAvailable` (način `public`: brez individualnega trajanja, brez preseganja delovnega časa, min. najava, maks. obdobje, 15-min mreža) in SQL `public_create_booking`, ki uporablja isto `_create_appointment` kot admin. Končno odloči exclusion constraint.
2. **Žeton za odpoved** se vrne samo javnemu toku (stranka ga takoj dobi na potrditveni strani); admin funkcije ga odstranijo. V bazi je le SHA-256.
3. **Idempotenca:** javni ključi dobijo strežniško predpono `pub:`; replay vrne isti termin **brez** žetona (žeton se ne razkrije drugič).
4. **Rate limiting** v PostgreSQL (`rate_limit_buckets`, `rate_limit_hit`) – deluje prek več Vercel instanc. Ključi so zgoščeni (IP, telefon). Ob napaki baze se *odpre* (zapis v log), da izpad omejevalnika ne ustavi naročanja.
5. **Brez Realtime za anonimne** (zasebnost): osvežitev ob 60 s, ob vrnitvi na zavihek in ob 409.
6. Slug `manage` je rezerviran (app + CHECK v bazi), ker ga uporablja `/book/manage`.
7. Javne strani: `referrer: no-referrer` (žeton v URL-ju ne uhaja), `noindex`, honeypot polje proti botom.

## Faza 7 – odločitve

1. **Pregled pred začetkom:** outbox, razvrščanje (`_enqueue_notifications`), preklic opomnikov in osnovni prevzem so obstajali od Faze 2; workerja, adapterjev in predlog ni bilo. `.env.example` je navajal, da se sporočila brez ponudnika »zapišejo v log« – to ni bilo implementirano in je odstranjeno.
2. **Žeton prevzema** (`claim_token`): stari `mark_*(id, …)` je lahko zapisal izid tudi worker, ki mu je zaklep že potekel. Nove funkcije zahtevajo žeton; stare podpise sem odstranil (test v `10_rls_and_booking` je prilagojen novemu podpisu, preverjanja ostajajo).
3. **Zastarela sporočila** se pri prevzemu prekličejo (odpovedan/premaknjen termin, opomnik < 30 min pred terminom, potrditev po začetku termina).
4. **Trajna napaka** (`p_retryable = false`) takoj konča poskuse; omejitev poskusov ni nikoli presežena (prej je zaklep, ki je potekel, lahko povečal `attempts` čez maksimum).
5. **Žeton za odpoved** se odstrani iz payloada ob vsakem končnem stanju (poslano, trajno neuspešno, preklicano); osebje stolpca `payload` ne more brati.
6. **Takojšnje pošiljanje:** po uspešni rezervaciji/spremembi/odpovedi `after()` zažene worker (8 s); cron je varnostna mreža in skrbi za opomnike in ponovitve.
7. **SMS brez šumnikov** (GSM-7) – polovica dolžine/cene; nastavljivo s `SMS_UNICODE`.
8. **Opomnik je samo SMS** (kot doslej); e-poštni opomnik ni dodan.
9. Natanko enkrat ni mogoče zagotoviti; e-pošta je zaščitena z idempotenčnim ključem, SMS z iskanjem po lastnem messageId pred ponovitvijo (podrobnosti v `NOTIFICATIONS.md`).

## Urnik po dnevih – odločitve

1. Nov zaslon **Nastavitve → Urnik po dnevih**: frizer za vsak dan v tednu vnaprej izbere *Redni urnik*, *Po meri* (do 6 intervalov) ali *Ne delam*; pomoč: »Kopiraj prejšnji teden«, »Enako tudi naslednji dan«, »Ves teden po rednem urniku«, prikaz skupnih ur tedna.
2. Brez nove tabele: dnevi se shranijo kot `schedule_exceptions` (že podpira več intervalov na datum) – algoritem razpoložljivosti ostaja en sam, javno in admin naročanje ga uporabljata nespremenjeno.
3. Shranjevanje tedna je ena transakcija (`admin_save_day_plan`); pretekli dnevi so zaklenjeni.
4. Obstoječi termini, ki po spremembi padejo izven delovnega časa, se **ne** odpovejo samodejno – frizer dobi opozorilo s številom terminov.
5. **Sočasnost (migracija 10):** vsaka sprememba urnika poveča `staff_members.schedule_version`; javna rezervacija pošlje različico, s katero je bil termin preverjen, baza jo pod zaklepom frizerja primerja in ob razliki vrne 409 (stranka dobi osvežene termine). Pravila delovnega časa ostanejo samo v `lib/availability`. Admin rezervacija različice ne preverja (frizer lahko vedno rezervira tudi izven delovnega časa s potrditvijo) – znana omejitev.
6. Popravljena napaka v obrazcih: po napaki strežnika (zaseden čas, izven delovnega časa) se je izbrana ura v spustnem seznamu vrnila na prvotno vrednost; zdaj ostane izbrana (regresijski UI test).

## Predlog za prodajo (čaka potrditev lastnika)

Vir: dokument »SalonFlow – načrt prodaje in poslovanja« in preglednica »SalonFlow – izračun donosnosti« (2026-11-27). Nič od spodnjega še ni implementirano; točka 1 spreminja zaklenjeno odločitev »Obvestila: SMS in e-pošta«, zato zahteva izrecno potrditev.

| Prioriteta | Funkcionalnost | Razlog |
|---|---|---|
| 1 | E-poštni opomnik 24 h prej + priponka »Dodaj v koledar« (.ics); e-pošta privzeti kanal | SMS v Sloveniji ~0,14 €/sporočilo (Infobip cenik) – ~62 €/salon/mesec, več kot naročnina |
| 2 | SMS kot nastavitev salona + SMS-paketi (stanje, poraba, blokada ob 0) | SMS kot plačljiv dodatek |
| 3 | Naročnine in računi (paket, število frizerjev, opomin ob neplačilu) | zaračunavanje |
| 4 | Več frizerjev na salon (izbira frizerja pri javnem naročanju) | cena +10 €/frizer |
| 5 | Polog pri spletni rezervaciji | manj neprihodov |
| 6 | PWA | namestitev na telefon/tablico |
| 7 | Mesečno poročilo salonu | manj odhodov |

## Testiranje

| Ukaz | Kaj preveri |
|---|---|
| `npm run check` | TypeScript, ESLint, unit testi (vitest) |
| `npm run test:db` | migracije + RLS/poslovne funkcije na pravem PostgreSQL + test sočasnosti |
| `npm run test:ui` | Admin API prek HTTP (auth, CSRF, vloge, statusne kode) + vse strani (namizje, tablica, telefon), koledar in obrazci v pravem brskalniku proti posnemanemu Supabase (`tests/ui/mock-supabase.mjs`) – preveri, kaj Server Actions pošljejo v bazo. `tests/ui/public_test.py`: javni API (brez PII, 201/200 replay/409/422/429, odpoved) in celoten tok naročanja na telefonu; preveri tudi, da skrivni ključ ni v brskalniškem paketu. `tests/ui/notifications_test.py`: cron zaščita, takojšnje pošiljanje, ponudnik ne deluje, sprejeto-a-izgubljeno, zavrnitev, odpoved; v brskalniškem paketu in strežniškem logu ni skrivnosti ali žetonov |

## Predpostavke (dokumentirane odločitve)

1. **Ena prijava = en salon** v MVP (`requireSalon` vzame prvo članstvo). Shema podpira več.
2. **Registracija frizerja** je odprta (SaaS onboarding); po potrditvi e-pošte uporabnik ustvari salon.
3. **Admin lahko rezervira tudi izven delovnega časa** (npr. dogovor po telefonu); prekrivanje z drugimi termini in blokadami je vedno prepovedano.
4. **Javno naročanje** nikoli ne uporabi posebnih nastavitev stranke in ne spreminja obstoječega profila (identiteta ni preverjena).
5. **Žeton za odpoved** se v čistopisu vrne le javnemu toku (potrditvena stran) in je v payloadu potrditvenega obvestila (po pošiljanju se izbriše); v bazi je le SHA-256.
6. **Exclusion constraint** velja za `confirmed` in `in_progress`; `no_show`/`completed` termina ne blokirata.
7. **Opomnik** se ne načrtuje, če bi bil manj kot 30 min v prihodnosti.
8. Supabase ključi: nova shema `sb_publishable_…` / `sb_secret_…`.
9. Posebni delovni dan **zamenja** redni urnik za tisti datum; vnos za isti datum prepiše prejšnjega.
10. Blokado lahko doda vsak član salona, odstrani pa lastnik/vodja. Blokada čez obstoječo rezervacijo je dovoljena, vendar prikaže opozorilo (rezervacija ostane).
11. Predlog trajanja se pokaže šele po 3 obiskih in razliki ≥ 5 min; zaokrožen na 5 min; uveljavi se samo s klikom.
12. Stranko je mogoče izbrisati le, če nima rezervacij (anonimizacija po GDPR pride v Fazi 8).
13. Čas se izbira s spustnimi seznami v 24-urnem zapisu (neodvisno od jezika brskalnika).
14. **Koledar – admin pravila:** rezervacija/premik izven delovnega časa zahteva izrecno potrditev (»Da, rezerviraj izven delovnega časa«); prekrivanje z aktivno rezervacijo ali blokado ni nikoli dovoljeno (predpreverjanje z `lib/availability` + baza: 23P01/SF409 → sporočilo o konfliktu).
15. **Premik** ohrani posnetek trajanja, varnostnega časa in cene. **Zamenjava storitve** na terminu na novo izračuna trajanje (z upoštevanjem posebnih nastavitev stranke). Zaključenih, odpovedanih in »ni prišel« terminov ni mogoče urejati.
16. **Realtime:** namesto `postgres_changes` (cele vrstice) sprožilci pošiljajo na zasebni kanal `salon:<id>:calendar` samo `{table, op, id}`; dostop do kanala preverja RLS na `realtime.messages` (`calendar_topic_allowed`). Odjemalec ob sporočilu osveži podatke prek RLS-preverjenih funkcij. Napaka Realtime nikoli ne prepreči rezervacije. Če Realtime ni na voljo, se koledar osveži vsako minuto.
17. Varnostni čas zaključenih/odpovedanih terminov se v koledarju ne prikazuje (ne zaseda časa).
18. Privzeti pogled koledarja je **dan**; na telefonu je tedenski pogled seznam po dnevih.
19. Vsak odprt obrazec za novo rezervacijo ima svoj `idempotency_key` – dvojni klik ne ustvari dveh terminov.
20. **Plasti:** `lib/availability` odloča, ali je čas prost (čista pravila); `lib/booking` je edina implementacija življenjskega cikla rezervacije (validacija → ponovitev po ključu → predpreverjanje z `lib/availability` → transakcijska funkcija v bazi → preslikava napak); Server Actions in `/api/admin/*` sta le tanka adapterja.
21. **Idempotenca** se preveri *pred* predpreverjanjem razpoložljivosti (sicer bi prvotna rezervacija »zasedla« sama sebe); API sprejme ključ v telesu ali v glavi `Idempotency-Key`; ponovitev vrne `200` z `idempotentReplay: true`.
22. **Izven delovnega časa** v API: `422 outside_working_hours`, dokler odjemalec ne pošlje `allowOutsideWorkingHours: true` (enako kot potrditveno polje v koledarju).
23. **API avtentikacija:** piškotek seje ali `Authorization: Bearer`; pisanje s piškotkom zahteva `Origin` iste domene (CSRF). `X-Salon-Id` izbere salon pri več članstvih.
24. Dodaten endpoint `POST /api/admin/appointments/:id/status` (Začni / Ni prišel), ker ga koledar potrebuje in ga specifikacija ne pokrije.
25. `startAt` se pred shranjevanjem vedno normalizira v UTC.
26. Ponovljena zahteva z istim ključem vrne prvotno rezervacijo **ne glede na telo** zahteve (telo se ne primerja).
27. Pri novi stranki z obstoječo telefonsko številko se uporabi obstoječa stranka (ne spremeni se) – tudi pri admin vnosu.
28. Prehodi statusov: `confirmed → in_progress | no_show` (no_show šele po začetku), `in_progress → confirmed`; `completed`, `cancelled`, `no_show` so končni in jih ni mogoče urejati ali odpovedati.

## Tehnične opombe / tveganja

- Next.js 16 ima vklopljen **Cache Components** in *Partial Prerendering*: vsi dostopi do sej so v `<Suspense>`; `middleware.ts` se zdaj imenuje `proxy.ts`.
- SMS: Infobip, e-pošta: Resend (zamenljiva adapterja; utemeljitev in primerjava v `NOTIFICATIONS.md`). Vsakominutni Vercel Cron zahteva paket Pro.
- Realtime na javni strani ni (anon nima dostopa do tabel); javna stran osveži termine vsakih 60 s, ob vrnitvi na zavihek in ob konfliktu 409.
