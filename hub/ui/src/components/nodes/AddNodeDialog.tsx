import { useEffect, useRef, useState } from "react";
import { CheckCircle2, CircleDashed, Eye, EyeOff, Loader2, TerminalSquare } from "lucide-react";
import { createNode, getNode, type NodeCreateResponse } from "@/client";
import { CopyButton } from "@/components/CopyButton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useLanguage } from "@/context/lang-context";
import { tStatic } from "@/i18n";
import { API_ENDPOINT, GITHUB_REPO, unwrap } from "@/lib/api";
import { toastError } from "@/lib/toast";

interface AddNodeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type InstallTab = "linux" | "windows" | "manual";

export function AddNodeDialog({ open, onOpenChange }: AddNodeDialogProps) {
  const { t } = useLanguage();
  const [node, setNode] = useState<NodeCreateResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [tab, setTab] = useState<InstallTab>("linux");
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    if (!open) {
      setNode(null);
      setShowKey(false);
      setRegistered(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setNode(null);
    unwrap(createNode())
      .then((created) => {
        if (!cancelled) setNode(created);
      })
      .catch((e) => {
        if (cancelled) return;
        toastError(e, tStatic("addNode.failed"));
        onOpenChangeRef.current(false);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open || !node || registered) return;
    const controller = new AbortController();
    const { signal } = controller;
    const check = async () => {
      if (!document.hidden) {
        try {
          const status = await unwrap(getNode({ path: { node_id: node.id }, signal }));
          if (!signal.aborted && status.reg_at) {
            setRegistered(true);
            return;
          }
        } catch {
          // A transient connection failure must not discard the install command.
        }
      }
      if (!signal.aborted) timer = setTimeout(check, 5000);
    };
    let timer = setTimeout(check, 5000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [node, open, registered]);

  const local = /^(?:https?:\/\/)?(?:localhost|127\.[0-9.]+|\[::1\])(?=[:/]|$)/i.test(API_ENDPOINT);
  const pushKey = node?.push_key ?? "";
  const commands: Record<InstallTab, string> = {
    linux: `export GITHUB_REPO="${GITHUB_REPO}"; curl -fsSL https://raw.githubusercontent.com/${GITHUB_REPO}/main/scripts/install.sh | sudo GITHUB_REPO="$GITHUB_REPO" sh -s -- "${API_ENDPOINT}" "${pushKey}"`,
    windows: `$env:GITHUB_REPO="${GITHUB_REPO}"; $env:API_ENDPOINT="${API_ENDPOINT}"; $env:PUSH_KEY="${pushKey}"; iwr -useb https://raw.githubusercontent.com/${GITHUB_REPO}/main/scripts/install.ps1 | iex`,
    manual: `dsnode --api-endpoint ${API_ENDPOINT} --push-key ${pushKey}`,
  };
  const hints: Record<InstallTab, string> = {
    linux: t("addNode.linuxHint"),
    windows: t("addNode.windowsHint"),
    manual: t("addNode.manualHint"),
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-5 p-5 sm:max-w-xl sm:p-7">
        <DialogHeader className="text-left">
          <DialogTitle className="text-xl">{t("addNode.title")}</DialogTitle>
          <DialogDescription className="leading-relaxed">{t("addNode.desc")}</DialogDescription>
        </DialogHeader>
        {loading || !node ? (
          <div className="grid h-40 place-items-center"><Loader2 className="text-muted-foreground size-6 animate-spin" /></div>
        ) : (
          <>
            <Tabs value={tab} onValueChange={v => setTab(v as InstallTab)} className="min-w-0">
              <TabsList className="no-scrollbar h-auto w-full flex-wrap">
                <TabsTrigger className="h-auto min-h-8 px-2 text-[11px] whitespace-normal sm:text-xs" value="linux">{t("addNode.tabLinux")}</TabsTrigger>
                <TabsTrigger className="h-auto min-h-8 px-2 text-[11px] whitespace-normal sm:text-xs" value="windows">{t("addNode.tabWindows")}</TabsTrigger>
                <TabsTrigger className="h-auto min-h-8 px-2 text-[11px] whitespace-normal sm:text-xs" value="manual">{t("addNode.tabManual")}</TabsTrigger>
              </TabsList>
              {(Object.keys(commands) as InstallTab[]).map(key => (
                <TabsContent key={key} value={key} className="space-y-3">
                  <p className="text-muted-foreground text-[13px]">{hints[key]}</p>
                  {local && <p className="bg-warning/10 text-warning rounded-lg px-3 py-2 text-xs leading-relaxed">{t("addNode.local")}</p>}
                  <div className="rounded-xl bg-[#0e1e36] p-4 text-slate-100">
                    <div className="mb-3 flex items-center gap-2 text-xs text-slate-300">
                      <TerminalSquare className="size-4" />{t("addNode.installCmd")}
                    </div>
                    <code className="block text-[12px] leading-relaxed break-all select-all" onCopy={e => {
                      if (showKey) return;
                      e.preventDefault();
                      e.clipboardData.setData("text/plain", commands[key]);
                    }}>
                      {showKey ? commands[key] : commands[key].replace(pushKey, "••••••••")}
                    </code>
                  </div>
                  <CopyButton variant="default" size="lg" text={commands[key]} label={t("addNode.copyCmd")} className="h-auto min-h-11 w-full px-2 whitespace-normal" />
                </TabsContent>
              ))}
            </Tabs>
            <div>
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-[13px] font-medium">{t("addNode.pushKey")}</span>
                <code className="text-muted-foreground min-w-0 flex-1 text-xs break-all select-all">{showKey ? pushKey : "••••••••"}</code>
                <Button variant="ghost" size="icon-sm" onClick={() => setShowKey(!showKey)} aria-label={t(showKey ? "addNode.hideKey" : "addNode.showKey")}>
                  {showKey ? <EyeOff /> : <Eye />}
                </Button>
                <CopyButton text={pushKey} size="icon-sm" />
              </div>
              <p className="text-muted-foreground mt-2 text-xs leading-relaxed">{t("addNode.note")}</p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              <p role="status" className="text-muted-foreground flex items-center gap-2 text-[13px]">
                {registered ? <CheckCircle2 className="text-success size-4" /> : <CircleDashed className="size-4" />}
                {t(registered ? "addNode.ready" : "addNode.wait")}
              </p>
              <Button variant="outline" onClick={() => onOpenChange(false)}>{t("common.close")}</Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
