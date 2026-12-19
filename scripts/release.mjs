#!/usr/bin/env node
/**
 * Release helper — SemVer manual con Conventional Commits.
 *
 * Uso:
 *   pnpm release patch | minor | major
 *
 * Pasos que hace:
 *   1. Bumpea la versión en todos los package.json (versión única para todo el monorepo).
 *   2. Agrega una sección al CHANGELOG.md con los commits desde el último tag.
 *   3. Hace commit "chore(release): vX.Y.Z" y crea el tag anotado vX.Y.Z.
 *
 * Requiere: repo git limpio (sin cambios sin commitear) y git configurado.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const PACKAGE_FILES = [
  "package.json",
  "apps/client/package.json",
  "apps/server/package.json",
  "packages/shared/package.json",
];

const LEVELS = ["patch", "minor", "major"];
const level = process.argv[2];

if (!LEVELS.includes(level)) {
  console.error("Uso: pnpm release <patch|minor|major>");
  process.exit(1);
}

function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
}

function writeJson(rel, data) {
  fs.writeFileSync(path.join(root, rel), JSON.stringify(data, null, 2) + "\n");
}

function bump(version, lvl) {
  const [major, minor, patch] = version.split(".").map(Number);
  if (lvl === "major") return `${major + 1}.0.0`;
  if (lvl === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

// La rama tiene que estar limpia antes de hacer el release.
const status = git(["status", "--porcelain"]);
if (status.length > 0) {
  console.error("Hay cambios sin commitear. Commitealos antes de hacer un release.");
  process.exit(1);
}

const rootPkg = readJson("package.json");
const current = rootPkg.version;
const next = bump(current, level);
const tag = `v${next}`;

// Commits desde el último tag (si existe).
let range = "HEAD";
try {
  const lastTag = git(["describe", "--tags", "--abbrev=0"]);
  if (lastTag) range = `${lastTag}..HEAD`;
} catch {
  // Primer release: no hay tags previos.
}

const commitLines = git(["log", range, "--pretty=format:- %s"])
  .split("\n")
  .filter(Boolean);
const changes =
  commitLines.length > 0 ? commitLines.join("\n") : "- Sin cambios registrados";

// Bump de versión en todos los package.json.
for (const rel of PACKAGE_FILES) {
  const pkg = readJson(rel);
  pkg.version = next;
  writeJson(rel, pkg);
}

// Actualizar CHANGELOG.md (entrada nueva arriba de todo).
const date = new Date().toISOString().slice(0, 10);
const header = [
  "# Changelog",
  "",
  "Todos los cambios notables de WATAQUIZ se documentan en este archivo.",
  "El formato sigue [Keep a Changelog](https://keepachangelog.com/es/1.1.0/) y el versionado sigue [SemVer](https://semver.org/lang/es/) (`MAJOR.MINOR.PATCH`).",
  "",
  "",
].join("\n");

const changelogPath = path.join(root, "CHANGELOG.md");
let content = fs.existsSync(changelogPath)
  ? fs.readFileSync(changelogPath, "utf8")
  : header;

const firstEntry = content.indexOf("## [");
const head =
  firstEntry === -1 ? content.trimEnd() + "\n\n" : content.slice(0, firstEntry);
const tail = firstEntry === -1 ? "" : content.slice(firstEntry);
const entry = `## [${next}] - ${date}\n\n### Commits\n\n${changes}\n\n`;
fs.writeFileSync(changelogPath, head + entry + tail);

// Commit + tag anotado.
git(["add", "-A"]);
git(["commit", "-m", `chore(release): ${tag}`]);
git(["tag", "-a", tag, "-m", `WATAQUIZ ${tag}`]);

console.log(`✅ Release ${tag} creado (commit + tag).`);
console.log("Para publicarlo: git push && git push --tags");
