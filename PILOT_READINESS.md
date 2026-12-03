# Salončić – pripravljenost za pilotno uporabo

Stanje: **2026-12-02 19:15**, različica `main`/`staging` (Preview `salonflow-git-staging-yani-ed6e.vercel.app`). Dokument se posodobi po vsakem preverjanju na stagingu.

> Lokalni testi ne dokazujejo produkcijske varnosti. Kar je označeno »lokalno«, še ni preverjeno na pravem Supabase/Vercel.

## Povzetek ocene

| Področje | Ocena | Opomba |
|---|---|---|
| Rezervacije (algoritem, dvojne rezervacije, sočasnost) | 🟢 pripravljeno | preverjeno lokalno in na stagingu s pravimi hkratnimi zahtevami |
| Frizerjev vsakdan (koledar, stranke, storitve, urnik) | 🟢 pripravljeno | preverjeno na Previewu |
| Javno naročanje | 🟢 pripravljeno | preverjeno na Previewu (telefon) |
| Statistika, GDPR, hramba | 🟢 preverjeno na stagingu | 36/36, prava sočasnost anonimizacija ↔ rezervacija; hramba le dry-run |
| Nova vizualna identiteta | 🟢 preverjeno na Previewu | računalnik, tablica, telefon; posnetki v `docs/screenshots/` |
| E-poštna obvestila | 🔴 ni konfigurirano | Resend ni nastavljen (navodila: `RESEND_SETUP.md`) |
| SMS | ⚪ izklopljeno | namerno; plačljivo, vklop po odobritvi |
| Varnostne kopije | 🟢 vklopljeno | vsako noč šifrirano (GitHub, 14 dni); vaja obnove 2026-12-02 uspešna, vse tabele enake |
| Spremljanje delovanja | 🟡 osnovno | `/api/health` + logi Vercel; zunanji monitor ni nastavljen |

**Skupna ocena:** programsko je različica pripravljena za pilot z enim frizerjem. Manjkajo zunanje nastavitve: Resend (brez njega stranke ne dobijo nobenega obvestila), ločen pilotni projekt, domena. Varnostne kopije in opomniki so vklopljeni (2026-12-02). Trenutno: **ni še pripravljeno za pravega frizerja** – ocena ≈ 1–2 dni vašega dela za nastavitve, nato preizkus e-pošte.

## Implementirane funkcionalnosti

**Frizer (prijava z e-pošto in geslom)**
- Pregled: današnji termini, naslednja stranka, prosti čas, odpovedi, prihodek; hitre akcije.
- Koledar: dnevni/tedenski pogled, prosti termini, odmori, odsotnosti, rezervacija s klikom, premik, odpoved, začetek, zaključek obiska, neprihod; varnostni čas ločeno prikazan; Realtime (»V živo«); stanje obvestil stranki pri terminu (v čakalni vrsti / poslano / dostavljeno / ni dostavljeno / preklicano).
- Stranke: iskanje po imenu in telefonu, zgodovina, posebne nastavitve trajanja, predlog trajanja iz dejanskih obiskov, izvoz podatkov (GDPR), odstranitev osebnih podatkov (anonimizacija).
- Storitve: cena, trajanje, varnostni čas, aktivnost, spletno naročanje, vrstni red.
- Urnik: tedenski delovni čas z več intervali, kopiranje dni, urnik po dnevih (po meri / ne delam), dopusti in prazniki, blokade.
- Statistika: obiski, prihodek (samo zaključeni obiski, končna cena), odpovedi, neprihodi, spletne rezervacije, nove stranke, povprečno dejansko trajanje, po storitvah, najbolj redne stranke; obdobja v časovnem pasu salona.
- Nastavitve: profil salona, pravila naročanja, javna povezava, obvestila (stanje e-pošte in SMS, poraba), hramba podatkov.
- Videz: 7 barvnih tem aplikacije (Bordo, Grafit, Polnočna modra, Petrolej, Gozdna zelena, Kava, Slivova), na napravo; javna stran in e-pošta ostaneta v barvah Salončića.
- Prva uporaba: »Prvi koraki« na Pregledu (storitve, delovni čas, prva rezervacija, povezava), namestitev na namizje (Chrome/Edge).

**Stranka (brez računa)**
- Javna stran `/book/<salon>`: storitev → dan → prost termin → podatki → takojšnja potrditev; obvestilo o obdelavi podatkov; odpoved prek povezave; »Dodaj v koledar« (.ics).

**Obvestila**
- E-pošta privzeto: potrditev, opomnik pred terminom (privzeto 24 h), sprememba, odpoved; outbox s ponovnimi poskusi, zaščita pred podvajanjem (idempotenčni ključ), status dostave prek Resend webhooka.
- SMS izbirno (vklopi upravljavec), mesečna meja v delih sporočila, preverjena ob pošiljanju.

