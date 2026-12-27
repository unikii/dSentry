import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, AlertCircle, HardDrive, Plus, Server, Wifi, WifiOff } from "lucide-react";
import type { NodeResponse } from "@/client";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Pagination } from "@/components/Pagination";
import { RefreshButton } from "@/components/RefreshButton";
import { SearchField } from "@/components/SearchField";
import { StatCard } from "@/components/StatCard";
import { AddNodeDialog } from "@/components/nodes/AddNodeDialog";
import { NodeCard } from "@/components/nodes/NodeCard";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/context/auth-context";
import { useEnvs } from "@/context/envs-context";
import { useLanguage } from "@/context/lang-context";
import { tStatic } from "@/i18n";
import { formatNumber, isNodeOffline, parseUTC } from "@/lib/format";
import { loadNodes } from "@/lib/fleet";
import { useNow } from "@/lib/use-now";
import { toastError } from "@/lib/toast";

const sorts = {
  last_push_desc: ["last_metrics_push", -1, "nodes.sortPushDown"],
  last_push_asc: ["last_metrics_push", 1, "nodes.sortPushUp"],
  reg_desc: ["reg_at", -1, "nodes.sortRegDown"],
  reg_asc: ["reg_at", 1, "nodes.sortRegUp"],
} as const;

export function NodesPage() {
  const { t } = useLanguage();
  const { envs } = useEnvs();
  const { user } = useAuth();
  const now = useNow();
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState<keyof typeof sorts>("last_push_desc");
  const [addOpen, setAddOpen] = useState(false);
  const [nodes, setNodes] = useState<NodeResponse[]>();
  const [failed, setFailed] = useState(false);
  const requestIdRef = useRef(0);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const reqId = ++requestIdRef.current;
    try {
      const items = await loadNodes(signal);
      if (signal?.aborted || reqId !== requestIdRef.current) return;
      setNodes(items);
      setFailed(false);
    } catch (e) {
      if (signal?.aborted || reqId !== requestIdRef.current) return;
      setFailed(true);
      toastError(e, tStatic("nodes.failedLoad"));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => {
      requestIdRef.current += 1;
      controller.abort();
    };
  }, [refresh]);

  const nodeLimit = user?.node_limit ?? envs?.global_node_per_user ?? 20;
  const total = nodes?.length ?? 0;
  const canAdd = nodes && total < nodeLimit;
  const offline = (node: NodeResponse) => isNodeOffline(node.last_metrics_push, envs?.global_push_interval, now);
  const offlineCount = nodes?.filter(offline).length ?? 0;
  const devices = new Set(nodes?.flatMap(n => n.last_device_push ?? []));
  const pushes = nodes?.reduce((sum, n) => sum + n.push_count, 0);
  const [field, direction] = sorts[sort];
  const terms = query.toLowerCase().split(/[\s,，、]+/).filter(Boolean);
  const filtered = (nodes ?? []).filter(n =>
    (status === "all" || offline(n) === (status === "offline")) &&
    terms.every(term => [n.hostname, n.host_os, ...(n.tags ?? [])].some(v => v?.toLowerCase().includes(term)))
  ).sort((a, b) => ((parseUTC(a[field])?.getTime() ?? 0) - (parseUTC(b[field])?.getTime() ?? 0)) * direction);
  const pages = Math.ceil(filtered.length / limit);
  const current = Math.min(page, pages || 1);
  const items = filtered.slice((current - 1) * limit, current * limit);
  const search = useCallback((text: string) => { setQuery(text); setPage(1); }, []);

  return (
    <>
      <PageHeader title={t("nodes.title")} description={nodes && t("nodes.registered", { total, limit: nodeLimit, count: total })}>
        <RefreshButton onRefresh={() => refresh()} label={t("nodes.refresh")} />
        <Button onClick={() => setAddOpen(true)} disabled={!canAdd} title={canAdd ? undefined : t("nodes.limitReached", { limit: nodeLimit })}>
          <Plus />{t("nodes.add")}
        </Button>
      </PageHeader>

      {failed && nodes && (
        <div role="alert" className="bg-destructive/10 text-destructive mb-4 flex items-center justify-between gap-3 rounded-xl px-4 py-2.5 text-sm">
          <span className="flex items-center gap-2"><AlertCircle className="size-4 shrink-0" />{t("nodes.failedLoad")}</span>
          <Button variant="outline" size="sm" onClick={() => refresh()}>{t("common.retry")}</Button>
        </div>
      )}

      {failed && !nodes ? (
        <EmptyState icon={Server} title={t("nodes.failedLoad")} action={<Button onClick={() => refresh()}>{t("common.retry")}</Button>} />
      ) : !nodes ? <Skeleton className="h-72" /> : !nodes.length ? (
        <EmptyState icon={Server} title={t("nodes.emptyTitle")} description={t("nodes.emptyDesc")} />
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-5">
            <StatCard icon={Wifi} label={t("node.online")} value={total - offlineCount} tone="green" />
            <StatCard icon={WifiOff} label={t("node.offline")} value={offlineCount} tone="orange" />
            <StatCard icon={HardDrive} label={t("node.devices")} value={devices.size} tone="blue" />
            <StatCard icon={Activity} label={t("node.pushes")} value={formatNumber(pushes)} tone="purple" />
          </div>
          <div className="flex flex-wrap gap-2.5">
            <SearchField value={query} placeholder={t("nodes.searchPh")} onSearch={search} />
            <Select value={status} onValueChange={value => { setStatus(value); setPage(1); }}>
              <SelectTrigger aria-label={t("devices.allHealth")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("devices.allHealth")}</SelectItem>
                <SelectItem value="online">{t("node.online")}</SelectItem>
                <SelectItem value="offline">{t("node.offline")}</SelectItem>
              </SelectContent>
            </Select>
            <Select value={sort} onValueChange={value => { setSort(value as keyof typeof sorts); setPage(1); }}>
              <SelectTrigger aria-label={t("common.sort")}><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(sorts).map(([key, option]) => <SelectItem key={key} value={key}>{t(option[2])}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {!items.length ? (
            <EmptyState icon={Server} title={t("nodes.emptySearchTitle")} description={t("nodes.emptySearchDesc")}
              action={<Button variant="outline" onClick={() => { search(""); setStatus("all"); }}>{t("common.reset")}</Button>} />
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-4">
              {items.map(n => <NodeCard key={n.id} node={n} now={now}
                onChanged={updated => setNodes(prev => prev?.map(x => x.id === updated.id ? updated : x))}
                onDeleted={id => setNodes(prev => prev?.filter(x => x.id !== id))} />)}
            </div>
          )}
          <Pagination page={current} pages={pages} total={filtered.length} limit={limit} onPage={setPage} onLimit={l => { setLimit(l); setPage(1); }} />
        </div>
      )}
      <AddNodeDialog open={addOpen} onOpenChange={v => { setAddOpen(v); if (!v) void refresh(); }} />
    </>
  );
}
