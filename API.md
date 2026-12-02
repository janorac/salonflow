# Salončić – API (admin in javni)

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
| 409 | `schedule_changed` | Admin: urnik se je spremenil med predpreverjanjem in zapisom (SF412), strežnik je enkrat samodejno ponovil – izberite termin znova. Javni API v tem primeru vrne `slot_taken` (stranka samo osveži termine) |
| 409 | `duplicate` | Stranka s to telefonsko številko že obstaja |
| 409 | `retry` | Sočasna sprememba (deadlock / serializacija) – zahtevo lahko varno ponovite |
| 413 / 415 | `payload_too_large` / `unsupported_media_type` | Telo > 64 KB / ni JSON |
| 422 | `validation_failed` (+ `fieldErrors`) | Neveljavni podatki |
| 422 | `outside_working_hours` | Izven delovnega časa – ponovite z `"allowOutsideWorkingHours": true` |
| 422 | `invalid` | Poslovno pravilo (npr. urejanje zaključenega termina, nedovoljen prehod statusa) ali neveljavna vrednost v bazi |
| 422 | `invalid_reference` | Povezan podatek ne obstaja ali pripada drugemu salonu |

## Endpointi

| Metoda | Pot | Vloga | Opis |
|---|---|---|---|
| GET | `/dashboard` | vsi | Današnji termini, število obiskov, odpovedi, naslednja stranka, še prosto (min), prihodek |
| GET | `/calendar?view=day\|week&date=YYYY-MM-DD` ali `?from=ISO&to=ISO` (≤ 43 dni) | vsi | Rezervacije, blokade, urnik, izjeme |
| POST | `/appointments` | vsi | Nova rezervacija (glej spodaj). `201` + `Location`, ponovitev → `200` |
| GET | `/appointments/:id` | vsi | Podrobnosti (trajanje in varnostni čas ločeno, obisk) |
| PATCH | `/appointments/:id` | vsi | `{ startAt?, serviceId?, note?, notify?, allowOutsideWorkingHours? }` – samo potrjeni termini |
| POST | `/appointments/:id/cancel` | vsi | `{ notify?: boolean }` – idempotentno: ponovna odpoved vrne `200` brez novega obvestila; zaključenega ali `no_show` termina ni mogoče odpovedati (`422`) |
| POST | `/appointments/:id/complete` | vsi | `{ actualStartAt, actualEndAt, finalPriceCents?, notes? }` |
| POST | `/appointments/:id/status` | vsi | `{ status }` – dovoljeni prehodi: `confirmed→in_progress`, `confirmed→no_show` (šele po začetku termina), `in_progress→confirmed` *(dodatek k specifikaciji)* |
| GET | `/customers?q=&limit=` | vsi | Iskanje po imenu ali telefonu → `{ customers: [{ id, firstName, lastName, phone, email }], total }` |
| POST | `/customers` | vsi | `{ firstName, lastName?, phone?, email?, notes? }` |
| GET | `/customers/:id` | vsi | `{ customer, servicePreferences, history (zadnjih 20), totalAppointments }` (camelCase) |
| PATCH | `/customers/:id` | vsi | Delna sprememba |
| GET | `/services?active=1` | vsi | Seznam storitev |
| POST | `/services` | owner, manager | `{ name, priceCents, durationMinutes, bufferMinutes?, description?, isBookableOnline?, isActive? }` |
| PATCH | `/services/:id` | owner, manager | Delna sprememba (obstoječi termini obdržijo svoj posnetek) |
| GET | `/schedule` | vsi | Tedenski urnik, prihodnje izjeme in blokade |
| PUT | `/schedule` | owner, manager | `{ weekly: [7 × { weekday, open, intervals: [{start,end}] }] }` – atomično |
| GET | `/schedule/days?week=YYYY-MM-DD` | vsi | Urnik po dnevih za teden (ponedeljek tega datuma): redni urnik, 7 dni z načinom `regular`/`custom`/`closed`, prejšnji teden |
| PUT | `/schedule/days` | owner, manager | `{ days: [{ date, mode, intervals?, reason? }] }` (1–31 dni, ne v preteklosti, ≤ 366 dni vnaprej, ≤ 6 intervalov, brez prekrivanj) – atomično; vrne `appointmentsOutside` (termini, ki so zdaj izven delovnega časa, ostanejo rezervirani) |
| POST | `/blocked-times` | vsi | `{ startAt, endAt, reason? }` → `overlappingAppointments` (opozorilo) |
| DELETE | `/blocked-times/:id` | owner, manager | |

