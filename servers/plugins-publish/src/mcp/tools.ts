/**
 * Capa MCP: registra las herramientas, valida la entrada con zod y traduce el resultado
 * (o el error) de la capa de servicio al formato de respuesta MCP.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { DRAFT_BRANCH } from "../config.js";
import { GitHubError, UserError } from "../github/client.js";
import { publishSkill, publishStatus } from "../skills/publish.js";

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

const NAME = /^(?=.{1,64}$)[a-z0-9]+(-[a-z0-9]+)*$/;
const WORK_BRANCH = "(feature|fix)/[A-Za-z0-9]+([_-][A-Za-z0-9]+)*";
const skillSchema = z.string().regex(NAME, "Solo minúsculas, números y guiones").describe("Nombre de la skill");
const pluginSchema = z.string().regex(NAME, "Solo minúsculas, números y guiones").describe("Plugin al que pertenece");
const branchSchema = z
  .string()
  .max(100)
  .regex(new RegExp(`^${WORK_BRANCH}$`), "La rama debe ser feature/<nombre> o fix/<nombre>")
  .describe("Rama de trabajo: feature/<skill> si es nueva o mejora, fix/<skill> si es una corrección. Si no existe, se crea desde draft");

const READS = { readOnlyHint: true, openWorldHint: true };
const PUBLISHES = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

const INSTRUCTIONS = `Publica skills de IA de Quiiven.
1. Usa get_publish_status para saber de qué rama partir (read_from) y su head_sha.
2. Si la skill ya existe, léela en esa rama con el MCP plugins-read antes de cambiarla, y usa el head_sha de esa lectura.
3. Muestra los cambios al usuario y, con su aprobación, usa publish_skill. Abre un pull request hacia ${DRAFT_BRANCH}; una persona lo revisa e integra en GitHub.`;

export function buildMcpServer(): McpServer {
  const server = new McpServer({ name: "plugins-publish", version: "0.1.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "get_publish_status",
    {
      title: "Estado antes de publicar",
      description: "Primer paso: indica si la rama de trabajo existe, de qué rama hay que partir, su head_sha y el pull request abierto.",
      inputSchema: { branch: branchSchema },
      annotations: READS,
    },
    ({ branch }) => respond(() => publishStatus(branch)),
  );

  server.registerTool(
    "publish_skill",
    {
      title: "Publicar una skill en draft",
      description:
        "Crea o actualiza una skill: guarda los archivos en una rama de trabajo y abre un pull request hacia draft. No hace merge. content REEMPLAZA el archivo completo; los archivos que no se envían no cambian. Antes, muestra los cambios al usuario y espera su aprobación.",
      inputSchema: {
        plugin: pluginSchema,
        skill: skillSchema,
        branch: branchSchema,
        expected_head_sha: z
          .string()
          .regex(/^[0-9a-f]{40}$/)
          .describe("head_sha de read_from: el de la lectura si la skill ya existe, o el de get_publish_status si es nueva"),
        files: z
          .array(
            z.object({
              path: z.string().min(1).max(400).describe("Ruta relativa a la carpeta de la skill, p. ej. SKILL.md o references/guia.md"),
              content: z.string().max(1_000_000).optional().describe("Contenido completo del archivo, en texto"),
              delete: z.boolean().optional().describe("true para borrar el archivo"),
            }),
          )
          .min(1)
          .max(50),
        message: z
          .string()
          .max(200)
          .regex(/^(feat|fix|docs)\([a-z0-9-]+\): \S.*$/, "Usa feat(<skill>): <qué cambió>; también fix o docs")
          .describe("Mensaje del commit y título del pull request, p. ej. feat(mi-skill): agrega la guía de estilo"),
        body: z.string().min(1).max(20_000).describe("Qué cambia y por qué, en Markdown"),
        new_plugin_description: z.string().min(5).max(300).optional().describe("Solo para crear un plugin nuevo: su descripción"),
      },
      annotations: PUBLISHES,
    },
    ({ expected_head_sha, new_plugin_description, ...req }) =>
      respond(() => publishSkill({ ...req, expectedHead: expected_head_sha, newPluginDescription: new_plugin_description })),
  );

  return server;
}
