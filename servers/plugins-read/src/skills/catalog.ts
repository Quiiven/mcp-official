/** Búsqueda y lectura de skills: plugins/<plugin>/skills/<skill>/SKILL.md. */
import { UserError } from "../github/client.js";
import { isFile, readBlob, snapshot, type Snapshot } from "../github/git.js";
import { frontmatter } from "./frontmatter.js";

const MAX_FILE_BYTES = 300_000;
const MAX_TOTAL_BYTES = 600_000;
const CONCURRENCY = 8;

interface SkillRef {
  plugin: string;
  skill: string;
  /** Carpeta de la skill, sin "/" final. */
  dir: string;
}

function skillDir(plugin: string, skill: string): string {
  return `plugins/${plugin}/skills/${skill}`;
}

function skillsIn(snap: Snapshot): SkillRef[] {
  const found: SkillRef[] = [];
  for (const e of snap.entries.values()) {
    const match = /^plugins\/([^/]+)\/skills\/([^/]+)\/SKILL\.md$/.exec(e.path);
    if (match && isFile(e)) found.push({ plugin: match[1], skill: match[2], dir: skillDir(match[1], match[2]) });
  }
  return found;
}

function findSkill(snap: Snapshot, skill: string, plugin?: string): SkillRef {
  const all = skillsIn(snap);
  const matches = all.filter((s) => s.skill === skill && (!plugin || s.plugin === plugin));
  if (matches.length === 0) {
    throw new UserError(`No existe la skill ${skill} en ${snap.branch}. Disponibles: ${all.map((s) => s.skill).join(", ")}.`);
  }
  if (matches.length > 1) throw new UserError(`Hay varias skills ${skill}. Indica plugin: ${matches.map((s) => s.plugin).join(", ")}.`);
  return matches[0];
}

/** Archivos de la skill, con rutas relativas a su carpeta. */
function filesOf(snap: Snapshot, ref: SkillRef) {
  const prefix = `${ref.dir}/`;
  return [...snap.entries.values()]
    .filter((e) => e.path.startsWith(prefix) && isFile(e))
    .map((e) => ({ ...e, path: e.path.slice(prefix.length) }));
}

async function readText(sha: string, size: number, path: string): Promise<string> {
  if (size > MAX_FILE_BYTES) throw new UserError(`${path} supera ${MAX_FILE_BYTES} bytes.`);
  const bytes = await readBlob(sha);
  if (bytes.includes(0)) throw new UserError(`${path} es un archivo binario.`);
  return bytes.toString("utf8");
}

async function mapLimited<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    out.push(...(await Promise.all(items.slice(i, i + CONCURRENCY).map(fn))));
  }
  return out;
}

const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Skills que contienen todas las palabras. Primero las que coinciden en el nombre o la descripción. */
export async function searchSkills(branch: string, query: string, plugin?: string) {
  const snap = await snapshot(branch);
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const refs = skillsIn(snap).filter((s) => !plugin || s.plugin === plugin);
  const rows = await mapLimited(refs, async (ref) => {
    const content = (await readBlob(snap.entries.get(`${ref.dir}/SKILL.md`)!.sha)).toString("utf8");
    const data = frontmatter(content);
    const description = typeof data?.description === "string" ? data.description : "";
    const head = normalize(`${ref.plugin} ${ref.skill} ${description}`);
    const full = head + normalize(content);
    const score = words.every((w) => head.includes(w)) ? 2 : words.every((w) => full.includes(w)) ? 1 : 0;
    return { score, skill: ref.skill, plugin: ref.plugin, description, compatibility: data?.compatibility };
  });
  const skills = rows
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ score: _score, ...row }) => row);
  return { branch, head_sha: snap.head, total: skills.length, skills };
}

/** Instrucciones de una skill y la lista de sus archivos de apoyo. */
export async function getSkill(branch: string, skill: string, plugin?: string) {
  const snap = await snapshot(branch);
  const ref = findSkill(snap, skill, plugin);
  const files = filesOf(snap, ref);
  const main = files.find((f) => f.path === "SKILL.md")!;
  return {
    skill: ref.skill,
    plugin: ref.plugin,
    branch,
    head_sha: snap.head,
    files: files.map((f) => ({ path: f.path, bytes: f.size ?? 0, executable: f.mode === "100755" })),
    skill_md: await readText(main.sha, main.size ?? 0, main.path),
  };
}

/** Contenido de los archivos de apoyo; sin paths, todos los de la skill. */
export async function readSkillFiles(branch: string, skill: string, paths?: string[], plugin?: string) {
  const snap = await snapshot(branch);
  const ref = findSkill(snap, skill, plugin);
  const files = filesOf(snap, ref);
  const wanted = paths
    ? [...new Set(paths)].map((p) => {
        const file = files.find((f) => f.path === p);
        if (!file) throw new UserError(`La skill ${skill} no tiene el archivo ${p}.`);
        return file;
      })
    : files;
  const total = wanted.reduce((sum, f) => sum + (f.size ?? 0), 0);
  if (total > MAX_TOTAL_BYTES) throw new UserError(`Los archivos suman ${total} bytes. Pide menos archivos en cada llamada.`);
  const read = await mapLimited(wanted, async (f) => ({ path: f.path, content: await readText(f.sha, f.size ?? 0, f.path) }));
  return { skill: ref.skill, plugin: ref.plugin, branch, head_sha: snap.head, files: read };
}
