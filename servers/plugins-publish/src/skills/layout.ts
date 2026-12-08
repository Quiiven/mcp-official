/** Ubicación de las skills en el repositorio: plugins/<plugin>/skills/<skill>/SKILL.md. */
import { isFile, type Snapshot } from "../github/git.js";

export interface SkillRef {
  plugin: string;
  skill: string;
  /** Carpeta de la skill, sin "/" final. */
  dir: string;
}

export function skillDir(plugin: string, skill: string): string {
  return `plugins/${plugin}/skills/${skill}`;
}

export function skillsIn(snap: Snapshot): SkillRef[] {
  const found: SkillRef[] = [];
  for (const e of snap.entries.values()) {
    const match = /^plugins\/([^/]+)\/skills\/([^/]+)\/SKILL\.md$/.exec(e.path);
    if (match && isFile(e)) found.push({ plugin: match[1], skill: match[2], dir: skillDir(match[1], match[2]) });
  }
  return found;
}
