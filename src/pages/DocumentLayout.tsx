import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Link, NavLink, Outlet, useLocation, useOutletContext, useParams } from 'react-router-dom';
import { ArrowLeft, Download, FileText, FolderKanban, Loader2 } from 'lucide-react';
import type { ContentDocumentDetail, ProjectSummary, Section } from '../../shared/types';
import { CONTENT_TYPE_LABELS } from '../../shared/types';
import { api, ApiError, downloadFile, errorMessage } from '../lib/api';
import {
  STAGE_LABELS,
  computeDocumentMeta,
  documentEntryRoute,
  formatNumber,
} from '../lib/format';
import { useToast } from '../context/ToastContext';
import { EmptyState, ErrorState } from '../components/EmptyState';
import { LoadingPanel } from '../components/Spinner';

/** Imperative hooks the writing workspace registers so the header can flush saves before exporting. */
export interface WorkspaceHandle {
  /** Persist any pending editor changes. Resolves true when the section is saved (or was already clean). */
  flush: () => Promise<boolean>;
  /** Current editor HTML, including unsaved edits. */
  getLiveHtml: () => string | null;
}

export interface DocumentContextValue {
  document: ContentDocumentDetail;
  replaceDocument: (doc: ContentDocumentDetail) => void;
  updateSections: (next: Section[] | ((current: Section[]) => Section[])) => void;
  refreshDocument: () => Promise<void>;
  workspaceRef: RefObject<WorkspaceHandle | null>;
  projectName: string;
}

export function useDocument(): DocumentContextValue {
  return useOutletContext<DocumentContextValue>();
}

const TABS = [
  { segment: 'setup', label: 'Setup' },
  { segment: 'brief', label: 'Brief' },
  { segment: 'outline', label: 'Outline' },
  { segment: 'write', label: 'Write' },
] as const;

const STAGE_TONE: Record<string, string> = {
  setup: 'badge--neutral',
  brief: 'badge--info',
  outline: 'badge--gold',
  writing: 'badge--accent',
  complete: 'badge--ok',
};

