import * as GeneratedModule from "@/generated";
import { ModuleDiscovery } from "./module-discovery";
import { DescriptionGenerator } from "./description-generator";
import { ExampleGenerator } from "./example-generator";
import { categorizeItem, getIconForItem } from "./categorization";
import { ReducerMetadata, TableMetadata, FieldMetadata } from "@/types/spacetime";

export class SpacetimeIntrospector {
  private moduleDiscovery = new ModuleDiscovery();
  private descriptionGenerator = new DescriptionGenerator();

  discoverTables(): TableMetadata[] {
    const tables: TableMetadata[] = [];
    const rawTables = this.moduleDiscovery.findRawTables();

    for (const raw of rawTables) {
      try {
        // Extract fields from the row schema default export
        // e.g. campaign_table.ts exports default __t.row({...})
        const rowSchema = this.getRowSchema(raw.name);
        const fields = this.extractFieldsFromRowSchema(rowSchema, raw.columns);
        const primaryKey = this.toCamelCase(raw.primaryKey);

        tables.push({
          name: raw.name,
          displayName: this.formatDisplayName(raw.name),
          primaryKey,
          fields,
          icon: getIconForItem(raw.name),
          category: categorizeItem(raw.name),
          description: this.descriptionGenerator.generateTableDescription(
            raw.name,
            fields
          ),
          actions: this.inferTableActions(raw.name, fields),
        });
      } catch (error) {
        console.warn(`Failed to introspect table ${raw.name}:`, error);
      }
    }

    return tables.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  discoverReducers(): ReducerMetadata[] {
    const reducers: ReducerMetadata[] = [];
    const rawReducers = this.moduleDiscovery.findRawReducers();

    for (const raw of rawReducers) {
      try {
        const rowSchema = this.getReducerSchema(raw.name);
        const fields = this.extractFieldsFromRowSchema(rowSchema, []);
        const isDestructive = this.isDestructiveReducer(raw.name);

        reducers.push({
          name: raw.name,
          displayName: this.formatDisplayName(raw.name),
          description: this.descriptionGenerator.generateReducerDescription(
            raw.name,
            fields
          ),
          category: categorizeItem(raw.name),
          fields,
          icon: getIconForItem(raw.name),
          color: this.getReducerColor(raw.name, isDestructive),
          isDestructive,
          exampleArgs: ExampleGenerator.generateExampleArgs(fields),
        });
      } catch (error) {
        console.warn(`Failed to introspect reducer ${raw.name}:`, error);
      }
    }

    return reducers.sort((a, b) => {
      if (a.category !== b.category) {
        return a.category.localeCompare(b.category);
      }
      return a.displayName.localeCompare(b.displayName);
    });
  }

  /**
   * Load the default export from a *_table.ts file.
   * The SDK v2.2.0 generated files export `default __t.row({...})`.
   * We import them via the dynamic import map built at bundle time.
   */
  private getRowSchema(tableName: string): any {
    // Try to find a matching export in GeneratedModule by PascalCase row name
    // e.g. "campaign" -> CampaignRow (imported as default in index.ts but not re-exported)
    // Fall back to inspecting the tables QueryBuilder internal schema
    const tables = (GeneratedModule as any).tables;
    if (!tables) return null;

    // The QueryBuilder stores table definitions accessible by name
    const schemaMap: Record<string, any> =
      (tables as any).__schema?.tables ??
      (tables as any)._schema?.tables ??
      (tables as any).tables ??
      {};

    const tableDef = schemaMap[tableName];
    return tableDef?.rowSchema ?? tableDef?.schema ?? tableDef ?? null;
  }

  private getReducerSchema(reducerName: string): any {
    const reducers = (GeneratedModule as any).reducers;
    if (!reducers) return null;
    const camel = this.toCamelCase(reducerName);
    const accessor = reducers[camel];
    return accessor?.schema ?? accessor?.argSchema ?? null;
  }

  /**
   * Extract FieldMetadata from a SDK v2.2.0 row schema object.
   * The schema is the result of __t.row({fieldName: __t.typeExpr(), ...}).
   * We fall back to using the column names from the index definitions when
   * the schema object isn't directly inspectable at runtime.
   */
  private extractFieldsFromRowSchema(schema: any, fallbackColumns: string[]): FieldMetadata[] {
    // Try to read fields from the schema product type elements
    const elements: any[] =
      schema?.type?.product?.elements ??
      schema?.product?.elements ??
      schema?.elements ??
      [];

    if (elements.length > 0) {
      return elements.map((el: any) => {
        const name = el.name ?? "unknown";
        const typeStr = this.resolveTypeString(el.algebraicType ?? el.type);
        return this.buildField(name, typeStr);
      });
    }

    // Fallback: use column names from index metadata (camelCase)
    if (fallbackColumns.length > 0) {
      return fallbackColumns.map((col) => this.buildField(col, "unknown"));
    }

    return [];
  }

  private resolveTypeString(type: any): string {
    if (!type) return "unknown";

    // New SDK stores type kind as a tag
    const tag = type?.tag ?? type?.type;
    const tagMap: Record<string, string> = {
      Bool: "boolean", bool: "boolean",
      U8: "u8", U16: "u16", U32: "u32", U64: "u64",
      I8: "i8", I16: "i16", I32: "i32", I64: "i64",
      F32: "f32", F64: "f64",
      String: "string", string: "string",
      Identity: "Identity", ConnectionId: "ConnectionId",
      Timestamp: "Timestamp", TimeDuration: "TimeDuration",
    };

    if (tag && tag in tagMap) return tagMap[tag];

    // Option<T> — SumType with Some/None
    if (type?.sum?.variants) {
      const names = type.sum.variants.map((v: any) => v.name?.toLowerCase());
      if (names.includes("some") && names.includes("none")) {
        const some = type.sum.variants.find((v: any) => v.name?.toLowerCase() === "some");
        return this.resolveTypeString(some?.algebraicType);
      }
      return "enum";
    }

    if (type?.array) return `Array<${this.resolveTypeString(type.array)}>`;
    if (type?.product) return "object";

    return "unknown";
  }

  private buildField(name: string, typeStr: string): FieldMetadata {
    const isOptional = false; // refined above if needed
    return {
      name,
      type: typeStr,
      isOptional,
      isArray: typeStr.startsWith("Array<"),
      displayName: this.formatDisplayName(name),
      inputType: this.inferInputType(typeStr, name),
      validation: { required: !isOptional },
    };
  }

  private inferTableActions(tableName: string, fields: any[]): string[] {
    const actions = ["view", "export"];

    if (fields.some((f) => f.name.includes("id"))) {
      actions.push("search", "filter");
    }

    const actionsByType: Record<string, string[]> = {
      user: ["ban", "promote"],
      player: ["ban", "promote"],
      room: ["close", "moderate"],
      session: ["close", "moderate"],
      config: ["edit", "reset"],
      setting: ["edit", "reset"],
    };

    for (const [type, typeActions] of Object.entries(actionsByType)) {
      if (tableName.includes(type)) {
        actions.push(...typeActions);
        break;
      }
    }

    return actions;
  }

  private isDestructiveReducer(reducerName: string): boolean {
    const destructivePatterns = [
      "delete",
      "remove",
      "destroy",
      "clear",
      "reset",
      "purge",
      "ban",
      "kick",
      "terminate",
      "cancel",
      "abort",
    ];

    return destructivePatterns.some((pattern) =>
      reducerName.toLowerCase().includes(pattern)
    );
  }

  private getReducerColor(reducerName: string, isDestructive: boolean): string {
    if (isDestructive) return "red";

    const name = reducerName.toLowerCase();

    const colorPatterns: Record<string, string[]> = {
      green: ["create", "add", "register"],
      blue: ["update", "modify", "edit"],
      emerald: ["join", "connect"],
      orange: ["leave", "disconnect"],
      purple: ["open", "unlock"],
      indigo: ["generate", "produce"],
    };

    for (const [color, patterns] of Object.entries(colorPatterns)) {
      if (patterns.some((pattern) => name.includes(pattern))) {
        return color;
      }
    }

    return "gray";
  }

  private toCamelCase(str: string): string {
    return str.replace(/_([a-z])/g, (_, l) => l.toUpperCase());
  }

  private inferInputType(typeStr: string, fieldName: string): FieldMetadata["inputType"] {
    const lower = fieldName.toLowerCase();
    if (typeStr === "boolean") return "boolean";
    if (typeStr === "enum") return "select";
    if (lower.includes("email")) return "email";
    if (lower.includes("password") || lower.includes("token") || lower.includes("secret")) return "password";
    if (lower.includes("url") || lower.includes("link")) return "url";
    if (lower.includes("description") || lower.includes("content") || lower.includes("message") || lower.includes("bio")) return "textarea";
    if (lower.includes("date") || lower.includes("time") || typeStr === "Timestamp") return "date";
    if (/^[ui](8|16|32|64)$|^f(32|64)$/.test(typeStr)) return "number";
    return "text";
  }

  private formatDisplayName(name: string): string {
    return name
      .split(/[_\s]+/)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");
  }
}

export const spacetimeIntrospector = new SpacetimeIntrospector();