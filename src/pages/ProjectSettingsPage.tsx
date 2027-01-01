import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Save, Trash2 } from 'lucide-react';
import type { ProjectSummary } from '../../shared/types';
import { api, ApiError, errorMessage } from '../lib/api';
import { formatDate, formatNumber } from '../lib/format';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog } from '../components/Modal';
import { Field, describedBy } from '../components/Field';
import { Spinner } from '../components/Spinner';
import { useProject } from './ProjectLayout';

function isLoopbackOrDomain(value: string): boolean {
  return !/^https?:\/\//i.test(value);
}

export function ProjectSettingsPage() {
  const { project, refresh } = useProject();
  const navigate = useNavigate();
  const toast = useToast();
  const ids = {
    name: useId(),
    domain: useId(),
    industry: useId(),
    description: useId(),
    audience: useId(),
    tone: useId(),
    language: useId(),
    notes: useId(),
  };
  const [form, setForm] = useState({
    name: project.name,
    domain: project.domain ?? '',
    industry: project.industry ?? '',
    description: project.description ?? '',
    audience: project.audience ?? '',
    tone: project.tone ?? '',
    language: project.language,
    notes: project.notes ?? '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setFormError(null);
    const nextErrors: Record<string, string> = {};
    if (!form.name.trim()) nextErrors.name = 'Give the project a name.';
    if (form.domain.trim() && !isLoopbackOrDomain(form.domain.trim())) {
      nextErrors.domain = 'Enter just the domain, such as acme-dental.com — no https://.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSaving(true);
    try {
      const res = await api<{ project: ProjectSummary }>(`/projects/${project.id}`, {
        method: 'PATCH',
        body: {
          name: form.name.trim(),
          domain: form.domain.trim() || null,
          industry: form.industry.trim() || null,
          description: form.description.trim() || null,
          audience: form.audience.trim() || null,
          tone: form.tone.trim() || null,
          language: form.language.trim() || 'English',
          notes: form.notes.trim() || null,
        },
      });
      toast.success('Project settings saved.');
      setErrors({});
      if (res.project.name !== project.name) {
        // Refresh so the layout header and browser title reflect the new name.
        await refresh();
      } else {
        await refresh();
      }
    } catch (error) {
      if (error instanceof ApiError) {
        const fieldErrors = error.fieldErrors();
        setErrors(fieldErrors);
        if (Object.keys(fieldErrors).length === 0) setFormError(error.message);
      } else {
        setFormError(errorMessage(error, 'Project settings could not be saved.'));
      }
    } finally {
      setSaving(false);
    }
  }

  async function deleteProject() {
    if (deleteBusy) return;
    setDeleteBusy(true);
    try {
      await api(`/projects/${project.id}`, { method: 'DELETE' });
      toast.success(`Project “${project.name}” deleted.`);
      navigate('/');
    } catch (error) {
      toast.error(errorMessage(error, 'The project could not be deleted.'));
      setDeleteBusy(false);
    }
  }

  const expectedName = project.name.trim().toLowerCase();
  const canDelete = deleteConfirm.trim().toLowerCase() === expectedName && deleteConfirm.trim().length > 0;

  return (
    <div className="stack-lg">
      <section className="section-block" aria-labelledby="settings-heading">
        <div className="section-head">
          <div>
            <h2 id="settings-heading" className="section-title">
              Project settings
            </h2>
            <p className="section-subtitle">
              These details are included in every AI prompt for this client, so keep them accurate and current.
            </p>
          </div>
        </div>

        <form className="card form-card form-stack" onSubmit={submit} noValidate>
          {formError ? (
            <div className="form-alert" role="alert">
              {formError}
            </div>
          ) : null}
          <div className="form-grid form-grid--2">
            <Field label="Project name" htmlFor={ids.name} error={errors.name}>
              <input
                id={ids.name}
                className="input"
                value={form.name}
                onChange={(event) => set('name', event.target.value)}
                aria-invalid={Boolean(errors.name)}
                aria-describedby={describedBy(ids.name, errors.name)}
              />
            </Field>
            <Field label="Website domain" htmlFor={ids.domain} optional error={errors.domain} hint="Generated drafts may only link to this domain and to knowledge entry source URLs.">
              <input
                id={ids.domain}
                className="input"
                value={form.domain}
                onChange={(event) => set('domain', event.target.value)}
                placeholder="acme-dental.com"
                aria-invalid={Boolean(errors.domain)}
                aria-describedby={describedBy(ids.domain, errors.domain, 'hint')}
              />
            </Field>
          </div>
          <div className="form-grid form-grid--2">
            <Field label="Industry" htmlFor={ids.industry} optional error={errors.industry}>
              <input id={ids.industry} className="input" value={form.industry} onChange={(event) => set('industry', event.target.value)} />
            </Field>
            <Field label="Language" htmlFor={ids.language} error={errors.language}>
              <input
                id={ids.language}
                className="input"
                value={form.language}
                onChange={(event) => set('language', event.target.value)}
                aria-invalid={Boolean(errors.language)}
              />
            </Field>
          </div>
          <Field label="What the business does" htmlFor={ids.description} optional error={errors.description}>
            <textarea
              id={ids.description}
              className="textarea"
              rows={3}
              value={form.description}
              onChange={(event) => set('description', event.target.value)}
            />
          </Field>
          <div className="form-grid form-grid--2">
            <Field label="Default audience" htmlFor={ids.audience} optional error={errors.audience} hint="Pre-fills new content forms. You can override it per piece.">
              <input id={ids.audience} className="input" value={form.audience} onChange={(event) => set('audience', event.target.value)} />
            </Field>
            <Field label="Default tone of voice" htmlFor={ids.tone} optional error={errors.tone}>
              <input id={ids.tone} className="input" value={form.tone} onChange={(event) => set('tone', event.target.value)} />
            </Field>
          </div>
          <Field label="Notes for the AI" htmlFor={ids.notes} optional error={errors.notes} hint="Standing context every article should keep in mind.">
            <textarea
              id={ids.notes}
              className="textarea"
              rows={3}
              value={form.notes}
              onChange={(event) => set('notes', event.target.value)}
            />
          </Field>
          <div className="form-actions">
            <button type="submit" className="btn btn--primary" disabled={saving}>
              {saving ? (
                <>
                  <Spinner size={14} label="Saving settings" /> Saving…
                </>
              ) : (
                <>
                  <Save size={16} aria-hidden="true" /> Save settings
                </>
              )}
            </button>
            <span className="muted">Created {formatDate(project.created_at)}</span>
          </div>
        </form>
      </section>

      <section className="section-block" aria-labelledby="danger-heading">
        <div className="card danger-zone">
          <div className="danger-zone__text">
            <h2 id="danger-heading" className="danger-zone__title">
              <AlertTriangle size={18} aria-hidden="true" /> Danger zone
            </h2>
            <p>
              Deleting this project permanently removes its knowledge base, writing rules, banned words and all{' '}
              {formatNumber(project.document_count)} content {project.document_count === 1 ? 'piece' : 'pieces'} (
              {formatNumber(project.words_written)} words written). This cannot be undone.
            </p>
          </div>
          <button type="button" className="btn btn--danger" onClick={() => setDeleteOpen(true)}>
            <Trash2 size={16} aria-hidden="true" /> Delete project
          </button>
        </div>
      </section>

      <ConfirmDialog
        open={deleteOpen}
        title={`Delete “${project.name}”?`}
        confirmLabel="Delete project permanently"
        tone="danger"
        busy={deleteBusy}
        onCancel={() => {
          if (!deleteBusy) {
            setDeleteOpen(false);
            setDeleteConfirm('');
          }
        }}
        onConfirm={() => void deleteProject()}
      >
        <div className="form-stack">
          <p className="confirm-text">
            This removes {formatNumber(project.document_count)} content {project.document_count === 1 ? 'piece' : 'pieces'},{' '}
            {formatNumber(project.knowledge_count)} knowledge {project.knowledge_count === 1 ? 'entry' : 'entries'},{' '}
            {formatNumber(project.rule_count)} rules and {formatNumber(project.banned_count)} banned words. There is no
            undo.
          </p>
          <Field label={`Type “${project.name}” to confirm`} htmlFor="delete-project-confirm" error={deleteConfirm && !canDelete ? 'The name does not match exactly.' : undefined}>
            <input
              id="delete-project-confirm"
              className="input"
              value={deleteConfirm}
              onChange={(event) => setDeleteConfirm(event.target.value)}
              autoComplete="off"
              disabled={deleteBusy}
              placeholder={project.name}
            />
          </Field>
        </div>
      </ConfirmDialog>
    </div>
  );
}
