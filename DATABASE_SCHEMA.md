# Salončić – podatkovni model

Migracije: `supabase/migrations/`
1. `20261125000001_core_schema.sql` – tipi, tabele, omejitve, indeksi
2. `20261125000002_security_and_functions.sql` – RLS, pravice, poslovne funkcije, outbox worker
3. `20261125000003_salon_management.sql` – urnik, izjeme, blokade, vrstni red storitev, povzetek stranke
4. `20261125000004_calendar.sql` – podatki koledarja, urejanje/premik termina, Realtime broadcast brez osebnih podatkov
5. `20261125000005_booking_api.sql` – `admin_get_appointment`, `admin_find_by_idempotency_key`
8. `20261126000008_notifications.sql` – `claim_token`, `last_attempt_at`; nove `claim_notifications(limit, kanali, lock_seconds)`, `mark_notification_sent(id, claim_token, provider_id)`, `mark_notification_failed(id, claim_token, napaka, retryable, retry_after)`; preklic zastarelih sporočil; `notification_outbox_stats()`; `payload` ni berljiv za `authenticated`
7. `20261126000007_public_booking.sql` – žeton za odpoved le v javnem toku, `public_find_booking_by_key`, `public_booking_by_token`, `rate_limit_buckets` + `rate_limit_hit`, rezerviran slug `manage`
6. `20261125000006_audit_fixes.sql` – popravki revizije: nespremenljiv `salon_id`/`id`, nova stranka + rezervacija v eni transakciji, replay ob `unique_violation`, vrstni red zaklepanja, končni avtomat statusov, idempotentna odpoved, audit brisanja strank
9. `20261127000009_day_plan.sql` – `admin_save_day_plan(salon, days jsonb)`: urnik po dnevih vnaprej (zamenja izjeme za izbrane datume v eni transakciji)
10. `20261201000010_schedule_version.sql` – `staff_members.schedule_version` (sprožilca na `working_hours` in `schedule_exceptions`), `scheduleVersion` v podatkih razpoložljivosti, `public_create_booking(…, p_schedule_version)` zavrne (SF412) termin, izračunan iz starejšega urnika; enako `admin_create_appointment*` in `admin_update_appointment` (izvirniki preimenovani v `*_v1`, nedosegljivi za API vloge); povrnitev `supabase/rollback/20261201000010_schedule_version_down.sql`
11. `20261201000011_safeupdate_fix.sql` – `admin_save_working_hours` in `admin_save_day_plan` praznita začasno tabelo s `truncate` (Supabase `pg-safeupdate` zavrne `DELETE` brez `WHERE`)
12. `20261202000012_analytics_gdpr.sql` – indeksi za vse sestavljene tuje ključe (Advisor), `customers.anonymized_at` (zaščiten s sprožilcem), `salon_settings.retention_months` (12–120, privzeto 24), `admin_analytics`, `admin_export_customer`, `admin_anonymize_customer` / `_anonymize_customer`, `apply_data_retention`
13. `20261202000013_email_first_notifications.sql` – `salon_settings.sms_enabled` / `sms_monthly_limit` (privzeto izklopljeno; salon jih ne more spreminjati – pravice na stolpcih), `appointments.notify_email`, nov `_enqueue_notifications(…, p_email_only)` (e-pošta privzeto, e-poštni opomnik, SMS le z vklopom in pod mesečno mejo), `_notification_channels`, javna rezervacija/`public_booking_by_token`/`public_salon` z informacijo o kanalih, GDPR funkcije pokrijejo `notify_email`; povrnitev `supabase/rollback/20261202000013_…_down.sql`

Testi: `npm run test:db` (PostgreSQL 15+, ustvari začasno bazo, emulira Supabase vloge in `auth.uid()`).

## Pravila

