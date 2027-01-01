import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  FileText,
  PenLine,
  Plus,
  ScrollText,
  Trash2,
} from 'lucide-react';
import type { DocumentListItem } from '../../shared/types';
import { CONTENT_TYPE_LABELS } from '../../shared/types';
import { api, errorMessage } from '../lib/api';
import {
  STAGE_LABELS,
  documentEntryRoute,
  formatNumber,
  relativeTime,
} from '../lib/format';
import { useToast } from '../context/ToastContext';
import { ErrorState } from '../components/EmptyState';
import { ConfirmDialog } from '../components/Modal';
import { LoadingPanel } from '../components/Spinner';
import { useProject } from './ProjectLayout';

const STAGE_TONE: Record<string, string> = {
  setup: 'badge--neutral',
  brief: 'badge--info',
  outline: 'badge--gold',
  writing: 'badge--accent',
  complete: 'badge--ok',
};

export function ProjectOverviewPage() {
  const { project, refresh } = useProject();
  const navigate = useNavigate();
  const toast = useToast();
  const [documents, setDocuments] = useState<DocumentListItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<DocumentListItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const loadDocuments = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await api<{ documents: DocumentListItem[] }>(`/projects/${project.id}/documents`);
      setDocuments(res.documents);
    } catch (error) {
      setLoadError(errorMessage(error, 'The content list could not be loaded.'));
    }
  }, [project.id]);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  async function confirmDelete() {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await api(`/documents/${deleting.id}`, { method: 'DELETE' });
      toast.success(`“${deleting.title}” and its sections were deleted.`);
      setDeleting(null);
      await Promise.all([loadDocuments(), refresh()]);
    } catch (error) {
      toast.error(errorMessage(error, 'The content could not be deleted.'));
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="stack-lg">
      <section aria-label="Project at a glance" className="stat-cards">
        <div className="stat-card">
          <span className="stat-card__icon stat-card__icon--forest" aria-hidden="true">
            <FileText size={19} />
          </span>
          <div>
            <p className="stat-card__label">Content pieces</p>
            <p className="stat-card__value">{formatNumber(project.document_count)}</p>
          </div>
        </div>
        <div className="stat-card">
          <span className="stat-card__icon stat-card__icon--gold" aria-hidden="true">
            <PenLine size={19} />
          </span>
          <div>
            <p className="stat-card__label">Words written</p>
            <p className="stat-card__value">{formatNumber(project.words_written)}</p>
          </div>
        </div>
        <Link to={`/projects/${project.id}/knowledge`} className="stat-card stat-card--link">
          <span className="stat-card__icon stat-card__icon--ink" aria-hidden="true">
            <BookOpen size={19} />
          </span>
          <div>
            <p className="stat-card__label">Knowledge entries</p>
            <p className="stat-card__value">{formatNumber(project.knowledge_count)}</p>
          </div>
        </Link>
        <Link to={`/projects/${project.id}/rules`} className="stat-card stat-card--link">
          <span className="stat-card__icon stat-card__icon--clay" aria-hidden="true">
            <ScrollText size={19} />
          </span>
          <div>
            <p className="stat-card__label">Rules · banned words</p>
            <p className="stat-card__value">
              {formatNumber(project.rule_count)} · {formatNumber(project.banned_count)}
            </p>
          </div>
        </Link>
      </section>

      <section aria-labelledby="content-heading" className="section-block">
        <div className="section-head">
          <div>
            <h2 id="content-heading" className="section-title">
              Content
            </h2>
            <p className="section-subtitle">Every article, guide or page for this client, newest first.</p>
          </div>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => navigate(`/projects/${project.id}/documents/new`)}
          >
            <Plus size={17} aria-hidden="true" />
            New content
          </button>
        </div>

        {loadError ? (
          <ErrorState title="Content could not be loaded" message={loadError} onRetry={() => void loadDocuments()} />
        ) : documents === null ? (
          <LoadingPanel label="Loading content…" />
        ) : documents.length === 0 ? (
          <div className="card empty-card empty-card--compact">
            <div className="empty-card__icon" aria-hidden="true">
              <FileText size={24} />
            </div>
            <h3 className="empty-card__title">No content yet</h3>
            <p className="empty-card__body">
              Start with a working title and keyword. You’ll get a brief, an editable outline and a writing workspace
              that saves as you type. Before generating, make sure the knowledge base and rules reflect what this
              client expects — they shape every draft.
            </p>
            <div className="button-row">
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => navigate(`/projects/${project.id}/documents/new`)}
              >
                <Plus size={17} aria-hidden="true" />
                Create your first piece
              </button>
              <Link to={`/projects/${project.id}/knowledge`} className="btn btn--secondary">
                <BookOpen size={16} aria-hidden="true" />
                Add knowledge first
              </Link>
            </div>
          </div>
        ) : (
          <ul className="doc-list">
            {documents.map((doc) => (
              <li key={doc.id} className="doc-row card">
                <div className="doc-row__main">
                  <div className="doc-row__title-line">
                    <h3 className="doc-row__title">
                      <Link to={documentEntryRoute(doc)} className="stretched-link">
                        {doc.title}
                      </Link>
                    </h3>
                    <span className={`badge ${STAGE_TONE[doc.stage] ?? 'badge--neutral'}`}>
                      {doc.stage === 'complete' ? 'Complete' : STAGE_LABELS[doc.stage]}
                    </span>
                  </div>
                  <p className="doc-row__meta">
                    <span>{CONTENT_TYPE_LABELS[doc.content_type] ?? doc.content_type}</span>
                    <span aria-hidden="true">·</span>
                    <span>Keyword: {doc.primary_keyword}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {doc.section_count > 0
                        ? `${doc.sections_with_content} of ${doc.section_count} sections written`
                        : 'No outline yet'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {formatNumber(doc.total_words)} / {formatNumber(doc.target_words)} words
                    </span>
                  </p>
                </div>
                <div className="doc-row__side">
                  <span className="doc-row__date" title={doc.updated_at}>
                    Edited {relativeTime(doc.updated_at)}
                  </span>
                  <div className="doc-row__actions">
                    <Link
                      to={documentEntryRoute(doc)}
                      className="btn btn--secondary btn--sm"
                      aria-label={`Open ${doc.title}`}
                    >
                      Open <ArrowRight size={15} aria-hidden="true" />
                    </Link>
                    <button
                      type="button"
                      className="icon-btn icon-btn--danger"
                      onClick={() => setDeleting(doc)}
                      aria-label={`Delete ${doc.title}`}
                      title="Delete content"
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete this content?"
        confirmLabel="Delete content"
        tone="danger"
        busy={deleteBusy}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      >
        <p className="confirm-text">
          <strong>{deleting?.title}</strong>
          {deleting && deleting.sections_with_content > 0
            ? ` has ${deleting.sections_with_content} written ${deleting.sections_with_content === 1 ? 'section' : 'sections'} (${formatNumber(deleting.total_words)} words).`
            : ' has no written content yet.'}{' '}
          Its brief, outline and section text will be permanently removed. This cannot be undone.
        </p>
      </ConfirmDialog>
    </div>
  );
}
