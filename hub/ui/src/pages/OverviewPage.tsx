import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Activity, ArrowRight, Database, HardDrive, Plus, Server, TriangleAlert } from "lucide-react";
import { getDeviceSummary, listDevices, listEvents } from "@/client";
import { PageHeader } from "@/components/PageHeader";
import { HealthRing } from "@/components/HealthRing";
import { FleetTemperature } from "@/components/FleetTemperature";
import { DeviceList } from "@/components/device/DeviceList";
import { StatCard } from "@/components/StatCard";
import { RefreshButton } from "@/components/RefreshButton";
import { AddNodeDialog } from "@/components/nodes/AddNodeDialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/context/auth-context";
import { useEnvs } from "@/context/envs-context";
import { useLanguage } from "@/context/lang-context";
import { eventTypeLabel } from "@/lib/constants";
import { unwrap } from "@/lib/api";
import { loadNodes, deviceHosts } from "@/lib/fleet";
import { formatBytes, formatDateTime, formatRelative, isNodeOffline } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { EventIcon } from "@/components/EventItem";

async function fetchOverview(signal: AbortSignal) {
  const [summary, nodes, devices, events] = await Promise.all([
    unwrap(getDeviceSummary({ signal })),
    loadNodes(signal),
    unwrap(listDevices({ query: { plimit: 5, sort_by: "health" }, signal })),
    unwrap(listEvents({ query: { plimit: 5 }, signal })),
  ]);
  return { summary, nodes, devices: devices.items, events: events.items, updated: Date.now() };
}

function SectionHeader({ title, to }: { title: string; to: string }) {
  const { t } = useLanguage();
  return <div className="flex items-center justify-between gap-2 px-5 py-5 sm:px-6">
    <h2 className="section-title">{title}</h2>
    <Link className="small-link" to={to}>{t("overview.all")}<ArrowRight className="size-3.5" /></Link>
  </div>;
}

export function OverviewPage() {
  const { t, lang } = useLanguage();
  const { user } = useAuth();
  const { envs } = useEnvs();
  const [adding, setAdding] = useState(false);
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchOverview>>>();
  const [failed, setFailed] = useState(false);
  const current = useRef<AbortController | null>(null);
  const now = useNow();

  const refresh = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    try {
      const next = await fetchOverview(controller.signal);
      if (!controller.signal.aborted) {
        setData(next);
        setFailed(false);
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 60_000);
    return () => { clearInterval(timer); current.current?.abort(); };
  }, [refresh]);

  const limit = user?.node_limit ?? envs?.global_node_per_user ?? 20;
  const canAdd = data && data.nodes.length < limit;
  const summary = data?.summary;
  const online = data?.nodes.filter(n => !isNodeOffline(n.last_metrics_push, envs?.global_push_interval, now)).length;
  const updated = data && new Date(data.updated).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const add = (
    <Button onClick={() => setAdding(true)} disabled={!canAdd} title={!canAdd ? t("nodes.limitReached", {limit}) : undefined}>
      <Plus />{t("nodes.add")}
    </Button>
  );
  return (
    <>
      <PageHeader title={t("nav.overview")} description={updated && t("overview.updated", {time: updated})}>
        <RefreshButton onRefresh={refresh} />
        {data && (data.nodes.length > 0 || data.summary.total > 0) && add}
      </PageHeader>
      {failed && <div role="alert" className="bg-destructive/10 text-destructive mb-5 flex items-center justify-between gap-4 rounded-xl p-4 text-sm">
        {t("overview.failed")}<Button variant="outline" onClick={refresh}>{t("common.retry")}</Button>
      </div>}
      {!data || !summary ? (!failed && <Skeleton className="h-80" />) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4 xl:gap-5">
            <StatCard label={t("overview.devices")} value={summary.total} icon={HardDrive} tone="blue" to="/devices" />
            <StatCard label={t("devices.statNodesOnline")} icon={Server} tone="green" to="/nodes"
              value={<>{online}<span className="text-muted-foreground text-lg font-medium tracking-normal"> / {data.nodes.length}</span></>} />
            <StatCard label={t("overview.capacity")} value={formatBytes(summary.capacity_bytes)} icon={Database} tone="purple" to="/devices?sort=capacity_desc" />
            <StatCard label={t("devices.statAttention")} value={summary.warning + summary.critical} icon={TriangleAlert}
              tone={summary.critical ? "red" : "orange"} to="/devices?health=attention" />
          </div>

          {!summary.total ? (
            <section className="panel flex flex-col overflow-hidden md:flex-row">
              <div className="h-48 bg-[#d8efff] bg-[url(/storage.webp)] bg-contain bg-center bg-no-repeat md:h-auto md:w-2/5 dark:brightness-80" aria-hidden />
              <div className="flex flex-1 flex-col items-start justify-center p-6 sm:p-10 lg:py-16">
                <h2 className="text-2xl font-semibold">{t(data.nodes.length ? "overview.wait" : "overview.first")}</h2>
                <p className="text-muted-foreground mt-2 mb-6 max-w-md text-sm leading-relaxed">{t(data.nodes.length ? "overview.waitDesc" : "overview.setup")}</p>
                {data.nodes.length ? <Button asChild><Link to="/nodes">{t("nav.nodes")} <ArrowRight /></Link></Button> : add}
              </div>
            </section>
          ) : (
            <div className="dashboard-grid">
              <FleetTemperature updated={data.updated} />
              <HealthRing summary={summary} />
            </div>
          )}

          {(summary.total > 0 || data.events.length > 0) && (
            <div className="dashboard-grid">
              <section className="panel min-w-0 overflow-hidden">
                <SectionHeader title={t("nav.devices")} to="/devices" />
                {data.devices.length ? <DeviceList devices={data.devices} hosts={deviceHosts(data.nodes)} /> :
                  <p className="text-muted-foreground p-6 text-sm">{t("devices.emptyTitle")}</p>}
              </section>
              <section className="panel flex min-w-0 flex-col">
                <SectionHeader title={t("overview.recent")} to="/events" />
                {!data.events.length && <div className="text-muted-foreground grid min-h-36 flex-1 place-content-center justify-items-center gap-3 pb-8 text-sm">
                  <Activity />{t("overview.noEvents")}
                </div>}
                <div className="divide-y px-5 sm:px-6">
                  {data.events.map(e => (
                    <Link key={e.id} className="group flex items-center gap-3 py-3.5"
                      to={e.device_id ? `/devices/${e.device_id}?tab=events` : "/events"} state={{ from: "/" }}>
                      <EventIcon type={e.event_type} />
                      <div className="min-w-0 flex-1">
                        <p className="group-hover:text-primary text-[13px] font-semibold">{eventTypeLabel(e.event_type, t)}</p>
                        <p className="text-muted-foreground mt-0.5 truncate text-xs">{e.device_name || e.note || "—"}</p>
                      </div>
                      <time title={formatDateTime(e.add_at)} className="text-muted-foreground text-xs">{formatRelative(e.add_at)}</time>
                    </Link>
                  ))}
                </div>
              </section>
            </div>
          )}
        </div>
      )}
      <AddNodeDialog open={adding} onOpenChange={v => { setAdding(v); if (!v) void refresh(); }} />
    </>
  );
}
