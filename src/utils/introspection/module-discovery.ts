import * as GeneratedModule from "@/generated";

export interface RawTableInfo {
  name: string;       // snake_case table name e.g. "campaign"
  columns: string[];  // camelCase column names
  primaryKey: string; // first unique column
  constraints: { columns: string[]; constraint: string }[];
}

export interface RawReducerInfo {
  name: string;       // snake_case reducer name e.g. "add_container"
  fields: { name: string; type: string }[];
}

export class ModuleDiscovery {
  /** Returns table info directly from the SDK v2.2.0 tablesSchema */
  findRawTables(): RawTableInfo[] {
    const tables = (GeneratedModule as any).tables;
    if (!tables) return [];

    const result: RawTableInfo[] = [];

    // In SDK v2.2.0, `tables` is a QueryBuilder wrapping the schema.
    // The underlying schema is accessible via the internal __schema structure
    // exposed on the REMOTE_MODULE. We reach it via the tables object itself.
    const schemaMap: Record<string, any> =
      (tables as any).__schema?.tables ??
      (tables as any)._schema?.tables ??
      (tables as any).tables ??
      tables;

    for (const [tableName, tableDef] of Object.entries(schemaMap)) {
      try {
        const def = tableDef as any;
        // columns come from indexes (all columns mentioned) or constraints
        const columnSet = new Set<string>();
        const indexes: any[] = def.indexes ?? [];
        indexes.forEach((idx: any) =>
          (idx.columns ?? []).forEach((c: string) => columnSet.add(c))
        );
        const constraints: any[] = def.constraints ?? [];
        constraints.forEach((c: any) =>
          (c.columns ?? []).forEach((col: string) => columnSet.add(col))
        );

        const uniqueConstraint = constraints.find(
          (c: any) => c.constraint === "unique"
        );
        const primaryKey = uniqueConstraint?.columns?.[0] ?? [...columnSet][0] ?? "id";

        result.push({
          name: tableName,
          columns: [...columnSet],
          primaryKey,
          constraints,
        });
      } catch (e) {
        console.warn(`ModuleDiscovery: failed to read table ${tableName}`, e);
      }
    }

    return result;
  }

  /** Returns reducer names directly from the SDK v2.2.0 reducersSchema */
  findRawReducers(): RawReducerInfo[] {
    const reducers = (GeneratedModule as any).reducers;
    if (!reducers) return [];

    // reducers is an accessor map: { reducerName: reducerAccessor }
    // The keys are camelCase method names; we need the snake_case names
    // which are stored in the underlying schema.
    const result: RawReducerInfo[] = [];

    const reducerNames = Object.keys(reducers).filter(
      (k) => !k.startsWith("_") && !k.startsWith("on") && !k.startsWith("removeOn")
    );

    for (const camelName of reducerNames) {
      const snakeName = this.camelToSnake(camelName);
      result.push({ name: snakeName, fields: [] });
    }

    return result;
  }

  // ---- Legacy API kept for backward compatibility with introspector ----

  /** @deprecated use findRawTables() */
  findTableTypes(): string[] {
    return this.findRawTables().map((t) => this.snakeToPascal(t.name));
  }

  /** @deprecated use findRawReducers() */
  findReducerTypes(): string[] {
    return this.findRawReducers().map((r) => this.snakeToPascal(r.name));
  }

  private camelToSnake(str: string): string {
    return str.replace(/([A-Z])/g, "_$1").toLowerCase();
  }

  private snakeToPascal(str: string): string {
    return str
      .split("_")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join("");
  }
}