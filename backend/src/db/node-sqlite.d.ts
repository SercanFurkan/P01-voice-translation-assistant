/**
 * Minimal typings for the built-in `node:sqlite` module (Node >= 22.13 without a flag).
 * The repo pins @types/node 20, which has no sqlite types; only the members the backend uses are declared.
 * Delete this file when @types/node is raised to 22+.
 */
declare module 'node:sqlite' {
  type SqlValue = null | number | bigint | string | Uint8Array;

  interface RunResult {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  }

  class StatementSync {
    run(...params: SqlValue[]): RunResult;
    get(...params: SqlValue[]): Record<string, SqlValue> | undefined;
    all(...params: SqlValue[]): Array<Record<string, SqlValue>>;
  }

  class DatabaseSync {
    constructor(path: string, options?: { open?: boolean; readOnly?: boolean });
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }

  export { DatabaseSync, StatementSync };
  export type { SqlValue, RunResult };
}
