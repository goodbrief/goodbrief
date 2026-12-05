import { parseArgs } from "node:util";
import { open } from "node:fs/promises";
import { runOperatorCopy } from "../../api/src/adapterEngine/copyRecords.js";

try {
  const { positionals: [mode, owner, binding, file, ...extra], values } = parseArgs({
    allowPositionals: true, options: { "max-rows": { type: "string" } },
  });
  const limit = values["max-rows"];
  if (limit !== undefined && !/^[1-9]\d*$/.test(limit)) throw new Error("Invalid copy ceiling");
  if ((mode !== "dry-run" && mode !== "apply" && mode !== "rollback") || !owner || !binding || extra.length ||
      (mode === "rollback" ? !!file : !file)) throw new Error("Invalid arguments");
  let mapping: unknown;
  if (file) {
    const handle = await open(file, "r");
    try {
      const buffer = Buffer.alloc(16385);
      const { bytesRead } = await handle.read(buffer);
      if (bytesRead === buffer.length) throw new Error("Mapping exceeds limit");
      mapping = JSON.parse(buffer.toString("utf8", 0, bytesRead));
    } finally { await handle.close(); }
  }
  console.log(JSON.stringify(await runOperatorCopy(owner, binding, mode, mapping, limit === undefined ? undefined : Number(limit))));
} catch {
  // Database and parser errors may contain source data or connection details.
  console.error("Copy failed. Verify mode, owner, binding, mapping, source data and database permissions.");
  process.exitCode = 1;
}
