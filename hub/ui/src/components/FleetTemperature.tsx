import { useEffect, useId, useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Thermometer } from "lucide-react";
import { getFleetTemperatures, type TemperaturePoint } from "@/client";
import { Skeleton } from "@/components/ui/skeleton";
import { useLanguage } from "@/context/lang-context";
import { unwrap } from "@/lib/api";
import { cn } from "@/lib/utils";

const periods = ["24h", "7d", "30d"] as const;
type Period = typeof periods[number];
const series = [["average", "var(--chart-1)"], ["highest", "var(--chart-2)"]] as const;

export function FleetTemperature({ updated }: { updated: number }) {
  const { t, lang } = useLanguage();
  const gradientPrefix = useId();
  const [period, setPeriod] = useState<Period>("24h");
  const [points, setPoints] = useState<TemperaturePoint[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    unwrap(getFleetTemperatures({ query: { period }, signal })).then(items => {
      if (signal.aborted) return;
      setPoints(items);
      setFailed(false);
    }).catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [period, updated, retry]);

  const date = new Intl.DateTimeFormat(lang, period === "24h"
    ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
    : { month: "short", day: "numeric" });
  const tick = { fontSize: 11, fill: "var(--muted-foreground)" };
  const count = points?.filter(p => p.average !== null).length ?? 0;
  return (
    <section className="panel flex min-w-0 flex-col p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title">{t("overview.temperatures")}</h2>
        <div className="bg-secondary flex rounded-lg p-0.5">
          {periods.map(p => (
            <button key={p} type="button" className={cn("text-muted-foreground rounded-md px-3 py-1 text-xs font-medium", p === period && "bg-card text-foreground shadow-xs")}
              aria-pressed={p === period} onClick={() => { if (period !== p) { setPoints(undefined); setFailed(false); setPeriod(p); } }}>{p}</button>
          ))}
        </div>
      </div>
      <div className="text-muted-foreground mt-3 flex gap-5 text-xs">
        {series.map(([key, color]) => <span className="flex items-center gap-1.5" key={key}>
          <span style={{ background: color }} className="h-[3px] w-4 rounded-full" />{t(`overview.${key}`)}
        </span>)}
      </div>
      <div className="mt-5 h-44 min-w-0">
        {failed || (points && !count) ? (
          <div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-2 text-sm">
            <Thermometer className="size-6" />{t(failed ? "overview.tempFailed" : "overview.noTemp")}
            {failed && <button type="button" className="small-link" onClick={() => { setFailed(false); setPoints(undefined); setRetry(n => n + 1); }}>{t("common.retry")}</button>}
          </div>
        ) : !points ? <Skeleton className="h-full" /> : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points} margin={{ top: 8, bottom: 0, left: 0, right: 8 }}>
              <defs>
                {series.map(([key, color]) => <linearGradient key={key} id={`${gradientPrefix}-${key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor={color} stopOpacity={key === "average" ? .2 : .09} />
                  <stop offset="1" stopColor={color} stopOpacity={0} />
                </linearGradient>)}
              </defs>
              <CartesianGrid strokeDasharray="3 4" vertical={false} stroke="var(--border)" />
              <XAxis dataKey="time" tickFormatter={time => date.format(time * 1000)} minTickGap={32}
                tick={tick} axisLine={false} tickLine={false} tickMargin={10} />
              <YAxis width={42} domain={["auto", "auto"]} tick={tick} tickFormatter={n => n + "°C"}
                tickLine={false} axisLine={false} />
              <Tooltip labelFormatter={ts => new Date(Number(ts) * 1000).toLocaleString(lang)}
                contentStyle={{ background: "var(--card)", borderColor: "var(--border)", borderRadius: 10, fontSize: 12 }} />
              {series.map(([key, color]) => <Area key={key} dataKey={key} name={t(`overview.${key}`)} type="monotone"
                isAnimationActive={false} stroke={color} strokeWidth={2.2} fillOpacity={1} fill={`url(#${gradientPrefix}-${key})`} unit=" °C"
                dot={count < 10 || points.some(p => p.average === null) ? { r: 2, fill: color, strokeWidth: 0 } : false} />)}
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}
