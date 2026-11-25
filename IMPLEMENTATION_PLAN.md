# SalonFlow – načrt implementacije

Stanje: **2026-11-25** (po Fazi 5)

| Faza | Vsebina | Stanje |
|---|---|---|
| 1 | Next.js 16, TS, Tailwind 4, UI komponente, Supabase klienti, `proxy.ts`, prijava/registracija/odjava, onboarding salona, ogrodje navigacije, dashboard z dejanskimi podatki | ✅ |
| 2 | Migracije, RLS, sestavljeni FK, exclusion constraint, poslovne funkcije, outbox, seed, SQL testi | ✅ |
| 5 (jedro) | `lib/availability` – algoritem prostih terminov + unit testi (DST, odmori, najava) | ✅ (vnaprej, ker je kritičen) |
| 3 | Upravljanje salona: storitve (CRUD, deaktivacija, vrstni red), stranke (iskanje, zgodovina, posebne nastavitve, predlog trajanja), tedenski urnik s kopiranjem med dnevi, dopust/prazniki/posebni dnevi, blokade, nastavitve salona in naročanja | ✅ |
| 4 | ✅ Koledar: dnevni/tedenski pogled, kartice (varnostni čas ločeno), klik na prost termin → rezervacija, podrobnosti, premik, odpoved, Realtime | ✅ |
| 5 | ✅ `lib/booking` (celoten življenjski cikel rezervacije), `lib/admin/*` (stranke, storitve, urnik, Pregled), Admin API `/api/admin/*` (glej `API.md`), enotna Zod validacija, 409/422 obravnava, idempotenca. Izjema: `GET /api/admin/analytics` → Faza 8 | ✅ |
| 6 | ⏭ naslednja – Javna stran `/book/[slug]` (mobilno), `/api/public/*`, rate limiting, varna odpoved `/book/cancel` | |
| 7 | Outbox worker (Vercel Cron), SMS in e-poštni adapter, predloge v slovenščini | |
| 8 | Statistika, končni dashboard, mobilna optimizacija, varnostni pregled, test s frizerjem | |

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
| 8 | SMS ponudnik ne deluje | SQL (outbox retry, rezervacija ostane) | ✅ baza / Faza 7 worker |
| 9 | Podvojena zahteva | SQL (`idempotency_key`) | ✅ |
| 10 | Poletni/zimski čas | unit | ✅ |
| 11 | Brez e-pošte ni e-poštnega obvestila | SQL | ✅ |
| 12 | Neznanec ne pride do podatkov strank | SQL (anon brez pravic, javni podatki brez PII) | ✅ |

## Testiranje

| Ukaz | Kaj preveri |
|---|---|
| `npm run check` | TypeScript, ESLint, unit testi (vitest) |
| `npm run test:db` | migracije + RLS/poslovne funkcije na pravem PostgreSQL + test sočasnosti |
| `npm run test:ui` | Admin API prek HTTP (auth, CSRF, vloge, statusne kode) + vse strani (namizje, tablica, telefon), koledar in obrazci v pravem brskalniku proti posnemanemu Supabase (`tests/ui/mock-supabase.mjs`) – preveri, kaj Server Actions pošljejo v bazo |

## Predpostavke (dokumentirane odločitve)

1. **Ena prijava = en salon** v MVP (`requireSalon` vzame prvo članstvo). Shema podpira več.
2. **Registracija frizerja** je odprta (SaaS onboarding); po potrditvi e-pošte uporabnik ustvari salon.
3. **Admin lahko rezervira tudi izven delovnega časa** (npr. dogovor po telefonu); prekrivanje z drugimi termini in blokadami je vedno prepovedano.
4. **Javno naročanje** nikoli ne uporabi posebnih nastavitev stranke in ne spreminja obstoječega profila (identiteta ni preverjena).
5. **Žeton za odpoved** se v čistopisu nahaja le v payloadu potrditvenega obvestila in se po pošiljanju izbriše.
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

## Tehnične opombe / tveganja

- Next.js 16 ima vklopljen **Cache Components** in *Partial Prerendering*: vsi dostopi do sej so v `<Suspense>`; `middleware.ts` se zdaj imenuje `proxy.ts`.
- SMS ponudnik za Slovenijo še ni izbran – adapter bo zamenljiv (predlogi v Fazi 7).
- Realtime na javni strani ni neposredno (anon nima dostopa do tabel); javna stran osveži termine ob izbiri in ob konfliktu 409.
