/** Input schemas shared by Server Actions and the Admin API (one source of validation). */
import { z } from "zod";
import { normalizePhone, optionalEmailSchema } from "./common";

const isoDateTime = (message: string) => z.iso.datetime({ offset: true, error: message });

export const newCustomerInput = z.object({
  firstName: z.string({ error: "Vpišite ime." }).trim().min(1, "Vpišite ime.").max(80),
  lastName: z.string().trim().max(80).optional().default(""),
  phone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .refine((v) => !v || normalizePhone(v) !== null, "Telefonska številka ni veljavna."),
  email: optionalEmailSchema,
});
export type NewCustomerInput = z.infer<typeof newCustomerInput>;

export const createAppointmentInput = z
  .object({
    serviceId: z.uuid({ error: "Izberite storitev." }),
    customerId: z.uuid({ error: "Izberite stranko ali dodajte novo." }).optional(),
    newCustomer: newCustomerInput.optional(),
    startAt: isoDateTime("Izberite datum in uro."),
    source: z.enum(["manual", "phone"]).default("manual"),
    note: z.string().trim().max(500, "Največ 500 znakov.").nullish(),
    idempotencyKey: z.string({ error: "Manjka ključ zahteve (idempotencyKey)." }).trim().min(8).max(100),
    allowOutsideWorkingHours: z.boolean().default(false),
    notify: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (Boolean(v.customerId) === Boolean(v.newCustomer)) {
      ctx.addIssue({ code: "custom", path: ["customerId"], message: "Izberite stranko ali dodajte novo." });
    }
  });
export type CreateAppointmentInput = z.input<typeof createAppointmentInput>;

export const updateAppointmentInput = z
  .object({
    startAt: isoDateTime("Izberite datum in uro.").optional(),
    serviceId: z.uuid({ error: "Izberite storitev." }).optional(),
    note: z.string().trim().max(500, "Največ 500 znakov.").nullable().optional(),
    notify: z.boolean().default(true),
    allowOutsideWorkingHours: z.boolean().default(false),
  })
  .refine((v) => v.startAt !== undefined || v.serviceId !== undefined || v.note !== undefined, {
    path: ["_"],
    message: "Ni sprememb.",
  });
export type UpdateAppointmentInput = z.input<typeof updateAppointmentInput>;

export const cancelAppointmentInput = z.object({ notify: z.boolean().default(true) });

export const appointmentStatusInput = z.object({
  status: z.enum(["in_progress", "no_show", "confirmed"], { error: "Neveljaven status termina." }),
});

export const completeAppointmentInput = z
  .object({
    actualStartAt: isoDateTime("Vpišite začetek."),
    actualEndAt: isoDateTime("Vpišite konec."),
    finalPriceCents: z.number().int().min(0).max(10_000_000).nullish(),
    notes: z.string().trim().max(2000).nullish(),
  })
  .refine((v) => Date.parse(v.actualEndAt) > Date.parse(v.actualStartAt), {
    path: ["actualEndAt"],
    message: "Konec mora biti za začetkom.",
  });
export type CompleteAppointmentInput = z.input<typeof completeAppointmentInput>;
