/** Prueba el bundle de punta a punta contra un GitHub simulado en memoria. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const BUNDLE = fileURLToPath(new URL("../bundle/mcp-plugins-publish.mjs", import.meta.url));
const MAIN = "a".repeat(40);
const DRAFT = "b".repeat(40);
const WORK = "c".repeat(40);
const NEW = "d".repeat(40);
const MERGED = "e".repeat(40);
const PULLS = "GET /pulls?state=open&base=draft&head=Quiiven%3Afeature%2Fnueva";
const PULLS_WORK = "GET /pulls?state=open&base=draft&head=Quiiven%3Afix%2Frevisor";
const PR = { number: 7, html_url: "https://github.com/pr/7" };

let calls: { method: string; path: string; body: any }[] = [];
let overrides: Record<string, [number, unknown]> = {};

const skillMd = (name: string, description = "Revisa código") => `---\nname: ${name}\ndescription: ${description}\n---\n\n# Guía\n`;
const blob = (text: string): [number, unknown] => [200, { content: Buffer.from(text).toString("base64") }];
const file = (path: string, sha: string, mode = "100644") => ({ path, mode, type: "blob", sha, size: 10 });
const dir = (path: string) => ({ path, mode: "040000", type: "tree", sha: path });
const tree = [
  dir(".claude-plugin"),
  file(".claude-plugin/marketplace.json", "market"),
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
  "GET /git/ref/heads/fix/revisor": [200, { object: { sha: WORK } }],
  ...Object.fromEntries([MAIN, DRAFT, WORK].map((sha) => [`GET /git/commits/${sha}`, [200, { tree: { sha: "root" } }]])),
  "GET /git/trees/root?recursive=1": [200, { truncated: false, tree }],
  "GET /git/blobs/market": blob(JSON.stringify({ name: "Q", owner: { name: "T" }, plugins: [{ name: "dev" }, { name: "auto" }] })),
  "POST /git/trees": [201, { sha: "tree2" }],
  "POST /git/commits": [201, { sha: NEW }],
  "POST /git/refs": [201, {}],
  "PATCH /git/refs/heads/fix/revisor": [200, {}],
  "POST /merges": [201, { sha: MERGED }],
  [`GET /compare/${DRAFT}...${NEW}`]: [200, { ahead_by: 1, files: [{}] }],
  [`GET /compare/${DRAFT}...${MERGED}`]: [200, { ahead_by: 2, files: [{}] }],
  [PULLS]: [200, []],
  [PULLS_WORK]: [200, []],
  "POST /pulls": [201, PR],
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
const base = { plugin: "dev", skill: "nueva", branch: "feature/nueva", expected_head_sha: DRAFT, message: "feat(nueva): agrega la skill", body: "Motivo" };
const create = (args: Record<string, unknown> = {}) =>
  call("publish_skill", { ...base, files: [{ path: "SKILL.md", content: skillMd("nueva") }], ...args });
const update = (files: unknown[], args: Record<string, unknown> = {}) =>
  call("publish_skill", { ...base, skill: "revisor", branch: "fix/revisor", expected_head_sha: WORK, message: "fix(revisor): corrige", files, ...args });
const rejected = async (r: Promise<{ isError: boolean }>, label: string) => {
  assert.ok((await r.catch(() => ({ isError: true }))).isError, label);
  assert.deepEqual(writes(), [], label);
};
const writes = () => calls.filter((c) => c.method !== "GET");

test("herramientas y permisos", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => [t.name, t.annotations?.readOnlyHint]),
    [["get_publish_status", true], ["publish_skill", false]],
  );
});

test("indica de qué rama partir", async () => {
  const status = async (branch: string) => (await call("get_publish_status", { branch })).data;
  assert.deepEqual(await status("feature/nueva"), { branch: "feature/nueva", exists: false, read_from: "draft", head_sha: DRAFT, pull_request: null });
  overrides[PULLS_WORK] = [200, [PR]];
  const work = await status("fix/revisor");
  assert.deepEqual([work.read_from, work.head_sha, work.pull_request.number], ["fix/revisor", WORK, 7]);
  assert.equal(writes().length, 0);
});

test("publica una skill nueva desde draft y abre el pull request hacia draft", async () => {
  const r = (await create()).data;
  assert.equal(r.pull_request.number, 7);
  const [t, commit, ref, pr, ...rest] = writes();
  assert.equal(rest.length, 0);
  assert.deepEqual(t.body.tree.map((e: any) => e.path), ["plugins/dev/skills/nueva/SKILL.md"]);
  assert.deepEqual(commit.body.parents, [DRAFT]);
  assert.deepEqual(ref.body, { ref: "refs/heads/feature/nueva", sha: NEW });
  assert.deepEqual(pr.body, { title: base.message, body: "Motivo", head: "feature/nueva", base: "draft" });
});

test("actualiza en una rama existente, sin force, y trae draft", async () => {
  const r = (await update([{ path: "scripts/run.sh", content: "x" }, { path: "logo.png", delete: true }])).data;
  assert.equal(r.head_sha, MERGED);
  const [t, commit, ref, merge] = writes();
  assert.deepEqual(t.body.tree, [
    { path: "plugins/dev/skills/revisor/scripts/run.sh", mode: "100755", type: "blob", content: "x" },
    { path: "plugins/dev/skills/revisor/logo.png", mode: "100644", type: "blob", sha: null },
  ]);
  assert.deepEqual(commit.body.parents, [WORK]);
  assert.deepEqual(ref.body, { sha: NEW, force: false });
  assert.equal(merge.body.base, "fix/revisor");
  assert.equal(merge.body.head, DRAFT);
});

test("reutiliza el pull request abierto y avisa si hay conflictos", async () => {
  overrides[PULLS_WORK] = [200, [PR]];
  overrides["POST /merges"] = [409, {}];
  const r = (await update([{ path: "a.md", content: "x" }])).data;
  assert.equal(r.pull_request.created, false);
  assert.match(r.warning, /conflictos/);
});

test("si falla el pull request, informa que el commit se guardó", async () => {
  overrides["POST /pulls"] = [500, {}];
  const r = (await create()).data;
  assert.equal(r.committed, true);
  assert.equal(r.pull_request, null);
  assert.match(r.warning, /se guardó/);
});

test("nunca escribe en main, draft ni ramas fuera de feature/ y fix/", async () => {
  for (const branch of ["main", "draft", "refs/heads/draft", "feature/../main", "feature/", "feature/a/b", "x/feature/a", "feature/a\n"]) {
    await rejected(create({ branch }), branch);
  }
});

test("no publica si la rama cambió", async () => {
  await rejected(create({ expected_head_sha: MAIN }), "draft cambió");
  await rejected(update([{ path: "a", content: "x" }], { expected_head_sha: DRAFT }), "rama de trabajo cambió");
  overrides["POST /git/refs"] = [422, {}];
  assert.match((await create()).text, /rechazó/);
});

test("rechaza rutas, secretos y archivos inválidos sin escribir", async () => {
  const bad: unknown[] = ["../otra/SKILL.md", "/a", "a//b", "a\\b", ".git/config", ".env", "k.pem"].map((path) => ({ path, content: "x" }));
  bad.push({ path: "a", content: "ghp_" + "a".repeat(36) }, { path: "a" }, { path: "a", content: "x", delete: true });
  bad.push({ path: "SKILL.md", delete: true }, { path: "scripts", content: "x" }, { path: "nada", delete: true }, { path: "logo.png/x", content: "x" });
  for (const f of bad) await rejected(update([f]), JSON.stringify(f));
  await rejected(update([{ path: "a", content: "x" }, { path: "a", content: "y" }]), "repetida");
});

test("rechaza SKILL.md y nombres que no cumplen el estándar", async () => {
  for (const content of ["# sin encabezado", "---\nname: nueva\n---\n", skillMd("otra"), skillMd("nueva", "x".repeat(1025)), "---\nname: nueva\ndescription: x\nversion: 1\n---\n", "---\n: [\n---\n"]) {
    await rejected(create({ files: [{ path: "SKILL.md", content }] }), content.slice(0, 40));
  }
  await rejected(create({ files: [{ path: "a.md", content: "x" }] }), "sin SKILL.md");
  await rejected(create({ skill: "../x" }), "nombre");
  await rejected(create({ message: "cambios" }), "mensaje");
  await rejected(create({ skill: "informes", files: [{ path: "SKILL.md", content: skillMd("informes") }] }), "duplicada en otro plugin");
});

test("un plugin nuevo exige descripción y se registra en el marketplace", async () => {
  await rejected(create({ plugin: "ventas" }), "sin descripción");
  await create({ plugin: "ventas", new_plugin_description: "Skills de ventas" });
  const entries = writes()[0].body.tree;
  assert.deepEqual(entries.map((e: any) => e.path), [
    "plugins/ventas/skills/nueva/SKILL.md",
    ".claude-plugin/marketplace.json",
    "plugins/ventas/.claude-plugin/plugin.json",
  ]);
  const market = JSON.parse(entries[1].content);
  assert.equal(market.name, "Q");
  assert.deepEqual(market.plugins.map((p: any) => p.name), ["dev", "auto", "ventas"]);
});

test("los errores de GitHub no filtran el detalle", async () => {
  overrides["GET /git/ref/heads/feature/nueva"] = [401, { message: "detalle-interno" }];
  const r = await call("get_publish_status", { branch: "feature/nueva" });
  assert.match(r.text, /token/);
  assert.ok(!r.text.includes("detalle-interno"));
});

test("modo http: salud y autenticación", async () => {
  const token = "t".repeat(32);
  const port = 39519;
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
    assert.match(await ok.text(), /publish_skill/);
  } finally {
    p.kill();
  }
});
