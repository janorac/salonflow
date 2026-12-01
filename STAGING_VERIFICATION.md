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
| **Dostava Realtime sporočil** | `realtime.messages` v novem projektu še nima dnevnih particij (ustvari jih storitev Realtime, ko teče). `realtime.send` napako po zasnovi pogoltne (`RAISE WARNING`), zato sporočilo ni bilo zapisano. Rezervacija ni bila ovirana (namerno). Particije ne more ustvariti nihče razen storitve Realtime (`permission denied for schema realtime`). | Po namestitvi aplikacije odpreti koledar v dveh brskalnikih (dva salona) in preveriti, da se koledar osveži ob rezervaciji. Do takrat koledar deluje z rezervnim osveževanjem vsako minuto. |
| Pravila dostopa do kanala | Preverjena neposredno prek `calendar_topic_allowed` (to funkcijo uporablja politika): član salona A → da; drug salon, ponarejen ali napačen kanal → ne; `anon` → ni pravice. | (opravljeno) |
| Sočasnost (dvojne rezervacije, več workerjev) | Orodje izvaja poizvedbe zaporedno v eni povezavi; brez gesla baze ni mogoče odpreti več povezav. | Logika je enaka kot lokalno (PG16, `concurrency.sh`: 10 → 1 rezervacija, 4 workerji → vsako sporočilo enkrat). Na stagingu lahko `concurrency.sh` poženete s povezavnim nizom baze. |
| Supabase Auth (registracija, prijava, piškotki) | Zahteva tekočo aplikacijo s publishable ključem. | Ročni preizkus po namestitvi na Vercel (preview). |
| HTTP API, javna stran, cron | Zahteva namestitev aplikacije. | Vercel preview + `SUPABASE_SECRET_KEY` v okoljskih spremenljivkah. |
| Infobip / Resend | Ni poverilnic. | Preizkusni SMS/e-pošta (glej `NOTIFICATIONS.md`). |

## 4a. Urnik po dnevih – migracija 9 (2026-12-01)

- Migracija `day_plan` izvedena na `salonflow-staging` po odobritvi lastnika. Pred tem preverjeno: migracija le doda funkcijo in pravice; zadnja sprememba rezervacij/obvestil je bila 27. 11. (pred migracijo), po migraciji nespremenjeno.
- Pravice: `anon` brez izvajanja, `authenticated` da (preverjanje vloge owner/manager v funkciji), `SECURITY DEFINER` s `search_path=""`.
- `tests/staging/verify_day_plan.sql` (ena transakcija, razveljavljena): **29 ok, 0 FAIL** – teden v enem klicu (deljen dan, prost dan z razlogom, redni dnevi), opozorilo za 2 obstoječa termina izven novega urnika, termini nespremenjeni in brez obvestil o odpovedi, redni tedenski urnik nespremenjen, audit, javni podatki vsebujejo nove intervale brez zasebnega razloga/imen/telefona, vrnitev na redni urnik, današnji dan dovoljen, pretekli dan zaklenjen, > 1 leto, podvojen datum, prekrivanje, konec ≤ začetek, > 6 intervalov, neveljaven način/čas, > 31 dni, atomičnost (veljaven + neveljaven dan → nič shranjeno), salon B ne more brati/spreminjati/shranjevati urnika salona A, zaposleni (employee) ne more shranjevati, `anon` 42501. Po preizkusu v bazi ni testnih podatkov.
- Preview: `SUPABASE_SECRET_KEY` (deljena spremenljivka, povezana s projektom) in `CRON_SECRET` delujeta – javni API vrne storitve (200), cron brez gesla 401.
- **Najdena težava sočasnosti:** rezervacija, izračunana iz starega urnika, je lahko uspela po zaprtju dneva (baza ni preverjala delovnega časa). Popravek: migracija 10 (`schedule_version`), lokalno testirana (SQL + pravi test z dvema povezavama). **Na stagingu še ni izvedena – čaka odobritev.**
- Ni preverjeno v brskalniku na Previewu (prijava, zaslon »Urnik po dnevih«): čaka nastavitev Supabase Auth URL in dovoljenih domen za moje okolje.

## 5. Naslednji koraki

1. Vercel preview z `NEXT_PUBLIC_SUPABASE_URL=https://anctwjaccgcwhprmwgww.supabase.co`, publishable ključem in `SUPABASE_SECRET_KEY` (vnese uporabnik v Vercel).
2. Ročni preizkus prijave, onboardinga, koledarja z Realtime (2 napravi, 2 salona), javnega naročanja.
3. Dodati indekse za tuje ključe (Advisor).
4. Infobip/Resend preizkus.
