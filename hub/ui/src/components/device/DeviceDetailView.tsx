import { useLocation, useSearchParams } from "react-router-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, AlertTriangle, ArrowLeft, FileJson, Gauge, ListTree } from "lucide-react";
import { updateDevice, type DeviceResponse } from "@/client";
import { SmartBadge } from "@/components/SmartBadge";
import { TagEditor } from "@/components/TagEditor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { unwrap } from "@/lib/api";
import { useLanguage } from "@/context/lang-context";
import { tStatic } from "@/i18n";
import { saveDeviceTags } from "@/lib/device-tags";
import { deviceTypeMeta } from "@/lib/constants";
import { formatBytes, formatDateTime } from "@/lib/format";
import { toastError } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { DeviceEventsPanel } from "./DeviceEventsPanel";
import { DeviceMetricsPanel } from "./DeviceMetricsPanel";
import { DeviceRawsPanel } from "./DeviceRawsPanel";
import { DriveGlyph } from "./DriveGlyph";

interface DeviceDetailViewProps {
  device: DeviceResponse;
  nodeName?: string;
  pushInterval?: number;
  onBack: () => void;
  onChanged: (device: DeviceResponse) => void;
}

function KV({ k, v, mono, title }: { k: string; v: React.ReactNode; mono?: boolean; title?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border/40 py-2.5 last:border-b-0">
      <span className="mono-label text-muted-foreground shrink-0">{k}</span>
      <span
        className={cn("min-w-0 truncate text-right text-[13px]", mono && "font-mono text-[11px]")}
        title={title ?? (typeof v === "string" ? v : undefined)}
      >
        {v ?? "—"}
      </span>
    </div>
  );
}

