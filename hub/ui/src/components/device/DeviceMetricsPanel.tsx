import { useEffect, useMemo, useState } from "react";
import { ChartColumn } from "lucide-react";
import { getDeviceMetrics } from "@/client";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { unwrap } from "@/lib/api";
import { getCurrentLocale, tStatic } from "@/i18n";
import { useLanguage, type MessageKey } from "@/context/lang-context";
import { formatBytes, formatDateTime, formatSpeed } from "@/lib/format";
import {
  METRIC_FIELDS,
  RANGE_DAYS,
  RANGE_PERIOD,
  USAGE_LOOKBACK_DAYS,
  USAGE_RANGES,
  formatAxisValue,
  formatMetricValue,
  formatSiMetricValue,
  isChartable,
  metricLabel,
  metricUnit,
  sampleTime,
  type ChartRange,
  type MetricSample,
  type MetricsQueryResult,
  type UsageRange,
} from "@/lib/metrics";
import { toastError } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { MetricChart, type ChartPoint } from "./MetricChart";
import { RangeTabs } from "./RangeTabs";

interface DeviceMetricsPanelProps {
  deviceId: number;
  pushInterval?: number;
}

const MS_PER_DAY = 86_400_000;

function toNum(v: unknown): number | null {
  // The API can return null for a field that was absent from a sample. Number(null)
  // is 0, which would draw a false zero on the chart instead of a gap.
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function labelFor(t: number, range: ChartRange): string {
  const d = new Date(t);
  const locale = getCurrentLocale();
  if (range === "day") return d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  if (range === "year") return d.toLocaleDateString(locale, { month: "short", year: "2-digit" });
  return d.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

function fullLabelFor(t: number): string {
  return new Date(t).toLocaleString(getCurrentLocale(), { dateStyle: "medium", timeStyle: "short" });
}

function usageLabelFor(t: number, range: UsageRange): string {
  const d = new Date(t);
  const locale = getCurrentLocale();
  if (range === "hour") return d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  if (range === "year") return d.toLocaleDateString(locale, { year: "numeric" });
  if (range === "month") return d.toLocaleDateString(locale, { month: "short", year: "2-digit" });
  return d.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

/** Turn cumulative counter samples into per-bucket average speeds. */
function toSpeedPoints(samples: MetricSample[], field: string, range: ChartRange): ChartPoint[] {
  const cutoff = Date.now() - RANGE_DAYS[range] * MS_PER_DAY;
  const pts = samples
    .map((s) => ({ t: sampleTime(s), v: toNum(s[field]) }))
    .filter((p): p is { t: number; v: number } => p.v !== null && p.t >= cutoff)
    .sort((a, b) => a.t - b.t);

  const out: ChartPoint[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dt = (pts[i].t - pts[i - 1].t) / 1000;
    const dv = pts[i].v - pts[i - 1].v;
    if (dt <= 0 || dv < 0) continue; // skip counter resets
    out.push({ label: labelFor(pts[i].t, range), fullLabel: fullLabelFor(pts[i].t), value: dv / dt });
  }
  return out;
}

function toValuePoints(samples: MetricSample[], field: string, range: ChartRange): ChartPoint[] {
  return samplesToPoints(samples, field, Date.now() - RANGE_DAYS[range] * MS_PER_DAY, (t) => ({
    label: labelFor(t, range),
    fullLabel: fullLabelFor(t),
  }));
}

function toUsagePoints(samples: MetricSample[], field: string, range: UsageRange): ChartPoint[] {
  return samplesToPoints(samples, field, Date.now() - USAGE_LOOKBACK_DAYS[range] * MS_PER_DAY, (t) => ({
    label: usageLabelFor(t, range),
    fullLabel: fullLabelFor(t),
  }));
}

function samplesToPoints(
  samples: MetricSample[],
  field: string,
  cutoff: number,
  label: (t: number) => { label: string; fullLabel: string },
): ChartPoint[] {
  return samples
    .map((s) => ({ t: sampleTime(s), v: toNum(s[field]) }))
    .filter((p): p is { t: number; v: number } => p.v !== null && p.t >= cutoff)
    .sort((a, b) => a.t - b.t)
    .map((p) => ({ ...label(p.t), value: p.v }));
}

const USAGE_UNIT_KEYS: Record<UsageRange, MessageKey> = {
  hour: "metrics.unitHour",
  day: "metrics.unitDay",
  week: "metrics.unitWeek",
  month: "metrics.unitMonth",
  year: "metrics.unitYear",
};

const USAGE_TAB_KEYS: Record<UsageRange, MessageKey> = {
  hour: "ranges.hour",
  day: "ranges.day",
  week: "ranges.week",
  month: "ranges.month",
  year: "ranges.year",
};

export function DeviceMetricsPanel({ deviceId, pushInterval }: DeviceMetricsPanelProps) {
  const { t, lang } = useLanguage();
  const [latest, setLatest] = useState<MetricSample | null>(null);
  const [latestFailed, setLatestFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loadingLatest, setLoadingLatest] = useState(true);

  const [speedRange, setSpeedRange] = useState<ChartRange>("day");
  const [speedRaw, setSpeedRaw] = useState<{ write: MetricSample[]; read: MetricSample[] } | null>(null);
  const [speedFailed, setSpeedFailed] = useState(false);
  const [speedRetry, setSpeedRetry] = useState(0);
  const [loadingSpeeds, setLoadingSpeeds] = useState(false);

  const [usageRange, setUsageRange] = useState<UsageRange>("day");
  const [usageRaw, setUsageRaw] = useState<MetricSample[] | null>(null);
  const [usageFailed, setUsageFailed] = useState(false);
  const [usageRetry, setUsageRetry] = useState(0);
  const [loadingUsage, setLoadingUsage] = useState(false);
  const [throughputOpen, setThroughputOpen] = useState(false);

  const [historyMetric, setHistoryMetric] = useState<string | null>(null);
  const [historyRange, setHistoryRange] = useState<ChartRange>("month");
  const [historyRaw, setHistoryRaw] = useState<MetricSample[]>([]);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [historyRetry, setHistoryRetry] = useState(0);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const hasWrite = useMemo(() => !!latest && latest.total_bytes_written != null, [latest]);
  const hasRead = useMemo(() => !!latest && latest.total_bytes_read != null, [latest]);
  const hasTotals = hasWrite || hasRead;
  const hourlyUsageEnabled = pushInterval != null && pushInterval <= 10;

  useEffect(() => {
    if (!hourlyUsageEnabled && usageRange === "hour") setUsageRange("day");
  }, [hourlyUsageEnabled, usageRange]);

  /* ---- latest sample (and reset per-device chart state) ---- */
  useEffect(() => {
    let cancelled = false;
    setLoadingLatest(true);
    setLatestFailed(false);
    setLatest(null);
    setSpeedRaw(null);
    setUsageRaw(null);
    setHistoryMetric(null);
    setHistoryRaw([]);
    setThroughputOpen(false);
    unwrap<MetricsQueryResult>(getDeviceMetrics({ path: { device_id: deviceId }, query: { period: "latest" } }))
      .then((res) => {
        if (!cancelled) setLatest(res.items?.[0] ?? null);
      })
      .catch((e) => {
        if (!cancelled) {
          setLatestFailed(true);
          toastError(e, tStatic("metrics.failedLatest"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingLatest(false);
      });
    return () => {
      cancelled = true;
    };
  }, [deviceId, retry]);

  /* ---- speed series (computed from cumulative totals) ---- */
  useEffect(() => {
    if (!throughputOpen || !hasTotals) return;
    let cancelled = false;
    setSpeedRaw(null);
    setSpeedFailed(false);
    setLoadingSpeeds(true);
    const period = RANGE_PERIOD[speedRange];
    const q = (metric: string) =>
      unwrap<MetricsQueryResult>(getDeviceMetrics({ path: { device_id: deviceId }, query: { period, metric } }));
    const writeRequest = hasWrite ? q("total_bytes_written") : Promise.resolve(null);
    const readRequest = hasRead ? q("total_bytes_read") : Promise.resolve(null);
    Promise.all([writeRequest, readRequest])
      .then(([write, read]) => {
        if (cancelled) return;
        setSpeedRaw({
          write: write?.items ?? [],
          read: read?.items ?? [],
        });
      })
      .catch((e) => {
        if (!cancelled) {
          setSpeedFailed(true);
          toastError(e, tStatic("metrics.failedSpeed"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSpeeds(false);
      });
    return () => {
      cancelled = true;
    };
  }, [deviceId, speedRange, throughputOpen, hasTotals, hasWrite, hasRead, speedRetry]);

  /* ---- per-period I/O usage (computed from cumulative counters in the API) ---- */
  const effectiveUsageRange: UsageRange = usageRange === "hour" && !hourlyUsageEnabled ? "day" : usageRange;
  useEffect(() => {
    if (!hasTotals) return;
    let cancelled = false;
    setUsageRaw(null);
    setUsageFailed(false);
    setLoadingUsage(true);
    unwrap<MetricsQueryResult>(
      getDeviceMetrics({
        path: { device_id: deviceId },
        query: { period: effectiveUsageRange, metric: "io_usage" },
      }),
    )
      .then((res) => {
        if (!cancelled) setUsageRaw(res.items ?? []);
      })
      .catch((e) => {
        if (!cancelled) {
          setUsageFailed(true);
          toastError(e, tStatic("metrics.failedUsage"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingUsage(false);
      });
    return () => {
      cancelled = true;
    };
  }, [deviceId, effectiveUsageRange, hasTotals, usageRetry]);

  /* ---- single-metric history ---- */
  useEffect(() => {
    if (!historyMetric) return;
    let cancelled = false;
    setHistoryRaw([]);
    setHistoryFailed(false);
    setLoadingHistory(true);
    unwrap<MetricsQueryResult>(
      getDeviceMetrics({
        path: { device_id: deviceId },
        query: { period: RANGE_PERIOD[historyRange], metric: historyMetric },
      }),
    )
      .then((res) => {
        if (!cancelled) setHistoryRaw(res.items ?? []);
      })
      .catch((e) => {
        if (!cancelled) {
          setHistoryFailed(true);
          toastError(e, tStatic("metrics.failedHistory"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false);
      });
    return () => {
      cancelled = true;
    };
  }, [deviceId, historyMetric, historyRange, historyRetry]);

  const speeds = useMemo(() => {
    void lang;
    if (!speedRaw) return null;
    return {
      write: hasWrite ? toSpeedPoints(speedRaw.write, "total_bytes_written", speedRange) : [],
      read: hasRead ? toSpeedPoints(speedRaw.read, "total_bytes_read", speedRange) : [],
    };
  }, [speedRaw, speedRange, hasWrite, hasRead, lang]);

  const usage = useMemo(() => {
    void lang;
    if (!usageRaw) return null;
    return {
      write: hasWrite ? toUsagePoints(usageRaw, "data_written", usageRange) : [],
      read: hasRead ? toUsagePoints(usageRaw, "data_read", usageRange) : [],
    };
  }, [usageRaw, usageRange, hasWrite, hasRead, lang]);

  const history = useMemo(() => {
    void lang;
    if (!historyMetric) return [];
    return toValuePoints(historyRaw, historyMetric, historyRange);
  }, [historyRaw, historyMetric, historyRange, lang]);

  const visibleMetrics = useMemo(() => {
    if (!latest) return [];
    return METRIC_FIELDS.filter((f) => latest[f.name] !== null && latest[f.name] !== undefined);
  }, [latest]);

  const usageTabs = USAGE_RANGES.filter((range) => range !== "hour" || hourlyUsageEnabled).map((value) => ({
    value,
    label: t(USAGE_TAB_KEYS[value]),
  }));

  return (
    <div className="flex flex-col gap-5">
      {/* -------- latest values -------- */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <p className="section-title flex items-center gap-2">
            {t("metrics.latest")}
          </p>
          {latest?.time && (
            <span className="text-muted-foreground text-xs" title={sampleTime(latest) > 0 ? fullLabelFor(sampleTime(latest)) : undefined}>
              {formatDateTime(latest.time)}
            </span>
          )}
        </div>
      </div>

      {loadingLatest ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-[86px]" />
          ))}
        </div>
      ) : latestFailed ? (
        <div className="panel text-muted-foreground flex flex-col items-center gap-4 p-10 text-sm">
          {t("metrics.failedLatest")}
          <Button variant="outline" onClick={() => setRetry(n => n + 1)}>{t("common.retry")}</Button>
        </div>
      ) : visibleMetrics.length === 0 ? (
        <div className="border-border/55 bg-card/25 text-muted-foreground rounded-2xl border border-dashed py-12 text-center text-[13px]">
          {t("metrics.noMetrics")}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
          {visibleMetrics.map((f) => {
            const raw = toNum(latest?.[f.name]);
            const chartable = isChartable(f.name);
            return (
              <div key={f.name} className={cn("panel relative p-3 sm:p-4", chartable && "panel-hover")} title={f.description}>
                <div className="flex items-start justify-between gap-2">
                  <p className="text-muted-foreground text-xs">{f.label}</p>
                  {chartable && (
                    <button
                      type="button"
                      aria-label={t("metrics.showHistory", { name: f.label })}
                      title={t("metrics.showHistory", { name: f.label })}
                      className="text-muted-foreground hover:text-primary hover:bg-primary/10 -mt-1 -mr-1 rounded-md p-1 transition-colors"
                      onClick={() => setHistoryMetric(f.name)}
                    >
                      <ChartColumn className="size-4" />
                    </button>
                  )}
                </div>
                <p className="mt-1.5 break-words text-lg font-semibold tracking-tight">{formatMetricValue(f.name, raw)}</p>
                {metricUnit(f.name) === "bytes" && raw != null && (
                  <p className="text-muted-foreground mt-1 text-xs" title={t("metrics.siNote")}>{formatSiMetricValue(f.name, raw)}</p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* -------- per-period I/O usage -------- */}
      {!loadingLatest && hasTotals && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="section-title flex items-center gap-2">
              {t("metrics.dataTitle")}
            </p>
            <RangeTabs
              value={usageRange}
              onChange={setUsageRange}
              ranges={usageTabs}
            />
          </div>
          {usageFailed ? (
            <div className="panel text-muted-foreground flex flex-col items-center gap-3 p-8 text-sm">
              {t("metrics.failedUsage")}
              <Button variant="outline" size="sm" onClick={() => setUsageRetry(n => n + 1)}>{t("common.retry")}</Button>
            </div>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {hasWrite && (
                <MetricChart
                  title={t("metrics.dataWrittenPer", { unit: t(USAGE_UNIT_KEYS[effectiveUsageRange]) })}
                  data={usage?.write ?? []}
                  loading={loadingUsage}
                  color="var(--chart-1)"
                  formatValue={formatBytes}
                  formatAxis={(v) => formatBytes(v, 0)}
                />
              )}
              {hasRead && (
                <MetricChart
                  title={t("metrics.dataReadPer", { unit: t(USAGE_UNIT_KEYS[effectiveUsageRange]) })}
                  data={usage?.read ?? []}
                  loading={loadingUsage}
                  color="var(--chart-2)"
                  formatValue={formatBytes}
                  formatAxis={(v) => formatBytes(v, 0)}
                />
              )}
            </div>
          )}
        </div>
      )}

      {/* -------- optional throughput -------- */}
      {!loadingLatest && hasTotals && (
        <div className="flex flex-col gap-3">
          <Button variant="outline" size="sm" className="self-start" onClick={() => setThroughputOpen((open) => !open)}>
            <ChartColumn className="size-3.5" />
            {throughputOpen ? t("metrics.hideThroughput") : t("metrics.showThroughput")}
          </Button>
          {throughputOpen && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="section-title flex items-center gap-2">
                  <span className="bg-chart-2 size-1.5 rounded-full" /> {t("metrics.throughput")}
                </p>
                <RangeTabs value={speedRange} onChange={setSpeedRange} />
              </div>
              {speedFailed ? (
                <div className="panel text-muted-foreground flex flex-col items-center gap-3 p-8 text-sm">
                  {t("metrics.failedSpeed")}
                  <Button variant="outline" size="sm" onClick={() => setSpeedRetry(n => n + 1)}>{t("common.retry")}</Button>
                </div>
              ) : (
                <div className="grid gap-4 lg:grid-cols-2">
                  {hasWrite && (
                    <MetricChart
                      title={t("metrics.writeSpeed")}
                      data={speeds?.write ?? []}
                      loading={loadingSpeeds}
                      color="var(--chart-1)"
                      formatValue={formatSpeed}
                      formatAxis={(v) => `${formatBytes(v, 0)}/s`}
                    />
                  )}
                  {hasRead && (
                    <MetricChart
                      title={t("metrics.readSpeed")}
                      data={speeds?.read ?? []}
                      loading={loadingSpeeds}
                      color="var(--chart-2)"
                      formatValue={formatSpeed}
                      formatAxis={(v) => `${formatBytes(v, 0)}/s`}
                    />
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {historyMetric && (
        <Dialog open onOpenChange={open => { if (!open) setHistoryMetric(null); }}>
          <DialogContent aria-describedby={undefined} className="sm:max-w-2xl">
            <DialogTitle className="pr-6">{t("metrics.history", { name: metricLabel(historyMetric) })}</DialogTitle>
            <RangeTabs value={historyRange} onChange={setHistoryRange} />
            {historyFailed ? (
              <div className="panel text-muted-foreground flex flex-col items-center gap-3 p-8 text-sm">
                {t("metrics.failedHistory")}
                <Button variant="outline" size="sm" onClick={() => setHistoryRetry(n => n + 1)}>{t("common.retry")}</Button>
              </div>
            ) : (
              <MetricChart
                title={metricLabel(historyMetric)}
                data={history}
                loading={loadingHistory}
                color="var(--chart-3)"
                formatValue={(v) => formatMetricValue(historyMetric, v)}
                formatAxis={(v) => formatAxisValue(historyMetric, v)}
              />
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
