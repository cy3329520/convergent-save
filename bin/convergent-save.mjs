#!/usr/bin/env node
/**
 * convergent-save CLI: merge two JSON save files, or explain a merge.
 *
 *   convergent-save merge   <a.json> <b.json> --schema <schema.json> [--out <file>] [--json]
 *   convergent-save explain <a.json> <b.json> --schema <schema.json> [--json]
 *
 * Exit codes: 0 success, 1 runtime error (missing/corrupt file, invalid
 * save for the schema), 2 usage error.
 */
import { readFileSync, writeFileSync } from "node:fs";

const HELP = `convergent-save — merge local and cloud saves convergently

Usage:
  convergent-save merge   <a.json> <b.json> --schema <schema.json> [--out <merged.json>] [--json]
  convergent-save explain <a.json> <b.json> --schema <schema.json> [--json]
  convergent-save --help
  convergent-save --version

Commands:
  merge     Print the merged save as JSON (or write it with --out).
  explain   Print a per-field report of what was kept and why.
            With --json, prints { "merged": ..., "decisions": [...] }.

Schema file: JSON field map, e.g.
  {
    "progress": "max",
    "coinsEarned": "counter",
    "achievements": "union",
    "playerName": "lww",
    "history": { "type": "appendLog", "cap": 100 },
    "settings": { "type": "nested", "schema": { "volume": "lww" } }
  }
  or { "fields": { ... }, "unknownFields": "merge" | "error" }.

Exit codes: 0 success, 1 runtime error, 2 usage error.
`;

function usageError(message) {
  console.error(`error: ${message}\n\n${HELP}`);
  process.exit(2);
}

function readJSON(path, label) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    console.error(`error: cannot read ${label} file "${path}": ${err.message}`);
    process.exit(1);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    console.error(`error: ${label} file "${path}" is not valid JSON: ${err.message}`);
    process.exit(1);
  }
}

async function main(argv) {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    return;
  }
  if (argv.includes("--version") || argv.includes("-v")) {
    console.log("convergent-save 0.1.0");
    return;
  }

  const [command, ...rest] = argv;
  if (command !== "merge" && command !== "explain") {
    usageError(`unknown command "${command}" (expected "merge" or "explain")`);
  }

  const positional = [];
  let schemaPath = null;
  let outPath = null;
  let asJSON = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--schema") {
      schemaPath = rest[++i];
      if (!schemaPath) usageError("--schema needs a file path");
    } else if (arg === "--out") {
      if (command !== "merge") usageError("--out is only valid with the merge command");
      outPath = rest[++i];
      if (!outPath) usageError("--out needs a file path");
    } else if (arg === "--json") {
      asJSON = true;
    } else if (arg.startsWith("-")) {
      usageError(`unknown option "${arg}"`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2) {
    usageError(`${command} needs exactly two save files, got ${positional.length}`);
  }
  if (!schemaPath) usageError("--schema <schema.json> is required");

  let lib;
  try {
    lib = await import("../dist/index.js");
  } catch {
    console.error(
      "error: built library not found (dist/index.js). Run `npm run build` first.",
    );
    process.exit(1);
  }

  const schemaJSON = readJSON(schemaPath, "schema");
  const a = readJSON(positional[0], "save");
  const b = readJSON(positional[1], "save");

  let result;
  try {
    const schema = lib.schemaFromJSON(schemaJSON);
    result = lib.explainMerge(schema, a, b);
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exit(1);
  }

  if (command === "merge") {
    const text = JSON.stringify(result.merged, null, 2);
    if (outPath) {
      try {
        writeFileSync(outPath, text + "\n", "utf8");
      } catch (err) {
        console.error(`error: cannot write "${outPath}": ${err.message}`);
        process.exit(1);
      }
      console.error(`merged save written to ${outPath}`);
    } else {
      console.log(text);
    }
    return;
  }

  // explain
  if (asJSON) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Merge explanation (${positional[0]} vs ${positional[1]}):`);
    console.log(lib.formatExplanation(result.decisions));
    console.log("\nMerged save:");
    console.log(JSON.stringify(result.merged, null, 2));
  }
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`error: ${err && err.message ? err.message : err}`);
  process.exit(1);
});
