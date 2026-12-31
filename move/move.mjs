#!/usr/bin/env node
// Moves a Lovable Cloud database export into an empty Supabase project.
//   node --env-file=settings.env move.mjs inspect  export.backup
//   node --env-file=settings.env move.mjs restore  export.backup
//   node --env-file=settings.env move.mjs verify   export.backup
//   node --env-file=settings.env move.mjs files    export.backup  ./storage      (add --upload to send)
// Needs Node 20+ and the PostgreSQL command-line tools (pg_restore, psql) on the PATH.
// It never connects to Lovable and never deletes anything.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";

const [command, backup, folder] = process.argv.slice(2);
const fail = message => { console.error(`\nSTOPPED: ${message}`); process.exit(1); };
const AUTH_TABLES = ["users", "identities"];

function run(program, args, input) {
  const result = spawnSync(program, args, { encoding: "utf8", input, maxBuffer: 1 << 28 });
  if (result.error?.code === "ENOENT") fail(`"${program}" was not found. Install the PostgreSQL command-line tools first.`);
  if (result.status !== 0) fail(`${program} failed.\n${result.stderr.trim()}`);
  return result.stdout;
}
const target = () => process.env.TARGET_DB_URL || fail("TARGET_DB_URL is missing from settings.env");
const query = sql => run("psql", [target(), "-X", "-A", "-t", "-F", "\t", "-v", "ON_ERROR_STOP=1", "-c", sql]).trim().split(/\r?\n/).filter(Boolean).map(line => line.split("\t"));

// ---- Reading the export ----------------------------------------------------
const KINDS = ["TABLE DATA", "FK CONSTRAINT", "CHECK CONSTRAINT", "DEFAULT ACL", "ROW SECURITY", "SEQUENCE OWNED BY", "SEQUENCE SET", "TABLE ATTACH", "INDEX ATTACH", "EVENT TRIGGER", "MATERIALIZED VIEW DATA", "MATERIALIZED VIEW", "PUBLICATION TABLE"];
function contents() {
  return run("pg_restore", ["--list", backup]).split(/\r?\n/).filter(line => /^\d+;/.test(line)).map(line => {
    const text = line.replace(/^\d+; \d+ \d+ /, ""), kind = KINDS.find(name => text.startsWith(`${name} `)) ?? text.split(" ")[0];
    const [schema, name] = text.slice(kind.length + 1).split(" ");
    return { line, text, kind, schema, name, owner: text.split(" ").at(-1) };
  });
}
const isAuthData = entry => entry.kind === "TABLE DATA" && entry.schema === "auth" && AUTH_TABLES.includes(entry.name);
const isApp = entry => entry.schema === "public" && !(entry.kind === "DEFAULT ACL" && entry.owner !== "postgres");
// The store adds triggers to auth.users and access rules to storage.objects. Both sit outside
// "public", so a plain copy of the public schema would silently lose them.
const isHook = entry => (entry.kind === "TRIGGER" && entry.schema === "auth" && entry.name === "users") || (entry.kind === "POLICY" && entry.schema === "storage" && ["objects", "buckets"].includes(entry.name));

function withTemp(work) {
  const directory = mkdtempSync(join(tmpdir(), "move-")); // Holds customer data briefly; private to this user.
  const clean = () => rmSync(directory, { recursive: true, force: true });
  process.on("exit", clean);
  return Promise.resolve(work(directory)).finally(clean);
}
function extract(directory, name, entries, extra = []) {
  const list = join(directory, `${name}.list`), sql = join(directory, `${name}.sql`);
  writeFileSync(list, entries.map(entry => entry.line).join("\n") + "\n");
  run("pg_restore", ["-L", list, "--no-owner", ...extra, "-f", sql, backup]);
  return sql;
}

