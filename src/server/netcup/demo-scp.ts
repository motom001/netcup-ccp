/**
 * The SCP of a demo account: its made-up servers, changed in memory. An action is a task that
 * finishes a few seconds later, like at netcup.
 */
import type { ServerAction, ServerView, TaskView } from "../../shared/types.ts";
import { ScpError } from "./scp.ts";

const TASK_MS = 4_000;

export class DemoScp {
  private servers: ServerView[];
  private readonly tasks = new Map<
    string,
    { at: number; serverId: string; action: ServerAction }
  >();
  private next = 1;
  private readonly clock: () => number;

  constructor(servers: readonly ServerView[], clock: () => number = Date.now) {
    this.servers = servers.map((s) => ({ ...s }));
    this.clock = clock;
  }

  private settle() {
    const now = this.clock();
    for (const [uuid, t] of this.tasks) {
      if (t.at + TASK_MS > now) continue;
      const on = t.action === "start" || t.action === "reset";
      this.servers = this.servers.map((s) =>
        s.id === t.serverId
          ? {
              ...s,
              state: on ? "running" : "stopped",
              stateRaw: on ? "RUNNING" : "SHUTOFF",
              uptimeSeconds: on ? 0 : null,
            }
          : s,
      );
      this.tasks.set(uuid, { ...t, at: Number.NEGATIVE_INFINITY });
    }
  }

  async list(): Promise<ServerView[]> {
    this.settle();
    return this.servers.map((s) => ({ ...s }));
  }

  async act(serverId: string, action: ServerAction): Promise<TaskView> {
    if (!this.servers.some((s) => s.id === serverId)) {
      throw new ScpError("error.notFound", "no such server", 404);
    }
    const uuid = `00000000-0000-4000-8000-${String(this.next++).padStart(12, "0")}`;
    this.tasks.set(uuid, { at: this.clock(), serverId, action });
    return { uuid, state: "RUNNING", done: false, failed: false, message: null };
  }

  async task(uuid: string): Promise<TaskView> {
    this.settle();
    const t = this.tasks.get(uuid);
    if (!t) throw new ScpError("error.notFound", "no such task", 404);
    const done = t.at === Number.NEGATIVE_INFINITY;
    return { uuid, state: done ? "FINISHED" : "RUNNING", done, failed: false, message: null };
  }
}
