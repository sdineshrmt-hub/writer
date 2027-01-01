import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { BookOpen, ExternalLink, Pencil, Plus, Trash2 } from 'lucide-react';
import { KNOWLEDGE_CATEGORIES, type KnowledgeEntry } from '../../shared/types';
import { api, ApiError, errorMessage } from '../lib/api';
import { relativeTime } from '../lib/format';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog, Modal } from '../components/Modal';
import { Field, describedBy } from '../components/Field';
import { Toggle } from '../components/Toggle';
import { ErrorState } from '../components/EmptyState';
import { LoadingPanel, Spinner } from '../components/Spinner';
import { useProject } from './ProjectLayout';

export function ProjectKnowledgePage() {
  const { project, refresh } = useProject();
  const toast = useToast();
  const [entries, setEntries] = useState<KnowledgeEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ entry: KnowledgeEntry | null } | null>(null);
  const [deleting, setDeleting] = useState<KnowledgeEntry | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await api<{ entries: KnowledgeEntry[] }>(`/projects/${project.id}/knowledge`);
      setEntries(res.entries);
    } catch (error) {
      setLoadError(errorMessage(error, 'The knowledge base could not be loaded.'));
    }
  }, [project.id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleEnabled(entry: KnowledgeEntry) {
    setTogglingId(entry.id);
    try {
      const res = await api<{ entry: KnowledgeEntry }>(`/knowledge/${entry.id}`, {
        method: 'PATCH',
        body: { enabled: !entry.enabled },
      });
      setEntries((current) => current?.map((item) => (item.id === entry.id ? res.entry : item)) ?? null);
      void refresh();
    } catch (error) {
      toast.error(errorMessage(error, 'The entry could not be updated.'));
    } finally {
      setTogglingId(null);
    }
  }

  async function confirmDelete() {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await api(`/knowledge/${deleting.id}`, { method: 'DELETE' });
      toast.success(`“${deleting.title}” was removed from the knowledge base.`);
      setDeleting(null);
      await Promise.all([load(), refresh()]);
    } catch (error) {
      toast.error(errorMessage(error, 'The entry could not be deleted.'));
    } finally {
      setDeleteBusy(false);
    }
  }

  const enabledCount = entries?.filter((entry) => entry.enabled).length ?? 0;

  return (
    <div className="stack-lg">
      <div className="section-head">
        <div>
          <h2 className="section-title">Knowledge base</h2>
          <p className="section-subtitle">
            The facts the AI is allowed to use: services, prices, differentiators, proof and restrictions. Only enabled
            entries are sent to the model, and it is told not to invent anything beyond them.
          </p>
        </div>
        <button type="button" className="btn btn--primary" onClick={() => setEditing({ entry: null })}>
          <Plus size={17} aria-hidden="true" />
          Add knowledge
        </button>
      </div>

      {entries && entries.length > 0 ? (
        <p className="inline-note">
          {enabledCount} of {entries.length} {entries.length === 1 ? 'entry is' : 'entries are'} enabled and included in
          AI prompts. {entries.length - enabledCount > 0 ? 'Disabled entries are saved but ignored.' : ''}
        </p>
      ) : null}

      {loadError ? <ErrorState title="Knowledge base could not be loaded" message={loadError} onRetry={() => void load()} /> : null}

      {!loadError && entries === null ? <LoadingPanel label="Loading knowledge base…" /> : null}

      {!loadError && entries !== null && entries.length === 0 ? (
        <div className="card empty-card">
          <div className="empty-card__icon" aria-hidden="true">
            <BookOpen size={26} />
          </div>
          <h2 className="empty-card__title">Give the AI something true to work with</h2>
          <p className="empty-card__body">
            Add the facts a new writer would need on their first day: what the business sells, what it costs, who it
            serves, why customers choose it and what it must never claim. Without entries here, generated drafts stay
            general on purpose.
          </p>
          <button type="button" className="btn btn--primary" onClick={() => setEditing({ entry: null })}>
            <Plus size={17} aria-hidden="true" />
            Add the first entry
          </button>
        </div>
      ) : null}

      {!loadError && entries !== null && entries.length > 0 ? (
        <ul className="entry-list">
          {entries.map((entry) => (
            <li key={entry.id} className={`card entry-card ${entry.enabled ? '' : 'entry-card--disabled'}`}>
              <div className="entry-card__head">
                <div className="entry-card__title-wrap">
                  <span className="badge badge--neutral">{entry.category}</span>
                  <h3 className="entry-card__title">{entry.title}</h3>
                </div>
                <div className="entry-card__controls">
                  <span className="entry-card__state">{entry.enabled ? 'Included in AI prompts' : 'Ignored by AI'}</span>
                  <Toggle
                    checked={entry.enabled}
                    onChange={() => void toggleEnabled(entry)}
                    label={`${entry.enabled ? 'Disable' : 'Enable'} ${entry.title}`}
                    disabled={togglingId === entry.id}
                  />
                </div>
              </div>
              <p className="entry-card__content">{entry.content}</p>
              <footer className="entry-card__foot">
                <div className="entry-card__meta">
                  {entry.source_url ? (
                    <a href={entry.source_url} target="_blank" rel="noopener noreferrer" className="link">
                      <ExternalLink size={14} aria-hidden="true" />
                      {entry.source_url}
                    </a>
                  ) : (
                    <span className="muted">No source URL</span>
                  )}
                  <span className="muted">Updated {relativeTime(entry.updated_at)}</span>
                </div>
                <div className="entry-card__actions">
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => setEditing({ entry })}
                  >
                    <Pencil size={15} aria-hidden="true" />
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm btn--danger-text"
                    onClick={() => setDeleting(entry)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    Delete
                  </button>
                </div>
              </footer>
            </li>
          ))}
        </ul>
      ) : null}

      {editing ? (
        <KnowledgeFormModal
          key={editing.entry?.id ?? 'new'}
          projectId={project.id}
          entry={editing.entry}
          onClose={() => setEditing(null)}
          onSaved={async (saved, wasNew) => {
            setEditing(null);
            toast.success(wasNew ? `“${saved.title}” added to the knowledge base.` : `“${saved.title}” updated.`);
            await Promise.all([load(), refresh()]);
          }}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete knowledge entry?"
        confirmLabel="Delete entry"
        tone="danger"
        busy={deleteBusy}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      >
        <p className="confirm-text">
          <strong>{deleting?.title}</strong> will be permanently removed. Future briefs, outlines and sections will no
          longer have access to this fact.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function KnowledgeFormModal({
  projectId,
  entry,
  onClose,
  onSaved,
}: {
  projectId: string;
  entry: KnowledgeEntry | null;
  onClose: () => void;
  onSaved: (entry: KnowledgeEntry, wasNew: boolean) => void | Promise<void>;
}) {
  const ids = { category: useId(), title: useId(), content: useId(), source: useId() };
  const [category, setCategory] = useState(entry?.category ?? 'Brand');
  const [title, setTitle] = useState(entry?.title ?? '');
  const [content, setContent] = useState(entry?.content ?? '');
  const [sourceUrl, setSourceUrl] = useState(entry?.source_url ?? '');
  const [enabled, setEnabled] = useState(entry?.enabled ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setFormError(null);
    const nextErrors: Record<string, string> = {};
    if (!title.trim()) nextErrors.title = 'Give this fact a short title.';
    if (!content.trim()) nextErrors.content = 'Write the fact itself.';
    if (sourceUrl.trim() && !/^https?:\/\//i.test(sourceUrl.trim())) {
      nextErrors.source_url = 'Use a full http:// or https:// URL, or leave this blank.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setBusy(true);
    try {
      const body = {
        category,
        title: title.trim(),
        content: content.trim(),
        source_url: sourceUrl.trim() || null,
        enabled,
      };
      const res = entry
        ? await api<{ entry: KnowledgeEntry }>(`/knowledge/${entry.id}`, { method: 'PATCH', body })
        : await api<{ entry: KnowledgeEntry }>(`/projects/${projectId}/knowledge`, { method: 'POST', body });
      await onSaved(res.entry, !entry);
    } catch (error) {
      if (error instanceof ApiError) {
        setErrors(error.fieldErrors());
        if (Object.keys(error.fieldErrors()).length === 0) setFormError(error.message);
      } else {
        setFormError(errorMessage(error, 'The entry could not be saved.'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={entry ? 'Edit knowledge entry' : 'Add knowledge entry'}
      description="Write facts in plain language. If something is unconfirmed, leave it out rather than guessing."
      onClose={onClose}
      dismissable={!busy}
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="knowledge-form" className="btn btn--primary" disabled={busy}>
            {busy ? (
              <>
                <Spinner size={14} label="Saving entry" /> Saving…
              </>
            ) : entry ? (
              'Save changes'
            ) : (
              'Add entry'
            )}
          </button>
        </>
      }
    >
      <form id="knowledge-form" className="form-stack" onSubmit={submit} noValidate>
        {formError ? (
          <div className="form-alert" role="alert">
            {formError}
          </div>
        ) : null}
        <div className="form-grid form-grid--2">
          <Field label="Category" htmlFor={ids.category} error={errors.category}>
            <select id={ids.category} className="select" value={category} onChange={(event) => setCategory(event.target.value)}>
              {KNOWLEDGE_CATEGORIES.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Title" htmlFor={ids.title} error={errors.title} hint="A short label you’ll recognise later.">
            <input
              id={ids.title}
              className="input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="New patient exam"
              aria-invalid={Boolean(errors.title)}
              aria-describedby={describedBy(ids.title, errors.title, 'hint')}
              data-autofocus
            />
          </Field>
        </div>
        <Field label="Fact" htmlFor={ids.content} error={errors.content} hint="Everything the AI may say about this topic. Mention any limits or conditions.">
          <textarea
            id={ids.content}
            className="textarea"
            rows={5}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder="The new patient exam includes X-rays, a cleaning and a written treatment plan for one flat fee."
            aria-invalid={Boolean(errors.content)}
            aria-describedby={describedBy(ids.content, errors.content, 'hint')}
          />
        </Field>
        <Field
          label="Source URL"
          htmlFor={ids.source}
          optional
          error={errors.source_url}
          hint="A public page that backs up this fact (for example a pricing or services page). It also lets the AI link to that page in drafts."
        >
          <input
            id={ids.source}
            className="input"
            value={sourceUrl}
            onChange={(event) => setSourceUrl(event.target.value)}
            placeholder="https://acme-dental.com/pricing"
            inputMode="url"
            spellCheck={false}
            aria-invalid={Boolean(errors.source_url)}
            aria-describedby={describedBy(ids.source, errors.source_url, 'hint')}
          />
        </Field>
        <label className="checkbox-row">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          <span>
            Include this entry in AI prompts
            <span className="checkbox-row__hint">Uncheck to keep the fact saved but hidden from the model.</span>
          </span>
        </label>
      </form>
    </Modal>
  );
}
