/**
 * Capa MCP: registra las herramientas, valida la entrada con zod y traduce el resultado
 * (o el error) de la capa de servicio al formato de respuesta MCP.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TARGET_BRANCH, config } from "../config.js";
import { GitHubError, UserError } from "../github/client.js";
import {
  commitFiles,
  createBranch,
  createTestBranch,
  getStatus,
  openPullRequest,
  readPath,
  updateBranch,
} from "../github/service.js";

function asText(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function asUserError(message: string) {
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

/** El detalle de los errores de GitHub se registra y no se devuelve. */
function asFailure(err: unknown) {
  if (err instanceof UserError) return asUserError(err.message);
  console.error("Error al ejecutar una herramienta:", err);
  if (err instanceof GitHubError) {
    if (err.status === 401) return asUserError("GitHub rechazó el token del servidor: es inválido o venció.");
    if (err.status === 403 || err.status === 429) {
      return asUserError("GitHub no permitió la operación: faltan permisos en el token, la rama está protegida o se alcanzó el límite de uso.");
    }
    if (err.status === 404) return asUserError("GitHub no encontró el recurso o el token no tiene acceso al repositorio.");
  }
  return asUserError("no se pudo confirmar la operación en GitHub. Comprueba si se aplicó antes de reintentar.");
}

async function respond(action: () => Promise<unknown>) {
  try {
    return asText(await action());
  } catch (err) {
    return asFailure(err);
  }
}

const repoSchema = z.enum(config.repos).describe("Repositorio");
// Solo ramas de trabajo: así ninguna herramienta puede escribir en main, develop o test.
const WORK_BRANCH = "(feature|fix)/[A-Za-z0-9]+([_-][A-Za-z0-9]+)*";
const branchSchema = z
  .string()
  .max(100)
  .regex(new RegExp(`^${WORK_BRANCH}$`), "La rama debe ser feature/<nombre> o fix/<nombre>")
  .describe("Rama de trabajo: feature/<nombre> o fix/<nombre>");
const pathSchema = z.string().min(1).max(500);

const READS = { readOnlyHint: true, openWorldHint: true };
const CREATES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const OVERWRITES = { ...CREATES, destructiveHint: true };

export function buildMcpServer(): McpServer {
  const server = new McpServer({ name: "github-publish-mcp", version: "0.1.0" });

  server.registerTool(
    "get_test_status",
    {
      title: "Estado de la rama test",
      description: "Indica si existe la rama test, su commit actual y cuánto difiere de la rama principal.",
      inputSchema: { repo: repoSchema },
      annotations: READS,
    },
    ({ repo }) => respond(() => getStatus(repo)),
  );

  server.registerTool(
    "read_path",
    {
      title: "Leer archivo o carpeta",
      description:
        "Devuelve el contenido de un archivo de texto o la lista de una carpeta en test o en una rama de trabajo, " +
        "y el head_sha que necesita commit_files.",
      inputSchema: {
        repo: repoSchema,
        branch: z
          .string()
          .max(100)
          .regex(new RegExp(`^(${TARGET_BRANCH}|${WORK_BRANCH})$`))
          .default(TARGET_BRANCH)
          .describe("test o una rama de trabajo"),
        path: z.string().max(500).default("").describe("Ruta del archivo o carpeta; vacío para la raíz"),
      },
      annotations: READS,
    },
    ({ repo, branch, path }) => respond(() => readPath(repo, branch, path)),
  );

  server.registerTool(
    "create_test_branch",
    {
      title: "Crear la rama test",
      description: "Crea la rama test a partir de la rama principal, si todavía no existe.",
      inputSchema: { repo: repoSchema },
      annotations: CREATES,
    },
    ({ repo }) => respond(() => createTestBranch(repo)),
  );

  server.registerTool(
    "create_branch",
    {
      title: "Crear rama de trabajo",
      description: "Primer paso de un cambio: crea una rama feature/ o fix/ a partir de test.",
      inputSchema: { repo: repoSchema, branch: branchSchema },
      annotations: CREATES,
    },
    ({ repo, branch }) => respond(() => createBranch(repo, branch)),
  );

  server.registerTool(
    "commit_files",
    {
      title: "Hacer commit en la rama de trabajo",
      description:
        "Crea, reemplaza o borra archivos en una rama de trabajo con un solo commit. content REEMPLAZA el archivo " +
        "completo: lee antes los archivos existentes en esa misma rama.",
      inputSchema: {
        repo: repoSchema,
        branch: branchSchema,
        expected_head_sha: z
          .string()
          .regex(/^[0-9a-f]{40}$/)
          .describe("head_sha de la rama de trabajo al leer los archivos; si la rama cambió, no se hace el commit"),
        message: z.string().trim().min(5).max(2000).describe("Mensaje del commit: qué cambió, p. ej. fix(login): corrige el acceso"),
        files: z
          .array(
            z.object({
              path: pathSchema.describe("Ruta desde la raíz del repositorio"),
              content: z.string().max(1_000_000).optional().describe("Contenido completo del archivo, en texto"),
              delete: z.boolean().optional().describe("true para borrar el archivo"),
            }),
          )
          .min(1)
          .max(100),
      },
      annotations: OVERWRITES,
    },
    ({ repo, branch, expected_head_sha, message, files }) =>
      respond(() => commitFiles(repo, branch, expected_head_sha, message, files)),
  );

  server.registerTool(
    "update_branch",
    {
      title: "Actualizar la rama de trabajo",
      description: "Trae a la rama de trabajo lo último de test. Úsalo antes de abrir el pull request.",
      inputSchema: { repo: repoSchema, branch: branchSchema },
      annotations: CREATES,
    },
    ({ repo, branch }) => respond(() => updateBranch(repo, branch)),
  );

  server.registerTool(
    "open_pull_request",
    {
      title: "Abrir pull request hacia test",
      description:
        "Último paso: abre un pull request de la rama de trabajo hacia test, o devuelve el que ya está abierto. " +
        "No hace merge: una persona lo revisa e integra en GitHub.",
      inputSchema: {
        repo: repoSchema,
        branch: branchSchema,
        title: z.string().trim().min(5).max(200).describe("Título, p. ej. fix(login): corrige el acceso"),
        body: z.string().trim().min(1).max(20_000).describe("Qué cambia y por qué, en Markdown"),
      },
      annotations: CREATES,
    },
    ({ repo, branch, title, body }) => respond(() => openPullRequest(repo, branch, title, body)),
  );

  return server;
}
