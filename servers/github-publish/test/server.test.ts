/** Prueba el bundle de punta a punta contra un GitHub simulado en memoria. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const BUNDLE = fileURLToPath(new URL("../bundle/mcp-github-publish.mjs", import.meta.url));
const HEAD = "a".repeat(40);
const NEW = "b".repeat(40);
const WORK = "d".repeat(40);
const PULLS = "GET /pulls?state=open&base=test&head=Quiiven%3Afeature%2Fx";

let calls: { method: string; path: string; body: any }[] = [];
let overrides: Record<string, [number, unknown]> = {};

const routes: Record<string, [number, unknown]> = {
  "GET ": [200, { default_branch: "main" }],
  "GET /git/ref/heads/test": [200, { object: { sha: HEAD } }],
  "GET /git/ref/heads/main": [200, { object: { sha: HEAD } }],
  "GET /git/ref/heads/feature/x": [200, { object: { sha: WORK } }],
  [`GET /compare/main...${HEAD}`]: [200, { ahead_by: 2, behind_by: 1 }],
  [`GET /git/commits/${HEAD}`]: [200, { tree: { sha: "root" } }],
  [`GET /git/commits/${WORK}`]: [200, { tree: { sha: "root" } }],
  [`GET /compare/${HEAD}...${WORK}`]: [200, { ahead_by: 1 }],
  [PULLS]: [200, []],
  "POST /pulls": [201, { number: 7, html_url: "https://github.com/pr/7" }],
  "GET /git/trees/root": [200, { tree: [
    { path: "run.sh", mode: "100755", type: "blob", sha: "run", size: 4 },
    { path: "src", mode: "040000", type: "tree", sha: "src" },
  ] }],
  "GET /git/trees/src": [200, { tree: [{ path: "a.ts", mode: "100644", type: "blob", sha: "a", size: 4 }] }],
  "GET /git/blobs/a": [200, { content: Buffer.from("año\n").toString("base64") }],
  "POST /git/trees": [201, { sha: "tree2" }],
  "POST /git/commits": [201, { sha: NEW, html_url: "https://github.com/c" }],
  "PATCH /git/refs/heads/feature/x": [200, {}],
  "POST /git/refs": [201, {}],
  "POST /merges": [201, { sha: NEW, html_url: "https://github.com/m" }],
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
    GITHUB_REPOS: "Quiiven/demo",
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
  const r: any = await client.callTool({ name, arguments: { repo: "Quiiven/demo", ...args } });
  const text: string = r.content[0].text;
  assert.ok(!text.includes("secreto-github"));
  return { isError: !!r.isError, text, data: r.isError ? null : JSON.parse(text) };
}
const publish = (files: unknown[], sha = WORK) =>
  call("commit_files", { branch: "feature/x", expected_head_sha: sha, message: "feat: prueba", files });
const writes = () => calls.filter((c) => c.method !== "GET");

test("solo se escribe en ramas feature/ y fix/", async () => {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 7);
  const args = { expected_head_sha: WORK, message: "feat: prueba", files: [{ path: "a", content: "x" }], title: "titulo", body: "b" };
  for (const branch of ["test", "main", "develop", "refs/heads/main", "feature/../main", "feature/", "feature/a/b", "x/feature/a", "feature/a\n"]) {
    for (const tool of ["create_branch", "commit_files", "update_branch", "open_pull_request"]) {
      const r = await call(tool, { ...args, branch }).catch(() => ({ isError: true }));
      assert.ok(r.isError, `${tool} ${branch}`);
    }
  }
  assert.equal(calls.length, 0);
});

test("estado y lectura", async () => {
  assert.equal((await call("get_test_status")).data.commits_ahead, 2);
  assert.deepEqual((await call("read_path")).data.entries, ["run.sh", "src/"]);
  const file = (await call("read_path", { path: "src/a.ts" })).data;
  assert.equal(file.content, "año\n");
  assert.equal(file.head_sha, HEAD);
  assert.equal((await call("read_path", { branch: "feature/x" })).data.head_sha, WORK);
});

test("publica en un commit, sin force y conservando el modo", async () => {
  const r = await publish([{ path: "run.sh", content: "x" }, { path: "src/a.ts", delete: true }, { path: "n/b.ts", content: "" }]);
  assert.equal(r.data.committed, true);
  const [tree, commit, ref] = writes();
  assert.deepEqual(tree.body, { base_tree: "root", tree: [
    { path: "run.sh", mode: "100755", type: "blob", content: "x" },
    { path: "src/a.ts", mode: "100644", type: "blob", sha: null },
    { path: "n/b.ts", mode: "100644", type: "blob", content: "" },
  ] });
  assert.deepEqual(commit.body.parents, [WORK]);
  assert.equal(ref.path, "/git/refs/heads/feature/x");
  assert.deepEqual(ref.body, { sha: NEW, force: false });
});

test("no publica si la rama cambió", async () => {
  assert.match((await publish([{ path: "a", content: "x" }], "c".repeat(40))).text, /cambió/);
  assert.equal(writes().length, 0);
  overrides["PATCH /git/refs/heads/feature/x"] = [422, {}];
  assert.ok((await publish([{ path: "a", content: "x" }])).isError);
});

test("rechaza rutas, secretos y cambios inválidos sin escribir", async () => {
  const bad: unknown[] = ["../a", "/a", "a//b", "a\\b", ".git/config", ".GitHub/Workflows/x.yml", ".env", "x/.env.local", "k.pem"].map(
    (path) => ({ path, content: "x" }),
  );
  bad.push({ path: "a", content: "ghp_" + "a".repeat(36) }, { path: "a" }, { path: "a", content: "x", delete: true });
  bad.push({ path: "src", content: "x" }, { path: "nada", delete: true }, { path: "run.sh/x", content: "x" });
  for (const f of bad) assert.ok((await publish([f])).isError, JSON.stringify(f));
  assert.ok((await publish([{ path: "a", content: "x" }, { path: "a", content: "y" }])).isError);
  assert.equal(writes().length, 0);
});

test("repositorio fuera de la lista", async () => {
  const r = await call("get_test_status", { repo: "Quiiven/otro" }).catch(() => ({ isError: true }));
  assert.ok(r.isError);
  assert.equal(calls.length, 0);
});

test("rama test inexistente y creación", async () => {
  overrides["GET /git/ref/heads/test"] = [404, {}];
  assert.equal((await call("get_test_status")).data.exists, false);
  assert.match((await call("create_branch", { branch: "fix/y" })).text, /create_test_branch/);
  await call("create_test_branch");
  assert.deepEqual(writes()[0].body, { ref: "refs/heads/test", sha: HEAD });
});

test("crea la rama de trabajo desde test", async () => {
  await call("create_branch", { branch: "fix/y" });
  assert.deepEqual(writes()[0].body, { ref: "refs/heads/fix/y", sha: HEAD });
});

test("trae test a la rama de trabajo", async () => {
  assert.equal((await call("update_branch", { branch: "feature/x" })).data.updated, true);
  assert.equal(writes()[0].body.base, "feature/x");
  assert.equal(writes()[0].body.head, HEAD);
  overrides["POST /merges"] = [409, {}];
  assert.match((await call("update_branch", { branch: "feature/x" })).text, /conflictos/);
  overrides["POST /merges"] = [204, null];
  assert.equal((await call("update_branch", { branch: "feature/x" })).data.updated, false);
});

test("abre el pull request hacia test", async () => {
  const open = () => call("open_pull_request", { branch: "feature/x", title: "feat: prueba", body: "Motivo" });
  assert.equal((await open()).data.number, 7);
  assert.deepEqual(writes().map((c) => c.path), ["/pulls"]);
  assert.deepEqual(writes()[0].body, { title: "feat: prueba", body: "Motivo", head: "feature/x", base: "test" });
  calls = [];
  overrides[PULLS] = [200, [{ number: 5, html_url: "https://github.com/pr/5" }]];
  const existing = (await open()).data;
  assert.equal(existing.number, 5);
  assert.equal(existing.created, false);
  overrides = { [`GET /compare/${HEAD}...${WORK}`]: [200, { ahead_by: 0 }] };
  assert.match((await open()).text, /commits nuevos/);
  assert.equal(writes().length, 0);
});

test("los errores de GitHub no filtran el detalle", async () => {
  overrides["GET "] = [401, { message: "detalle-interno" }];
  const r = await call("get_test_status");
  assert.match(r.text, /token/);
  assert.ok(!r.text.includes("detalle-interno"));
});

test("modo http: salud y autenticación", async () => {
  const token = "t".repeat(32);
  const port = 39517;
  const p = spawn(process.execPath, [BUNDLE], {
    env: { ...env, MCP_TRANSPORT: "http", MCP_AUTH_TOKENS: token, PORT: String(port), HOST: "127.0.0.1" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    await new Promise((r) => p.stderr.once("data", r));
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${base}/health`)).status, 200);
    const post = (auth: string) =>
      fetch(`${base}/mcp`, {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    assert.equal((await post("Bearer malo")).status, 401);
    const ok = await post(`Bearer ${token}`);
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /open_pull_request/);
  } finally {
    p.kill();
  }
});
