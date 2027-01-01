import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useOutletContext, useParams } from 'react-router-dom';
import { ArrowLeft, FolderKanban, Globe } from 'lucide-react';
import type { ProjectSummary } from '../../shared/types';
import { api, ApiError, errorMessage } from '../lib/api';
import { EmptyState, ErrorState } from '../components/EmptyState';
import { LoadingPanel } from '../components/Spinner';

export interface ProjectContextValue {
  project: ProjectSummary;
  refresh: () => Promise<void>;
}

export function useProject(): ProjectContextValue {
  return useOutletContext<ProjectContextValue>();
}

const TABS = [
  { to: '/projects/:id', label: 'Overview', end: true, segment: '' },
  { to: '/projects/:id/knowledge', label: 'Knowledge', end: false, segment: 'knowledge' },
  { to: '/projects/:id/rules', label: 'Rules & banned words', end: false, segment: 'rules' },
  { to: '/projects/:id/settings', label: 'Settings', end: false, segment: 'settings' },
];

export function ProjectLayout() {
  const { projectId = '' } = useParams();
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await api<{ project: ProjectSummary }>(`/projects/${projectId}`);
      setProject(res.project);
      setNotFound(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setNotFound(true);
      } else {
        setError(errorMessage(err, 'The project could not be loaded.'));
      }
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setLoading(true);
    setProject(null);
    setNotFound(false);
    void load();
  }, [load]);

  if (loading) return <LoadingPanel label="Loading project…" />;

  if (notFound) {
    return (
      <div className="page page--centered">
        <EmptyState
          icon={<FolderKanban size={28} />}
          title="Project not found"
          action={
            <Link to="/" className="btn btn--primary">
              Back to projects
            </Link>
          }
        >
          <p>This project doesn’t exist, or it belongs to another account.</p>
        </EmptyState>
      </div>
    );
  }

  if (error || !project) {
    return (
      <div className="page">
        <ErrorState title="Project could not be loaded" message={error ?? 'Unknown error.'} onRetry={() => void load()} />
      </div>
    );
  }

  return (
    <div className="page">
      <nav className="breadcrumb" aria-label="Breadcrumb">
        <Link to="/" className="breadcrumb__link">
          <ArrowLeft size={15} aria-hidden="true" /> Projects
        </Link>
        <span className="breadcrumb__sep" aria-hidden="true">
          /
        </span>
        <span className="breadcrumb__current" aria-current="page">
          {project.name}
        </span>
      </nav>

      <header className="project-head">
        <div className="project-head__main">
          <p className="eyebrow">Project</p>
          <h1 className="page-title">{project.name}</h1>
          <div className="project-head__meta">
            {project.domain ? (
              <span className="meta-chip">
                <Globe size={14} aria-hidden="true" /> {project.domain}
              </span>
            ) : null}
            {project.industry ? <span className="meta-chip">{project.industry}</span> : null}
            <span className="meta-chip">Language: {project.language}</span>
          </div>
          {project.description ? <p className="project-head__desc">{project.description}</p> : null}
        </div>
      </header>

      <nav className="tabs" aria-label="Project sections">
        {TABS.map((tab) => (
          <NavLink
            key={tab.segment || 'overview'}
            to={tab.to.replace(':id', project.id)}
            end={tab.end}
            className={({ isActive }) => `tab ${isActive ? 'tab--active' : ''}`}
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>

      <Outlet context={{ project, refresh: load } satisfies ProjectContextValue} />
    </div>
  );
}
