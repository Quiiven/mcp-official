/** Conexión a PostgreSQL y ejecución de consultas en transacciones de solo lectura. */
import pg from "pg";
import { config } from "./config.js";

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: config.transport === "http" ? 10 : 3,
  statement_timeout: config.statementTimeoutMs,
  application_name: "bookstack-mcp",
});

// Sin este manejador, un error en una conexión inactiva (p. ej. reinicio de la BD) tumba el proceso.
pool.on("error", (err) => {
  console.error("Error en una conexión inactiva de PostgreSQL:", err);
});

/** Ejecuta una consulta dentro de una transacción de solo lectura que siempre se revierte. */
export async function readOnly<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    // queryMode "extended" existe en pg >= 8.11 pero no en sus tipos.
    const queryConfig = { text: sql, values: params, queryMode: "extended" } as pg.QueryConfig;
    const result = await client.query(queryConfig);
    return result.rows as T[];
  } finally {
    // Si el ROLLBACK falla la conexión está rota: se descarta en lugar de devolverla al pool.
    const rollbackError = await client.query("ROLLBACK").then(
      () => undefined,
      (err: unknown) => (err instanceof Error ? err : new Error(String(err))),
    );
    client.release(rollbackError);
  }
}
