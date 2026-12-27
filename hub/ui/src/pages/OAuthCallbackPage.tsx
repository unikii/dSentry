import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AlertCircle, Loader2 } from "lucide-react";
import { oauthCallback } from "@/client";
import { LogoMark } from "@/components/Logo";
import { useLanguage } from "@/context/lang-context";
import { tStatic } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/context/auth-context";
import { unwrap } from "@/lib/api";

export function OAuthCallbackPage() {
  const { t } = useLanguage();
  const { provider } = useParams<{ provider: string }>();
  const [params] = useSearchParams();
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  // StrictMode re-runs effects in development. Exchange each single-use
  // authorization code once (keyed by provider+code+state), while allowing
  // the second effect to await it.
  const request = useRef<{ key: string; promise: ReturnType<typeof oauthCallback> } | null>(null);

  useEffect(() => {
    const oauthError = params.get("error");
    if (oauthError) {
      setError(params.get("error_description") || oauthError);
      return;
    }

    const code = params.get("code");
    const state = params.get("state");
    const p = provider ?? "";

    if (!code || !state || !p) {
      setError(tStatic("oauth.missingParams"));
      return;
    }

    let cancelled = false;
    const redirectUri = `${globalThis.location.origin}/oauth/callback/${p}`;
    const key = `${p}:${code}:${state}`;

    if (request.current?.key !== key) {
      request.current = {
        key,
        promise: oauthCallback({
          path: { provider: p },
          query: { code, state, redirect_uri: redirectUri },
        }),
      };
      // Strip single-use authorization code & state from the browser URL bar.
      if (globalThis.location.search) {
        globalThis.history.replaceState(null, "", globalThis.location.pathname);
      }
    }
    unwrap(request.current.promise)
      .then((res) => {
        if (cancelled) return;
        let dest = "/";
        try {
          const saved = sessionStorage.getItem("dsentry.oauth.from");
          sessionStorage.removeItem("dsentry.oauth.from");
          if (saved && saved.startsWith("/") && !saved.startsWith("//")) {
            dest = saved;
          }
        } catch {
          // ignore storage errors
        }
        signIn(res.token, res.user);
        navigate(dest, { replace: true });
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : tStatic("oauth.failed"));
      });

    return () => {
      cancelled = true;
    };
  }, [params, provider, signIn, navigate]);

  return (
    <div className="bg-background flex min-h-dvh items-center justify-center px-4">
      <Card className="w-full max-w-sm text-center">
        <CardHeader className="items-center">
          <LogoMark className="size-12" />
          <CardTitle>{error ? t("oauth.failedTitle") : t("oauth.completing")}</CardTitle>
          <CardDescription>{error ? null : t("oauth.authenticating", { provider: provider ?? "" })}</CardDescription>
        </CardHeader>
        <CardContent className="flex justify-center pb-8">
          {error ? (
            <div className="flex flex-col items-center gap-4">
              <p className="text-destructive flex items-center gap-1.5 text-sm">
                <AlertCircle className="size-4" /> {error}
              </p>
              <Button asChild variant="outline">
                <Link to="/login">{t("oauth.back")}</Link>
              </Button>
            </div>
          ) : (
            <Loader2 className="text-muted-foreground size-8 animate-spin" />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
