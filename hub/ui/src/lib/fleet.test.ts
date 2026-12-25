import { describe, expect, it } from "vitest";
import type { NodeResponse } from "@/client";
import { deviceHealth, deviceHosts } from "./fleet";

describe("device status", () => {
  const drive = { smart_status: 0, threshold_status: 0, smart_available: true, smart_enabled: true };

  it("prioritizes failures and thresholds over a passing status", () => {
    expect(deviceHealth(drive)).toBe("healthy");
    expect(deviceHealth({ ...drive, threshold_status: 1 })).toBe("warning");
    expect(deviceHealth({ ...drive, threshold_status: 2 })).toBe("critical");
    expect(deviceHealth({ ...drive, threshold_status: 1, smart_status: 1 })).toBe("critical");
  });

  it("does not count disabled or missing SMART results as healthy", () => {
    expect(deviceHealth({ ...drive, smart_enabled: false })).toBe("unknown");
    expect(deviceHealth({ ...drive, smart_status: null })).toBe("unknown");
  });
});

describe("node association", () => {
  it("uses the most recent reporting node when a drive moves", () => {
    const first = { id: 1, last_device_push: [1, 2], last_metrics_push: "2026-09-01 12:00:00" } as NodeResponse;
    const second = { id: 2, last_device_push: [2], last_metrics_push: "2026-09-02T12:00:00Z" } as NodeResponse;
    const third = { id: 3, last_device_push: [2], last_metrics_push: null } as NodeResponse;
    expect(deviceHosts([third, first, second]).get(2)).toBe(second);
    expect(deviceHosts([second, first, third]).get(2)).toBe(second);
    expect(deviceHosts([second, first, third]).get(1)).toBe(first);
  });
});
