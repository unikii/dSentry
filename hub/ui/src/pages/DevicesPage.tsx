import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, Outlet, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { HardDrive, LayoutGrid, List, Plus, X } from "lucide-react";
import { archiveDevice, listDevices, unarchiveDevice, type DeviceResponse, type NodeResponse } from "@/client";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Pagination } from "@/components/Pagination";
import { RefreshButton } from "@/components/RefreshButton";
import { SearchField } from "@/components/SearchField";
import { DeviceCard } from "@/components/device/DeviceCard";
import { DeviceList } from "@/components/device/DeviceList";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { unwrap } from "@/lib/api";
import { toastError } from "@/lib/toast";
import { useLanguage } from "@/context/lang-context";
import { tStatic } from "@/i18n";
import { DEVICE_TYPE_META, PAGE_SIZE_OPTIONS } from "@/lib/constants";
import { deviceHosts, healthCategories, loadNodes } from "@/lib/fleet";
import { usePagedList } from "@/lib/use-paged-list";
import { cn } from "@/lib/utils";

const SORT_MAP = {
  health: ["health", "desc", "devices.priority"],
  newest: ["reg_at", "desc", "devices.sortNewest"],
  oldest: ["reg_at", "asc", "devices.sortOldest"],
  capacity_desc: ["capacity", "desc", "devices.sortCapacityDown"],
  capacity_asc: ["capacity", "asc", "devices.sortCapacityUp"],
} as const;

export function DevicesPage() {
  const { deviceId } = useParams();
  const [nodes, setNodes] = useState<NodeResponse[]>([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loadNodes(controller.signal).then(setNodes).catch(e => {
      if (!controller.signal.aborted) toastError(e, tStatic("devices.failedNodesFilter"));
    });
    return () => controller.abort();
  }, [revision]);
  const hosts = useMemo(() => deviceHosts(nodes), [nodes]);
  if (deviceId) return <Outlet context={{ nodeName: hosts.get(Number(deviceId))?.hostname }} />;
  return <Inventory nodes={nodes} hosts={hosts} refreshNodes={() => setRevision(r => r + 1)} />;
}

interface InventoryProps {
  nodes: NodeResponse[];
  hosts: Map<number, NodeResponse>;
  refreshNodes: () => void;
}

