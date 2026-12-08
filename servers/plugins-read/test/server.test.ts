/** Prueba el bundle de punta a punta contra un GitHub simulado en memoria. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const BUNDLE = fileURLToPath(new URL("../bundle/mcp-plugins-read.mjs", import.meta.url));
const MAIN = "a".repeat(40);
const DRAFT = "b".repeat(40);

let calls: { method: string; path: string; body: any }[] = [];
let overrides: Record<string, [number, unknown]> = {};

const skillMd = (name: string, description = "Revisa código") => `---\nname: ${name}\ndescription: ${description}\n---\n\n# Guía\n`;
const blob = (text: string | Buffer): [number, unknown] => [200, { content: Buffer.from(text as string).toString("base64") }];
const file = (path: string, sha: string, mode = "100644") => ({ path, mode, type: "blob", sha, size: 10 });
const dir = (path: string) => ({ path, mode: "040000", type: "tree", sha: path });
const tree = [
  dir("plugins"),
  dir("plugins/dev"),
  dir("plugins/dev/skills"),
  dir("plugins/dev/skills/revisor"),
  file("plugins/dev/skills/revisor/SKILL.md", "rev"),
  dir("plugins/dev/skills/revisor/scripts"),
  file("plugins/dev/skills/revisor/scripts/run.sh", "run", "100755"),
  file("plugins/dev/skills/revisor/logo.png", "png"),
  dir("plugins/auto"),
  file("plugins/auto/skills/informes/SKILL.md", "inf"),
];

const routes: Record<string, [number, unknown]> = {
  "GET /git/ref/heads/main": [200, { object: { sha: MAIN } }],
  "GET /git/ref/heads/draft": [200, { object: { sha: DRAFT } }],
  ...Object.fromEntries([MAIN, DRAFT].map((sha) => [`GET /git/commits/${sha}`, [200, { tree: { sha: "root" } }]])),
  "GET /git/trees/root?recursive=1": [200, { truncated: false, tree }],
  "GET /git/blobs/rev": blob(skillMd("revisor")),
  "GET /git/blobs/inf": blob(skillMd("informes", "Crea informes")),
  "GET /git/blobs/run": blob("echo año\n"),
  "GET /git/blobs/png": blob(Buffer.from([1, 0, 2])),
};

const fake = createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  assert.equal(req.headers.authorization, "Bearer secreto-github");
  const path = (req.url ?? "").replace("/repos/Quiiven/demo", "");
  calls.push({ method: req.method!, path, body: raw ? JSON.parse(raw) : undefined });
  const key = `${req.method} ${path}`;
  const [status, body] = overrides[key] ?? routes[key] ?? [404, {}];
  res.writeHead(status);
  res.end(status === 204 ? undefined : JSON.stringify(body));
});

let env: Record<string, string>;
let client: Client;

before(async () => {
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  env = {
    PATH: process.env.PATH!,
    GITHUB_API_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`,
    GITHUB_TOKEN: "secreto-github",
    GITHUB_REPO: "Quiiven/demo",
  };
  client = new Client({ name: "t", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [BUNDLE], env, stderr: "ignore" }));
});
after(async () => {
  await client.close();
  fake.close();
});
beforeEach(() => {
  calls = [];
  overrides = {};
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const r: any = await client.callTool({ name, arguments: args });
  const text: string = r.content[0].text;
  assert.ok(!text.includes("secreto-github"));
  return { isError: !!r.isError, text, data: r.isError ? null : JSON.parse(text) };
}
const rejected = async (r: Promise<{ isError: boolean }>, label: string) => {
  assert.ok((await r.catch(() => ({ isError: true }))).isError, label);
  assert.deepEqual(calls, [], label);
};

test("herramientas y permisos", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => [t.name, t.annotations?.readOnlyHint]),
    [["search_skills", true], ["get_skill", true], ["read_skill_files", true]],
  );
});

test("busca sin distinguir acentos y lee main por defecto", async () => {
  const all = (await call("search_skills")).data;
  assert.equal(all.total, 2);
  assert.equal(all.head_sha, MAIN);
  const names = async (query: string) => (await call("search_skills", { query })).data.skills.map((s: any) => s.skill);
  assert.deepEqual(await names("CODIGO revisa"), ["revisor"]);
  assert.deepEqual((await names("guia")).length, 2);
  assert.deepEqual(await names("nada"), []);
  assert.equal((await call("search_skills", { plugin: "auto" })).data.total, 1);
  assert.equal((await call("search_skills", { branch: "draft" })).data.head_sha, DRAFT);
  calls = [];
  await rejected(call("search_skills", { branch: "otra" }), "rama de lectura");
});

test("solo hace lecturas en GitHub", async () => {
  await call("search_skills");
  await call("read_skill_files", { skill: "informes" });
  assert.ok(calls.length > 0 && calls.every((c) => c.method === "GET"));
});

test("lee la skill y sus archivos", async () => {
  const skill = (await call("get_skill", { skill: "revisor" })).data;
  assert.equal(skill.skill_md, skillMd("revisor"));
  assert.deepEqual(skill.files.map((f: any) => f.path), ["SKILL.md", "scripts/run.sh", "logo.png"]);
  assert.equal(skill.files[1].executable, true);
  const { files } = (await call("read_skill_files", { skill: "revisor", paths: ["scripts/run.sh"] })).data;
  assert.deepEqual(files, [{ path: "scripts/run.sh", content: "echo año\n" }]);
  assert.match((await call("read_skill_files", { skill: "revisor", paths: ["logo.png"] })).text, /binario/);
  assert.match((await call("read_skill_files", { skill: "revisor", paths: ["../../x"] })).text, /no tiene/);
  assert.match((await call("get_skill", { skill: "nada" })).text, /Disponibles/);
});

test("no da por completo un listado truncado", async () => {
  overrides["GET /git/trees/root?recursive=1"] = [200, { truncated: true, tree }];
  assert.ok((await call("search_skills")).isError);
});

test("los errores de GitHub no filtran el detalle", async () => {
  overrides["GET /git/ref/heads/main"] = [401, { message: "detalle-interno" }];
  const r = await call("search_skills");
  assert.match(r.text, /token/);
  assert.ok(!r.text.includes("detalle-interno"));
});

test("modo http: salud y autenticación", async () => {
  const token = "t".repeat(32);
  const port = 39518;
  const p = spawn(process.execPath, [BUNDLE], {
    env: { ...env, MCP_TRANSPORT: "http", MCP_AUTH_TOKENS: token, PORT: String(port), HOST: "127.0.0.1" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    await new Promise((r) => p.stderr.once("data", r));
    const url = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${url}/health`)).status, 200);
    const post = (auth: string) =>
      fetch(`${url}/mcp`, {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    assert.equal((await post("Bearer malo")).status, 401);
    const ok = await post(`Bearer ${token}`);
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /search_skills/);
  } finally {
    p.kill();
  }
});