export function DocumentLayout() {
  const { id = '' } = useParams();
  const location = useLocation();
  const toast = useToast();
  const [document, setDocument] = useState<ContentDocumentDetail | null>(null);
  const [projectName, setProjectName] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [exporting, setExporting] = useState<'md' | 'html' | null>(null);
  const workspaceRef = useRef<WorkspaceHandle | null>(null);

  const load = useCallback(async (): Promise<ContentDocumentDetail | null> => {
    setError(null);
    try {
      const res = await api<{ document: ContentDocumentDetail }>(`/documents/${id}`);
      setDocument(res.document);
      setNotFound(false);
      return res.document;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setNotFound(true);
      } else {
        setError(errorMessage(err, 'The document could not be loaded.'));
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    setDocument(null);
    setProjectName('');
    setNotFound(false);
    setError(null);
    void load();
  }, [load]);

  const projectId = document?.project_id;
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    api<{ project: ProjectSummary }>(`/projects/${projectId}`)
      .then((res) => {
        if (!cancelled) setProjectName(res.project.name);
      })
      .catch(() => {
        // The document still works without the project name; the breadcrumb falls back to "Project".
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const replaceDocument = useCallback((next: ContentDocumentDetail) => {
    setDocument(next);
  }, []);

  const updateSections = useCallback((next: Section[] | ((current: Section[]) => Section[])) => {
    setDocument((current) => {
      if (!current) return current;
      const sections = typeof next === 'function' ? next(current.sections) : next;
      return { ...current, ...computeDocumentMeta(sections, current.brief) };
    });
  }, []);

  const refreshDocument = useCallback(async () => {
    await load();
  }, [load]);

  const activeTab = TABS.find((tab) => location.pathname.endsWith(`/${tab.segment}`)) ?? TABS[0];

  async function handleExport(format: 'md' | 'html') {
    if (!document || exporting) return;
    setExporting(format);
    try {
      if (workspaceRef.current) {
        const ok = await workspaceRef.current.flush();
        if (!ok) {
          toast.error('Your latest edits could not be saved, so the export was cancelled. Fix the save error and try again.');
          return;
        }
      }
      const fallback = `document.${format}`;
      const filename = await downloadFile(`/documents/${document.id}/export?format=${format}`, fallback);
      toast.success(`Downloaded ${filename}`);
    } catch (err) {
      toast.error(errorMessage(err, `The ${format.toUpperCase()} export could not be downloaded.`));
    } finally {
      setExporting(null);
    }
  }

  if (loading) return <LoadingPanel label="Opening document…" />;

  if (notFound) {
    return (
      <div className="page page--centered">
        <EmptyState
          icon={<FolderKanban size={28} />}
          title="Content not found"
          action={
            <Link to="/" className="btn btn--primary">
              Back to projects
            </Link>
          }
        >
          <p>This content doesn’t exist, or it belongs to another account.</p>
        </EmptyState>
      </div>
    );
  }

  if (error || !document) {
    return (
      <div className="page">
        <ErrorState title="The document could not be loaded" message={error ?? 'Unknown error.'} onRetry={() => void load()} />
      </div>
    );
  }

  const writeHref = `${documentEntryRoute(document)}`;

  return (
    <div className="doc-shell">
      <header className="doc-header">
        <div className="doc-header__top">
          <nav className="breadcrumb" aria-label="Breadcrumb">
            <Link to="/" className="breadcrumb__link">
              <ArrowLeft size={15} aria-hidden="true" /> Projects
            </Link>
            <span className="breadcrumb__sep" aria-hidden="true">
              /
            </span>
            <Link to={`/projects/${document.project_id}`} className="breadcrumb__link">
              {projectName || 'Project'}
            </Link>
            <span className="breadcrumb__sep" aria-hidden="true">
              /
            </span>
            <span className="breadcrumb__current" aria-current="page">
              {document.title}
            </span>
          </nav>

          <div className="doc-header__exports">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => void handleExport('md')}
              disabled={exporting !== null}
              title="Download the saved sections as Markdown"
            >
              {exporting === 'md' ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
              Export Markdown
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => void handleExport('html')}
              disabled={exporting !== null}
              title="Download the saved sections as a standalone HTML page"
            >
              {exporting === 'html' ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
              Export HTML
            </button>
          </div>
        </div>

        <div className="doc-header__main">
          <div className="doc-header__title-wrap">
            <FileText size={20} aria-hidden="true" className="doc-header__icon" />
            <h1 className="doc-header__title">{document.title}</h1>
            <span className={`badge ${STAGE_TONE[document.stage] ?? 'badge--neutral'}`}>{STAGE_LABELS[document.stage]}</span>
          </div>
          <div className="doc-header__meta">
            <span className="meta-chip">{CONTENT_TYPE_LABELS[document.content_type] ?? document.content_type}</span>
            <span className="meta-chip">Keyword: {document.primary_keyword}</span>
            <span className="meta-chip">
              {formatNumber(document.total_words)} / {formatNumber(
                document.sections.length > 0 ? document.target_words_total : document.target_words,
              )}{' '}
              words
            </span>
            <span className="meta-chip">
              {document.section_count === 0
                ? 'No sections yet'
                : `${document.sections_with_content} of ${document.section_count} sections written`}
            </span>
          </div>
        </div>

        <nav className="doc-tabs" aria-label="Document workflow">
          {TABS.map((tab, index) => {
            const isWrite = tab.segment === 'write';
            return (
              <NavLink
                key={tab.segment}
                to={isWrite ? writeHref : `/documents/${document.id}/${tab.segment}`}
                className={({ isActive }) => `doc-tab ${isActive ? 'doc-tab--active' : ''}`}
              >
                <span className="doc-tab__num" aria-hidden="true">
                  {index + 1}
                </span>
                <span>{tab.label}</span>
              </NavLink>
            );
          })}
        </nav>
      </header>

      <div className="doc-body" data-active-tab={activeTab.segment}>
        <Outlet
          context={
            {
              document,
              replaceDocument,
              updateSections,
              refreshDocument,
              workspaceRef,
              projectName,
            } satisfies DocumentContextValue
          }
        />
      </div>
    </div>
  );
}
