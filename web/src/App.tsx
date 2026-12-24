import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Spinner } from './components/ui';
import { useAuth } from './lib/auth';
import { CallProvider } from './chat/CallProvider';
import { ChatProvider } from './chat/ChatProvider';
import ForcedChangePassword from './pages/ChangePassword';
import Login from './pages/Login';
import TasksPage from './pages/TasksPage';

// Heavier / less frequently visited screens are split out of the main bundle.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Drafts = lazy(() => import('./pages/Drafts'));
const DeletedItems = lazy(() => import('./pages/DeletedItems'));
const Recurring = lazy(() => import('./pages/Recurring'));
const SeriesDetail = lazy(() => import('./pages/SeriesDetail'));
const Reports = lazy(() => import('./pages/Reports'));
const Settings = lazy(() => import('./pages/Settings'));
const Projects = lazy(() => import('./pages/Projects'));
const MyDay = lazy(() => import('./pages/MyDay'));
const ChatPage = lazy(() => import('./chat/ChatPage'));

function Protected({ children }: { children: React.ReactElement }) {
  const { user, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="flex h-dvh items-center justify-center"><Spinner className="size-8" /></div>;
  if (!user) return <Navigate to="/login" state={{ from: loc.pathname + loc.search }} replace />;
  if (user.mustChangePassword) return <ForcedChangePassword />;
  return children;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<Protected><ChatProvider><CallProvider><Layout /></CallProvider></ChatProvider></Protected>}>
        <Route index element={<Navigate to="/tasks/my-day" replace />} />
        <Route path="/tasks/my-day" element={<Lazy><MyDay /></Lazy>} />
        <Route path="/tasks/:view" element={<TasksPage />} />
        <Route path="/projects" element={<Lazy><Projects /></Lazy>} />
        <Route path="/chat" element={<Lazy><ChatPage /></Lazy>} />
        <Route path="/drafts" element={<Lazy><Drafts /></Lazy>} />
        <Route path="/deleted" element={<Lazy><DeletedItems /></Lazy>} />
        <Route path="/recurring" element={<Lazy><Recurring /></Lazy>} />
        <Route path="/recurring/:id" element={<Lazy><SeriesDetail /></Lazy>} />
        <Route path="/dashboard" element={<Lazy><Dashboard /></Lazy>} />
        <Route path="/reports" element={<Lazy><Reports /></Lazy>} />
        <Route path="/settings" element={<Lazy><Settings /></Lazy>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

const Lazy = ({ children }: { children: React.ReactElement }) => (
  <Suspense fallback={
    <div className="space-y-4 p-6" aria-label="Loading">
      <div className="skeleton h-3 w-40" /><div className="skeleton h-9 w-80" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-32 !rounded-[18px]" />)}</div>
      <div className="skeleton h-64 !rounded-[18px]" />
    </div>
  }>{children}</Suspense>
);
