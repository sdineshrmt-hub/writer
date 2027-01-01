import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  FileText,
  FolderKanban,
  Globe,
  Plus,
  ScrollText,
  ShieldBan,
} from 'lucide-react';
import type { ProjectSummary } from '../../shared/types';
import { api, ApiError, errorMessage } from '../lib/api';
import { formatDate, formatNumber, relativeTime } from '../lib/format';
import { useToast } from '../context/ToastContext';
import { Modal } from '../components/Modal';
import { Field, describedBy } from '../components/Field';
import { ErrorState } from '../components/EmptyState';
import { Spinner } from '../components/Spinner';

interface ProjectFormState {
  name: string;
  domain: string;
  industry: string;
  description: string;
  audience: string;
  tone: string;
  language: string;
  notes: string;
}

const EMPTY_FORM: ProjectFormState = {
  name: '',
  domain: '',
  industry: '',
  description: '',
  audience: '',
  tone: '',
  language: 'English',
  notes: '',
};

export function ProjectsPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await api<{ projects: ProjectSummary[] }>('/projects');
      setProjects(res.projects);
    } catch (error) {
      setLoadError(errorMessage(error, 'Your projects could not be loaded.'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Workspace</p>
          <h1 className="page-title">Projects</h1>
          <p className="page-subtitle">
            Each project holds one client’s knowledge base, writing rules and content. Pick up where you left off.
          </p>
        </div>
        <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
          <Plus size={17} aria-hidden="true" />
          New project
        </button>
      </header>

      {loadError ? <ErrorState title="Projects could not be loaded" message={loadError} onRetry={() => void load()} /> : null}

      {!loadError && projects === null ? (
        <div className="card-grid" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <div key={index} className="project-card project-card--skeleton">
              <span className="skeleton skeleton--title" />
              <span className="skeleton skeleton--line" />
              <span className="skeleton skeleton--line skeleton--short" />
              <span className="skeleton skeleton--meta" />
            </div>
          ))}
        </div>
      ) : null}

      {!loadError && projects !== null && projects.length === 0 ? (
        <div className="card empty-card">
          <div className="empty-card__icon" aria-hidden="true">
            <FolderKanban size={26} />
          </div>
          <h2 className="empty-card__title">Start with your first client project</h2>
          <p className="empty-card__body">
            A project keeps everything the writing needs in one place: who the business is, what it offers, the rules
            every draft must follow and the words to avoid. You only set it up once.
          </p>
          <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
            <Plus size={17} aria-hidden="true" />
            Create a project
          </button>
        </div>
      ) : null}

      {!loadError && projects !== null && projects.length > 0 ? (
        <div className="card-grid">
          {projects.map((project) => (
            <article key={project.id} className="project-card">
              <div className="project-card__top">
                <div className="project-card__heading">
                  <h2 className="project-card__name">
                    <Link to={`/projects/${project.id}`} className="stretched-link">
                      {project.name}
                    </Link>
                  </h2>
                  {project.domain ? (
                    <p className="project-card__domain">
                      <Globe size={14} aria-hidden="true" /> {project.domain}
                    </p>
                  ) : null}
                </div>
                <span className="project-card__arrow" aria-hidden="true">
                  <ArrowRight size={18} />
                </span>
              </div>
              <p className="project-card__desc">
                {project.description || project.industry || 'No description yet — add one in project settings.'}
              </p>
              <dl className="stat-row">
                <div className="stat-row__item">
                  <dt>
                    <FileText size={15} aria-hidden="true" /> Content
                  </dt>
                  <dd>{formatNumber(project.document_count)}</dd>
                </div>
                <div className="stat-row__item">
                  <dt>
                    <BookOpen size={15} aria-hidden="true" /> Knowledge
                  </dt>
                  <dd>{formatNumber(project.knowledge_count)}</dd>
                </div>
                <div className="stat-row__item">
                  <dt>
                    <ScrollText size={15} aria-hidden="true" /> Rules
                  </dt>
                  <dd>{formatNumber(project.rule_count)}</dd>
                </div>
                <div className="stat-row__item">
                  <dt>
                    <ShieldBan size={15} aria-hidden="true" /> Banned
                  </dt>
                  <dd>{formatNumber(project.banned_count)}</dd>
                </div>
              </dl>
              <footer className="project-card__foot">
                <span>
                  {formatNumber(project.words_written)} {project.words_written === 1 ? 'word' : 'words'} written
                </span>
                <span title={formatDate(project.updated_at)}>Updated {relativeTime(project.updated_at)}</span>
              </footer>
            </article>
          ))}
        </div>
      ) : null}

      <CreateProjectModal
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(project) => {
          setCreating(false);
          toast.success(`Project “${project.name}” created with default rules and banned words.`);
          navigate(`/projects/${project.id}`);
        }}
      />
    </div>
  );
}

function CreateProjectModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (project: ProjectSummary) => void;
}) {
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
  const [form, setForm] = useState<ProjectFormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setForm(EMPTY_FORM);
      setErrors({});
      setFormError(null);
    }
  }, [open]);

  function set<K extends keyof ProjectFormState>(key: K, value: ProjectFormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setFormError(null);
    const nextErrors: Record<string, string> = {};
    if (!form.name.trim()) nextErrors.name = 'Give the project a name.';
    if (form.domain.trim() && /^https?:\/\//i.test(form.domain.trim())) {
      nextErrors.domain = 'Enter just the domain, such as acme-dental.com — no https://.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setBusy(true);
    try {
      const res = await api<{ project: ProjectSummary }>('/projects', {
        method: 'POST',
        body: {
          name: form.name.trim(),
          domain: form.domain.trim() || undefined,
          industry: form.industry.trim() || undefined,
          description: form.description.trim() || undefined,
          audience: form.audience.trim() || undefined,
          tone: form.tone.trim() || undefined,
          language: form.language.trim() || 'English',
          notes: form.notes.trim() || undefined,
        },
      });
      onCreated(res.project);
    } catch (error) {
      if (error instanceof ApiError) setErrors(error.fieldErrors());
      setFormError(errorMessage(error, 'The project could not be created.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title="New project"
      description="Set up the client once. You can refine every field later in project settings."
      onClose={onClose}
      dismissable={!busy}
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="new-project-form" className="btn btn--primary" disabled={busy}>
            {busy ? (
              <>
                <Spinner size={14} label="Creating project" /> Creating…
              </>
            ) : (
              'Create project'
            )}
          </button>
        </>
      }
    >
      <form id="new-project-form" className="form-stack" onSubmit={submit} noValidate>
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
              placeholder="Acme Dental Studio"
              aria-invalid={Boolean(errors.name)}
              aria-describedby={describedBy(ids.name, errors.name)}
              data-autofocus
            />
          </Field>
          <Field label="Website domain" htmlFor={ids.domain} optional error={errors.domain} hint="Used to allow the client’s own links in generated drafts.">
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
            <input
              id={ids.industry}
              className="input"
              value={form.industry}
              onChange={(event) => set('industry', event.target.value)}
              placeholder="Dental care"
              aria-invalid={Boolean(errors.industry)}
            />
          </Field>
          <Field label="Language" htmlFor={ids.language} error={errors.language}>
            <input
              id={ids.language}
              className="input"
              value={form.language}
              onChange={(event) => set('language', event.target.value)}
              placeholder="English"
              aria-invalid={Boolean(errors.language)}
            />
          </Field>
        </div>
        <Field label="What the business does" htmlFor={ids.description} optional error={errors.description}>
          <textarea
            id={ids.description}
            className="textarea"
            rows={2}
            value={form.description}
            onChange={(event) => set('description', event.target.value)}
            placeholder="A family dental clinic offering preventive and cosmetic care."
            aria-invalid={Boolean(errors.description)}
          />
        </Field>
        <div className="form-grid form-grid--2">
          <Field label="Default audience" htmlFor={ids.audience} optional error={errors.audience} hint="Pre-fills the content form for new articles.">
            <input
              id={ids.audience}
              className="input"
              value={form.audience}
              onChange={(event) => set('audience', event.target.value)}
              placeholder="Adults looking for a family dentist"
            />
          </Field>
          <Field label="Default tone of voice" htmlFor={ids.tone} optional error={errors.tone}>
            <input
              id={ids.tone}
              className="input"
              value={form.tone}
              onChange={(event) => set('tone', event.target.value)}
              placeholder="Warm and plain-spoken"
            />
          </Field>
        </div>
        <Field label="Notes for the AI" htmlFor={ids.notes} optional error={errors.notes}>
          <textarea
            id={ids.notes}
            className="textarea"
            rows={2}
            value={form.notes}
            onChange={(event) => set('notes', event.target.value)}
            placeholder="Anything every article should keep in mind."
          />
        </Field>
        <p className="form-note">
          New projects start with 10 writing rules and 12 banned words you can edit or switch off at any time.
        </p>
      </form>
    </Modal>
  );
}