- Vsi ključi `uuid`, vsi časi `timestamptz`, cene v **centih** (`integer`).
- Vsaka tabela salona ima `salon_id`; povezave so **sestavljeni tuji ključi** `(salon_id, x_id) → x(salon_id, id)`, zato baza zavrne npr. rezervacijo stranke salona B v salonu A.
- Delovni urnik je lokalni čas (`time`) v `salons.timezone` (privzeto `Europe/Ljubljana`).
- Rezervacija hrani **posnetek** trajanja, varnostnega časa in cene → sprememba storitve ne spremeni zgodovine.

## Tabele

| Tabela | Namen | Posebnosti |
|---|---|---|
| `salons` | Salon (najemnik) | `slug` unikaten, regex `a-z0-9-` |
| `salon_settings` | 1:1 nastavitve | min. najava 60 min, maks. 60 dni, interval 15 min, opomnik 24 h |
| `salon_memberships` | Uporabnik ↔ salon + vloga | `unique(salon_id,user_id)`, enum `owner/manager/employee`, brez pisanja za `authenticated` |
| `staff_members` | Frizerji | MVP: en aktiven |
| `customers` | CRM | `phone_normalized` E.164, `unique(salon_id, phone_normalized)` |
| `services` | Storitve | `default_duration_minutes`, `buffer_minutes` (= »Varnostni čas«), `is_bookable_online`, `sort_order` |
| `customer_service_preferences` | Posebne nastavitve stranke | `unique(customer_id, service_id)` |
| `working_hours` | Tedenski urnik | ISO dan 1–7, več intervalov na dan |
| `schedule_exceptions` | Dopust, prazniki, posebni dnevi | zaprto **ali** interval; posebni intervali **zamenjajo** redni urnik tisti dan |
| `blocked_times` | Odmori, odsotnosti | GiST indeks na intervalu |
| `appointments` | Rezervacije | glej spodaj |
| `visits` | Dejanski obisk | `actual_duration_minutes` generiran stolpec |
| `notification_outbox` | Čakalna vrsta obvestil | `pending → processing → sent / failed (ponovitev, dokler `attempts < max_attempts`) / cancelled`; `claim_token` = trenutni prevzem; `payload` (z morebitnim žetonom) le `service_role` |
| `audit_logs` | Občutljive spremembe | ustvarjanje salona, ročna sprememba cene |
| `products`, `inventory_movements` | Priprava za trgovino | brez UI v MVP |

### appointments

- `service_end_at = start_at + duration`, `block_end_at = service_end_at + buffer` (CHECK).
- `EXCLUDE USING gist (staff_id WITH =, tstzrange(start_at, block_end_at,'[)') WITH &&) WHERE status IN ('confirmed','in_progress')`
- `idempotency_key` unikaten po salonu; `cancellation_token_hash` = SHA-256 naključnega žetona.
- Enum statusi: `confirmed`, `in_progress`, `completed`, `cancelled`, `no_show`; vir: `online`, `manual`, `phone`.

## Funkcije