| GET | `/analytics?period=month\|last-month\|30d\|quarter\|year` ali `?from=&to=` (≤ 366 dni) | owner, manager | `{ from, to, totals, days[], services[], customers[] }` (glej `lib/admin/analytics.ts`) |
| GET | `/customers/:id/export` | owner, manager | GDPR izvoz – JSON prenos (`Content-Disposition: attachment`), audit |
| POST | `/customers/:id/anonymize` | owner, manager | GDPR izbris: `{ anonymized: true }`; ponovitev `{ anonymized: false }`; 422 pri prihodnjem terminu |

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

**Idempotenca:** ponovljena zahteva z istim ključem vrne prvotno rezervacijo (`200`, `idempotentReplay: true`) in ne ustvari nove – tudi kadar prispeta dve zahtevi hkrati (zaklep v bazi + ponovno preverjanje ključa). Ključ velja za salon; telo ponovljene zahteve se ne primerja s prvotnim.

**Nova stranka:** stranka in rezervacija nastaneta v eni transakciji. Če rezervacija ne uspe (409, 422 …), stranka ne nastane. Obstoječa stranka z isto (normalizirano) telefonsko številko se ponovno uporabi in se ne spreminja.

---

# Javni API (Faza 6)

Osnova: `/api/public`. Brez prijave, brez piškotkov. Strežnik kliče RPC-je s skrivnim ključem (samo `service_role`); anonimni odjemalec nima dostopa do tabel. Odgovori ne vsebujejo osebnih podatkov drugih strank, notranjih ID-jev rezervacij, frizerja ali varnostnega časa.

| Metoda | Pot | Opis | Uspeh |
|---|---|---|---|
| GET | `/salons/:slug` | Javni profil + storitve za spletno naročanje | 200 |
| GET | `/salons/:slug/services` | Storitve (`id, name, description, priceCents, durationMinutes`) | 200 |
| GET | `/salons/:slug/availability?serviceId=&from=YYYY-MM-DD&days=1..14` | Prosti začetki (`startAt`, `localTime`) po dnevih; privzeto trajanje | 200 |
| POST | `/salons/:slug/bookings` | Rezervacija; telo: `serviceId, startAt, firstName, lastName, phone, email?, note?, marketingConsent?, privacyAccepted: true, idempotencyKey` (ali glava `Idempotency-Key`), `website` (honeypot, mora biti prazno) | 201 z `cancelToken`; 200 `idempotentReplay` (brez žetona) |
| POST | `/bookings/cancel` | `{ token }` – odpoved stranke | 200 `{ cancelled: true }` |
| GET | `/bookings/ics?t=<žeton>` | »Dodaj v koledar« – `text/calendar` (brez osebnih podatkov); neznan žeton → 404 | 200 |

Napake: 404 `not_found` (neznan/neaktiven salon, storitev ni na voljo, neveljaven ali že porabljen žeton – vedno isto sporočilo), 409 `slot_taken` (termin ni več prost, izven pravil ali konflikt v bazi), 422 `validation_failed` (+ `fieldErrors`), 429 `rate_limited` (+ glava `Retry-After`).

Omejitve (privzeto, nastavljivo z `RATE_LIMIT_PUBLIC_*`): branje 300 / 5 min na IP, rezervacija 10 / h na IP in 5 / h na telefonsko številko v salonu, odpoved 30 / h na IP.

Spletna stran `/book/[slug]` uporablja isto logiko prek Server Actions (`app/book/actions.ts`); po uspešni rezervaciji preusmeri na `/book/manage?t=<žeton>&nova=1`, kjer stranka vidi termin in ga lahko odpove.

---

# Notranji endpoint – obvestila (Faza 7)

| Metoda | Pot | Avtentikacija | Opis |
|---|---|---|---|
| POST | `/api/webhooks/resend` | podpis Svix (`RESEND_WEBHOOK_SECRET`); brez podpisa ali starejši od 5 min → 401 | Poročila o dostavi e-pošte → `record_delivery_event`. |
| GET | `/api/health` | javno: `{ok, db, ms}`; z `Bearer $CRON_SECRET` še števila outboxa | 200 ali 503 (baza ni dosegljiva). Za zunanji monitor. |
| GET | `/api/cron/maintenance` | `Authorization: Bearer $CRON_SECRET` | Dnevno: politika hrambe (`apply_data_retention`). Odgovor samo števila. |
| GET | `/api/cron/notifications` | `Authorization: Bearer $CRON_SECRET` (Vercel Cron to doda sam) | Obdela čakajoča obvestila (največ ~40 s). Odgovor: `{ data: { claimed, sent, alreadyAccepted, retry, failed, lost, channels, stoppedBy } }` brez osebnih podatkov. 401 brez/napačna skrivnost, 503 če `CRON_SECRET` ni nastavljen, 405 za druge metode. |

Po uspešni rezervaciji, spremembi ali odpovedi (javni in admin API ter Server Actions) se worker zažene tudi takoj po odgovoru (`after()`); izid nima vpliva na odgovor API-ja. Podrobnosti: `NOTIFICATIONS.md`.
