// Klang einfrieren: die aufgezeichneten Aufrufe an die Audio-API müssen mit der Referenz übereinstimmen.
// Bewusste Änderung am Klang: UPDATE_GOLDEN=1 node tests/js/audio.test.js, dann die Referenz mitcommitten.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { test } from "node:test";
import { trace } from "./audio-trace.js";

const GOLDEN = path.join(import.meta.dirname, "audio.golden.txt.gz");

test("Klang unverändert", async () => {
  const got = await trace();
  if (process.env.UPDATE_GOLDEN || !fs.existsSync(GOLDEN)) { fs.writeFileSync(GOLDEN, gzipSync(got, { level: 9 })); return; }
  const want = gunzipSync(fs.readFileSync(GOLDEN)).toString();
  if (got !== want) {
    const a = want.split("\n"), b = got.split("\n");
    const i = a.findIndex((l, k) => l !== b[k]);
    assert.fail(`Aufzeichnung weicht in Zeile ${i + 1} ab\n  Referenz: ${a[i]}\n  Jetzt:    ${b[i]}`);
  }
});
