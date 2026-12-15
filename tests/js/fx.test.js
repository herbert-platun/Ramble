// Effekte einfrieren (Canvas-, WebGL- und Element-Aufrufe aus fx.js). Neu aufnehmen: UPDATE_GOLDEN=1 node tests/js/fx.test.js
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { test } from "node:test";
import { trace } from "./fx-trace.js";

const GOLDEN = path.join(import.meta.dirname, "fx.golden.txt.gz");

test("Effekte unverändert", async () => {
  const got = await trace();
  if (process.env.UPDATE_GOLDEN || !fs.existsSync(GOLDEN)) { fs.writeFileSync(GOLDEN, gzipSync(got, { level: 9 })); return; }
  const want = gunzipSync(fs.readFileSync(GOLDEN)).toString();
  if (got !== want) {
    const a = want.split("\n"), b = got.split("\n");
    const i = a.findIndex((l, k) => l !== b[k]);
    assert.fail(`Aufzeichnung weicht in Zeile ${i + 1} ab\n  Referenz: ${a[i]}\n  Jetzt:    ${b[i]}`);
  }
});
