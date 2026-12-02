# Salončić – arhitektura

## Pregled

```
Brskalnik (frizer)            Brskalnik (stranka, brez računa)
   │  Supabase Auth seja          │
   ▼                              ▼
Next.js 16 (Vercel)  ── app/(dashboard) [Server Actions], app/api/admin [Route Handlers], app/book/[slug]
   │        └──────────── oba sta tanka adapterja ────────────┘
   │  lib/booking + lib/admin (storitvena plast)  →  lib/availability (pravila)
   │
   ├── supabase (uporabnikov JWT)  → RLS + SECURITY DEFINER RPC z preverjanjem vlog
   └── supabase admin (secret key, samo strežnik) → javni RPC-ji, outbox worker
            ▼
Supabase PostgreSQL (RLS, exclusion constraint, transakcijske funkcije, outbox)
   └── Realtime: zasebni broadcast `salon:<id>:calendar`, sporočila samo {table, op, id}; dostop preverja RLS na realtime.messages
```

## Ključne odločitve

| Tema | Odločitev | Razlog |
|---|---|---|
| Multi-tenant | Ena baza, `salon_id` na vsakem zapisu, **sestavljeni tuji ključi** `(salon_id, x_id)` | Baza sama prepreči povezavo zapisov različnih salonov |
| Pisanje rezervacij | Samo prek PostgreSQL funkcij (`admin_create_appointment`, `public_create_booking`, …) | Cena, trajanje, varnostni čas in status določi strežnik; ena transakcija = rezervacija + stranka + obvestila |
| Trajanje | `resolve_service_duration()` v SQL je edini vir formule `trajanje + varnostni čas` | Ni podvajanja med javnim in admin kanalom |
| Prosti termini | `lib/availability` (čista TS funkcija) – isti algoritem za koledar in javno stran | Testabilno, brez I/O; podatke dobi iz enega RPC-ja |
| Dvojne rezervacije | `EXCLUDE USING gist (staff_id =, tstzrange(start_at, block_end_at,'[)') &&)` za `confirmed`/`in_progress` + zaklep vrstice frizerja; enoten vrstni red zaklepanja: frizer → termin | Zadnja obramba ne glede na aplikacijo; konflikt → HTTP 409 |
| Nespremenljiv najemnik | Sprožilec `prevent_tenant_change` (salon_id, id) na vseh tabelah salona | RLS sam ne prepreči premika med saloni istega uporabnika |
| Statusi | Končni avtomat v `admin_set_appointment_status`; `completed`/`cancelled`/`no_show` so končni | Zgodovina se ne spreminja |
| Idempotentnost | `appointments.idempotency_key` UNIQUE po salonu; preverjanje pod zaklepom; `unique_violation` → replay | Ponovljen ali sočasen POST vrne obstoječo rezervacijo |
| Javni dostop | anon nima nobenih pravic na tabelah; javni endpointi kličejo RPC-je, ki so izvršljivi **samo** za `service_role`, prek strežnika | Javni klient ne more obiti validacije, rate limitinga in preverjanja razpoložljivosti |
| Časovni pas | Shranjujemo `timestamptz` (UTC); urnik je lokalni `TIME` v `salons.timezone`; pretvorba z `@date-fns/tz` | Pravilno ob prehodu na poletni/zimski čas |
| Obvestila | Transakcijski outbox → worker (`after()` takoj po rezervaciji + Vercel Cron vsako minuto) → Infobip (SMS) / Resend (e-pošta) prek zamenljivih adapterjev; prevzem s `SKIP LOCKED` in žetonom prevzema; vsaj enkrat + zaščita pred podvojitvijo | Rezervacija se nikoli ne izgubi, če ponudnik ne deluje (podrobno: `NOTIFICATIONS.md`) |
| Odpoved stranke | Naključni žeton v SMS povezavi, v bazi le SHA-256 hash | Brez računa, brez razkritja ID-jev |
| Avtentikacija | Supabase Auth (e-pošta + geslo), `@supabase/ssr`, `proxy.ts` osvežuje sejo, strežnik preverja z `getClaims()` | Next.js 16 konvencija (middleware → proxy) |

## Plasti

