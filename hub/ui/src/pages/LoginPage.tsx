import { useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AlertCircle, ArrowRight, ArrowUpRight, ChevronDown, Eye, EyeOff, Globe2, LockKeyhole, Loader2, Moon, Server, Sun, User } from "lucide-react";
import { login } from "@/client";
import { LOCALES, type Locale } from "@/i18n";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { GithubIcon } from "@/components/GithubIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/context/auth-context";
import { useEnvs } from "@/context/envs-context";
import { useLanguage } from "@/context/lang-context";
import { useTheme } from "@/context/theme-context";
import { API_BASE, GITHUB_URL, joinUrl, unwrap } from "@/lib/api";


function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path
        fill="currentColor"
        d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27c3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10c5.35 0 9.25-3.67 9.25-9.09c0-1.15-.15-1.81-.15-1.81Z"
      />
    </svg>
  );
}

function oauthLoginUrl(provider: "github" | "google"): string {
  const base = joinUrl(globalThis.location.origin, API_BASE);
  const redirectUri = `${globalThis.location.origin}/oauth/callback/${provider}`;
  return `${base}/oauth/providers/${provider}/login?redirect_uri=${encodeURIComponent(redirectUri)}`;
}

export function LoginPage() {
  const { t, lang, setLang } = useLanguage();
  const { envs, loading: envsLoading, refresh: refreshEnvs } = useEnvs();
  const { signIn } = useAuth();
  const { resolved, setTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [retryingEnvs, setRetryingEnvs] = useState(false);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rawFrom = (location.state as { from?: string } | null)?.from;
  const from = rawFrom && rawFrom.startsWith("/") && !rawFrom.startsWith("//") ? rawFrom : "/";

  const startOAuth = (provider: "github" | "google") => {
    try {
      if (from !== "/") {
        sessionStorage.setItem("dsentry.oauth.from", from);
      } else {
        sessionStorage.removeItem("dsentry.oauth.from");
      }
    } catch {
      // sessionStorage may be unavailable in restricted contexts
    }
    globalThis.location.assign(oauthLoginUrl(provider));
  };

  const retryEnvs = async () => {
    setRetryingEnvs(true);
    try {
      await refreshEnvs();
    } finally {
      setRetryingEnvs(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await unwrap(
        login({ body: { username: username || undefined, password: password || undefined } }),
      );
      signIn(res.token, res.user);
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("login.signInFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  const isPublic = envs?.run_mode === "public";
  const facts = envs && [
    [t("login.mode"), t(isPublic ? "login.modePublic" : "login.modePrivate")],
    [t("login.pushInterval"), t("login.minutes", { n: envs.global_push_interval })],
    [t("login.dataKept"), envs.metrics_data_lifespan.toLowerCase() === "forever" ? t("login.forever") : envs.metrics_data_lifespan],
    [t("login.nodesPerUser"), envs.global_node_per_user],
    [t("login.devicesPerNode"), envs.global_device_per_node],
    [t("login.emailNotify"), t(envs.smtp_enabled ? "login.available" : "login.off")],
  ];

  return (
    <main className="bg-card grid min-h-dvh grid-rows-[auto_1fr] md:grid-cols-2 md:grid-rows-1">
      <section className="relative isolate flex h-[clamp(160px,27dvh,260px)] flex-col justify-between overflow-hidden bg-[#0b1d38] p-6 text-white md:h-auto md:p-[4vw]">
        <img src="/beacon.webp" alt="" fetchPriority="high"
          className="absolute inset-0 -z-20 size-full object-cover object-[58%_46%] md:object-[56%_center]" />
        <div className="absolute inset-0 -z-10 bg-linear-to-b from-[#071329]/60 via-transparent to-transparent md:bg-[linear-gradient(180deg,#08132b33,transparent_22%,transparent_60%,#051329ed_100%)]" />
        <div className="wordmark flex items-center gap-2.5 text-[27px] leading-none md:gap-3 md:text-[32px]">
          <img src="/logo-mark-white.png" alt="" className="size-9 object-contain md:size-11" />
          dSentry
        </div>
        <div className="hidden md:block">
          <h2 className="text-[clamp(30px,3.35vw,58px)] leading-tight font-semibold tracking-[-.045em]">
            {t("login.heroTitle")}
          </h2>
          <p className="mt-3 max-w-[29em] text-[clamp(15px,1.17vw,19px)] leading-relaxed text-pretty text-slate-200">
            {t("login.heroDesc")}
          </p>
        </div>
      </section>
      <section className="relative flex flex-col px-6 sm:px-10">
        <div className="text-muted-foreground flex h-16 items-center justify-end gap-3 md:h-23">
          <label className="hover:text-foreground relative flex items-center gap-2 rounded-md px-1 py-2 text-[13px] font-medium focus-within:ring-2">
            <Globe2 className="size-4" />
            {LOCALES.find((l) => l.value === lang)?.label}
            <ChevronDown className="size-3.5" />
            <select aria-label={t("settings.language")} value={lang} onChange={(e) => setLang(e.target.value as Locale)}
              className="absolute inset-0 w-full cursor-pointer opacity-0">
              {LOCALES.map((l) => <option value={l.value} key={l.value}>{l.label}</option>)}
            </select>
          </label>
          <span className="bg-border h-4 w-px" />
          <Button size="icon-sm" variant="ghost" aria-label={t("login.toggleTheme")}
            onClick={() => setTheme(resolved === "dark" ? "light" : "dark")}>
            {resolved === "dark" ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
          </Button>
        </div>
        <div className="mx-auto flex w-full max-w-[392px] flex-1 flex-col justify-center py-4 md:py-10">
          {envsLoading ? <Loader2 className="text-muted-foreground mx-auto size-6 animate-spin" /> : !envs ? (
            <div className="flex flex-col items-center gap-4 text-center">
              <AlertCircle className="text-destructive size-8" />
              <p className="text-sm font-medium">{t("common.error")}</p>
              <Button variant="outline" disabled={retryingEnvs} onClick={() => void retryEnvs()}>
                {retryingEnvs && <Loader2 className="size-4 animate-spin" />}
                {t("common.retry")}
              </Button>
            </div>
          ) : (
            <>
              <h1 className="text-[32px] leading-tight font-semibold tracking-[-.045em] lg:text-[36px]">{t("login.welcome")}</h1>
              <p className="text-muted-foreground mt-2 mb-8 text-[15px]">{t("login.privateDesc")}</p>
              {envs.login_notify_banner && (
                <p className="bg-info/8 text-info mb-5 flex gap-2 rounded-lg p-3 text-sm break-words">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" />{envs.login_notify_banner}
                </p>
              )}
              {isPublic ? (
                <div className="grid gap-3">
                  {envs.oauth_providers.includes("github") && (
                    <Button className="h-12 bg-[#172337] text-sm text-white hover:bg-[#172337]/90 dark:border dark:border-border" onClick={() => startOAuth("github")}>
                      <GithubIcon className="size-5" />{t("login.continueGithub")}
                    </Button>
                  )}
                  {envs.oauth_providers.includes("google") && (
                    <Button variant="outline" className="h-12 text-sm" onClick={() => startOAuth("google")}>
                      <GoogleIcon className="size-5" />{t("login.continueGoogle")}
                    </Button>
                  )}
                  {!envs.oauth_providers.length && <p className="text-muted-foreground text-sm">{t("login.noOAuthProviders")}</p>}
                </div>
              ) : (
                <form onSubmit={submit} className="grid gap-6">
                  <div className="grid gap-2.5">
                    <Label htmlFor="username">{t("login.username")}</Label>
                    <div className="relative">
                      <User className="field-icon" />
                      <Input id="username" name="username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)}
                        className="h-12 pl-11" placeholder={t("login.usernameAdminPh")} />
                    </div>
                  </div>
                  <div className="grid gap-2.5">
                    <Label htmlFor="password">{t("login.password")}</Label>
                    <div className="relative">
                      <LockKeyhole className="field-icon" />
                      <Input id="password" name="password" type={visible ? "text" : "password"} autoComplete="current-password"
                        value={password} onChange={(e) => setPassword(e.target.value)} className="h-12 px-11" placeholder={t("login.passwordEmptyPh")} />
                      <button type="button" className="text-muted-foreground hover:text-foreground absolute inset-y-0 right-0 grid w-12 place-items-center rounded-lg"
                        aria-label={t(visible ? "login.hide" : "login.show")} onClick={() => setVisible(!visible)}>
                        {visible ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
                      </button>
                    </div>
                  </div>
                  {error && <p role="alert" className="text-destructive flex items-start gap-2 text-sm"><AlertCircle className="mt-0.5 size-4 shrink-0" /> {error}</p>}
                  <Button type="submit" disabled={submitting} className="mt-1 h-12 w-full text-[15px]">
                    {t("login.signIn")}
                    {submitting ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-[18px]" />}
                  </Button>
                </form>
              )}
              {facts && (
                <Dialog>
                  <DialogTrigger className="text-muted-foreground hover:text-foreground mx-auto mt-6 inline-flex items-center gap-2 rounded-md py-1 text-[13px] font-medium">
                    <Server className="size-4" />{t("login.server")}<ChevronDown className="size-3.5" />
                  </DialogTrigger>
                  <DialogContent aria-describedby={undefined} className="sm:max-w-sm">
                    <DialogHeader><DialogTitle>{t("login.server")}</DialogTitle></DialogHeader>
                    <dl className="divide-y text-sm">
                      {facts.map(([label, value]) => (
                        <div className="flex justify-between py-3" key={label}>
                          <dt className="text-muted-foreground">{label}</dt><dd className="font-medium">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </DialogContent>
                </Dialog>
              )}
            </>
          )}
        </div>
        <footer className="text-muted-foreground flex min-h-20 flex-wrap items-center justify-center gap-3 text-[13px] md:min-h-23">
          {envs && <><span className="flex items-center gap-2"><span className="size-1.5 rounded-full bg-emerald-500" />{t(isPublic ? "login.publicHub" : "login.privateHub")}</span><span className="bg-border mx-1 h-3.5 w-px" /></>}
          <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="hover:text-foreground inline-flex items-center gap-2">
            <GithubIcon className="size-4" />GitHub<ArrowUpRight className="-ml-1 size-3.5" />
          </a>
        </footer>
      </section>
    </main>
  );
}