function extLabel(key: string): string {
  return key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function extValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number" && (key.includes("size") || key.includes("tbw"))) return formatBytes(value);
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function DeviceDetailView({ device, nodeName, pushInterval, onBack, onChanged }: DeviceDetailViewProps) {
  const { t } = useLanguage();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const tab = ["overview", "events", "raws"].find(v => params.get("tab") === v) ?? "metrics";
  const from = location.state?.from;
  const backLabel = from === "/" ? t("nav.overview") : from === "/events" ? t("nav.events") : t("nav.devices");
  // Keep the critical banner visible during this visit even after acknowledging clear_last_event.
  const [bannerEventAt, setBannerEventAt] = useState<string | null>(device.last_event_at ?? null);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  useEffect(() => {
    setBannerEventAt(device.last_event_at ?? null);
  }, [device.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Acknowledge the critical-event highlight when the user opens the device.
  useEffect(() => {
    if (!device.last_event_at) return;
    setBannerEventAt(device.last_event_at);
    let cancelled = false;
    const id = device.id;
    unwrap(updateDevice({ path: { device_id: id }, body: { clear_last_event: true } }))
      .then((updated) => {
        if (!cancelled) onChangedRef.current(updated);
      })
      .catch((e) => {
        if (!cancelled) toastError(e, tStatic("detail.failedAck"));
      });
    return () => {
      cancelled = true;
    };
  }, [device.id, device.last_event_at]);

  const meta = deviceTypeMeta(device.device_type);
  const extEntries = useMemo(
    () => Object.entries(device.device_ext ?? {}).filter(([, v]) => v !== null && v !== undefined),
    [device.device_ext],
  );

  const saveTags = async (tags: string[]) => {
    await saveDeviceTags(device.id, tags, onChanged, t("device.tagsFailed"));
  };

  return (
    <div className="flex flex-col gap-5">
      <div>
        <Button variant="ghost" size="sm" className="-ml-2 mb-3" onClick={onBack}>
          <ArrowLeft />{backLabel}
        </Button>
        <section className="panel p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-3">
            <span className={cn("grid size-12 shrink-0 place-items-center rounded-xl", meta.icon)}>
              <DriveGlyph className="size-7" />
            </span>
            <div className="min-w-0 flex-1 basis-48">
              <h1 className="text-[22px] leading-tight font-semibold tracking-[-.035em] break-words sm:text-[26px]">
                {device.model_name || device.device_name || `#${device.id}`}
              </h1>
              <p className="text-muted-foreground mt-1 flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="outline" className={meta.badge}>{meta.label}</Badge>
                <span className="font-mono break-all">{device.serial_number}</span>
                {device.archived && <Badge variant="secondary">{t("devices.archived")}</Badge>}
              </p>
            </div>
            <SmartBadge device={device} showEvent={false} />
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-4 border-t pt-4 sm:grid-cols-4">
            {[
              [t("device.capacity"), formatBytes(device.total_capacity_bytes)],
              [t("device.node"), nodeName],
              [t("detail.path"), device.device_name],
              [t("device.firmware"), device.firmware_version],
            ].map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-muted-foreground text-xs">{label}</dt>
                <dd className="mt-1 truncate text-sm font-medium" title={value ?? undefined}>{value || "—"}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>

      {bannerEventAt && (
        <button onClick={() => setParams({ tab: "events" }, { replace: true, state: location.state })} className="text-left border-destructive/25 bg-destructive/[0.06] text-destructive relative flex items-center gap-3 overflow-hidden rounded-xl border px-3.5 py-2.5 text-[13px]">
          <span className="bg-destructive/10 text-destructive flex size-7 shrink-0 items-center justify-center rounded-lg">
            <AlertTriangle className="size-4" />
          </span>
          <span className="relative">{t("detail.criticalBanner", { when: formatDateTime(bannerEventAt) })}</span>
        </button>
      )}

      <Tabs value={tab} onValueChange={v => setParams(v === "metrics" ? {} : {tab: v}, { replace: true, state: location.state })}>
        <TabsList className="grid h-auto w-full grid-cols-2 gap-1 sm:flex sm:w-fit [&_button]:h-8">
          <TabsTrigger value="metrics">
            <Gauge className="size-3.5" /> {t("detail.tabMetrics")}
          </TabsTrigger>
          <TabsTrigger value="overview">
            <ListTree className="size-3.5" /> {t("detail.tabOverview")}
          </TabsTrigger>
          <TabsTrigger value="raws">
            <FileJson className="size-3.5" /> {t("detail.tabRaws")}
          </TabsTrigger>
          <TabsTrigger value="events">
            <Activity className="size-3.5" /> {t("detail.tabEvents")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="metrics" className="mt-2">
          <DeviceMetricsPanel deviceId={device.id} pushInterval={pushInterval} />
        </TabsContent>

        <TabsContent value="overview" className="mt-2">
          <div className="panel p-5 sm:p-6">
            <p className="mono-label text-primary/80 mb-2">{t("detail.tabOverview")}</p>
            <div className="grid gap-x-10 sm:grid-cols-2">
              <KV k={t("detail.model")} v={device.model_name} />
              <KV k={t("detail.serial")} v={device.serial_number} mono />
              <KV k={t("detail.path")} v={device.device_name} mono />
              <KV k={t("detail.vendor")} v={device.vendor || device.vendor_guess} />
              <KV k={t("detail.vendorGuess")} v={device.vendor_guess} />
              <KV k={t("detail.firmware")} v={device.firmware_version} mono />
              <KV k={t("detail.capacity")} v={formatBytes(device.total_capacity_bytes)} />
              <KV k={t("detail.deviceType")} v={meta.label} />
              <KV k={t("detail.protocol")} v={device.using_protocol} />
              <KV k={t("detail.smartAvailable")} v={device.smart_available === null ? "—" : device.smart_available ? t("common.yes") : t("common.no")} />
              <KV k={t("detail.smartEnabled")} v={device.smart_enabled === null ? "—" : device.smart_enabled ? t("common.yes") : t("common.no")} />
              <KV k={t("detail.registered")} v={formatDateTime(device.reg_at)} />
              <KV k={t("detail.deviceHash")} v={`${device.device_hash.slice(0, 16)}…`} mono title={device.device_hash} />
            </div>

            {extEntries.length > 0 && (
              <div className="mt-6 border-t border-border/50 pt-5">
                <p className="mono-label text-muted-foreground/70 mb-2">{t("detail.extDetails", { label: meta.label })}</p>
                <div className="grid gap-x-10 sm:grid-cols-2">
                  {extEntries.map(([k, v]) => (
                    <KV key={k} k={extLabel(k)} v={extValue(k, v)} mono={typeof v === "string" && v.length > 20} />
                  ))}
                </div>
              </div>
            )}

            <div className="mt-6 border-t border-border/50 pt-5">
              <p className="mono-label text-muted-foreground/70 mb-3">{t("detail.tags")}</p>
              <TagEditor tags={device.tags ?? []} onSave={saveTags} />
            </div>
          </div>
        </TabsContent>

        <TabsContent value="raws" className="mt-2">
          <div className="panel p-4 sm:p-5">
            <DeviceRawsPanel deviceId={device.id} />
          </div>
        </TabsContent>

        <TabsContent value="events" className="mt-2">
          <DeviceEventsPanel deviceId={device.id} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
