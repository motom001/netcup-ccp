/**
 * Can the panel keep its data in DATA_DIR? Checked once at start. If not, the panel does not crash in a loop: it
 * starts ephemeral, logs the cause, and the overview names it with the remedy (red notice).
 */
import { constants } from "node:fs";
import { access, mkdir, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface StorageProblem {
  readonly dir: string;
  /** e.g. EACCES, EROFS */
  readonly code: string;
  /** Who the panel runs as, e.g. "1000:1000". */
  readonly user: string;
  /** Who owns the folder, e.g. "1026:100"; `null` when it cannot be seen. */
  readonly owner: string | null;
}

const who = () =>
  typeof process.getuid === "function" ? `${process.getuid()}:${process.getgid?.() ?? "?"}` : "?";

export async function checkDataDir(dir: string): Promise<StorageProblem | null> {
  let owner: string | null = null;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const s = await stat(dir);
    owner = `${s.uid}:${s.gid}`;
    const probe = join(dir, `.write-probe-${process.pid}`);
    await writeFile(probe, "");
    await unlink(probe);
    const file = join(dir, "accounts.json");
    try {
      await access(file, constants.F_OK);
    } catch {
      return null; // not there yet: fine
    }
    await access(file, constants.R_OK | constants.W_OK);
    return null;
  } catch (error) {
    return { dir, code: (error as NodeJS.ErrnoException).code ?? "ERROR", user: who(), owner };
  }
}

/** What the log says, with the remedy. */
export function describeProblem(p: StorageProblem): string[] {
  const [uid, gid] = p.user.split(":");
  const lines = [
    `DATA_DIR ${p.dir} cannot be used (${p.code}): the panel runs as user ${p.user}` +
      (p.owner ? `, the folder belongs to ${p.owner}.` : "."),
    "The panel starts ephemeral: what you set up in it is lost on restart.",
  ];
  if (p.code === "EROFS") {
    lines.push("Remedy: mount the folder writable (remove :ro).");
  } else {
    if (p.owner && !p.owner.startsWith("0:")) {
      const [ou, og] = p.owner.split(":");
      lines.push(
        `Remedy 1: leave PUID/PGID and "user:" (--user) out, so the container runs as the owner, or set PUID=${ou} and PGID=${og}; then restart it.`,
      );
    }
    lines.push(
      `Remedy 2: on the host, give the folder to the panel: sudo chown -R ${uid}:${gid} <folder>.`,
    );
  }
  return lines;
}
