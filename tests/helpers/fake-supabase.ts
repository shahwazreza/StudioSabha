// A small in-memory stand-in for the Supabase client, used by the API route
// tests. It supports only the calls our routes make (select / insert / update
// / delete with eq, in, gte, lt and limit, maybeSingle / single, count-only
// selects, photo uploads, the take_stock database function, and any other
// database function a test passes in). Rows live in
// plain arrays so a test can check what was saved. Nothing here touches the
// network or the real database.

export type Row = Record<string, any>;

type Result = { data: any; count: number | null; error: null };

interface Query extends PromiseLike<Result> {
  select(columns?: string, options?: { count?: "exact"; head?: boolean }): Query;
  insert(row: Row): Query;
  update(changes: Row): Query;
  delete(): Query;
  eq(column: string, value: unknown): Query;
  in(column: string, values: unknown[]): Query;
  gte(column: string, value: string): Query;
  lt(column: string, value: string): Query;
  limit(n: number): Query;
  maybeSingle(): Promise<Result>;
  single(): Promise<Result>;
}

export type FakeSupabase = ReturnType<typeof fakeSupabase>;

// `functions` adds database functions a test needs, e.g. { is_admin: () => true }.
export function fakeSupabase(seed: Record<string, Row[]> = {}, functions: Record<string, (args: Row) => unknown> = {}) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(seed)) tables[name] = rows.map((row) => ({ ...row }));
  const writes: { table: string; op: "insert" | "update" | "delete" | "rpc"; values: Row }[] = [];
  const uploads: string[] = [];
  let nextId = 1;

  function from(table: string): Query {
    let op: "select" | "insert" | "update" | "delete" = "select";
    let values: Row = {};
    let countOnly = false;
    let max = Infinity;
    const filters: ((row: Row) => boolean)[] = [];

    const run = async (): Promise<Result> => {
      const rows = (tables[table] ??= []);
      if (op === "insert") {
        const row = { id: `${table}-${nextId++}`, created_at: new Date().toISOString(), ...values };
        rows.push(row);
        writes.push({ table, op, values });
        return { data: [row], count: null, error: null };
      }
      const matched = rows.filter((row) => filters.every((keep) => keep(row))).slice(0, max);
      if (op === "update") {
        matched.forEach((row) => Object.assign(row, values));
        writes.push({ table, op, values });
      }
      if (op === "delete") {
        tables[table] = rows.filter((row) => !matched.includes(row));
        writes.push({ table, op, values: { count: matched.length } });
      }
      return { data: countOnly ? null : matched, count: matched.length, error: null };
    };

    const query: Query = {
      select(_columns, options) {
        if (options?.head) countOnly = true;
        return query;
      },
      insert(row) {
        op = "insert";
        values = row;
        return query;
      },
      update(changes) {
        op = "update";
        values = changes;
        return query;
      },
      delete() {
        op = "delete";
        return query;
      },
      eq(column, value) {
        filters.push((row) => row[column] === value);
        return query;
      },
      in(column, list) {
        filters.push((row) => list.includes(row[column]));
        return query;
      },
      gte(column, value) {
        filters.push((row) => row[column] >= value);
        return query;
      },
      lt(column, value) {
        filters.push((row) => row[column] < value);
        return query;
      },
      limit(n) {
        max = n;
        return query;
      },
      async maybeSingle() {
        const result = await run();
        return { ...result, data: result.data?.[0] ?? null };
      },
      single() {
        return query.maybeSingle();
      },
      then(onFulfilled, onRejected) {
        return run().then(onFulfilled, onRejected);
      },
    };
    return query;
  }

  // Mirrors public.take_stock() in supabase/migrations/2026-12-07-checkout-holds.sql:
  // takes copies off a piece or one of its sizes, or returns false (changing
  // nothing) when there aren't enough left.
  function takeStock({ p_artwork_id, p_size_id, p_quantity }: Row): boolean {
    const artwork = (tables.artworks ?? []).find((a) => a.id === p_artwork_id);
    if (!artwork) return false;
    if (p_size_id) {
      const sizes = (tables.artwork_sizes ?? []).filter((s) => s.artwork_id === p_artwork_id);
      const size = sizes.find((s) => s.id === p_size_id);
      if (!size || size.quantity_available < p_quantity) return false;
      size.quantity_available -= p_quantity;
      artwork.quantity_available = sizes.reduce((sum, s) => sum + s.quantity_available, 0);
    } else {
      if (artwork.quantity_available < p_quantity) return false;
      artwork.quantity_available -= p_quantity;
    }
    if (artwork.quantity_available === 0) artwork.status = "sold_out";
    return true;
  }

  async function rpc(name: string, args: Row = {}) {
    if (functions[name]) return { data: functions[name](args), error: null };
    if (name !== "take_stock") throw new Error(`fake-supabase: no database function ${name}`);
    writes.push({ table: name, op: "rpc", values: args });
    return { data: takeStock(args), error: null };
  }

  const storage = {
    from: (_bucket: string) => ({
      upload: async (path: string, _body: unknown, _options?: unknown) => {
        uploads.push(path);
        return { data: { path }, error: null };
      },
    }),
  };

  return { from, rpc, storage, tables, writes, uploads };
}
