/** Maps PostgreSQL / PostgREST errors from SalonFlow functions to HTTP + Slovenian messages. */
export interface DomainError {
  status: number;
  code: string;
  message: string;
}

const MESSAGES: Record<string, DomainError> = {
  "23P01": { status: 409, code: "slot_taken", message: "Ta termin je bil pravkar zaseden. Izberite drug termin." },
  SF409: { status: 409, code: "slot_taken", message: "Ta termin ni več prost. Izberite drug termin." },
  // the schedule changed after the slot was checked (optimistic concurrency, migration 10)
  SF412: { status: 409, code: "schedule_changed", message: "Urnik se je vmes spremenil. Izberite termin znova." },
  SF403: { status: 403, code: "forbidden", message: "Za to dejanje nimate dovoljenja." },
  "42501": { status: 403, code: "forbidden", message: "Za to dejanje nimate dovoljenja." },
  SF404: { status: 404, code: "not_found", message: "Podatek ne obstaja ali ni na voljo." },
  SF422: { status: 422, code: "invalid", message: "Zahteva ni veljavna." },
  "23505": { status: 409, code: "duplicate", message: "Zapis s temi podatki že obstaja." },
  // referenced row missing or belonging to another salon (composite FKs)
  "23503": { status: 422, code: "invalid_reference", message: "Povezan podatek ne obstaja ali pripada drugemu salonu." },
  // CHECK / NOT NULL / malformed values that slipped past validation
  "23514": { status: 422, code: "invalid", message: "Vneseni podatki niso veljavni." },
  "23502": { status: 422, code: "invalid", message: "Manjka obvezen podatek." },
  "22P02": { status: 422, code: "invalid", message: "Vneseni podatki niso veljavni." },
  "22007": { status: 422, code: "invalid", message: "Neveljaven datum ali čas." },
  "22008": { status: 422, code: "invalid", message: "Neveljaven datum ali čas." },
  "22001": { status: 422, code: "invalid", message: "Besedilo je predolgo." },
  // concurrency: the request can simply be retried
  "40P01": { status: 409, code: "retry", message: "Hkrati je prišlo do druge spremembe. Poskusite znova." },
  "40001": { status: 409, code: "retry", message: "Hkrati je prišlo do druge spremembe. Poskusite znova." },
  // PostgREST: .single() without a row
  PGRST116: { status: 404, code: "not_found", message: "Podatek ne obstaja ali ni na voljo." },
};

export function toDomainError(error: { code?: string; message?: string } | null | undefined): DomainError {
  const known = error?.code ? MESSAGES[error.code] : undefined;
  if (!known) return { status: 500, code: "internal", message: "Prišlo je do napake. Poskusite znova." };
  // Our own SF* exceptions carry a user-facing Slovenian message.
  if (error?.code?.startsWith("SF") && error.message) return { ...known, message: error.message };
  return known;
}
