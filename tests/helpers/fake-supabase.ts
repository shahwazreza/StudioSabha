// A small in-memory stand-in for the Supabase client, used by the API route
// tests. It supports only the calls our routes make (select / insert / update
// with eq and gte filters, maybeSingle / single, count-only selects and photo
// uploads). Rows live in plain arrays so a test can check what was saved.
// Nothing here touches the network or the real database.

export type Row = Record<string, any>;

type Result = { data: any; count: number | null; error: null };

interface Query extends PromiseLike<Result> {
  select(columns?: string, options?: { count?: "exact"; head?: boolean }): Query;
  insert(row: Row): Query;
  update(changes: Row): Query;
  eq(column: string, value: unknown): Query;
  gte(column: string, value: string): Query;
  maybeSingle(): Promise<Result>;
  single(): Promise<Result>;
}

export type FakeSupabase = ReturnType<typeof fakeSupabase>;

export function fakeSupabase(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(seed)) tables[name] = rows.map((row) => ({ ...row }));
  const writes: { table: string; op: "insert" | "update"; values: Row }[] = [];
  const uploads: string[] = [];
  let nextId = 1;

  function from(table: string): Query {
    let op: "select" | "insert" | "update" = "select";
    let values: Row = {};
    let countOnly = false;
    const filters: ((row: Row) => boolean)[] = [];

    const run = async (): Promise<Result> => {
      const rows = (tables[table] ??= []);
      if (op === "insert") {
        const row = { id: `${table}-${nextId++}`, created_at: new Date().toISOString(), ...values };
        rows.push(row);
        writes.push({ table, op, values });
        return { data: [row], count: null, error: null };
      }
      const matched = rows.filter((row) => filters.every((keep) => keep(row)));
      if (op === "update") {
        matched.forEach((row) => Object.assign(row, values));
        writes.push({ table, op, values });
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
      eq(column, value) {
        filters.push((row) => row[column] === value);
        return query;
      },
      gte(column, value) {
        filters.push((row) => row[column] >= value);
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

  const storage = {
    from: (_bucket: string) => ({
      upload: async (path: string, _body: unknown, _options?: unknown) => {
        uploads.push(path);
        return { data: { path }, error: null };
      },
    }),
  };

  return { from, storage, tables, writes, uploads };
}
