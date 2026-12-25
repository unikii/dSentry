import { Archive, ArchiveRestore, ChevronRight, HardDrive, MemoryStick } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import type { DeviceResponse, NodeResponse } from "@/client";
import { DeviceHealth } from "./DeviceHealth";
import { useLanguage } from "@/context/lang-context";
import { deviceTypeMeta } from "@/lib/constants";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";

interface DeviceListProps {
  devices: DeviceResponse[];
  hosts: Map<number, NodeResponse>;
  onArchive?: (device: DeviceResponse) => void;
  busy?: number;
}

export function DeviceList({ devices, hosts, onArchive, busy }: DeviceListProps) {
  const { t } = useLanguage();
  const location = useLocation();
  return (
    <div className="@container">
      <table className="w-full table-fixed text-left text-[13px]">
        <thead className="text-muted-foreground bg-background/80 text-xs [&_th]:py-3 [&_th]:font-medium">
          <tr>
            <th className="pl-4 @[480px]:pl-6">{t("device.device")}</th>
            <th className="hidden w-[22%] @[550px]:table-cell">{t("device.node")}</th>
            <th className="hidden w-[16%] @[465px]:table-cell">{t("device.capacity")}</th>
            {onArchive && <th className="hidden w-[18%] @[900px]:table-cell">{t("detail.tags")}</th>}
            <th className="w-[102px] @[520px]:w-30">{t("devices.status")}</th>
            <th className={onArchive ? "w-11" : "w-7"} />
          </tr>
        </thead>
        <tbody className="divide-y">
          {devices.map(d => {
            const node = hosts.get(d.id);
            const name = d.model_name || d.device_name || `#${d.id}`;
            const type = deviceTypeMeta(d.device_type);
            const Icon = d.device_type === "nvme" ? MemoryStick : HardDrive;
            const archiveLabel = t(d.archived ? "device.unarchive" : "device.archive");
            return (
              <tr key={d.id} className="hover:bg-secondary/45 relative transition-colors">
                <td className="py-3 pr-3 pl-4 @[480px]:pl-6">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className={cn("hidden size-9 shrink-0 place-items-center rounded-lg @[360px]:grid", type.icon)}>
                      <Icon className="size-[19px]" />
                    </span>
                    <div className="min-w-0">
                      <Link className="block truncate font-semibold after:absolute after:inset-0" title={name} to={`/devices/${d.id}`}
                        state={{ from: location.pathname + location.search, nodeName: node?.hostname }}>
                        {name}
                      </Link>
                      <p className="text-muted-foreground mt-0.5 truncate text-xs" title={d.serial_number}>
                        {type.label}
                        <span className="@[465px]:hidden"> · {formatBytes(d.total_capacity_bytes)}</span>
                        <span className="hidden @[465px]:inline"> · {d.serial_number || d.device_name || "—"}</span>
                      </p>
                      {node && <p className="text-muted-foreground mt-0.5 truncate text-xs @[550px]:hidden">{node.hostname}</p>}
                    </div>
                  </div>
                </td>
                <td className="hidden truncate pr-2 @[550px]:table-cell" title={node?.hostname ?? ""}>{node?.hostname || "—"}</td>
                <td className="hidden @[465px]:table-cell">{formatBytes(d.total_capacity_bytes)}</td>
                {onArchive && <td className="hidden truncate pr-3 @[900px]:table-cell" title={d.tags?.join(", ")}>{d.tags?.join(", ") || "—"}</td>}
                <td><DeviceHealth device={d} /></td>
                <td>{onArchive ?
                  <Button className="relative" size="icon-sm" variant="ghost" title={archiveLabel} aria-label={archiveLabel}
                    disabled={busy !== undefined} onClick={() => onArchive(d)}>
                    {d.archived ? <ArchiveRestore /> : <Archive />}
                  </Button> : <ChevronRight className="text-muted-foreground size-4" />}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
