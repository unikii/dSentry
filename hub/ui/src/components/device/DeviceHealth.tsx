import { BellDot } from "lucide-react";
import type { DeviceResponse } from "@/client";
import { useLanguage } from "@/context/lang-context";
import { deviceHealth } from "@/lib/fleet";
import { cn } from "@/lib/utils";

const tones = {
  healthy: "bg-success/9 text-success",
  warning: "bg-warning/10 text-warning",
  critical: "bg-destructive/10 text-destructive",
  unknown: "bg-secondary text-muted-foreground",
};

export function DeviceHealth({ device }: { device: DeviceResponse }) {
  const { t } = useLanguage();
  const health = deviceHealth(device);
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap", tones[health])}>
        <span className="status-dot" />{t(`health.${health}`)}
      </span>
      {device.last_event_at && <span title={t("smart.eventRecorded")}><BellDot className="text-destructive size-4" aria-label={t("smart.eventRecorded")} /></span>}
    </span>
  );
}
