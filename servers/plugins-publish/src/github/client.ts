/** Acceso a la API REST de GitHub con el token del servidor. */
import { config } from "../config.js";

/** Error cuyo mensaje se puede mostrar al cliente. */
export class UserError extends Error {}

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Llama a /repos/{GITHUB_REPO}{path}. Lanza GitHubError si la respuesta no es 2xx. */
export async function github<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${config.githubApiUrl}/repos/${config.repo}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${config.githubToken}`,
      "User-Agent": "quiiven-mcp-plugins-publish",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(config.githubTimeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new GitHubError(res.status, `${method} ${path}: ${res.status} ${text.slice(0, 500)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}