**Platforma**
- Več salonov z ločenimi podatki (RLS, sestavljeni tuji ključi), vloge owner/manager/employee.
- Revizijski dnevnik občutljivih sprememb; omejevanje zahtev na javnih poteh.
- Politika hrambe (privzeto le preizkus/dry-run), šifrirane varnostne kopije, `/api/health`.
- Vizualna identiteta Salončić, centraliziran design system (`app/globals.css`).

## Rezultati testov

| Nabor | Rezultat | Kje |
|---|---|---|
| Enotski testi (vitest) | 242/242 ✅ | lokalno |
| SQL testi (PostgreSQL 16, Supabase vloge) | 278/278 ✅ + 8 testov sočasnosti ✅ | lokalno |
| UI/HTTP testi (Playwright, telefon/tablica/računalnik) | 207/207 ✅ | lokalno, posnemani Supabase |
| Varnostna kopija → obnova | ✅ enake kontrolne vsote | lokalno |
| Staging: migracije 1–11, RLS/outbox 45/46 (+ Realtime preverjen pozneje) | ✅ | `STAGING_VERIFICATION.md` |
| Staging: dvojna rezervacija (hkratni HTTP), sprememba urnika med rezervacijo (javno in admin), Realtime | ✅ | `STAGING_VERIFICATION.md` 4b |
| Staging: migraciji 12 in 13 (36/36), anonimizacija hkrati z rezervacijo, rezervacija brez e-pošte (0 obvestil), izvoz, .ics, hramba dry-run | ✅ | `STAGING_VERIFICATION.md` 4c |
| Dejanska dostava e-pošte, .ics v Apple/Google/Outlook | ⏳ čaka Resend | |

Sočasnost, ki jo pokrivajo testi: 10 hkratnih rezervacij → 1; isti idempotenčni ključ → 1 termin; 4 workerji → vsako obvestilo enkrat; sprememba urnika med rezervacijo → SF412; anonimizacija med rezervacijo (obe smeri); omejevalnik pod obremenitvijo.

## Znane napake in omejitve

1. En frizer na salon (shema podpira več, vmesnik ne).
2. Javna stran se osvežuje vsakih 60 s (ne Realtime – zasebnost).
3. SMS je »vsaj enkrat«: v redkih primerih (izpad po sprejemu pri ponudniku in zakasnjen dnevnik) lahko stranka prejme dva enaka SMS.
4. Status dostave obstaja samo za e-pošto (Infobip webhook ni implementiran).
5. Prenos poročil o dostavi zahteva dostop Resend do Previewa (Vercel Deployment Protection → bypass).
6. Upravljanje članov salona (vabila, vloge) ni implementirano.
7. Ni davčne blagajne ali izdajanja računov – Salončić ni blagajniški sistem.
8. Obvestila po e-pošti brez lastne domene ne delujejo (Resend zahteva potrjeno domeno).
9. ~~Prikaz telefonske številke~~ – zdaj »040 000 301« (`formatPhone`); shranjena ostane vpisana in normalizirana oblika.
10. ~~Visoka glava koledarja na telefonu~~ – zdaj dve vrstici.
11. Vercel Hobby (če je to vaš paket) ne dovoli cron opravila vsako minuto in ni namenjen komercialni rabi – glej stroške.

## Infrastruktura

- **Cron:** paket Vercel je **Hobby** (vsakominutni cron je bil 26. 11. zavrnjen), zato `vercel.json` ostaja dnevni (obvestila 05:17 UTC, vzdrževanje 02:43 UTC). Za točne opomnike je dodan brezplačen GitHub Actions razporejevalnik `.github/workflows/notifications-tick.yml` (vsakih 10 min kliče `/api/cron/notifications` s `CRON_SECRET`; repozitorij je javen, zato brez stroška). Vklopljeno 2026-12-02 (prvi zagon: HTTP 200). GitHub lahko zažene nekaj minut pozneje – opomnik 24 h prej je zato točen na ±15 min. Na Vercel Pro ga lahko zamenja urnik `* * * * *`.
- **Produkcija:** namestitve veje `main` v okolju Production nimajo spremenljivk in baze – stran ne deluje, a tudi ne more poškodovati podatkov. Pred prvo produkcijsko bazo je treba izvesti vse migracije 1–13 v vrstnem redu, nato šele nastaviti spremenljivke (koda zahteva migracijo 13).
- **Varnostne kopije:** `scripts/db-backup.sh` / `db-restore.sh` + GitHub Action (vsako noč, šifrirano, 14 dni); vklopljeno 2026-12-02; mesečna samodejna vaja obnove (`restore-drill.yml`), prva uspešna.
- **Napake in spremljanje:** logi Vercel, `/api/health` (200/503) za zunanji monitor; obvestila z napako vidna pri terminu.

