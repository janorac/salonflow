# SalonFlow – preverjanje na Supabase staging (Faza 8, korak 1)

Datum: 2026-11-26. Projekt: `salonflow-staging` (ref `anctwjaccgcwhprmwgww`), organizacija Račun.Ai, regija `eu-central-1` (Frankfurt), PostgreSQL 17.12. Projekt je bil ustvarjen nov in prazen; strošek ob ustvarjanju 0 € (brez potrditvenega obrazca za strošek).

Skrivni ključ projekta (`SUPABASE_SECRET_KEY`) ni bil prebran, prikazan ali zapisan nikamor. Ključi Infobip/Resend niso bili uporabljeni.

## 1. Migracije

| # | Migracija | Stanje |
|---|---|---|
| 1 | `core_schema` | ✅ |
| 2 | `security_and_functions` | ✅ |
| 3 | `salon_management` | ✅ (prvi poskus je potekel, ker potrditveno vprašanje Supabase ni dobilo odgovora; preverjeno, da ni bil uporabljen, nato uporabljen enkrat) |
| 4 | `calendar` | ✅ |
| 5 | `booking_api` | ✅ |
| 6 | `audit_fixes` | ✅ |
| 7 | `public_booking` | ✅ |
| 8 | `notifications` | ✅ (s popravkom spodaj) |

**Popravek med uvajanjem:** `_notification_obsolete_reason` je bila označena `immutable`, čeprav uporablja `now()`; spremenjeno v `stable` (v repozitoriju in na stagingu). Lokalni SQL testi po popravku: vsi uspešni.

**Enakost sheme:** kontrolne vsote za funkcije (vsebina, volatilnost, SECURITY DEFINER, `search_path`), stolpce, omejitve, RLS politike, sprožilce, pravice na funkcijah, tabelah in stolpcih outboxa so **identične** med stagingom in lokalno bazo (z enako kolacijo razvrščanja). Ročni prepis migracij je torej točen.

## 2. Supabase Advisor

| Vrsta | Ugotovitev | Ocena |
|---|---|---|
| Varnost – INFO | `rate_limit_buckets`: RLS brez politik | namerno: dostop ima le `service_role` |
| Varnost – WARN (19) | SECURITY DEFINER funkcije, ki jih lahko kliče `authenticated` (`admin_*`, `create_salon`, `is_salon_member`, `has_salon_role`, `calendar_topic_allowed`) | namerno: vsaka `admin_*` preveri vlogo (`_require_role`); pomožne funkcije vračajo le, ali je **klicatelj** član. Nobena `public_*` ali funkcija workerja ni na seznamu (le `service_role`) |
| Zmogljivost – INFO (14) | tuji ključi brez pokrivnega indeksa (sestavljeni `(salon_id, …)`) | smiselno dodati v Fazi 8 (pospeši brisanje in združevanja) |
| Zmogljivost – INFO (13) | neuporabljeni indeksi | prazna baza – ni pomembno |
| ERROR | – | ni nobene |

## 3. Funkcionalni in varnostni preizkus (`tests/staging/verify.sql`)

Ena transakcija, ki se na koncu namerno razveljavi – v bazi ne ostane noben testni podatek (preverjeno: 0 uporabnikov, salonov, rezervacij, obvestil). Prave vloge (`anon`, `authenticated`, `service_role`), pravi `auth.uid()` iz JWT trditev, pravi `realtime.send`.

**Rezultat: 45 od 46 uspešnih**; edina neuspešna točka je Realtime (spodaj).

Preverjeno:
- izolacija salonov (uporabnik B ne vidi/ne spreminja/ne vstavlja podatkov salona A, ne kliče koledarja in rezervacij salona A);
- zaposleni ne more spremeniti cene; nihče si ne more spremeniti vloge;
- `authenticated` ne more klicati javnih funkcij, workerja, omejevalnika ali brati `payload` outboxa; `anon` nima dostopa do tabel in funkcij;
- javna rezervacija: privzeto trajanje 30 + 5 min (posebne nastavitve se ne upoštevajo), žeton za odpoved, ponovitev z istim ključem brez novega žetona, prekrivanje → `23P01`, minimalna najava → `SF422`;
- obvestila v isti transakciji (SMS + e-pošta z žetonom, opomnik brez žetona); brez e-naslova ni e-pošte;
- admin: posebno trajanje 20 min za znano stranko, blokada → `SF409`, sprememba storitve ne spremeni zgodovine, zaključen termin ni mogoče odpovedati, prenos stranke v drug salon zavrnjen;
- odpoved z žetonom sprosti termin, ponovna uporaba žetona → `SF404`;
- worker: prevzem z žetonom prevzema, tuj žeton ne more zapisati izida, ponovitev z zamikom, zastarela potrditev po odpovedi se ne pošlje, ob pošiljanju se žeton odstrani, statistika brez osebnih podatkov;
- časovni pas: 29. 3. in 25. 10. 2026 v `Europe/Ljubljana` pravilno pretvorjena v UTC.

