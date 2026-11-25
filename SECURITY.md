# SalonFlow – varnost

## Model groženj (MVP)

| Grožnja | Zaščita |
|---|---|
| Uporabnik salona A bere/piše podatke salona B | RLS na vseh zasebnih tabelah (`is_salon_member`, `has_salon_role`); sestavljeni FK `(salon_id, id)`; SECURITY DEFINER funkcije same preverijo vlogo z `auth.uid()` |
| Anonimni obiskovalec bere stranke/rezervacije | `anon` nima pravic na zasebnih tabelah (REVOKE ALL); javni RPC-ji izvršljivi le za `service_role` in vračajo samo zasedene intervale brez osebnih podatkov |
| Ponarejena cena/trajanje/status iz brskalnika | Tabela `appointments` nima INSERT/UPDATE/DELETE za `authenticated`; vse spremembe prek funkcij, ki ceno in trajanje preberejo iz `services`/`customer_service_preferences` |
| Uporabnik si poviša vlogo | `salon_memberships` brez pisalnih pravic za `authenticated`; člane dodaja le funkcija z vlogo `owner` |
| Dvojna rezervacija (race) | Zaklep vrstice frizerja + exclusion constraint |
| Podvojen POST | `idempotency_key` |
| Ugibanje povezave za odpoved | 32 bajtov naključnega žetona, v bazi samo SHA-256; enaka napaka za neveljaven/že odpovedan termin |
| Uhajanje skrivnosti | `SUPABASE_SECRET_KEY` samo v `lib/supabase/admin.ts` z `import "server-only"`; nikoli `NEXT_PUBLIC_` |
| Javni RPC s spoofanim telefonom pridobi posebne nastavitve stranke | Javno naročanje vedno uporabi privzeto trajanje (`use_customer_preferences = false`) in ne prepiše obstoječega profila stranke |
| Zloraba javnega obrazca | Rate limiting po IP + salonu na `POST /bookings` in `/cancel` (Faza 6); Zod validacija; omejitev dolžine polj tudi v bazi (CHECK) |
| CSRF na Admin API | Pisalne zahteve s piškotkom morajo imeti `Origin` iste domene (ali `Sec-Fetch-Site: same-origin`); Bearer žetoni niso izpostavljeni CSRF |
| Predpomnjenje zasebnih odgovorov | API odgovori `Cache-Control: no-store`; Route Handlerji vedno ob zahtevi (`connection()`) |
| Zloraba API telesa | JSON ≤ 64 KB, `Content-Type` obvezen, Zod validacija vseh polj; cena/trajanje nista sprejeta od odjemalca |
| XSS | React escaping; brez `dangerouslySetInnerHTML`; e-poštne predloge escapajo vse vrednosti |
| SQL injection | Samo parametrizirani klici supabase-js/RPC; `search_path = ''` v SECURITY DEFINER funkcijah |

## Pravice po vlogah

| Vir | owner | manager | employee |
|---|---|---|---|
| Profil salona | beri/piši | beri | beri |
| Nastavitve, storitve, urnik, izjeme | beri/piši | beri/piši | beri |
| Stranke, posebne nastavitve | beri/piši/briši | beri/piši/briši | beri/piši |
| Rezervacije (prek funkcij), blokade | vse | vse | vse |
| Člani salona | upravlja | beri | beri |
| Statistika | da | da | ne (UI) |
| Audit log | beri | beri | – |

## GDPR

- Zbiramo le: ime, priimek, telefon, (neobvezno) e-pošto, opombe frizerja.
- Javni obrazec prikaže obvestilo o obdelavi; privolitev za trženje je ločena in neobvezna (`marketing_consent`, `marketing_consent_at`).
- Hramba: predlog privzeto 24 mesecev po zadnjem obisku, nato anonimizacija (funkcija v Fazi 8); outbox zapisi 90 dni.
- Pravice posameznika: izvoz in izbris stranke iz profila stranke (owner/manager).
- Audit log za: spremembo vlog, brisanje strank, ročne spremembe cene.

## Pred produkcijo (kontrolni seznam)

- [ ] RLS testi (`npm run test:db`) zeleni na staging projektu
- [ ] Supabase advisors brez opozoril (security)
- [ ] Rate limiting aktiven
- [ ] Backup (PITR) vklopljen
- [ ] Monitoring napak in outbox (število `failed`)
- [ ] Pogodba o obdelavi podatkov s SMS/e-poštnim ponudnikom
