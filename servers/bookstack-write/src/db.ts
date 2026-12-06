/** Conexión a PostgreSQL y ejecución de transacciones de escritura. */
import pg from "pg";
import { config } from "./config.js";

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: config.transport === "http" ? 10 : 3,
  statement_timeout: config.statementTimeoutMs,
  application_name: "bookstack-write-mcp",
});

// Sin este manejador, un error en una conexión inactiva (p. ej. reinicio de la BD) tumba el proceso.
pool.on("error", (err) => {
  console.error("Error en una conexión inactiva de PostgreSQL:", err);
});

/** Ejecuta consultas parametrizadas dentro de la transacción en curso. */
export type Query = <T>(sql: string, params?: unknown[]) => Promise<T[]>;

/** Ejecuta `action` en una transacción: confirma si termina bien y revierte todo si lanza un error. */
export async function transaction<R>(action: (query: Query) => Promise<R>): Promise<R> {
  const client = await pool.connect();
  let connectionError: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await action(async <T>(sql: string, params: unknown[] = []) => {
      // queryMode "extended" existe en pg >= 8.11 pero no en sus tipos.
      const queryConfig = { text: sql, values: params, queryMode: "extended" } as pg.QueryConfig;
      return (await client.query(queryConfig)).rows as T[];
    });
    await client.query("COMMIT");
    return result;
  } catch (err) {
    // Si el ROLLBACK falla la conexión está rota: se descarta en lugar de devolverla al pool.
    await client.query("ROLLBACK").catch((e: unknown) => {
      connectionError = e instanceof Error ? e : new Error(String(e));
    });
    throw err;
  } finally {
    client.release(connectionError);
  }
}