## 4. Česa ni bilo mogoče preveriti

| Področje | Zakaj | Kako preveriti |
|---|---|---|
| **Dostava Realtime sporočil** – *preverjeno 2026-12-01 v brskalniku, glej 4b* | `realtime.messages` v novem projektu še nima dnevnih particij (ustvari jih storitev Realtime, ko teče). `realtime.send` napako po zasnovi pogoltne (`RAISE WARNING`), zato sporočilo ni bilo zapisano. Rezervacija ni bila ovirana (namerno). Particije ne more ustvariti nihče razen storitve Realtime (`permission denied for schema realtime`). | Po namestitvi aplikacije odpreti koledar v dveh brskalnikih (dva salona) in preveriti, da se koledar osveži ob rezervaciji. Do takrat koledar deluje z rezervnim osveževanjem vsako minuto. |
| Pravila dostopa do kanala | Preverjena neposredno prek `calendar_topic_allowed` (to funkcijo uporablja politika): član salona A → da; drug salon, ponarejen ali napačen kanal → ne; `anon` → ni pravice. | (opravljeno) |
| Sočasnost (dvojne rezervacije, več workerjev) – *rezervacije preverjene 2026-12-01 s hkratnimi zahtevami iz brskalnika, glej 4b; več workerjev še ne* | Orodje izvaja poizvedbe zaporedno v eni povezavi; brez gesla baze ni mogoče odpreti več povezav. | Logika je enaka kot lokalno (PG16, `concurrency.sh`: 10 → 1 rezervacija, 4 workerji → vsako sporočilo enkrat). Na stagingu lahko `concurrency.sh` poženete s povezavnim nizom baze. |
| Supabase Auth (registracija, prijava, piškotki) | Zahteva tekočo aplikacijo s publishable ključem. | Ročni preizkus po namestitvi na Vercel (preview). |
| HTTP API, javna stran, cron | Zahteva namestitev aplikacije. | Vercel preview + `SUPABASE_SECRET_KEY` v okoljskih spremenljivkah. |
| Infobip / Resend | Ni poverilnic. | Preizkusni SMS/e-pošta (glej `NOTIFICATIONS.md`). |

## 4a. Urnik po dnevih – migracija 9 (2026-12-01)

- Migracija `day_plan` izvedena na `salonflow-staging` po odobritvi lastnika. Pred tem preverjeno: migracija le doda funkcijo in pravice; zadnja sprememba rezervacij/obvestil je bila 27. 11. (pred migracijo), po migraciji nespremenjeno.
- Pravice: `anon` brez izvajanja, `authenticated` da (preverjanje vloge owner/manager v funkciji), `SECURITY DEFINER` s `search_path=""`.
- `tests/staging/verify_day_plan.sql` (ena transakcija, razveljavljena): **29 ok, 0 FAIL** – teden v enem klicu (deljen dan, prost dan z razlogom, redni dnevi), opozorilo za 2 obstoječa termina izven novega urnika, termini nespremenjeni in brez obvestil o odpovedi, redni tedenski urnik nespremenjen, audit, javni podatki vsebujejo nove intervale brez zasebnega razloga/imen/telefona, vrnitev na redni urnik, današnji dan dovoljen, pretekli dan zaklenjen, > 1 leto, podvojen datum, prekrivanje, konec ≤ začetek, > 6 intervalov, neveljaven način/čas, > 31 dni, atomičnost (veljaven + neveljaven dan → nič shranjeno), salon B ne more brati/spreminjati/shranjevati urnika salona A, zaposleni (employee) ne more shranjevati, `anon` 42501. Po preizkusu v bazi ni testnih podatkov.
- Preview: `SUPABASE_SECRET_KEY` (deljena spremenljivka, povezana s projektom) in `CRON_SECRET` delujeta – javni API vrne storitve (200), cron brez gesla 401.
- **Najdena težava sočasnosti:** rezervacija, izračunana iz starega urnika, je lahko uspela po zaprtju dneva (baza ni preverjala delovnega časa). Popravek: migracija 10 (`schedule_version`) – glej 4b.

## 4b. Migraciji 10 in 11 ter preizkus na Previewu (2026-12-01)

**Migracija 10 (`schedule_version`)** – izvedena po odobritvi. Pred/po: kontrolne vsote vseh rezervacij, strank, urnikov in obvestil enake; pravice: `*_v1` nedosegljive za `anon`/`authenticated` (javna tudi za `service_role`), ovoji kot prej. Povrnitev: `supabase/rollback/20261201000010_schedule_version_down.sql` (lokalno preizkušena).