| Funkcija | Kdo | Opis |
|---|---|---|
| `is_salon_member(salon)`, `has_salon_role(salon, roles[])` | RLS | Preverjanje članstva/vloge |
| `create_salon(name, slug, staff_name)` | authenticated | Salon + nastavitve + owner + frizer + privzeti urnik pon–pet 8–16 |
| `_resolve_service_duration(...)` | interno | **Edina** implementacija formule trajanja |
| `admin_availability_data(...)` / `public_availability_data(slug, ...)` | authenticated / service_role | Vhod za `lib/availability` (urnik, izjeme, zasedeni intervali **brez osebnih podatkov**) |
| `public_salon(slug)` | service_role | Javni profil in storitve |
| `admin_create_appointment(...)` | authenticated | Ročna/telefonska rezervacija za obstoječo stranko (samo aktivne storitve), uporabi posebne nastavitve stranke |
| `admin_create_appointment_new_customer(...)` | authenticated | Nova (ali po telefonu obstoječa) stranka + rezervacija v **eni** transakciji; ključ preverjen pod zaklepom |
| `public_create_booking(...)` | service_role | Javna rezervacija: najde/ustvari stranko po telefonu (obstoječe ne spreminja), privzeto trajanje, min. najava, outbox |
| `public_find_booking_by_key(slug, key)` | service_role | Replay javne rezervacije (le `pub:` ključi in vir `online`, brez žetona) |
| `public_booking_by_token(token)` | service_role | Pogled stranke na svoj termin, brez osebnih podatkov |
| `rate_limit_hit(key, limit, window)` | service_role | Atomarno štetje zahtev v fiksnem oknu (`rate_limit_buckets`, RLS, brez pravic za anon/authenticated) |
| `admin_cancel_appointment`, `public_cancel_booking(token)` | authenticated / service_role | Odpoved, preklic opomnikov, obvestilo; ponovna admin odpoved je brez učinka |
| `admin_reschedule_appointment` | authenticated | Premik (posnetek trajanja ostane), nov žeton, obvestilo |
| `admin_set_appointment_status` | authenticated | Prehodi: `confirmed→in_progress`, `confirmed→no_show` (po začetku), `in_progress→confirmed` |
| `admin_complete_appointment` | authenticated | Zaključek + `visits` + audit pri spremembi cene |
| `customer_duration_stats(salon, customer)` | authenticated | Povprečno dejansko trajanje (samo predlog) |
| `customer_service_summary(customer)` | authenticated (RLS) | Po storitvah: privzeto/posebno trajanje, št. obiskov, povprečje |
| `admin_save_working_hours(salon, intervals)` | owner/manager | Atomično zamenja tedenski urnik, zavrne prekrivanja |
| `admin_set_schedule_exception(salon, od, do, zaprto, …)` | owner/manager | Dopust/praznik/poseben dan za razpon (≤ 3 mesece) |
| `admin_analytics(salon, od, do)` | owner/manager | Statistika za ≤ 366 dni (lokalni datumi): obiski, prihodek (končna cena obiska), odpovedi, neprihodi, spletne rezervacije, nove stranke, povprečno dejansko trajanje, po dnevih, po storitvah, 10 najbolj rednih strank |
| `admin_export_customer(stranka)` | owner/manager | GDPR izvoz (JSON), audit |
| `admin_anonymize_customer(stranka)` | owner/manager | GDPR izbris (anonimizacija); zavrne pri prihodnjem terminu (SF422); idempotentno |
| `apply_data_retention(batch)` | service_role | Politika hrambe (dnevni cron) |
| `admin_save_day_plan(salon, days)` | owner/manager | Urnik po dnevih: za vsak datum redni urnik / lastni intervali / ne dela; preveri pretekle datume, podvojene datume, prekrivanja; vrne število terminov izven novega urnika; audit |
| `admin_add_blocked_time(salon, od, do, razlog)` | vsi člani | Blokada; vrne število prekritih rezervacij |
| `admin_move_service(service, ±1)` | owner/manager | Spremeni vrstni red |
| `admin_calendar_data(salon, od, do)` | vsi člani | Rezervacije (z imenom stranke in storitvijo), blokade, urnik, izjeme za obdobje ≤ 43 dni |
| `admin_update_appointment(id, začetek?, storitev?, opomba?, posodobi_opombo, obvesti)` | vsi člani | Edina implementacija urejanja/premika; `admin_reschedule_appointment` jo kliče |
| `admin_get_appointment(id)` | vsi člani | Ena rezervacija (stranka z e-pošto, storitev, obisk), brez žetonov |
| `admin_find_by_idempotency_key(salon, ključ)` | vsi člani | Ponovitev zahteve pred predpreverjanjem; ključ je ločen po salonih |
| `calendar_topic_allowed(topic)` | RLS na `realtime.messages` | Dovoli kanal `salon:<id>:calendar` samo članom salona |
| sprožilca `appointments_broadcast`, `blocked_times_broadcast` | interno | `realtime.send({table, op, id}, 'calendar_changed', topic, private)` |
| `claim_notifications`, `mark_notification_sent/failed` | service_role | Worker: `FOR UPDATE SKIP LOCKED`, eksponentni backoff, maks. 5 poskusov, žeton se po pošiljanju izbriše iz payloada |

## Sprožilci

