# Salončić – varnostne kopije in obnova

## Stanje

- Supabase **Free** (trenutni paket staging projekta) **nima samodejnih varnostnih kopij** in projekt se po 7 dneh brez aktivnosti zaustavi. Pro paket ($25/mesec) ima dnevne kopije za 7 dni; PITR je dodatek.
- Zato je pripravljen lasten postopek: šifriran nočni izvoz podatkov (GitHub Actions) + preizkušena obnova.

## Kaj se shrani

`scripts/db-backup.sh` izvozi **podatke** sheme `public` (vse tabele razen `rate_limit_buckets`) ter `auth.users` in `auth.identities` (prijave frizerjev). Shema baze je v `supabase/migrations` (git), zato obnova = migracije + podatki.

Datoteka je stisnjena in šifrirana (GPG, AES256, geslo `BACKUP_PASSPHRASE`). Vsebuje osebne podatke – nikoli je ne hranite nešifrirane in je ne dodajajte v git (`.gitignore`).

## Samodejni nočni izvoz (GitHub Actions)

`.github/workflows/db-backup.yml` teče vsak dan ob 02:17 UTC in ročno (Actions → db-backup → Run workflow). Šifrirana datoteka ostane 14 dni kot *artifact* zagona. Brez nastavljenih skrivnosti se zagon preskoči.

Nastavitev (enkrat, v GitHubu: repozitorij → Settings → Secrets and variables → Actions → New repository secret):

| Skrivnost | Vrednost |
|---|---|
| `DATABASE_URL` | Supabase → projekt → **Connect** → *Session pooler* (vrata 5432), z geslom baze |
| `BACKUP_PASSPHRASE` | dolgo naključno geslo (npr. `openssl rand -base64 32`); **shranite ga tudi v upravitelj gesel** – brez njega kopije ni mogoče odpreti |

Opomba: zagon ustvari aktivnost v bazi, zato hkrati prepreči samodejno zaustavitev brezplačnega projekta.

## Obnova (preizkušena lokalno 2026-12-02: izvor in obnovljena baza imata enake kontrolne vsote vseh rezervacij in strank)

1. Ustvarite **nov, prazen** Supabase projekt (obnova čez obstoječo bazo je v skripti zavrnjena).
2. Prenesite artifact (`backup-<čas>.sql.gz.gpg`) iz GitHub Actions.
3. Na računalniku s `psql` 17 in `gpg`:
   ```bash
   TARGET_DATABASE_URL='postgresql://…(nov projekt, session pooler)…' \
   BACKUP_PASSPHRASE='…' RESTORE_CONFIRM=OBNOVI \
   bash scripts/db-restore.sh backup-20261202T021700Z.sql.gz.gpg
   ```
   Skripta uveljavi vse migracije po vrsti, nato v eni transakciji naloži podatke (`session_replication_role = replica`, da vrstni red tujih ključev ni pomemben) in izpiše število salonov, strank, rezervacij in uporabnikov.
4. V Vercelu zamenjajte `NEXT_PUBLIC_SUPABASE_URL`, publishable in secret ključ z vrednostmi novega projekta in naredite redeploy.
5. V Supabase Auth novega projekta nastavite Site URL in Redirect URLs (kot v `STAGING_VERIFICATION.md`), sicer prijava ne deluje.
6. Preverite: prijava frizerja, koledar, javno naročanje, `GET /api/health`.

Cilj obnovitve (RPO): do 24 h izgubljenih podatkov (nočna kopija). Čas obnove (RTO): ~30 min.

## Pred pilotom

- [ ] nastavite `DATABASE_URL` in `BACKUP_PASSPHRASE` v GitHubu in ročno zaženite prvi izvoz
- [ ] enkrat izvedite obnovo v začasen projekt (vaja), nato ga izbrišite
- [ ] za resnično uporabo razmislite o Supabase Pro (samodejne kopije, brez zaustavitve)

## Samodejna vaja obnove (`.github/workflows/restore-drill.yml`)

Ročno (Actions → restore-drill → Run workflow) in vsak 1. v mesecu: naredi svežo šifrirano kopijo, jo obnovi v začasen lokalni Supabase na GitHub runnerju (prave sheme auth/realtime, vse migracije, brez testnih podatkov) in primerja število vrstic v vseh tabelah. Izvorna baza se ne spreminja.

**Prva izvedba 2026-12-02 (staging):** uspešna – 4 saloni, 12 strank, 13 rezervacij, 22 obvestil, 4 uporabniki; vseh 18 tabel enako.
