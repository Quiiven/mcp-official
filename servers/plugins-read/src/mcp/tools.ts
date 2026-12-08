/**
 * Capa MCP: registra las herramientas, valida la entrada con zod y traduce el resultado
 * (o el error) de la capa de servicio al formato de respuesta MCP.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { DRAFT_BRANCH, MAIN_BRANCH } from "../config.js";
import { GitHubError, UserError } from "../github/client.js";
import { getSkill, readSkillFiles, searchSkills } from "../skills/catalog.js";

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
      return asUserError("GitHub no permitió la operación: faltan permisos en el token o se alcanzó el límite de uso.");
    }
    if (err.status === 404) return asUserError("GitHub no encontró el recurso o el token no tiene acceso al repositorio.");
  }
  return asUserError("no se pudo leer el repositorio en GitHub. Inténtalo de nuevo.");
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
const readBranchSchema = z
  .string()
  .max(100)
  .regex(new RegExp(`^(${MAIN_BRANCH}|${DRAFT_BRANCH}|${WORK_BRANCH})$`), "Usa main, draft, feature/<nombre> o fix/<nombre>")
  .default(MAIN_BRANCH)
  .describe("main = publicadas (por defecto); draft = en revisión; o una rama de trabajo");

const READS = { readOnlyHint: true, openWorldHint: true };

const INSTRUCTIONS = `Skills de IA de Quiiven.
Usar: busca con search_skills, lee con get_skill y sigue sus instrucciones; pide los archivos de apoyo con read_skill_files cuando los necesites.
Instalar: lee todos los archivos con read_skill_files y guárdalos, con las mismas rutas, por el medio que tenga tu aplicación para instalar skills. Este servidor no instala nada por sí mismo.`;

export function buildMcpServer(): McpServer {
  const server = new McpServer({ name: "plugins-read", version: "0.1.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "search_skills",
    {
      title: "Buscar skills",
      description:
        "Busca skills de IA de Quiiven por palabras clave, o las lista todas si no hay búsqueda. Todas las palabras deben aparecer; no distingue mayúsculas ni acentos.",
      inputSchema: {
        query: z.string().max(200).default("").describe("Palabras a buscar; vacío para listar todas"),
        plugin: pluginSchema.optional(),
        branch: readBranchSchema,
      },
      annotations: READS,
    },
    ({ query, plugin, branch }) => respond(() => searchSkills(branch, query, plugin)),
  );

  server.registerTool(
    "get_skill",
    {
      title: "Leer una skill",
      description:
        "Devuelve las instrucciones (SKILL.md) de una skill para usarla, la lista de sus archivos y el head_sha de la rama, que se necesita para publicar cambios.",
      inputSchema: { skill: skillSchema, plugin: pluginSchema.optional(), branch: readBranchSchema },
      annotations: READS,
    },
    ({ skill, plugin, branch }) => respond(() => getSkill(branch, skill, plugin)),
  );

  server.registerTool(
    "read_skill_files",
    {
      title: "Leer archivos de una skill",
      description: "Devuelve el contenido de los archivos de una skill. Sin paths devuelve todos, para instalarla completa.",
      inputSchema: {
        skill: skillSchema,
        paths: z.array(z.string().min(1).max(500)).min(1).max(50).optional().describe("Rutas relativas a la carpeta de la skill"),
        plugin: pluginSchema.optional(),
        branch: readBranchSchema,
      },
      annotations: READS,
    },
    ({ skill, paths, plugin, branch }) => respond(() => readSkillFiles(branch, skill, paths, plugin)),
  );

  return server;
}