/** Streams rows of the chosen tables: onRow(table, columns, rawLine). */
async function readRows(entries, onRow) {
  if (!entries.length) return;
  await withTemp(async directory => {
    const list = join(directory, "rows.list");
    writeFileSync(list, entries.map(entry => entry.line).join("\n") + "\n");
    const child = spawn("pg_restore", ["-L", list, "--data-only", "-f", "-", backup], { stdio: ["ignore", "pipe", "inherit"] });
    const ended = new Promise(resolve => child.on("close", resolve));
    let table = null, columns = [];
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (table === null) {
        const start = /^COPY ([\w."]+) \((.*)\) FROM stdin;$/.exec(line);
        if (start) { table = start[1].replaceAll('"', ""); columns = start[2].split(", ").map(name => name.replaceAll('"', "")); }
      } else if (line === "\\.") table = null;
      else onRow(table, columns, line);
    }
    if (await ended !== 0) fail("The export could not be read to the end. Download it again.");
  });
}
async function countRows(entries) {
  const counts = new Map(entries.map(entry => [`${entry.schema}.${entry.name}`, 0]));
  await readRows(entries, table => counts.set(table, (counts.get(table) ?? 0) + 1));
  return counts;
}

// ---- Commands --------------------------------------------------------------
async function inspect() {
  const all = contents(), counts = await countRows(all.filter(entry => isAuthData(entry) || (entry.kind === "TABLE DATA" && entry.schema === "public")));
  console.log("Rows in the export:");
  for (const [table, count] of [...counts].sort()) console.log(`  ${String(count).padStart(8)}  ${table}`);
  if (!counts.has("auth.users")) fail("This export has no customer accounts (auth.users). Do not continue with it.");
  if (![...counts.keys()].some(table => table === "public.orders")) fail("This export has no orders table. Is it the right project?");
  console.log("\nAlso restored:", all.filter(isHook).map(entry => entry.text.split(" ").slice(0, -1).join(" ")).join("\n               ") || "no account triggers or file rules found");
  const skipped = new Set(all.filter(entry => entry.kind === "TABLE DATA" && !["public", "auth", "storage", "realtime", "supabase_migrations", "vault", "supabase_functions", "extensions"].includes(entry.schema)).map(entry => `${entry.schema}.${entry.name}`));
  if (skipped.size) console.log("\nNOT moved, review by hand:", [...skipped].join(", "));
  const extensions = all.filter(entry => entry.kind === "EXTENSION").map(entry => entry.name);
  if (extensions.length) console.log("\nExtensions used by the old database:", extensions.join(", "));
}

async function restore() {
  const [[tables, users]] = query("select (select count(*) from pg_tables where schemaname='public'), (select count(*) from auth.users)");
  if (Number(tables) || Number(users)) fail(`The Supabase project is not empty (${tables} tables, ${users} accounts). Use a new project, so nothing is overwritten.`);
  const all = contents();
  if (!all.some(isAuthData)) fail("This export has no customer accounts. Do not continue with it.");
  await withTemp(directory => {
    const prelude = join(directory, "prelude.sql");
    // Supabase grants anon and authenticated access to everything newly created in "public".
    // The export does not cancel those extra grants, so server-only functions such as payment
    // settlement would become callable by anyone. Turn the grants off while restoring; the
    // old project's own defaults are part of the export and are put back at the end.
    writeFileSync(prelude, ["TABLES", "SEQUENCES", "FUNCTIONS"].map(type => `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ${type} FROM anon, authenticated, service_role;`).join("\n"));
    const parts = [prelude,
      // Accounts go in before the sign-up triggers exist, so those do not fire; users before the sign-in records that point to them.
      ...AUTH_TABLES.map(table => extract(directory, `accounts-${table}`, all.filter(entry => isAuthData(entry) && entry.name === table), ["--data-only"])),
      extract(directory, "store", all.filter(isApp)),
      extract(directory, "hooks", all.filter(isHook))];
    console.log("Restoring. Everything is applied together, or not at all…");
    run("psql", [target(), "-X", "-q", "-v", "ON_ERROR_STOP=1", "--single-transaction", ...parts.flatMap(path => ["-f", path])]);
  });
  console.log("Restored. Now run: verify");
}

async function verify() {
  let problems = 0;
  const all = contents(), counts = await countRows(all.filter(entry => isAuthData(entry) || (entry.kind === "TABLE DATA" && entry.schema === "public")));
  for (const [table, expected] of [...counts].sort()) {
    const [schema, name] = table.split("."), found = Number(query(`select count(*) from "${schema}"."${name}"`)[0][0]);
    if (found !== expected) problems++;
    console.log(`  ${found === expected ? "ok      " : "MISMATCH"}  ${table}: export ${expected}, new ${found}`);
  }
  const open = query("select relname from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity and (has_table_privilege('anon',oid,'select') or has_table_privilege('authenticated',oid,'select'))");
  if (open.length) { problems++; console.log("  DANGER    tables readable without access rules:", open.flat().join(", ")); }
  const present = new Set(query("select tgname from pg_trigger where tgrelid='auth.users'::regclass and not tgisinternal union select policyname from pg_policies where schemaname='storage'").flat());
  for (const entry of all.filter(isHook)) {
    const name = entry.text.slice(`${entry.kind} ${entry.schema} ${entry.name} `.length, -(entry.owner.length + 1));
    if (!present.has(name)) { problems++; console.log(`  MISSING   ${entry.kind.toLowerCase()} "${name}"`); }
  }
  const callable = query("select p.oid::regprocedure::text from pg_proc p where pronamespace='public'::regnamespace and prosecdef and prorettype<>'trigger'::regtype and has_function_privilege('anon',p.oid,'execute')").flat();
  console.log(`\nPowerful functions visitors can call without signing in: ${callable.length ? callable.join(", ") : "none"}`);
  if (callable.length) console.log("Compare this list with the old project before going live.");
  if (problems) fail(`${problems} problem(s). Do not switch the store over.`);
  console.log("\nAll row counts and access rules match.");
}

const TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".stl": "model/stl" };
const unescape = value => value === "\\N" ? null : value.replace(/\\(.)/g, (_, c) => ({ t: "\t", n: "\n", r: "\r" })[c] ?? c);
async function files() {
  if (!folder || folder.startsWith("--") || !existsSync(folder)) fail("Give the folder that holds one subfolder per bucket, for example ./storage/product-photos/…");
  const expected = new Set(), buckets = new Map();
  await readRows(contents().filter(entry => entry.kind === "TABLE DATA" && entry.schema === "storage" && ["objects", "buckets"].includes(entry.name)), (table, columns, line) => {
    const cells = line.split("\t").map(unescape), get = name => cells[columns.indexOf(name)] ?? null;
    if (table === "storage.buckets") buckets.set(get("id"), { public: get("public") === "t", limit: get("file_size_limit") });
    else if (get("name") && !get("name").endsWith("/.emptyFolderPlaceholder")) expected.add(`${get("bucket_id")}/${get("name")}`);
  });
  const walk = path => readdirSync(path, { withFileTypes: true }).flatMap(item => item.isDirectory() ? walk(join(path, item.name)) : [join(path, item.name)]);
  const found = new Map(walk(folder).filter(path => !/[\\/]\.(DS_Store|emptyFolderPlaceholder)$/.test(path)).map(path => [relative(folder, path).split(sep).join("/"), path]));
  const missing = [...expected].filter(name => !found.has(name)), extra = [...found.keys()].filter(name => !expected.has(name));
  console.log(`Files listed in the export: ${expected.size}. Found in the folder: ${found.size}.`);
  if (missing.length) console.log(`Missing from the folder:\n  ${missing.join("\n  ")}`);
  if (extra.length && expected.size) console.log(`Not in the export (wrong folder names?):\n  ${extra.slice(0, 20).join("\n  ")}`);
  const megabytes = [...found.values()].reduce((sum, path) => sum + statSync(path).size, 0) / 1048576;
  console.log(`Total size: ${megabytes.toFixed(1)} MB of the 1024 MB on the free plan.`);
  if (missing.length || (extra.length && expected.size)) fail("Fix the folder first. File names must match exactly or pictures will not show.");
  if (!process.argv.includes("--upload")) return console.log("\nCheck passed. Add --upload to send them.");

  const { SUPABASE_URL: url, SUPABASE_SECRET_KEY: key } = process.env;
  if (!url || !key) fail("SUPABASE_URL or SUPABASE_SECRET_KEY is missing from settings.env");
  // Newer keys (sb_secret_…) are not sign-in tokens and must not be sent as one.
  const headers = { apikey: key, ...(key.startsWith("sb_") ? {} : { Authorization: `Bearer ${key}` }) };
  const send = (path, options) => fetch(`${url.replace(/\/+$/, "")}/storage/v1/${path}`, { ...options, headers: { ...headers, ...options.headers } });
  const exists = async response => response.status === 409 || /already exists|duplicate/i.test(await response.clone().text());
  for (const id of new Set([...buckets.keys(), ...[...found.keys()].map(name => name.split("/")[0])])) {
    const settings = buckets.get(id), response = await send("bucket", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, name: id, public: settings?.public ?? false, ...(settings?.limit ? { file_size_limit: Number(settings.limit) } : {}) }) });
    if (!response.ok && !await exists(response)) fail(`Bucket "${id}" could not be created: ${await response.text()}`);
  }
  let sent = 0, already = 0;
  for (const [name, path] of found) {
    const response = await send(`object/${name.split("/").map(encodeURIComponent).join("/")}`, { method: "POST", headers: { "Content-Type": TYPES[extname(path).toLowerCase()] ?? "application/octet-stream", "x-upsert": "false" }, body: readFileSync(path) });
    if (response.ok) sent++; else if (await exists(response)) already++; else fail(`${name} was not uploaded: ${await response.text()}\nIt is safe to run this again.`);
  }
  console.log(`Uploaded ${sent}. Already there: ${already}.`);
}

const commands = { inspect, restore, verify, files };
if (!commands[command] || !backup) fail("Usage: node --env-file=settings.env move.mjs inspect|restore|verify|files <export.backup> [folder] [--upload]");
if (!existsSync(backup)) fail(`File not found: ${backup}`);
await commands[command]();
