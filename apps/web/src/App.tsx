import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { Toaster } from 'sonner';
import { AppShell } from './components/shell';
import { AuthProvider } from './lib/auth';
import { ThemeProvider, useResolvedDark } from './lib/theme';
import { AskPage } from './pages/ask';
import { AuthPage } from './pages/auth';
import { DashboardPage, DashboardsPage } from './pages/dashboards';
import { HistoryPage } from './pages/history';
import { SavedPage } from './pages/saved';
import { SchemaPage } from './pages/schema';
import { SettingsPage } from './pages/settings';

function ThemedToaster() {
  const dark = useResolvedDark();
  return <Toaster richColors closeButton position="bottom-right" theme={dark ? 'dark' : 'light'} />;
}

function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-center">
      <p className="font-mono text-sm text-muted">404</p>
      <h1 className="text-xl font-semibold">Page not found</h1>
      <Link to="/" className="text-sm font-medium text-accent hover:underline">
        Back to asking questions
      </Link>
    </div>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<AuthPage mode="login" />} />
          <Route path="/register" element={<AuthPage mode="register" />} />
          <Route
            element={
              <AuthProvider>
                <AppShell />
              </AuthProvider>
            }
          >
            <Route index element={<AskPage />} />
            <Route path="history" element={<HistoryPage />} />
            <Route path="saved" element={<SavedPage />} />
            <Route path="dashboards" element={<DashboardsPage />} />
            <Route path="dashboards/:id" element={<DashboardPage />} />
            <Route path="schema" element={<SchemaPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </BrowserRouter>
      <ThemedToaster />
    </ThemeProvider>
  );
}
