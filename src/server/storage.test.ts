import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDataDir, describeProblem } from "./storage.ts";

const root = typeof process.getuid === "function" && process.getuid() === 0;

describe("checkDataDir", () => {
  it("accepts a writable folder and creates a missing one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ccp-data-"));
    expect(await checkDataDir(dir)).toBeNull();
    expect(await checkDataDir(join(dir, "new", "deeper"))).toBeNull();
  });

  it.skipIf(root)("names a folder the panel cannot write to", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ccp-data-"));
    await chmod(dir, 0o500);
    const problem = await checkDataDir(dir);
    expect(problem?.code).toBe("EACCES");
    expect(problem?.owner).toMatch(/^\d+:\d+$/u);
    await chmod(dir, 0o700);
  });

  it.skipIf(root)("names an accounts file the panel cannot read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ccp-data-"));
    await writeFile(join(dir, "accounts.json"), "{}");
    await chmod(join(dir, "accounts.json"), 0o000);
    expect((await checkDataDir(dir))?.code).toBe("EACCES");
  });
});

describe("describeProblem", () => {
  it("offers PUID/PGID of the owner and chown", () => {
    const lines = describeProblem({
      dir: "/data",
      code: "EACCES",
      user: "1000:1000",
      owner: "1026:100",
    });
    expect(lines.join("\n")).toContain("PUID=1026 and PGID=100");
    expect(lines.join("\n")).toContain("sudo chown -R 1000:1000");
  });

  it("says to remove :ro on a read-only mount", () => {
    const lines = describeProblem({ dir: "/data", code: "EROFS", user: "1000:1000", owner: "0:0" });
    expect(lines.join("\n")).toContain(":ro");
  });
});
