import { z } from "zod";
import { toDomainError, type DomainError } from "./errors";

/** Error returned by the service layer; maps 1:1 to an HTTP response. */
export interface ServiceError extends DomainError {
  /** field path ("newCustomer.phone") -> Slovenian message */
  fieldErrors?: Record<string, string>;
}

export type ServiceResult<T> =
  | { ok: true; status: 200 | 201; data: T }
  | { ok: false; error: ServiceError };

export const success = <T>(data: T, status: 200 | 201 = 200): ServiceResult<T> => ({ ok: true, status, data });

export const failure = <T = never>(error: ServiceError): ServiceResult<T> => ({ ok: false, error });

export const MESSAGES = {
  conflict: "Ta čas je že zaseden (druga rezervacija ali blokada). Izberite drug čas.",
  outsideHours: "Izbrani čas je izven delovnega časa. Če ga res želite, potrdite rezervacijo izven delovnega časa.",
  validation: "Preverite vnesene podatke.",
  notEditable: "Urediti je mogoče samo potrjen termin.",
} as const;

export const ERRORS = {
  conflict: (): ServiceError => ({ status: 409, code: "slot_taken", message: MESSAGES.conflict }),
  outsideHours: (): ServiceError => ({ status: 422, code: "outside_working_hours", message: MESSAGES.outsideHours }),
  forbidden: (message = "Za to dejanje nimate dovoljenja."): ServiceError => ({ status: 403, code: "forbidden", message }),
  notFound: (message = "Podatek ne obstaja ali ni na voljo."): ServiceError => ({ status: 404, code: "not_found", message }),
  invalid: (message: string): ServiceError => ({ status: 422, code: "invalid", message }),
} as const;

/** DB / PostgREST error -> ServiceError (409 for 23P01 and SF409, …). */
export function fromDbError(error: { code?: string; message?: string } | null | undefined): ServiceError {
  const d = toDomainError(error);
  return d.status === 409 && d.code === "slot_taken" ? ERRORS.conflict() : d;
}

/** Validates input with Zod; errors become 422 with field paths. */
export function parseInput<S extends z.ZodType>(schema: S, value: unknown): ServiceResult<z.infer<S>> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return success(parsed.data);
  const fieldErrors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path.length ? issue.path.map(String).join(".") : "_";
    fieldErrors[key] ??= issue.message;
  }
  return failure({ status: 422, code: "validation_failed", message: MESSAGES.validation, fieldErrors });
}
