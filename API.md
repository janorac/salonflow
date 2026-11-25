# SalonFlow – Admin API

Osnova: `/api/admin`. Vsi odgovori so JSON z glavo `Cache-Control: no-store`.

```json
{ "data": … }                                   // uspeh
{ "error": { "code": "slot_taken", "message": "…", "fieldErrors": { "startAt": "…" } } }
```

## Avtentikacija in pravice

| Način | Uporaba |
|---|---|
| Piškotek seje (Supabase Auth) | Spletna aplikacija. Pisalne zahteve (POST/PUT/PATCH/DELETE) morajo imeti `Origin` iste domene (zaščita pred CSRF), sicer `403 csrf`. |
| `Authorization: Bearer <access_token>` | API odjemalci (npr. mobilna aplikacija). Uporabnikov Supabase JWT; RLS velja enako. |
| `X-Salon-Id` (neobvezno) | Izbira salona, če je uporabnik član več salonov. Tuj salon → `403 no_salon`. |

Vsaka zahteva preveri prijavo, članstvo v salonu in vlogo; baza nato še enkrat (RLS + preverjanje vloge v PostgreSQL funkcijah).

## Kode napak

| HTTP | `code` | Pomen |
|---|---|---|
| 400 | `invalid_json`, `invalid_date`, `invalid_range` | Neveljavna zahteva |
| 401 | `unauthorized` | Ni prijave / neveljaven žeton |
| 403 | `forbidden`, `no_salon`, `csrf` | Ni pravic |
| 404 | `not_found` | Ne obstaja (ali pripada drugemu salonu) |
| 409 | `slot_taken` | Termin se prekriva z rezervacijo ali blokado (predpreverjanje ali baza: 23P01 / SF409) |
| 409 | `duplicate` | Stranka s to telefonsko številko že obstaja |
| 413 / 415 | `payload_too_large` / `unsupported_media_type` | Telo > 64 KB / ni JSON |
| 422 | `validation_failed` (+ `fieldErrors`) | Neveljavni podatki |
| 422 | `outside_working_hours` | Izven delovnega časa – ponovite z `"allowOutsideWorkingHours": true` |
| 422 | `invalid` | Poslovno pravilo (npr. urejanje zaključenega termina) |

## Endpointi

| Metoda | Pot | Vloga | Opis |
|---|---|---|---|
| GET | `/dashboard` | vsi | Današnji termini, število obiskov, odpovedi, naslednja stranka, še prosto (min), prihodek |
| GET | `/calendar?view=day\|week&date=YYYY-MM-DD` ali `?from=ISO&to=ISO` (≤ 43 dni) | vsi | Rezervacije, blokade, urnik, izjeme |
| POST | `/appointments` | vsi | Nova rezervacija (glej spodaj). `201` + `Location`, ponovitev → `200` |
| GET | `/appointments/:id` | vsi | Podrobnosti (trajanje in varnostni čas ločeno, obisk) |
| PATCH | `/appointments/:id` | vsi | `{ startAt?, serviceId?, note?, notify?, allowOutsideWorkingHours? }` – samo potrjeni termini |
| POST | `/appointments/:id/cancel` | vsi | `{ notify?: boolean }` |
| POST | `/appointments/:id/complete` | vsi | `{ actualStartAt, actualEndAt, finalPriceCents?, notes? }` |
| POST | `/appointments/:id/status` | vsi | `{ status: "in_progress" \| "no_show" \| "confirmed" }` *(dodatek k specifikaciji)* |
| GET | `/customers?q=&limit=` | vsi | Iskanje po imenu ali telefonu |
| POST | `/customers` | vsi | `{ firstName, lastName?, phone?, email?, notes? }` |
| GET | `/customers/:id` | vsi | Profil, posebne nastavitve po storitvah, zadnjih 20 rezervacij |
| PATCH | `/customers/:id` | vsi | Delna sprememba |
| GET | `/services?active=1` | vsi | Seznam storitev |
| POST | `/services` | owner, manager | `{ name, priceCents, durationMinutes, bufferMinutes?, description?, isBookableOnline?, isActive? }` |
| PATCH | `/services/:id` | owner, manager | Delna sprememba (obstoječi termini obdržijo svoj posnetek) |
| GET | `/schedule` | vsi | Tedenski urnik, prihodnje izjeme in blokade |
| PUT | `/schedule` | owner, manager | `{ weekly: [7 × { weekday, open, intervals: [{start,end}] }] }` – atomično |
| POST | `/blocked-times` | vsi | `{ startAt, endAt, reason? }` → `overlappingAppointments` (opozorilo) |
| DELETE | `/blocked-times/:id` | owner, manager | |

`GET /analytics` je predviden v Fazi 8 (statistika) in še ne obstaja.

### POST /appointments

```json
{
  "serviceId": "uuid",
  "customerId": "uuid",                       // ali "newCustomer": { "firstName": "Eva", "phone": "041 123 456" }
  "startAt": "2026-12-07T09:30:00+01:00",
  "source": "phone",                          // "manual" (privzeto) | "phone"
  "note": "Prinese svojo barvo",
  "allowOutsideWorkingHours": false,
  "notify": true,
  "idempotencyKey": "…"                       // ali glava Idempotency-Key (obvezno eno od obojega)
}
```

Cena, trajanje (vključno s posebnimi nastavitvami stranke) in varnostni čas določi strežnik; odjemalec jih ne more poslati.
Ponovljena zahteva z istim ključem vrne prvotno rezervacijo (`200`, `idempotentReplay: true`) in ne ustvari nove.
