import { useEffect, useRef } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import {
  Activity, Bell, HardDrive, LayoutDashboard, LogOut, Moon, PanelLeftClose, PanelRightClose,
  Server, Settings, Sun,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { usePrefs } from "@/context/prefs-context";
import { useLanguage } from "@/context/lang-context";
import { useEnvs } from "@/context/envs-context";
import { useTheme } from "@/context/theme-context";
import { GithubIcon } from "@/components/GithubIcon";
import { GITHUB_URL } from "@/lib/api";
import { cn } from "@/lib/utils";

const links = [
  ["/", "nav.overview", LayoutDashboard],
  ["/devices", "nav.devices", HardDrive],
  ["/nodes", "nav.nodes", Server],
  ["/events", "nav.events", Activity],
  ["/alerts", "nav.alerts", Bell],
  ["/settings", "nav.settings", Settings],
] as const;

function Navigation({ mobile = false, slim = false }: { mobile?: boolean; slim?: boolean }) {
  const { t } = useLanguage();
  return (
    <nav aria-label={t("nav.workspace")} className={mobile
      ? "bg-card fixed inset-x-0 bottom-0 z-40 flex border-t px-0.5 py-1 pb-[calc(.25rem+env(safe-area-inset-bottom))] md:hidden"
      : "grid shrink-0 gap-1 px-3"}>
      {links.map(([to, key, Icon], index) => (
        <div key={to} className={mobile ? "min-w-0 flex-auto" : undefined}>
          {!mobile && (index === 0 || index === 4) && (
            slim ? <div className="mx-2 my-3 h-px bg-white/12" /> :
              <p className={cn("mb-2.5 px-3 text-[10px] font-semibold tracking-[.15em] text-[#92a5c1] uppercase", index === 4 && "mt-6")}>
                {t(index === 0 ? "nav.monitor" : "nav.manage")}
              </p>
          )}
          <NavLink to={to} title={t(key)} aria-label={t(key)} className={({ isActive }) => cn(
            "flex items-center rounded-lg font-medium transition-colors",
            mobile ? "flex-col gap-1 px-0.5 py-2 text-[10px]" : "h-11 gap-3 px-3 text-sm",
            slim && "justify-center px-0",
            mobile ? (isActive ? "text-primary" : "text-muted-foreground") :
              isActive ? "bg-white/12 text-white [&_svg]:text-[#ff915c]" : "text-[#c1cee1] hover:bg-white/6 hover:text-white",
          )}>
            <Icon className="size-[19px] shrink-0" />
            {!slim && <span className="max-w-full truncate">{t(key)}</span>}
          </NavLink>
        </div>
      ))}
    </nav>
  );
}

function Brand({ slim = false }: { slim?: boolean }) {
  return (
    <Link to="/" aria-label="dSentry" className="wordmark flex items-center justify-center gap-2.5 text-[24px] text-white">
      <img src="/logo-mark-white.png" alt="" className="size-8 object-contain" />
      {!slim && "dSentry"}
    </Link>
  );
}

const utility = "grid size-9 cursor-pointer place-items-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white";

function Tools() {
  const { t } = useLanguage();
  const { signOut } = useAuth();
  const { resolved, setTheme } = useTheme();
  return (
    <>
      <a className={utility} href={GITHUB_URL} target="_blank" rel="noopener noreferrer" title={t("misc.githubRepo")} aria-label={t("misc.githubRepo")}>
        <GithubIcon className="size-[17px]" />
      </a>
      <button className={utility} onClick={() => setTheme(resolved === "dark" ? "light" : "dark")} title={t("login.toggleTheme")} aria-label={t("login.toggleTheme")}>
        {resolved === "dark" ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
      </button>
      <button className={utility} onClick={() => signOut()} aria-label={t("nav.logout")} title={t("nav.logout")}>
        <LogOut className="size-[18px]" />
      </button>
    </>
  );
}

function Sidebar() {
  const { navSide, navSlim: slim, setNavSlim } = usePrefs();
  const { user } = useAuth();
  const { envs } = useEnvs();
  const { t } = useLanguage();
  const collapse = t(slim ? "nav.expandNav" : "nav.collapseNav");
  const Toggle = (navSide === "left") !== slim ? PanelLeftClose : PanelRightClose;
  return (
    <aside className={cn("no-scrollbar hidden shrink-0 flex-col overflow-y-auto bg-[#0e1e36] text-white md:flex", slim ? "w-[72px]" : "w-[216px] xl:w-[232px]")}>
      <div className={cn("flex shrink-0 items-center justify-between pt-6 pb-9 pr-4 pl-6", slim && "flex-col gap-3 px-0 pb-2")}>
        <Brand slim={slim} />
        <button type="button" className={utility} title={collapse} aria-label={collapse} onClick={() => setNavSlim(!slim)}>
          <Toggle className="size-[17px]" />
        </button>
      </div>
      <Navigation slim={slim} />
      <div className="flex min-h-6 flex-1 flex-col justify-end overflow-hidden">
        {!slim && <div aria-hidden className="max-h-80 flex-1 bg-[url(/beacon.webp)] bg-cover bg-[center_48%] [mask-image:linear-gradient(transparent,#000_35%,#000_70%,transparent)] opacity-80" />}
      </div>
      <div className="mt-2 shrink-0 px-3 pb-4">
        <Link to="/settings" className={cn("flex items-center gap-2.5 rounded-lg p-2 hover:bg-white/5", slim && "justify-center")} title={user?.username ?? undefined}>
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[#ffdfc9] text-sm font-semibold text-[#963911]">
            {(user?.username || "?").slice(0, 1).toUpperCase()}
          </span>
          {!slim && <span className="min-w-0">
            <span className="block truncate text-sm font-medium">{user?.username}</span>
            <span className="block truncate text-xs text-slate-400">{t(envs?.run_mode === "public" ? "login.publicHub" : "login.privateHub")}</span>
          </span>}
        </Link>
        <div className={cn("mt-2 flex items-center justify-between border-t border-white/10 px-1 pt-2", slim && "flex-col")}>
          <Tools />
        </div>
      </div>
    </aside>
  );
}

export function AppLayout() {
  const { navSide } = usePrefs();
  const { pathname } = useLocation();
  const { t } = useLanguage();
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [pathname]);

  useEffect(() => {
    const current = links.find(([to]) => pathname === to || pathname.startsWith(to + "/"));
    document.title = current ? t(current[1]) + " · dSentry" : "dSentry";
    return () => { document.title = "dSentry"; };
  }, [pathname, t]);

  return (
    <div className={cn("flex h-dvh overflow-hidden", navSide === "right" && "flex-row-reverse")}>
      <Sidebar />
      <main ref={main} className="scrollbar-thin min-w-0 flex-1 overflow-y-auto">
        <header className="flex h-15 items-center justify-between bg-[#0e1e36] px-4 md:hidden">
          <Brand /><div className="flex"><Tools /></div>
        </header>
        <div className="mx-auto w-full max-w-[1536px] px-4 pt-6 pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-6 md:pb-12 lg:px-8 lg:pt-8 xl:px-10 xl:pt-9">
          <Outlet />
        </div>
      </main>
      <Navigation mobile />
    </div>
  );
}