function Inventory({ nodes, hosts, refreshNodes }: InventoryProps) {
  const { t } = useLanguage();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const page = Math.max(1, parseInt(params.get("page") ?? "", 10) || 1);
  const size = Number(params.get("limit"));
  const limit = PAGE_SIZE_OPTIONS.includes(size) ? size : 20;
  const keyword = params.get("q") ?? "";
  const node = params.get("node") ?? "all";
  const type = params.get("type") ?? "all";
  const archived = params.get("archived") === "1";
  const health = [...healthCategories, "attention" as const].find(key => key === params.get("health"));
  const selected = params.get("sort") ?? "";
  const sort = Object.hasOwn(SORT_MAP, selected) ? selected as keyof typeof SORT_MAP : "health";
  const hasFilters = keyword || node !== "all" || type !== "all" || health;
  const [grid, setGrid] = useState(() => localStorage.getItem("dsentry.devices.view") === "grid");
  const [confirm, setConfirm] = useState<DeviceResponse>();
  const [busy, setBusy] = useState<number>();

  const update = useCallback((key: string, value: string | number) => {
    setParams(prev => {
      const next = new URLSearchParams(prev);
      if (key !== "page") next.delete("page");
      if (value === "" || (key !== "q" && value === "all")) next.delete(key);
      else next.set(key, String(value));
      return next;
    }, {replace: true});
  }, [setParams]);
  const search = useCallback((q: string) => update("q", q), [update]);

  const fetchDevices = useCallback(() => {
    const [sort_by, sort_order] = SORT_MAP[sort];
    return listDevices({
      query: {
        plimit: limit, pnum: page, keyword: keyword || undefined, health,
        node_id: node === "all" || !Number.isInteger(Number(node)) ? undefined : Number(node),
        device_type: type === "all" ? undefined : type, archived, sort_by, sort_order,
      },
    });
  }, [limit, page, keyword, health, node, type, archived, sort]);

  const { items, total, pages, loading, reload, patchItem, failed } = usePagedList<DeviceResponse>(fetchDevices, t("devices.failedLoad"));

  const afterArchive = () => {
    if (page > 1 && items.length === 1) update("page", page - 1);
    else void reload(true);
  };

  const toggle = async (d: DeviceResponse) => {
    setBusy(d.id);
    try {
      const action = d.archived ? unarchiveDevice : archiveDevice;
      await unwrap(action({ path: { device_id: d.id } }));
      afterArchive();
    } catch (e) {
      toastError(e, t("device.archiveFailed"));
    } finally {
      setBusy(undefined);
    }
  };

  const onArchive = (device: DeviceResponse) => {
    if (device.archived) void toggle(device);
    else setConfirm(device);
  };

  return (
    <>
      <PageHeader title={t("devices.title")}>
        <RefreshButton onRefresh={() => { refreshNodes(); return reload(true); }} disabled={loading} label={t("devices.refresh")} />
        <div className="bg-secondary flex rounded-lg p-1">
          {[List, LayoutGrid].map((Icon, i) => (
            <Button key={i} variant="ghost" size="icon-sm" aria-label={t(i ? "devices.grid" : "devices.list")} aria-pressed={grid === !!i}
              className={grid === !!i ? "bg-card text-foreground shadow-xs" : ""}
              onClick={() => { setGrid(!!i); localStorage.setItem("dsentry.devices.view", i ? "grid" : "list"); }}>
              <Icon />
            </Button>
          ))}
        </div>
      </PageHeader>

      <div className="mb-5 flex gap-6 border-b">
        {[false, true].map(value => (
          <button key={String(value)} aria-pressed={archived === value} onClick={() => update("archived", value ? "1" : "")}
            className={cn("text-muted-foreground flex items-center gap-2 border-b-2 border-transparent px-1 pb-3 text-sm font-medium",
              value === archived && "border-primary text-primary")}>
            {t(value ? "devices.archived" : "devices.active")}
            {value === archived && !loading && !failed && <span className="bg-primary/10 rounded-md px-1.5 py-0.5 text-xs">{total}</span>}
          </button>
        ))}
      </div>

      <div className="mb-5 grid grid-cols-2 gap-2.5 max-sm:[&_form]:col-span-2 max-sm:[&>button]:w-full max-sm:[&>button]:max-w-none max-sm:[&>button]:gap-1 max-sm:[&>button]:px-2 max-sm:[&>button]:text-xs sm:flex sm:flex-wrap">
        <SearchField value={keyword} onSearch={search} placeholder={t("devices.searchPh")} />
        <Select value={health ?? "all"} onValueChange={v => update("health", v)}>
          <SelectTrigger className="max-w-full text-[13px]" aria-label={t("devices.status")}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("devices.allHealth")}</SelectItem>
            <SelectItem value="attention">{t("devices.statAttention")}</SelectItem>
            {healthCategories.map(key => <SelectItem key={key} value={key}>{t(`health.${key}`)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={node} onValueChange={v => update("node", v)}>
          <SelectTrigger className="max-w-44 text-[13px]" aria-label={t("device.node")}><SelectValue placeholder={t("devices.allNodes")} /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("devices.allNodes")}</SelectItem>
            {nodes.map(n => <SelectItem key={n.id} value={String(n.id)}>{n.hostname || `#${n.id}`}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={type} onValueChange={v => update("type", v)}>
          <SelectTrigger className="text-[13px]" aria-label={t("detail.deviceType")}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("devices.allTypes")}</SelectItem>
            {Object.entries(DEVICE_TYPE_META).map(([key, meta]) => <SelectItem key={key} value={key}>{meta.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={v => update("sort", v)}>
          <SelectTrigger className="text-[13px]" aria-label={t("common.sort")}><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(SORT_MAP).map(([key, opt]) => <SelectItem key={key} value={key}>{t(opt[2])}</SelectItem>)}
          </SelectContent>
        </Select>
        {hasFilters && <Button variant="ghost" onClick={() => setParams(archived ? { archived: "1" } : {}, {replace:true})}><X />{t("common.reset")}</Button>}
      </div>

      {loading ? <Skeleton className="h-64" /> : failed ? (
        <EmptyState icon={HardDrive} title={t("devices.failedLoad")} action={<Button onClick={() => reload()}>{t("common.retry")}</Button>} />
      ) : items.length === 0 ? (
        hasFilters || archived || page > 1 ?
          <EmptyState icon={HardDrive} title={t("devices.emptyFilteredTitle")} description={t("devices.emptyFilteredDesc")}
            action={<Button variant="outline" onClick={() => setParams({})}>{t("common.reset")}</Button>} /> :
          <EmptyState icon={HardDrive} title={t("devices.emptyTitle")} description={t("devices.emptyDesc")}
            action={<Button asChild><Link to="/nodes"><Plus />{t("devices.registerNode")}</Link></Button>} />
      ) : grid ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-4">
          {items.map(d => (
            <DeviceCard key={d.id} device={d} nodeName={hosts.get(d.id)?.hostname ?? undefined}
              onOpen={dev => navigate(`/devices/${dev.id}`, { state: { from: location.pathname + location.search, nodeName: hosts.get(dev.id)?.hostname } })}
              onChanged={patchItem} onArchive={onArchive} archiving={busy !== undefined} />
          ))}
        </div>
      ) : (
        <div className="panel overflow-hidden pt-1">
          <DeviceList devices={items} hosts={hosts} busy={busy} onArchive={onArchive} />
        </div>
      )}
      {!failed && !loading && <div className="mt-4">
        <Pagination page={page} pages={pages} total={total} limit={limit} onPage={v => update("page", v)} onLimit={v => update("limit", v)} />
      </div>}
      <AlertDialog open={!!confirm} onOpenChange={open => { if (!open) setConfirm(undefined); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">{t("device.confirm", { name: confirm?.model_name || confirm?.device_name })}</AlertDialogTitle>
            <AlertDialogDescription>{t("device.archiveNote")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (confirm) void toggle(confirm); }}>{t("device.archive")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
