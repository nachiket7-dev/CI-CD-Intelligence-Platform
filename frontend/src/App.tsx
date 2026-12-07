import { Link, Navigate, Route, Routes } from "react-router-dom";

import { AppShell } from "./components/layout/AppShell";
import { EmptyState } from "./components/ui/DataState";
import { WorkspaceProvider } from "./lib/workspace";
import { DesignSystemPage } from "./pages/DesignSystemPage";
import { LandingPage } from "./pages/LandingPage";
import { ModelsPage } from "./pages/ModelsPage";
import { MonitorPage } from "./pages/MonitorPage";
import { PredictPage } from "./pages/PredictPage";
import { RunDetailPage } from "./pages/RunDetailPage";
import { RunsPage } from "./pages/RunsPage";

export function App() {
  return (
    <WorkspaceProvider>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<LandingPage />} />
          <Route path="runs" element={<RunsPage />} />
          <Route path="runs/:id" element={<RunDetailPage />} />
          <Route path="models" element={<ModelsPage />} />
          <Route path="monitor" element={<MonitorPage />} />
          <Route path="tracker" element={<Navigate to="/monitor?tab=accuracy" replace />} />
          <Route path="drift" element={<Navigate to="/monitor?tab=drift" replace />} />
          <Route path="integrations" element={<Navigate to="/monitor?tab=integrations" replace />} />
          <Route path="predict" element={<PredictPage />} />
          {import.meta.env.DEV && <Route path="design" element={<DesignSystemPage />} />}
          <Route path="*" element={<EmptyState title="Page not found" body="That address doesn't match a page here." action={<Link to="/">Go to overview</Link>} />} />
        </Route>
      </Routes>
    </WorkspaceProvider>
  );
}