**Migracija 11 (`safeupdate_fix`)** – Supabase za seje PostgREST naloži `pg-safeupdate`, ki zavrne `DELETE` brez `WHERE` (21000). Zato sta shranjevanje tedenskega delovnega časa (od migracije 3) in urnika po dnevih na Previewu vračala »Prišlo je do napake«, lokalno in v SQL urejevalniku pa sta delovala. Popravek: `truncate` začasne tabele; vsebina funkcij sicer enaka. Nov test `tests/unit/migrations-lint.test.ts` zavrne `DELETE`/`UPDATE` brez `WHERE` v migracijah.

**Scenariji sočasnosti na stagingu**

| # | Scenarij | Izvedba | Rezultat |
|---|---|---|---|
| S1 | Stranka izbere termin, dan se medtem zapre | SQL (zaporedno) | SF412, brez rezervacije in stranke ✅ |
| S2 | Delovni čas se spremeni med rezervacijo | SQL (zaporedno) | SF412 ✅ |
| S3 | Dve stranki hkrati za isti termin | **brskalnik, 2 hkratna POST** (0,90 s / 0,95 s) | 201 + 409 `slot_taken` (`23P01` v dnevniku), 1 rezervacija ✅ |
| S4 | Sprememba urnika hkrati s potrditvijo rezervacije | **prava sočasnost:** transakcija zapre petek in drži zaklep 8 s; POST iz brskalnika poslan 4 s po začetku | POST je čakal 5,1 s, zavrnjen s **SF412 ob 20:21:51,917 = trenutek potrditve spremembe**; brez rezervacije in stranke ✅ |
| S4b | Najprej rezervacija, nato zaprtje dneva | SQL | rezervacija ostane potrjena, opozorilo »1 termin izven delovnega časa«, 0 odpovedi ✅ |
| S5 | Osveženi termini po zavrnitvi | Preview GET | zaprt dan brez terminov, zasedeni termini izginejo (32 → 25), brez `scheduleVersion`/imen v odgovoru ✅ |
| S6 | Urnik salona A ne vpliva na salon B | SQL | verzija B nespremenjena, rezervacija B uspe ✅ |
| S7 | Ponovitev (isti ključ) po spremembi urnika | SQL | vrne obstoječo rezervacijo ✅ |
| – | Admin z zastarelim urnikom | SQL | SF412 brez nove stranke; izrecna rezervacija izven delovnega časa (`allowOutsideWorkingHours`) deluje ✅ |
| – | Admin (frizer v aplikaciji) rezervira, medtem se dan zapre | **prava sočasnost:** POST `/api/admin/appointments` (nova stranka) med 8-sekundno transakcijo | čakal 5,2 s, strežnik po SF412 ponovno preveri → **422 `outside_working_hours`** (frizer mora izrecno potrditi), nova stranka ni nastala ✅ |
| – | Vse poti spremembe urnika povečajo verzijo | SQL | tedenski urnik, urnik po dnevih, izjema dodana/odstranjena ✅ |

**Brskalnik na Previewu** (`salonflow-git-staging-yani-ed6e.vercel.app`, vgrajen brskalnik):
- frizer: registracija (brez potrditve e-pošte – le staging), onboarding, storitev, urnik po dnevih (deljen dan 08–12 + 14–19, »Ne delam – Dopust«, kopiranje na naslednji dan, zaklenjen pretekli dan, skupaj ur) → **shranjeno, potrditev »Urnik je shranjen.«**;
- stranka (telefon 375×812): izbira storitve, prikaz le trajanja (30 min, brez varnostnega časa), dnevi po načrtu (pon. 08:00–11:15 in 14:00–18:15, tor.–čet. zaprto), obrazec zavrne oddajo brez soglasja o obdelavi podatkov, rezervacija → stran »Rezervacija je potrjena« z možnostjo odpovedi; v bazi 30 + 5 min, 18,00 €, vir `online`, normaliziran telefon, SMS potrditev + opomnik v outboxu;
- koledar (tablica 768×1024): odmor 12–14 osenčen, kartica s šrafiranim varnostnim časom, **Realtime »V živo« – nova rezervacija iz drugega zavihka se prikaže brez osvežitve** (s tem je točka 45/46 iz poglavja 3 preverjena v praksi).

Testna SMS obvestila (lažne številke) so bila ročno preklicana (`cancelled`).

## 5. Naslednji koraki

1. ~~Vercel preview~~, ~~prijava, onboarding, koledar z Realtime, javno naročanje~~ – opravljeno (4b).
2. Dodati indekse za tuje ključe (Advisor).
3. E-pošta kot privzeti kanal, SMS izbirno po salonu (sklop 3); Resend preizkus.
4. Pred pilotom: ponovno vklopiti »Confirm email« + lasten SMTP, ločen pilotni projekt, pobrisati testne salone na stagingu.