- `app/` – samo UI in tanki Route Handlerji/Server Actions (validacija z Zod → klic `lib/`).
- `lib/validation` – Zod sheme (skupne za UI in strežnik).
- `lib/availability` – čist algoritem razpoložljivosti (brez baze); tudi `checkManualSlot` (admin) in `freeIntervalsForDate`.
- `lib/calendar` – model pogleda koledarja (razponi, postavitev kartic, ločen varnostni čas, prazna polja, seznam po dnevih), parametri URL.
- `lib/booking` – **edina** implementacija življenjskega cikla rezervacije (`service.ts`): validacija (`lib/validation/booking.ts`), ponovitev po idempotenčnem ključu (pred predpreverjanjem in ponovno, če predpreverjanje ne uspe), predpreverjanje z `lib/availability`, **en** klic transakcijske funkcije (pri novi stranki `admin_create_appointment_new_customer`), preslikava napak v `ServiceResult` z HTTP statusom (`result.ts`, `errors.ts`).
- `lib/admin` – storitvena plast za stranke, storitve, urnik/blokade in Pregled; `AdminContext` = Supabase odjemalec uporabnika + salon + vloga.
- `lib/api/handler.ts` – ovoj za `/api/admin/*`: piškotek ali Bearer, CSRF, članstvo (`X-Salon-Id`), vloge, JSON odgovori. Server Actions in API kličejo isto storitveno plast.
- `lib/notifications` – `templates.ts` (slovenske predloge, čas v pasu salona), `providers/` (Infobip, Resend, skupna obravnava HTTP napak in časovnih omejitev), `worker.ts` (čista logika obdelave; `OutboxStore` vmesnik za teste), `run.ts` (`runOutbox`, `kickOutbox` prek `after()`), `redact.ts` (logi brez osebnih podatkov). Endpoint `app/api/cron/notifications`.
- `lib/supabase` – `server.ts` (seja uporabnika), `client.ts` (brskalnik), `admin.ts` (`server-only`, secret key).
- `supabase/migrations` – shema, RLS, funkcije. `tests/sql` – RLS in transakcijski testi na pravem PostgreSQL.

## Design system (vizualna identiteta Salončić)

Ime izdelka je **Salončić** (prej delovno ime SalonFlow; ime ostaja le v kodi, imenih paketov in tabel).

| Kje | Kaj |
|---|---|
| `app/globals.css` → `@theme` | **edini vir** barv, pisave, zaobljenosti in senc: blagovna lestvica `brand-50…950` (burgundy), pomenski žetoni `canvas`, `surface`, `ink`, `ink-muted`, `line`, `accent*`, `sidebar-*`, `danger*`, `warning*`, `success*`, `outside`, `blocked`; `--radius-card`, `--radius-control`; `--shadow-card`, `--shadow-raised`, `--shadow-accent`; gradienta `bg-sidebar`, `bg-accent-gradient` |
| `lib/design/tokens.ts` | iste vrednosti za mesta brez CSS (HTML e-pošta, `theme-color`); `tests/unit/design-tokens.test.ts` preveri ujemanje, prepove surove barve (`bg-[#…]`) v komponentah in staro ime v uporabniškem besedilu |
| `components/brand/logo.tsx`, `public/brand/`, `app/icon.png`, `app/apple-icon.png`, `app/favicon.ico` | logotip (zaobljen kvadrat s prosojnimi koti) in ikone |
| `components/ui/*` | gradniki (gumb, kartica, polja, značke) uporabljajo samo žetone |

Načela: sistemska pisava (SF Pro na Applu, Segoe UI na Windows, Roboto na Androidu), svetla nevtralna vsebina, burgundy leva vrstica (na telefonu zgornja vrstica + spodnji meni), tanke obrobe, mehke sence, velike klikljive površine (≥ 44 px), ikone Lucide z enotno debelino črte 1,75. Zamenjava barvne sheme = sprememba vrednosti v `@theme` (in `tokens.ts`).

## Realtime

- Frizer: zasebni *broadcast* kanal `salon:<id>:calendar`. Sprožilca na `appointments` in `blocked_times` pošljeta samo `{table, op, id}` (brez osebnih podatkov); pravico do kanala preverja RLS na `realtime.messages`. Koledar ob sporočilu ponovno prebere podatke prek `admin_calendar_data` (RLS + preverjanje vloge). Rezervno: osvežitev vsako minuto (ko je zavihek viden), ob vrnitvi na zavihek, ob ponovni povezavi v omrežje in po ponovni naročnini na kanal.
- Javna stran: ne posluša tabel (anon nima dostopa). Strežniško upodobljena; osveži se vsakih 60 s (ko je zavihek viden), ob vrnitvi na zavihek in po 409, ko takoj prikaže nov seznam prostih terminov.

### Javno naročanje (Faza 6)

```
/book/[slug] (RSC) ─┐                       ┌─ lib/availability (način public)
/api/public/*  ─────┼─ lib/booking/public ──┤
Server Actions ─────┘   + lib/api/rate-limit └─ RPC (service_role): public_salon, public_availability_data,
                                                 public_create_booking → _create_appointment (isto kot admin)
```
API in Server Actions uporabljata isto `lib/booking/public.ts`; noben sloj ne računa razpoložljivosti po svoje.

## Prihodnje razširitve

- Več frizerjev: `staff_id` je že na vseh urnikih in rezervacijah; omejitev »en frizer« je samo v UI/onboardingu.
- Trgovina: `products`, `inventory_movements` (pripravljeno v shemi), košarica/plačila kasneje.
