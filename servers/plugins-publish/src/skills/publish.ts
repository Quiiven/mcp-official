/** Publicación con Gitflow: commit en una rama de trabajo nacida de draft y pull request hacia draft. */
import { DRAFT_BRANCH, config } from "../config.js";
import { GitHubError, UserError, github } from "../github/client.js";
import { branchHead, encodePath, isFile, readBlob, requireHead, snapshot, type Snapshot } from "../github/git.js";
import { pathProblem, protectedProblem, secretProblem } from "../github/rules.js";
import { skillDir, skillsIn } from "./layout.js";
import { skillProblem } from "./validate.js";

const MARKETPLACE = ".claude-plugin/marketplace.json";

export interface FileChange {
  path: string;
  content?: string;
  delete?: boolean;
}

export interface PublishRequest {
  plugin: string;
  skill: string;
  branch: string;
  expectedHead: string;
  files: FileChange[];
  message: string;
  body: string;
  newPluginDescription?: string;
}

interface PullRequest {
  number: number;
  html_url: string;
}

function audit(action: string, data: Record<string, unknown>) {
  console.error(JSON.stringify({ audit: action, at: new Date().toISOString(), repo: config.repo, ...data }));
}

/** Comprueba los archivos sin llamar a GitHub. Las rutas son relativas a la carpeta de la skill. */
function checkFiles(skill: string, files: FileChange[]) {
  const seen = new Set<string>();
  for (const f of files) {
    const problem =
      pathProblem(f.path) ??
      protectedProblem(f.path) ??
      (seen.has(f.path) ? "la ruta está repetida" : null) ??
      ((f.content !== undefined) === (f.delete === true) ? "indica content o delete, solo uno" : null) ??
      (f.delete && f.path === "SKILL.md" ? "toda skill necesita SKILL.md" : null) ??
      secretProblem(f.content ?? "") ??
      (f.path === "SKILL.md" && f.content !== undefined ? skillProblem(skill, f.content) : null);
    if (problem) throw new UserError(`${f.path}: ${problem}.`);
    seen.add(f.path);
  }
}

/** Archivos que registran un plugin nuevo. */
async function newPluginFiles(snap: Snapshot, plugin: string, description: string): Promise<{ path: string; content: string }[]> {
  const entry = snap.entries.get(MARKETPLACE);
  if (!entry) throw new UserError(`No existe ${MARKETPLACE} en ${snap.branch}.`);
  let marketplace: { owner?: unknown; plugins: { name: string }[] };
  try {
    marketplace = JSON.parse((await readBlob(entry.sha)).toString("utf8"));
  } catch {
    throw new UserError(`${MARKETPLACE} no es JSON válido; hay que corregirlo antes.`);
  }
  if (!Array.isArray(marketplace?.plugins)) throw new UserError(`${MARKETPLACE} no tiene la lista plugins.`);
  if (marketplace.plugins.some((p) => p?.name === plugin)) throw new UserError(`${MARKETPLACE} ya tiene un plugin ${plugin}.`);
  const added = { name: plugin, source: `./plugins/${plugin}`, description };
  const json = (data: unknown) => JSON.stringify(data, null, 2) + "\n";
  const manifest = { name: plugin, description, version: "0.1.0", author: marketplace.owner, license: "UNLICENSED" };
  return [
    { path: MARKETPLACE, content: json({ ...marketplace, plugins: [...marketplace.plugins, added] }) },
    { path: `plugins/${plugin}/.claude-plugin/plugin.json`, content: json(manifest) },
  ];
}

async function buildTree(snap: Snapshot, req: PublishRequest) {
  const dir = skillDir(req.plugin, req.skill);
  const existing = skillsIn(snap);
  const clash = existing.find((s) => s.skill === req.skill && s.plugin !== req.plugin);
  if (clash) throw new UserError(`Ya existe una skill ${req.skill} en el plugin ${clash.plugin}.`);
  if (!existing.some((s) => s.dir === dir) && !req.files.some((f) => f.path === "SKILL.md")) {
    throw new UserError(`${req.skill} es una skill nueva: falta SKILL.md.`);
  }

  const changes = req.files.map((f) => ({ path: `${dir}/${f.path}`, content: f.content }));
  if (!snap.entries.has(`plugins/${req.plugin}`)) {
    if (!req.newPluginDescription) {
      const plugins = [...new Set(existing.map((s) => s.plugin))].join(", ");
      throw new UserError(`No existe el plugin ${req.plugin}. Usa uno existente (${plugins}) o envía new_plugin_description para crearlo.`);
    }
    changes.push(...(await newPluginFiles(snap, req.plugin, req.newPluginDescription)));
  }

  return changes.map(({ path, content }) => {
    const current = snap.entries.get(path);
    if (current && !isFile(current)) throw new UserError(`${path} es una carpeta, un enlace o un submódulo.`);
    if (content === undefined && !current) throw new UserError(`${path} no existe, no se puede borrar.`);
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = snap.entries.get(parts.slice(0, i).join("/"));
      if (parent && parent.type !== "tree") throw new UserError(`${parent.path} no es una carpeta.`);
    }
    // Se conserva el modo del archivo para no perder el permiso de ejecución.
    const base = { path, mode: current?.mode ?? "100644", type: "blob" };
    return content === undefined ? { ...base, sha: null } : { ...base, content };
  });
}

