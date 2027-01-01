import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, FilePlus2, FolderKanban } from 'lucide-react';
import {
  CONTENT_TYPE_LABELS,
  DEFAULT_TARGET_WORDS,
  SEARCH_INTENT_LABELS,
  type ContentDocumentDetail,
  type ContentType,
  type ProjectSummary,
  type SearchIntent,
} from '../../shared/types';
import { api, ApiError, errorMessage } from '../lib/api';
import { CONTENT_TYPE_OPTIONS, SEARCH_INTENT_OPTIONS, splitList } from '../lib/format';
import { Field, describedBy } from '../components/Field';
import { EmptyState, ErrorState } from '../components/EmptyState';
import { LoadingPanel, Spinner } from '../components/Spinner';

export function NewDocumentPage() {
  const { projectId = '' } = useParams();
  const navigate = useNavigate();
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setNotFound(false);
    setProject(null);
    api<{ project: ProjectSummary }>(`/projects/${projectId}`)
      .then((res) => {
        if (!cancelled) setProject(res.project);
      })
      .catch((error) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 404) setNotFound(true);
        else setLoadError(errorMessage(error, 'The project could not be loaded.'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  if (loading) return <LoadingPanel label="Loading content form…" />;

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

  if (loadError || !project) {
    return (
      <div className="page">
        <ErrorState title="The project could not be loaded" message={loadError ?? 'Unknown error.'} onRetry={() => navigate(0)} />
      </div>
    );
  }

  return (
    <div className="page page--narrow">
      <nav className="breadcrumb" aria-label="Breadcrumb">
        <Link to={`/projects/${project.id}`} className="breadcrumb__link">
          <ArrowLeft size={15} aria-hidden="true" /> {project.name}
        </Link>
        <span className="breadcrumb__sep" aria-hidden="true">
          /
        </span>
        <span className="breadcrumb__current" aria-current="page">
          New content
        </span>
      </nav>

      <header className="page-head">
        <div>
          <p className="eyebrow">Content form</p>
          <h1 className="page-title">Plan a new piece</h1>
          <p className="page-subtitle">
            A few specifics now make the brief, outline and draft far more useful. Everything can still be changed later.
          </p>
        </div>
      </header>

      <DocumentForm project={project} />
    </div>
  );
}

function DocumentForm({ project }: { project: ProjectSummary }) {
  const navigate = useNavigate();
  const ids = {
    title: useId(),
    contentType: useId(),
    primaryKeyword: useId(),
    secondaryKeywords: useId(),
    searchIntent: useId(),
    audience: useId(),
    tone: useId(),
    language: useId(),
    targetWords: useId(),
    cta: useId(),
    notes: useId(),
  };

  const [title, setTitle] = useState('');
  const [contentType, setContentType] = useState<ContentType>('blog_post');
  const [primaryKeyword, setPrimaryKeyword] = useState('');
  const [secondaryKeywords, setSecondaryKeywords] = useState('');
  const [searchIntent, setSearchIntent] = useState<SearchIntent>('informational');
  const [audience, setAudience] = useState(project.audience ?? '');
  const [tone, setTone] = useState(project.tone ?? '');
  const [language, setLanguage] = useState(project.language || 'English');
  const [targetWords, setTargetWords] = useState(String(DEFAULT_TARGET_WORDS));
  const [cta, setCta] = useState('');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setFormError(null);
    const target = Number(targetWords);
    const nextErrors: Record<string, string> = {};
    if (!title.trim()) nextErrors.title = 'Enter a working title.';
    if (!primaryKeyword.trim()) nextErrors.primary_keyword = 'Enter the primary keyword this piece should target.';
    if (!Number.isInteger(target) || target < 300 || target > 10000) {
      nextErrors.target_words = 'Choose a whole number between 300 and 10,000 words.';
    }
    if (!language.trim()) nextErrors.language = 'Enter a language.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSaving(true);
    try {
      const res = await api<{ document: ContentDocumentDetail }>(`/projects/${project.id}/documents`, {
        method: 'POST',
        body: {
          title: title.trim(),
          content_type: contentType,
          primary_keyword: primaryKeyword.trim(),
          secondary_keywords: splitList(secondaryKeywords),
          search_intent: searchIntent,
          audience: audience.trim(),
          tone: tone.trim(),
          language: language.trim(),
          target_words: target,
          cta: cta.trim(),
          notes: notes.trim(),
        },
      });
      navigate(`/documents/${res.document.id}/brief`, { replace: true });
    } catch (error) {
      if (error instanceof ApiError) {
        const fieldErrors = error.fieldErrors();
        setErrors(fieldErrors);
        if (Object.keys(fieldErrors).length === 0) setFormError(error.message);
      } else {
        setFormError(errorMessage(error, 'The content could not be created.'));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="card form-card form-stack" onSubmit={submit} noValidate>
      {formError ? (
        <div className="form-alert" role="alert">
          {formError}
        </div>
      ) : null}

      <div className="form-grid form-grid--title-side">
        <Field label="Working title" htmlFor={ids.title} error={errors.title} hint="A clear working title — the brief will recommend the final one.">
          <input
            id={ids.title}
            className="input input--lg"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="How much does a new patient dental exam cost?"
            aria-invalid={Boolean(errors.title)}
            aria-describedby={describedBy(ids.title, errors.title, 'hint')}
            data-autofocus
          />
        </Field>
        <Field label="Content type" htmlFor={ids.contentType} error={errors.content_type}>
          <select
            id={ids.contentType}
            className="select"
            value={contentType}
            onChange={(event) => setContentType(event.target.value as ContentType)}
          >
            {CONTENT_TYPE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {CONTENT_TYPE_LABELS[option]}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div className="form-grid form-grid--2">
        <Field label="Primary keyword" htmlFor={ids.primaryKeyword} error={errors.primary_keyword} hint="The one search phrase this piece should rank for. Use it naturally, not repeatedly.">
          <input
            id={ids.primaryKeyword}
            className="input"
            value={primaryKeyword}
            onChange={(event) => setPrimaryKeyword(event.target.value)}
            placeholder="new patient dental exam cost"
            aria-invalid={Boolean(errors.primary_keyword)}
            aria-describedby={describedBy(ids.primaryKeyword, errors.primary_keyword, 'hint')}
          />
        </Field>
        <Field label="Secondary keywords" htmlFor={ids.secondaryKeywords} optional error={errors.secondary_keywords} hint="Separate with commas. Supporting phrases to cover where they fit naturally.">
          <input
            id={ids.secondaryKeywords}
            className="input"
            value={secondaryKeywords}
            onChange={(event) => setSecondaryKeywords(event.target.value)}
            placeholder="dental exam price, first dental visit cost"
            aria-describedby={describedBy(ids.secondaryKeywords, errors.secondary_keywords, 'hint')}
          />
        </Field>
      </div>

      <div className="form-grid form-grid--3">
        <Field label="Search intent" htmlFor={ids.searchIntent} error={errors.search_intent} hint="What the searcher wants to do.">
          <select
            id={ids.searchIntent}
            className="select"
            value={searchIntent}
            onChange={(event) => setSearchIntent(event.target.value as SearchIntent)}
          >
            {SEARCH_INTENT_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {SEARCH_INTENT_LABELS[option]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Audience" htmlFor={ids.audience} error={errors.audience} hint="Who this is written for.">
          <input
            id={ids.audience}
            className="input"
            value={audience}
            onChange={(event) => setAudience(event.target.value)}
            placeholder="Adults comparing dentists"
            aria-describedby={describedBy(ids.audience, errors.audience, 'hint')}
          />
        </Field>
        <Field label="Tone of voice" htmlFor={ids.tone} error={errors.tone} hint="How it should sound.">
          <input
            id={ids.tone}
            className="input"
            value={tone}
            onChange={(event) => setTone(event.target.value)}
            placeholder="Warm and plain-spoken"
            aria-describedby={describedBy(ids.tone, errors.tone, 'hint')}
          />
        </Field>
      </div>

      <div className="form-grid form-grid--3">
        <Field label="Language" htmlFor={ids.language} error={errors.language}>
          <input
            id={ids.language}
            className="input"
            value={language}
            onChange={(event) => setLanguage(event.target.value)}
            aria-invalid={Boolean(errors.language)}
            aria-describedby={describedBy(ids.language, errors.language)}
          />
        </Field>
        <Field
          label="Target word count"
          htmlFor={ids.targetWords}
          error={errors.target_words}
          hint="Total across all sections. The brief divides it between sections."
        >
          <input
            id={ids.targetWords}
            className="input"
            type="number"
            min={300}
            max={10000}
            step={100}
            value={targetWords}
            onChange={(event) => setTargetWords(event.target.value)}
            aria-invalid={Boolean(errors.target_words)}
            aria-describedby={describedBy(ids.targetWords, errors.target_words, 'hint')}
          />
        </Field>
        <Field label="Call to action" htmlFor={ids.cta} optional error={errors.cta} hint="What the reader should do at the end.">
          <input
            id={ids.cta}
            className="input"
            value={cta}
            onChange={(event) => setCta(event.target.value)}
            placeholder="Book a new patient exam"
            aria-describedby={describedBy(ids.cta, errors.cta, 'hint')}
          />
        </Field>
      </div>

      <Field
        label="Notes for the AI"
        htmlFor={ids.notes}
        optional
        error={errors.notes}
        hint="Extra context specific to this piece: angles to avoid, pages to reference, offers to mention."
      >
        <textarea
          id={ids.notes}
          className="textarea"
          rows={3}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="Mention that the exam fee is credited toward treatment. Avoid promising a specific treatment outcome."
          aria-describedby={describedBy(ids.notes, errors.notes, 'hint')}
        />
      </Field>

      <div className="form-actions">
        <button type="submit" className="btn btn--primary" disabled={saving}>
          {saving ? (
            <>
              <Spinner size={14} label="Creating content" /> Creating…
            </>
          ) : (
            <>
              <FilePlus2 size={17} aria-hidden="true" /> Create content &amp; open brief
            </>
          )}
        </button>
        <Link to={`/projects/${project.id}`} className="btn btn--ghost">
          Cancel
        </Link>
        <span className="muted form-actions__note">Next: generate the content brief from your project’s knowledge and rules.</span>
      </div>
    </form>
  );
}
