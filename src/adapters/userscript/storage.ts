import { assert } from "../../core/core.js";
import type { GMApi } from "../../types/globals.js";

const PREFIX = "biliskip:v1:";
const KEYS = {
  records: "key",
  outbox: "id",
  events: "id",
  jobs: "route",
  contexts: "route",
  transcripts: "key",
} as const;

export type StoreName = keyof typeof KEYS;
type MemoryStoreName = "contexts" | "jobs";

interface StoreRow {
  id?: string;
  key?: string;
  route?: string;
  time?: number;
  type?: string;
  status?: string;
  [key: string]: unknown;
}

export interface GMStoreStats {
  records: number;
  apiCalls: number;
  cacheHits: number;
  pendingUploads: number;
  [key: string]: unknown;
}

// Each persistent row gets a GM key, avoiding lost updates from whole-db writes
// in separate tabs. Full subtitles and running jobs are scoped to this page.
export class GMStore {
  readonly gm: GMApi;
  readonly memory: Record<MemoryStoreName, Map<string, StoreRow>>;

  constructor(gm: GMApi) {
    this.gm = gm;
    this.memory = { contexts: new Map(), jobs: new Map() };
  }

  private memoryMap(store: string): Map<string, StoreRow> | undefined {
    if (store === "contexts" || store === "jobs") {
      return this.memory[store];
    }
    return undefined;
  }

  key(store: string, id: string): string {
    assert(Object.hasOwn(KEYS, store) && typeof id === "string", "CACHE", "缓存标识异常。");
    return `${PREFIX}${store}:${id}`;
  }

  async get<T = StoreRow>(store: string, id: string): Promise<T | undefined> {
    const key = this.key(store, id);
    const mem = this.memoryMap(store);
    return mem ? (structuredClone(mem.get(id)) as T | undefined) : this.gm.getValue<T>(key);
  }

  async put(store: string, value: unknown): Promise<void> {
    assert(
      Object.hasOwn(KEYS, store) && Boolean(value) && typeof value === "object",
      "CACHE",
      "缓存标识异常。",
    );
    const row = value as StoreRow;
    const idField = KEYS[store as StoreName];
    const id = row[idField];
    assert(typeof id === "string", "CACHE", "缓存标识异常。");
    const key = this.key(store, id);
    const mem = this.memoryMap(store);
    if (mem) {
      mem.set(id, structuredClone(row));
    } else {
      await this.gm.setValue(key, row);
    }
  }

  async remove(store: string, id: string): Promise<void> {
    const key = this.key(store, id);
    const mem = this.memoryMap(store);
    if (mem) {
      mem.delete(id);
    } else {
      await this.gm.deleteValue(key);
    }
  }

  async all<T extends StoreRow = StoreRow>(store: string): Promise<T[]> {
    this.key(store, "");
    const mem = this.memoryMap(store);
    if (mem) {
      return structuredClone([...mem.values()]) as T[];
    }
    const keys = (await this.gm.listValues()).filter((key) => key.startsWith(`${PREFIX}${store}:`));
    const values = await Promise.all(keys.map((key) => this.gm.getValue<T | undefined>(key)));
    return values.filter((row) => Boolean(row)) as T[];
  }

  async log(event: StoreRow): Promise<void> {
    await this.put("events", { ...event, id: crypto.randomUUID(), time: Date.now() });
    const rows = (await this.all("events")).sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
    await Promise.all(
      rows
        .slice(200)
        .filter((row): row is StoreRow & { id: string } => typeof row.id === "string")
        .map((row) => this.remove("events", row.id)),
    );
  }

  async stats(): Promise<GMStoreStats> {
    const [records, events, outbox] = await Promise.all([
      this.all("records"),
      this.all("events"),
      this.all("outbox"),
    ]);
    return {
      records: records.length,
      apiCalls: events.filter((row) => row.type === "api-call").length,
      cacheHits: events.filter((row) => row.type === "cache-hit").length,
      pendingUploads: outbox.filter((row) => row.status !== "sent").length,
    };
  }

  async clearRecords(): Promise<void> {
    this.memory.contexts.clear();
    for (const store of ["records", "outbox", "transcripts"] as const) {
      const idField = KEYS[store];
      for (const row of await this.all(store)) {
        const id = row[idField];
        if (typeof id === "string") {
          await this.remove(store, id);
        }
      }
    }
  }
}