| Sprožilec | Tabele | Namen |
|---|---|---|
| `*_tenant_immutable` (`prevent_tenant_change`) | 14 tabel salona | `salon_id` in `id` se ne smeta spremeniti |
| `*_broadcast` | `appointments`, `blocked_times` | Realtime signal brez osebnih podatkov |
| `customers_audit_delete` | `customers` | audit brisanja |
| `*_updated_at`, `services_sort_order` | več | vzdrževanje polj |

## Kode napak

| SQLSTATE | HTTP | Pomen |
|---|---|---|
| `23P01` | 409 | Prekrivanje rezervacij (exclusion constraint) |
| `SF409` | 409 | Termin v blokiranem času |
| `SF403` / `42501` | 403 | Ni pravic |
| `SF404` | 404 | Ne obstaja / ni na voljo |
| `SF422` | 422 | Neveljavna zahteva (npr. premalo vnaprej, nedovoljen prehod statusa, prenos v drug salon) |
| `23503` / `23514` / `22P02` | 422 | Neveljavna povezava / vrednost |
| `40P01` / `40001` | 409 (`retry`) | Sočasna sprememba, ponovite |

## Statistika, GDPR, hramba (migracija 12)

| Funkcija | Opis |
|---|---|
| `admin_analytics(salon, od, do)` | owner/manager; ≤ 366 dni; dnevi v časovnem pasu salona; prihodek = končna cena zaključenih obiskov (prihodnji termini niso prihodek) |
| `admin_export_customer(customer)` | izvoz vseh podatkov stranke (brez žetonov), audit `export` |
| `admin_anonymize_customer(customer)` | najprej zaklene vrstice frizerjev salona, nato stranko; zavrne ob prihodnjem aktivnem terminu (SF422); počisti osebne podatke v strankah, nastavitvah, opombah, obvestilih; audit `anonymize` |
| `apply_data_retention(batch, dry_run = true)` | samo `service_role`; stranke brez termina v `retention_months` (12–120, privzeto 24) → anonimizacija; outbox > 90 dni → brez prejemnika; audit > 36 mes. in rate-limit > 2 dni → izbris |

Novo: `customers.anonymized_at` (ni zapisljiv za `authenticated`/`anon`), sprožilec `appointments_guard_customer_active` (rezervacija na anonimiziran profil → SF422), 15 indeksov na tujih ključih.

**Hramba in računovodstvo:** termini, obiski in cene ostanejo (anonimizirani) zaradi statistike in morebitnih davčnih obveznosti salona. Salončić ne izdaja računov in ni davčna blagajna – račune hrani salonov blagajniški sistem, za katerega veljajo lastni roki (ZDDV-1: 10 let).

## E-pošta najprej (migracija 13)

`salon_settings.sms_enabled` / `sms_monthly_limit` (salon ne more spreminjati), `appointments.notify_email` (e-pošta, vpisana ob rezervaciji za obstoječo stranko brez e-pošte), outbox `sms_units`, `delivery_status`, `delivered_at`, `delivery_detail`. Funkcije: `reserve_sms_units`, `record_delivery_event` (samo `service_role`), `admin_notification_usage` (owner/manager).

## Worker obvestil (migracija 8, samo `service_role`)

| Funkcija | Opis |
|---|---|
| `claim_notifications(p_limit 1–100, p_channels, p_lock_seconds ≥ 30)` | 1) zaklenjene vrstice brez preostalih poskusov → končni `failed`; 2) zastarela sporočila → `cancelled`; 3) atomaren prevzem (`SKIP LOCKED`), `attempts + 1`, nov `claim_token` |
| `mark_notification_sent(id, claim_token, provider_message_id) → boolean` | samo imetnik prevzema; odstrani žeton za odpoved |
| `mark_notification_failed(id, claim_token, error, retryable, retry_after_seconds) → 'retry'/'failed'/'lost'` | ponovitev čez 1, 2, 4 … min (največ 1 h) ali končno stanje |
| `notification_outbox_stats()` | števila (brez osebnih podatkov) |