/** Trae draft a la rama de trabajo. Devuelve un aviso si hay conflictos. */
async function mergeDraft(branch: string, draft: string): Promise<{ head?: string; warning?: string }> {
  try {
    const merge = await github<{ sha: string } | undefined>("POST", "/merges", {
      base: branch,
      head: draft,
      commit_message: `Merge ${DRAFT_BRANCH} en ${branch}`,
    });
    if (merge) audit("merge_draft", { branch, sha: merge.sha });
    return { head: merge?.sha };
  } catch (err) {
    if (!(err instanceof GitHubError) || err.status !== 409) throw err;
    return { warning: `${branch} tiene conflictos con ${DRAFT_BRANCH}. Hay que resolverlos con git en ${branch}.` };
  }
}

async function findPullRequest(branch: string): Promise<PullRequest | undefined> {
  const query = new URLSearchParams({ state: "open", base: DRAFT_BRANCH, head: `${config.repo.split("/")[0]}:${branch}` });
  return (await github<PullRequest[]>("GET", `/pulls?${query}`))[0];
}

async function openPullRequest(branch: string, title: string, body: string) {
  const open = await findPullRequest(branch);
  if (open) return { number: open.number, url: open.html_url, created: false };
  const pr = await github<PullRequest>("POST", "/pulls", { title, body, head: branch, base: DRAFT_BRANCH });
  audit("open_pull_request", { branch, number: pr.number });
  return { number: pr.number, url: pr.html_url, created: true };
}

/** De qué rama partiría una publicación y su commit actual. */
export async function publishStatus(branch: string) {
  const work = await branchHead(branch);
  const open = work ? await findPullRequest(branch) : undefined;
  return {
    branch,
    exists: work !== null,
    read_from: work ? branch : DRAFT_BRANCH,
    head_sha: work ?? (await requireHead(DRAFT_BRANCH)),
    pull_request: open ? { number: open.number, url: open.html_url } : null,
  };
}

/** Publica los archivos de una skill en un solo commit y abre su pull request hacia draft. No hace merge en draft. */
export async function publishSkill(req: PublishRequest) {
  checkFiles(req.skill, req.files);

  const draft = await requireHead(DRAFT_BRANCH);
  const workHead = await branchHead(req.branch);
  const base = workHead ? req.branch : DRAFT_BRANCH;
  const head = workHead ?? draft;
  const stale = `Lee de nuevo la skill en la rama ${base} y usa su head_sha.`;
  if (head !== req.expectedHead) throw new UserError(`expected_head_sha no es el commit actual de ${base}. ${stale}`);

  const snap = await snapshot(base, head);
  const entries = await buildTree(snap, req);
  const tree = await github<{ sha: string }>("POST", "/git/trees", { base_tree: snap.root, tree: entries });
  let current = head;
  if (tree.sha !== snap.root) {
    const commit = await github<{ sha: string }>("POST", "/git/commits", { message: req.message, tree: tree.sha, parents: [head] });
    try {
      // Sin force: GitHub rechaza el cambio si la rama avanzó o si alguien la creó entre medio.
      if (workHead) await github("PATCH", `/git/refs/heads/${encodePath(req.branch)}`, { sha: commit.sha, force: false });
      else await github("POST", "/git/refs", { ref: `refs/heads/${req.branch}`, sha: commit.sha });
    } catch (err) {
      if (!(err instanceof GitHubError) || err.status !== 422) throw err;
      console.error(err.message);
      throw new UserError(`GitHub rechazó el cambio: la rama ${req.branch} cambió o está protegida. Vuelve a leerla antes de reintentar.`);
    }
    current = commit.sha;
    audit("commit", { branch: req.branch, sha: current, files: entries.map((e) => e.path) });
  } else if (!workHead) {
    throw new UserError(`No hay cambios respecto a ${DRAFT_BRANCH}.`);
  }

  // Desde aquí el commit ya está guardado: un fallo se informa sin perder ese dato.
  const result = { branch: req.branch, committed: current !== head, head_sha: current, files: entries.map((e) => e.path) };
  try {
    const merge = workHead ? await mergeDraft(req.branch, draft) : {};
    if (merge.head) result.head_sha = merge.head;
    const diff = await github<{ ahead_by: number; files?: unknown[] }>("GET", `/compare/${draft}...${result.head_sha}`);
    if (diff.ahead_by === 0 || diff.files?.length === 0) {
      return { ...result, pull_request: null, warning: `Sin cambios respecto a ${DRAFT_BRANCH}: no hace falta pull request.` };
    }
    const pullRequest = await openPullRequest(req.branch, req.message.split("\n")[0], req.body);
    return { ...result, base: DRAFT_BRANCH, pull_request: pullRequest, ...(merge.warning ? { warning: merge.warning } : {}) };
  } catch (err) {
    console.error("Commit guardado, pero falló el pull request:", err);
    return {
      ...result,
      pull_request: null,
      warning: `El commit se guardó en ${req.branch}, pero no se confirmó el pull request hacia ${DRAFT_BRANCH}. Revisa en GitHub si quedó abierto antes de reintentar.`,
    };
  }
}