## Odprta varnostna vprašanja

1. Supabase Advisor (staging, 2026-12-02, po migracijah 12/13): 24 opozoril »SECURITY DEFINER funkcijo lahko kliče prijavljen uporabnik« – namerno (vsaka preveri vlogo), 1 INFO (`rate_limit_buckets` brez politik – namerno), **»Leaked password protection« izklopljen** – vklopite v Supabase → Authentication → (na voljo na paketu Pro).
2. Potrditev e-pošte ob registraciji je na stagingu izklopljena – za pilot jo vklopite in nastavite lasten SMTP (Resend).
3. Vercel Preview je zaščiten; produkcijska domena še ne obstaja.
4. Pogodbe o obdelavi podatkov (DPA) z Resend, Supabase, Vercel (in Infobip, če SMS) – podpis/sprejem.
5. Evidenca dejavnosti obdelave in obvestilo o zasebnosti za salon – odgovornost salona kot upravljavca; Salončić je obdelovalec.
6. Monitoring napak: logi Vercel (Hobby 1 h, Pro 1 dan hrambe); zunanji sistem (npr. Sentry) ni vključen.

## Infrastrukturni stroški (mesečno, brez DDV; ceniki 2026-12)

| Storitev | Zdaj | Za pilot | Za prodajo (≈10–50 salonov) |
|---|---|---|---|
| Vercel | 0 € (Hobby) ali 20 $ (Pro) – preverite paket | Pro 20 $ (komercialna raba, cron vsako minuto) | Pro 20 $ |
| Supabase | 0 € (Free, brez kopij, zaustavitev po 7 dneh) | Free + lastne kopije **ali** Pro 25 $ | Pro 25 $ (+ PITR po želji) |
| Resend | 0 € | Free (3.000/mesec, 100/dan) | Pro 20 $ (50.000/mesec) |
| SMS (Infobip) | 0 € | 0 € (izklopljeno) | ~0,15 € na del SMS, samo po paketih salonov |
| Domena | – | ~10–20 €/leto | isto |
| GitHub (kopije) | 0 € | 0 € | 0 € |
| **Skupaj** | **0 €** | **≈ 20–45 €** | **≈ 65 €** + SMS (prenese salon) |

## Potrebne zunanje konfiguracije

- [x] Supabase: migraciji 12 in 13 na stagingu.
- [ ] Ločen pilotni Supabase projekt (ločena odobritev) + Auth URL/Redirect URLs + potrditev e-pošte.
- [ ] Resend: domena, DNS, API ključ, webhook (`RESEND_SETUP.md`).
- [ ] Vercel: `RESEND_API_KEY`, `EMAIL_FROM`, `RESEND_WEBHOOK_SECRET`, `NEXT_PUBLIC_SITE_URL`, `NOTIFICATIONS_SEND_IMMEDIATELY`; za produkcijo vse spremenljivke tudi v okolju Production; `RETENTION_MODE` ostane `dry-run`, dokler ne potrdite.
- [x] GitHub: `DATABASE_URL`, `BACKUP_PASSPHRASE`, `APP_URL`, `CRON_SECRET`, `VERCEL_PROTECTION_BYPASS` (2026-12-02).
- [ ] Domena (npr. `saloncic.si`) in povezava z Vercel.
- [ ] Zunanji monitor (npr. UptimeRobot, brezplačno) na `https://<domena>/api/health`.

## Naloge za vas osebno

1. ~~Migraciji 12 in 13~~ – opravljeno.
2. Kupite/izberite domeno in nastavite Resend po `RESEND_SETUP.md`.
3. Paket Vercel je Hobby; opomnike pokriva GitHub. Vercel Pro (20 $) potrebujete, ko pilot postane plačljiv.
4. Odločitev: Supabase Pro ali lastne kopije za pilot; vklop zaščite pred uhajanjem gesel.
5. ~~Skrivnosti v GitHubu in vaja obnove~~ – opravljeno 2026-12-02.
6. Sprejmite DPA pri ponudnikih; pripravite pogodbo/pogoje uporabe za pilotni salon.
7. Odobritev ločenega pilotnega projekta in prenos (brez testnih salonov).
8. Pred vklopom Resend na stagingu prekličem čakajoča testna obvestila (da testne stranke ne dobijo starih potrditev).
9. Po nastavitvi Resend: rezervirajte termin na svoj e-naslov in uvozite .ics v Apple, Google in Outlook koledar (to lahko preverite samo vi).
10. Izberite pilotnega frizerja in skupaj preizkusite scenarije (seznam v `IMPLEMENTATION_PLAN.md`, sklop 4).
11. Ko odobrite: vklop dejanske hrambe (`RETENTION_MODE=apply`) in, po želji, SMS paketa.
