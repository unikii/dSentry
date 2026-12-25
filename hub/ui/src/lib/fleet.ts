import { listNodes, type DeviceResponse, type NodeResponse } from "@/client";
import { unwrap } from "@/lib/api";
import { smartState } from "@/lib/constants";
import { parseUTC } from "@/lib/format";

export const healthCategories = ["healthy", "warning", "critical", "unknown"] as const;
export type Health = (typeof healthCategories)[number];
export type HealthFilter = Health | "attention";

export const healthColors: Record<Health, string> = {
  healthy: "#18ad85",
  warning: "#f5a524",
  critical: "#eb5364",
  unknown: "#99aac0",
};

export function deviceHealth(device: Pick<DeviceResponse, "smart_status" | "smart_enabled" | "smart_available" | "threshold_status">): Health {
  if (device.smart_status === 1 || device.threshold_status === 2) return "critical";
  if (device.threshold_status === 1) return "warning";
  return smartState(device) === "passed" ? "healthy" : "unknown";
}

export async function loadNodes(signal?: AbortSignal) {
  const nodes: NodeResponse[] = [];
  for (let pnum = 1; ; pnum++) {
    const page = await unwrap(listNodes({ query: { plimit: 200, pnum }, signal }));
    nodes.push(...page.items);
    if (pnum >= page.pages) return nodes;
  }
}

// A disk can move between nodes. Prefer its most recent reporter.
export function deviceHosts(nodes: NodeResponse[]) {
  const hosts = new Map<number, NodeResponse>();
  for (const node of nodes) {
    for (const id of node.last_device_push ?? []) {
      const previous = hosts.get(id);
      if (!previous || (parseUTC(node.last_metrics_push)?.getTime() ?? 0) > (parseUTC(previous.last_metrics_push)?.getTime() ?? 0)) {
        hosts.set(id, node);
      }
    }
  }
  return hosts;
}
