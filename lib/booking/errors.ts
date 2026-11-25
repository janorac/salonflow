/** Maps PostgreSQL / PostgREST errors from SalonFlow functions to HTTP + Slovenian messages. */
export interface DomainError {
  status: number;
  code: string;
  message: string;
}

const MESSAGES: Record<string, DomainError> = {
  "23P01": { status: 409, code: "slot_taken", message: "Ta termin je bil pravkar zaseden. Izberite drug termin." },
  SF409: { status: 409, code: "slot_taken", message: "Ta termin ni več prost. Izberite drug termin." },
  SF403: { status: 403, code: "forbidden", message: "Za to dejanje nimate dovoljenja." },
  "42501": { status: 403, code: "forbidden", message: "Za to dejanje nimate dovoljenja." },
  SF404: { status: 404, code: "not_found", message: "Podatek ne obstaja ali ni na voljo." },
  SF422: { status: 422, code: "invalid", message: "Zahteva ni veljavna." },
  "23505": { status: 409, code: "duplicate", message: "Zapis s temi podatki že obstaja." },
};

export function toDomainError(error: { code?: string; message?: string } | null | undefined): DomainError {
  const known = error?.code ? MESSAGES[error.code] : undefined;
  if (!known) return { status: 500, code: "internal", message: "Prišlo je do napake. Poskusite znova." };
  // Our own SF* exceptions carry a user-facing Slovenian message.
  if (error?.code?.startsWith("SF") && error.message) return { ...known, message: error.message };
  return known;
}
