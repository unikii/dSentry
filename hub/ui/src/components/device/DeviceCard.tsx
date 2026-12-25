import { Archive, ArchiveRestore, CalendarDays, Server } from "lucide-react";
import type { DeviceResponse } from "@/client";
import { DeviceHealth } from "./DeviceHealth";
import { TagEditor } from "@/components/TagEditor";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useLanguage } from "@/context/lang-context";
import { saveDeviceTags } from "@/lib/device-tags";
import { deviceTypeMeta } from "@/lib/constants";
import { formatBytes, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DriveGlyph } from "./DriveGlyph";

interface DeviceCardProps {
  device: DeviceResponse;
  nodeName?: string;
  onOpen: (device: DeviceResponse) => void;
  onChanged: (device: DeviceResponse) => void;
  onArchive: (d: DeviceResponse) => void;
  archiving: boolean;
}

function DataField({
  label,
  value,
  mono,
  title,
  icon,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
  title?: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <p className="mono-label text-muted-foreground mb-1 flex items-center gap-1">
        {icon}
        {label}
      </p>
      <p className={cn("truncate text-[13px] leading-snug", mono && "font-mono text-xs")} title={title}>
        {value}
      </p>
    </div>
  );
}

export function DeviceCard({ device, nodeName, onOpen, onChanged, onArchive, archiving }: DeviceCardProps) {
  const { t } = useLanguage();
  const meta = deviceTypeMeta(device.device_type);
  const hasEvent = !!device.last_event_at;

  const saveTags = async (tags: string[]) => {
    await saveDeviceTags(device.id, tags, onChanged, t("device.tagsFailed"));
  };

  return (
    <article
      role="button"
      tabIndex={0}
      onClick={() => onOpen(device)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        const el = e.target as HTMLElement | null;
        if (el && el !== e.currentTarget && el.closest?.("input, textarea, select, button, a")) return;
        if (e.key === " ") e.preventDefault();
        onOpen(device);
      }}
      className={cn(
        "panel panel-hover group relative flex cursor-pointer flex-col overflow-hidden",
        hasEvent && "border-destructive/35",
        device.archived && "opacity-60",
      )}
    >
      <div className="relative flex flex-1 flex-col gap-4 p-5">
        <div className="flex items-start gap-3">
          <span className={cn("relative flex size-11 shrink-0 items-center justify-center rounded-xl border", meta.icon)}>
            <DriveGlyph className="size-6" />
          </span>

          <div className="min-w-0 flex-1 pt-0.5">
            <p className="font-display truncate text-[15px] leading-snug font-semibold tracking-[-0.015em]" title={device.model_name}>
              {device.model_name}
            </p>
            <div className="text-muted-foreground mt-1 flex min-w-0 items-center gap-1.5 text-[11px]">
              <span className="truncate">{device.vendor || device.vendor_guess || t("device.unknownVendor")}</span>
              <span className="bg-border size-0.5 shrink-0 rounded-full" />
              <span className="shrink-0 font-mono text-[10px] tracking-[0.12em] uppercase">{meta.label}</span>
            </div>
          </div>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={archiving}
                aria-label={device.archived ? t("device.unarchive") : t("device.archive")}
                className="text-muted-foreground hover:text-foreground -mt-1 -mr-1"
                onClick={(e) => {
                  e.stopPropagation();
                  onArchive(device);
                }}
              >
                {device.archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{device.archived ? t("device.unarchive") : t("device.archive")}</TooltipContent>
          </Tooltip>
        </div>

        <div className="grid grid-cols-2 gap-x-4 gap-y-3.5">
          <DataField label={t("device.capacity")} value={formatBytes(device.total_capacity_bytes)} />
          <DataField label={t("device.firmware")} value={device.firmware_version || "—"} mono />
          <DataField label={t("device.serial")} value={device.serial_number} mono title={device.serial_number} />
          <DataField
            label={t("device.node")}
            value={nodeName || "—"}
            title={nodeName}
            icon={<Server className="size-2.5" />}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
          <DeviceHealth device={device} />
          <span className="text-muted-foreground flex items-center gap-1 text-xs">
            <CalendarDays className="size-3" />
            {formatDate(device.reg_at)}
          </span>
        </div>

        <TagEditor
          tags={device.tags ?? []}
          onSave={saveTags}
          compact
        />
      </div>
    </article>
  );
}
