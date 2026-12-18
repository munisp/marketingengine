import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router";
import { AppShell } from "@/components/product/app-shell";
import { useAuth } from "@/hooks/useAuth";

const Overview = lazy(() => import("@/pages/Overview"));
const Campaigns = lazy(() => import("@/pages/Campaigns"));
const Owners = lazy(() => import("@/pages/Owners"));
const Geography = lazy(() => import("@/pages/Geography"));
const Creative = lazy(() => import("@/pages/Creative"));
const Seo = lazy(() => import("@/pages/Seo"));
const Video = lazy(() => import("@/pages/Video"));
const Growth = lazy(() => import("@/pages/Growth"));
const Messaging = lazy(() => import("@/pages/Messaging"));
const Social = lazy(() => import("@/pages/Social"));
const Decisions = lazy(() => import("@/pages/Decisions"));
const Launchpad = lazy(() => import("@/pages/Launchpad"));
const Revenue = lazy(() => import("@/pages/Revenue"));
const Approvals = lazy(() => import("@/pages/Approvals"));
const Data = lazy(() => import("@/pages/Data"));
const Dashboards = lazy(() => import("@/pages/Dashboards"));
const Automations = lazy(() => import("@/pages/Automations"));
const Operations = lazy(() => import("@/pages/Operations"));
const Intelligence = lazy(() => import("@/pages/Intelligence"));
const Platform = lazy(() => import("@/pages/Platform"));
const Acquisition = lazy(() => import("@/pages/Acquisition"));
const Settings = lazy(() => import("@/pages/Settings"));
const Embed = lazy(() => import("@/pages/Embed"));
const Enquire = lazy(() => import("@/pages/Enquire"));
const Login = lazy(() => import("@/pages/Login"));
const NotFound = lazy(() => import("@/pages/NotFound"));
const Landing = lazy(() => import("@/pages/Landing"));

// Keycloak mode: the gateway keeps every app page behind sign-in but serves "/" publicly,
// so visitors who are not signed in get the landing page instead of the workspace shell.
function ShellOrLanding() {
  const { isAuthenticated, isLoading } = useAuth();
  if (import.meta.env.VITE_AUTH_MODE !== "keycloak" || isAuthenticated) return <AppShell />;
  return isLoading ? <div className="landing-loading" /> : <Landing />;
}

export default function App() {
  return (
    <Suspense fallback={<div className="route-loading" role="status">Loading workspace view…</div>}>
      <Routes>
        <Route element={<ShellOrLanding />}>
          <Route index element={<Overview />} />
          <Route path="launchpad" element={<Launchpad />} />
          <Route path="revenue" element={<Revenue />} />
          <Route path="campaigns" element={<Campaigns />} />
          <Route path="owners" element={<Owners />} />
          <Route path="geography" element={<Geography />} />
          <Route path="creative" element={<Creative />} />
          <Route path="seo" element={<Seo />} />
          <Route path="video" element={<Video />} />
          <Route path="growth" element={<Growth />} />
          <Route path="messaging" element={<Messaging />} />
          <Route path="social" element={<Social />} />
          <Route path="decisions" element={<Decisions />} />
          <Route path="approvals" element={<Approvals />} />
          <Route path="data" element={<Data />} />
          <Route path="dashboards" element={<Dashboards />} />
          <Route path="automations" element={<Automations />} />
          <Route path="operations" element={<Operations />} />
          <Route path="intelligence" element={<Intelligence />} />
          <Route path="platform" element={<Platform />} />
          <Route path="acquisition" element={<Acquisition />} />
          <Route path="settings" element={<Settings />} />
        </Route>
        <Route path="embed/:token" element={<Embed />} />
        <Route path="enquire" element={<Enquire />} />
        <Route path="login" element={<Login />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}
