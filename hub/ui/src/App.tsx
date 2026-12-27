import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { AuthProvider } from "@/context/auth";
import { useAuth } from "@/context/auth-context";
import { EnvsProvider } from "@/context/envs";
import { LanguageProvider } from "@/context/lang";
import { PrefsProvider } from "@/context/prefs";
import { ThemeProvider } from "@/context/theme";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { LoginPage } from "@/pages/LoginPage";
import { OAuthCallbackPage } from "@/pages/OAuthCallbackPage";
import { Loader2 } from "lucide-react";

const DevicesPage = lazy(() => import("@/pages/DevicesPage").then((m) => ({ default: m.DevicesPage })));
const NodesPage = lazy(() => import("@/pages/NodesPage").then((m) => ({ default: m.NodesPage })));
const AlertsPage = lazy(() => import("@/pages/AlertsPage").then((m) => ({ default: m.AlertsPage })));
const SettingsPage = lazy(() => import("@/pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const EventsPage = lazy(() => import("@/pages/EventsPage").then((m) => ({ default: m.EventsPage })));
const OverviewPage = lazy(() => import("@/pages/OverviewPage").then((m) => ({ default: m.OverviewPage })));
const DeviceDetailPage = lazy(() => import("@/pages/DeviceDetailPage").then((m) => ({ default: m.DeviceDetailPage })));

function FullScreenSpinner() {
  return (
    <div className="flex h-dvh items-center justify-center">
      <Loader2 className="text-muted-foreground size-8 animate-spin" />
    </div>
  );
}

function RouteErrorBoundary({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  return (
    <ErrorBoundary key={location.pathname}>
      <Suspense fallback={<div className="flex h-64 items-center justify-center"><Loader2 className="text-muted-foreground size-6 animate-spin" /></div>}>
        {children}
      </Suspense>
    </ErrorBoundary>
  );
}

function RequireAuth() {
  const { token, ready } = useAuth();
  const location = useLocation();

  if (!ready) return <FullScreenSpinner />;
  if (!token) {
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return <Outlet />;
}

function GuestOnly({ children }: { children: React.ReactNode }) {
  const { token, ready } = useAuth();
  if (!ready) return <FullScreenSpinner />;
  if (token) return <Navigate to="/" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <LanguageProvider>
          <EnvsProvider>
            <AuthProvider>
              <PrefsProvider>
                <TooltipProvider>
                  <BrowserRouter>
                    <Routes>
                      <Route
                        path="/login"
                        element={
                          <GuestOnly>
                            <LoginPage />
                          </GuestOnly>
                        }
                      />
                      <Route path="/oauth/callback/:provider" element={<OAuthCallbackPage />} />
                      <Route element={<RequireAuth />}>
                        <Route element={<AppLayout />}>
                          <Route index element={<RouteErrorBoundary><OverviewPage /></RouteErrorBoundary>} />
                          <Route path="/devices" element={<RouteErrorBoundary><DevicesPage /></RouteErrorBoundary>}>
                            <Route
                              path=":deviceId"
                              element={
                                <RouteErrorBoundary>
                                  <DeviceDetailPage />
                                </RouteErrorBoundary>
                              }
                            />
                          </Route>
                          <Route path="/nodes" element={<RouteErrorBoundary><NodesPage /></RouteErrorBoundary>} />
                          <Route path="/events" element={<RouteErrorBoundary><EventsPage /></RouteErrorBoundary>} />
                          <Route path="/alerts" element={<RouteErrorBoundary><AlertsPage /></RouteErrorBoundary>} />
                          <Route path="/settings" element={<RouteErrorBoundary><SettingsPage /></RouteErrorBoundary>} />
                        </Route>
                      </Route>
                      <Route path="*" element={<Navigate to="/" replace />} />
                    </Routes>
                  </BrowserRouter>
                  <Toaster />
                </TooltipProvider>
              </PrefsProvider>
            </AuthProvider>
          </EnvsProvider>
        </LanguageProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
