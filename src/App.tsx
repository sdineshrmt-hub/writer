import {
  createBrowserRouter,
  Navigate,
  Outlet,
  RouterProvider,
  useLocation,
  useRouteError,
} from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './context/ToastContext';
import { AppShell } from './components/AppShell';
import { LoadingPanel } from './components/Spinner';
import { EmptyState } from './components/EmptyState';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { AiSettingsPage } from './pages/AiSettingsPage';
import { NewDocumentPage } from './pages/NewDocumentPage';
import { ProjectLayout } from './pages/ProjectLayout';
import { ProjectOverviewPage } from './pages/ProjectOverviewPage';
import { ProjectKnowledgePage } from './pages/ProjectKnowledgePage';
import { ProjectRulesPage } from './pages/ProjectRulesPage';
import { ProjectSettingsPage } from './pages/ProjectSettingsPage';
import { DocumentLayout } from './pages/DocumentLayout';
import { DocumentSetupPage } from './pages/DocumentSetupPage';
import { DocumentBriefPage } from './pages/DocumentBriefPage';
import { DocumentOutlinePage } from './pages/DocumentOutlinePage';
import { DocumentWritePage } from './pages/DocumentWritePage';
import { AlertTriangle, Compass } from 'lucide-react';

function BootSplash() {
  return (
    <div className="boot-splash">
      <LoadingPanel label="Opening your workspace…" />
    </div>
  );
}

function ProtectedShell() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <BootSplash />;
  if (!user) {
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

function PublicOnly() {
  const { user, loading } = useAuth();
  if (loading) return <BootSplash />;
  if (user) return <Navigate to="/" replace />;
  return <Outlet />;
}

function NotFoundPage() {
  return (
    <div className="page page--centered">
      <EmptyState
        icon={<Compass size={28} />}
        title="Page not found"
        action={
          <a className="btn btn--primary" href="/">
            Back to projects
          </a>
        }
      >
        <p>The page you were looking for doesn’t exist or may have been moved.</p>
      </EmptyState>
    </div>
  );
}

function RouteErrorPage() {
  const error = useRouteError() as { status?: number; statusText?: string; message?: string } | null;
  const notFound = error?.status === 404;
  return (
    <div className="page page--centered">
      <EmptyState
        tone="error"
        icon={<AlertTriangle size={28} />}
        title={notFound ? 'Page not found' : 'Something went wrong'}
        action={
          <a className="btn btn--primary" href="/">
            Back to projects
          </a>
        }
      >
        <p>
          {notFound
            ? 'The page you were looking for doesn’t exist.'
            : 'An unexpected error interrupted this page. Reloading usually fixes it.'}
        </p>
      </EmptyState>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <PublicOnly />,
    errorElement: <RouteErrorPage />,
    children: [
      { path: '/login', element: <LoginPage /> },
      { path: '/register', element: <RegisterPage /> },
    ],
  },
  {
    element: <ProtectedShell />,
    errorElement: <RouteErrorPage />,
    children: [
      { path: '/', element: <ProjectsPage /> },
      { path: '/settings/ai', element: <AiSettingsPage /> },
      { path: '/projects/:projectId/documents/new', element: <NewDocumentPage /> },
      {
        path: '/projects/:projectId',
        element: <ProjectLayout />,
        children: [
          { index: true, element: <ProjectOverviewPage /> },
          { path: 'knowledge', element: <ProjectKnowledgePage /> },
          { path: 'rules', element: <ProjectRulesPage /> },
          { path: 'settings', element: <ProjectSettingsPage /> },
        ],
      },
      {
        path: '/documents/:id',
        element: <DocumentLayout />,
        children: [
          { index: true, element: <Navigate to="setup" replace /> },
          { path: 'setup', element: <DocumentSetupPage /> },
          { path: 'brief', element: <DocumentBriefPage /> },
          { path: 'outline', element: <DocumentOutlinePage /> },
          { path: 'write', element: <DocumentWritePage /> },
        ],
      },
    ],
  },
  { path: '*', element: <NotFoundPage /> },
]);

export function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </ToastProvider>
  );
}
