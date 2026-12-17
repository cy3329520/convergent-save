import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const bin = join(root, "bin", "convergent-save.mjs");
const example = (name) => join(root, "examples", "html5-game", name);

function run(args) {
  return spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" });
}

test("CLI merge on the bundled example", () => {
  const r = run([
    "merge",
    example("save-local.json"),
    example("save-cloud.json"),
    "--schema",
    example("schema.json"),
  ]);
  assert.equal(r.status, 0, r.stderr);
  const merged = JSON.parse(r.stdout);
  assert.equal(merged.progress, 8);
  assert.deepEqual(merged.coinsEarned, { phone: 100, tablet: 30 });
  assert.deepEqual(merged.coinsSpent, { phone: 80 });
  assert.deepEqual(merged.achievements, ["collector", "first-win", "sharpshooter"]);
  assert.equal(merged.settings.volume.value, 0.9);
});

test("CLI merge is order-independent and --out writes the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "convergent-save-"));
  const out = join(dir, "merged.json");
  const r = run([
    "merge",
    example("save-cloud.json"),
    example("save-local.json"),
    "--schema",
    example("schema.json"),
    "--out",
    out,
  ]);
  assert.equal(r.status, 0, r.stderr);
  const merged = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(merged.progress, 8);
  assert.equal(merged.bestTimeMs, 45200);
});

test("CLI explain prints a human report; --json prints decisions", () => {
  const human = run([
    "explain",
    example("save-local.json"),
    example("save-cloud.json"),
    "--schema",
    example("schema.json"),
  ]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /progress \[max\] 8 vs 5 -> 8/);
  assert.match(human.stdout, /Merged save:/);

  const json = run([
    "explain",
    example("save-local.json"),
    example("save-cloud.json"),
    "--schema",
    example("schema.json"),
    "--json",
  ]);
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.merged.progress, 8);
  assert.ok(Array.isArray(parsed.decisions));
  assert.ok(parsed.decisions.some((d) => d.path === "coinsSpent" && d.strategy === "counter"));
});

test("CLI --help and --version exit 0", () => {
  assert.equal(run(["--help"]).status, 0);
  assert.match(run(["--help"]).stdout, /convergent-save merge/);
  assert.match(run(["--version"]).stdout, /0\.1\.0/);
});

test("CLI error exit codes: usage=2, runtime=1", () => {
  assert.equal(run(["bogus"]).status, 2);
  assert.equal(run(["merge", example("save-local.json")]).status, 2); // missing file + schema
  assert.equal(
    run(["merge", "nope.json", example("save-cloud.json"), "--schema", example("schema.json")]).status,
    1,
  );

  const dir = mkdtempSync(join(tmpdir(), "convergent-save-"));
  const bad = join(dir, "bad.json");
  writeFileSync(bad, "{not json");
  assert.equal(
    run(["merge", bad, example("save-cloud.json"), "--schema", example("schema.json")]).status,
    1,
  );
});
