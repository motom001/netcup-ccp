/**
 * The Workbench areas of the panel, read by the browser and the server alike (no React here).
 * Each area's path under /workbench is also the id of its right (@basis-app/workbench).
 */
import type { AreaDefinition } from "@basis-app/workbench";

/** The panel's groups in their order: netcup itself, the customer accounts, the container. */
export const GROUPS = ["netcup", "accounts", "maintenance"] as const;

export const AREAS: readonly AreaDefinition[] = [
  { path: "dns", group: "netcup", middle: true, onTheGo: 1 },
  { path: "servers", group: "netcup", middle: true, onTheGo: 2 },
  { path: "hosting", group: "netcup" },
  { path: "netcup-accounts", group: "accounts", middle: true, counter: "accounts", onTheGo: 4 },
  { path: "checks", group: "maintenance", middle: true, onTheGo: 3 },
  { path: "container", group: "maintenance" },
];
