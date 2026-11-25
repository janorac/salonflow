/**
 * Tiny fake of the Supabase client for service-layer unit tests.
 * RPC calls and table queries are routed to handler functions and recorded.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { vi } from "vitest";

type Res = { data?: unknown; error?: { code?: string; message?: string } | null; count?: number | null };

export interface Call {
  kind: "rpc" | "table";
  name: string;
  args?: unknown;
  ops?: { op: string; args: unknown[] }[];
}

export function fakeSupabase(handlers: {
  rpc?: Record<string, (args: Record<string, unknown>) => Res>;
  table?: (table: string, ops: { op: string; args: unknown[] }[]) => Res;
}) {
  const calls: Call[] = [];
  const client = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push({ kind: "rpc", name, args });
      const h = handlers.rpc?.[name];
      if (!h) throw new Error(`unexpected rpc ${name}`);
      const r = h(args);
      return { data: r.data ?? null, error: r.error ?? null };
    }),
    from: (table: string) => {
      const ops: { op: string; args: unknown[] }[] = [];
      const builder: Record<string, unknown> = {};
      const resolve = () => {
        calls.push({ kind: "table", name: table, ops });
        const r = handlers.table?.(table, ops) ?? { data: [] };
        return { data: r.data ?? null, error: r.error ?? null, count: r.count ?? null };
      };
      for (const op of ["select", "insert", "update", "upsert", "delete", "eq", "or", "order", "limit", "gte", "lte", "in"]) {
        builder[op] = (...args: unknown[]) => {
          ops.push({ op, args });
          return builder;
        };
      }
      builder.maybeSingle = async () => {
        ops.push({ op: "maybeSingle", args: [] });
        const r = resolve();
        return { ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data };
      };
      builder.single = builder.maybeSingle;
      builder.then = (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) => Promise.resolve(resolve()).then(ok, err);
      return builder;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}
