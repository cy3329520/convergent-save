import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { schemaFromJSON, mergeSaves } from "../dist/index.js";

/**
 * The demo page inlines a copy of the merge logic (so it works as a
 * single offline file). This test extracts that copy and checks it
 * produces exactly the library's result on the bundled example, so the
 * demo can never silently drift from the real implementation.
 */
test("demo inline logic agrees with the library on the example saves", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const html = readFileSync(`${root}demo/index.html`, "utf8");
  const match = html.match(/\/\* core:start[\s\S]*?\*\/([\s\S]*?)\/\* core:end \*\//);
  assert.ok(match, "demo core section not found");
  const demoMerge = new Function(`${match[1]}; return mergeSavesDemo;`)();

  const schemaJSON = JSON.parse(
    readFileSync(`${root}examples/html5-game/schema.json`, "utf8"),
  );
  const local = JSON.parse(readFileSync(`${root}examples/html5-game/save-local.json`, "utf8"));
  const cloud = JSON.parse(readFileSync(`${root}examples/html5-game/save-cloud.json`, "utf8"));

  const fromLibrary = mergeSaves(schemaFromJSON(schemaJSON), local, cloud);
  const fromDemo = demoMerge(schemaJSON.fields, local, cloud).merged;
  assert.deepEqual(fromDemo, fromLibrary);
  // And in the other order.
  assert.deepEqual(demoMerge(schemaJSON.fields, cloud, local).merged, fromLibrary);
});
