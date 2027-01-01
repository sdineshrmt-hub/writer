import { useId, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Save, Trash2 } from 'lucide-react';
import {
  CONTENT_TYPE_LABELS,
  SEARCH_INTENT_LABELS,
  type ContentDocumentDetail,
  type ContentType,
  type SearchIntent,
} from '../../shared/types';
import { api, ApiError, errorMessage } from '../lib/api';
import { CONTENT_TYPE_OPTIONS, SEARCH_INTENT_OPTIONS, formatDateTime, splitList } from '../lib/format';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog } from '../components/Modal';
import { Field, describedBy } from '../components/Field';
import { Spinner } from '../components/Spinner';
import { useDocument } from './DocumentLayout';

export function DocumentSetupPage() {
  const { document, replaceDocument, projectName } = useDocument();
  return (
    <div className="doc-tab-panel">
      <SetupForm
        key={document.id}
        document={document}
        projectName={projectName}
        onSaved={(next) => replaceDocument(next)}
      />
    </div>
  );
}

function SetupForm({
  document,
  projectName,
  onSaved,
}: {
  document: ContentDocumentDetail;
  projectName: string;
  onSaved: (doc: ContentDocumentDetail) => void;
}) {
  const navigate = useNavigate();
  const toast = useToast();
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
  const [title, setTitle] = useState(document.title);
  const [contentType, setContentType] = useState<ContentType>(document.content_type);
  const [primaryKeyword, setPrimaryKeyword] = useState(document.primary_keyword);
  const [secondaryKeywords, setSecondaryKeywords] = useState(document.secondary_keywords.join(', '));
  const [searchIntent, setSearchIntent] = useState<SearchIntent>(document.search_intent);
  const [audience, setAudience] = useState(document.audience);
  const [tone, setTone] = useState(document.tone);
  const [language, setLanguage] = useState(document.language);
  const [targetWords, setTargetWords] = useState(String(document.target_words));
  const [cta, setCta] = useState(document.cta);
  const [notes, setNotes] = useState(document.notes);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setFormError(null);
    const target = Number(targetWords);
    const nextErrors: Record<string, string> = {};
    if (!title.trim()) nextErrors.title = 'Enter a working title.';
    if (!primaryKeyword.trim()) nextErrors.primary_keyword = 'Enter the primary keyword.';
    if (!Number.isInteger(target) || target < 300 || target > 10000) {
      nextErrors.target_words = 'Choose a whole number between 300 and 10,000 words.';
    }
    if (!language.trim()) nextErrors.language = 'Enter a language.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSaving(true);
    try {
      const res = await api<{ document: ContentDocumentDetail }>(`/documents/${document.id}`, {
        method: 'PATCH',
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
      onSaved(res.document);
      setSecondaryKeywords(res.document.secondary_keywords.join(', '));
      toast.success('Setup saved.');
    } catch (error) {
      if (error instanceof ApiError) {
        const fieldErrors = error.fieldErrors();
        setErrors(fieldErrors);
        if (Object.keys(fieldErrors).length === 0) setFormError(error.message);
      } else {
        setFormError(errorMessage(error, 'The setup could not be saved.'));
      }
    } finally {
      setSaving(false);
    }
  }

  async function deleteDocument() {
    if (deleteBusy) return;
    setDeleteBusy(true);
    try {
      await api(`/documents/${document.id}`, { method: 'DELETE' });
      toast.success(`“${document.title}” was deleted.`);
      navigate(`/projects/${document.project_id}`);
    } catch (error) {
      toast.error(errorMessage(error, 'The content could not be deleted.'));
      setDeleteBusy(false);
    }
  }

  return (
    <div className="setup-grid">
      <form className="card form-card form-stack" onSubmit={submit} noValidate>
        <div className="panel-heading">
          <h2 className="section-title">Content setup</h2>
          <p className="section-subtitle">
            The brief is generated from these details plus {projectName || 'your project'}’s knowledge base, writing
            rules and banned words. Keep them specific.
          </p>
        </div>

        {formError ? (
          <div className="form-alert" role="alert">
            {formError}
          </div>
        ) : null}

        <div className="form-grid form-grid--title-side">
          <Field label="Working title" htmlFor={ids.title} error={errors.title} hint="The brief recommends the final title.">
            <input
              id={ids.title}
              className="input input--lg"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              aria-invalid={Boolean(errors.title)}
              aria-describedby={describedBy(ids.title, errors.title, 'hint')}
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
          <Field label="Primary keyword" htmlFor={ids.primaryKeyword} error={errors.primary_keyword}>
            <input
              id={ids.primaryKeyword}
              className="input"
              value={primaryKeyword}
              onChange={(event) => setPrimaryKeyword(event.target.value)}
              aria-invalid={Boolean(errors.primary_keyword)}
              aria-describedby={describedBy(ids.primaryKeyword, errors.primary_keyword)}
            />
          </Field>
          <Field label="Secondary keywords" htmlFor={ids.secondaryKeywords} optional error={errors.secondary_keywords} hint="Separate with commas.">
            <input
              id={ids.secondaryKeywords}
              className="input"
              value={secondaryKeywords}
              onChange={(event) => setSecondaryKeywords(event.target.value)}
              placeholder="dental exam price, first dental visit cost"
            />
          </Field>
        </div>

        <div className="form-grid form-grid--3">
          <Field label="Search intent" htmlFor={ids.searchIntent} error={errors.search_intent}>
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
          <Field label="Audience" htmlFor={ids.audience} error={errors.audience}>
            <input id={ids.audience} className="input" value={audience} onChange={(event) => setAudience(event.target.value)} />
          </Field>
          <Field label="Tone of voice" htmlFor={ids.tone} error={errors.tone}>
            <input id={ids.tone} className="input" value={tone} onChange={(event) => setTone(event.target.value)} />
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
            hint="For the whole piece. The brief splits it across sections (±10%)."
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
          <Field label="Call to action" htmlFor={ids.cta} optional error={errors.cta}>
            <input
              id={ids.cta}
              className="input"
              value={cta}
              onChange={(event) => setCta(event.target.value)}
              placeholder="Book a new patient exam"
            />
          </Field>
        </div>

        <Field
          label="Notes for the AI"
          htmlFor={ids.notes}
          optional
          error={errors.notes}
          hint="Anything specific to this piece: offers to mention, claims to avoid, pages to link to."
        >
          <textarea
            id={ids.notes}
            className="textarea"
            rows={3}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </Field>

        <div className="form-actions">
          <button type="submit" className="btn btn--primary" disabled={saving}>
            {saving ? (
              <>
                <Spinner size={14} label="Saving setup" /> Saving…
              </>
            ) : (
              <>
                <Save size={16} aria-hidden="true" /> Save setup
              </>
            )}
          </button>
          <Link to={`/documents/${document.id}/brief`} className="btn btn--secondary">
            Next: Brief <ArrowRight size={16} aria-hidden="true" />
          </Link>
          <button
            type="button"
            className="btn btn--ghost btn--danger-text form-actions__right"
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 size={16} aria-hidden="true" /> Delete content
          </button>
        </div>
      </form>

      <aside className="setup-side" aria-label="How the workflow works">
        <div className="card side-card">
          <h3 className="side-card__title">What happens next</h3>
          <ol className="step-list">
            <li>
              <strong>Generate the brief.</strong> The AI turns this form plus your project context into a title, angle,
              key points, questions to answer, items to verify and a proposed outline.
            </li>
            <li>
              <strong>Refine the brief and outline.</strong> Every field and section is editable before you write.
            </li>
            <li>
              <strong>Write section by section.</strong> Generate a first draft with AI, edit it by hand, and check
              banned words live. Edits autosave.
            </li>
            <li>
              <strong>Export.</strong> Download the finished draft as Markdown or HTML.
            </li>
          </ol>
        </div>
        <div className="card side-card side-card--quiet">
          <h3 className="side-card__title">What the AI is not allowed to do</h3>
          <p className="side-card__text">
            It is told to use only your knowledge base for facts about the business. It must not invent statistics,
            prices, quotes, certifications or links. Anything listed under “Research notes” is something to verify —
            not live research.
          </p>
        </div>
        <p className="muted side-note">
          Created {formatDateTime(document.created_at)} · Last updated {formatDateTime(document.updated_at)}
        </p>
      </aside>

      <ConfirmDialog
        open={deleteOpen}
        title="Delete this content?"
        confirmLabel="Delete permanently"
        tone="danger"
        busy={deleteBusy}
        onCancel={() => {
          if (!deleteBusy) setDeleteOpen(false);
        }}
        onConfirm={() => void deleteDocument()}
      >
        <p className="confirm-text">
          <strong>{document.title}</strong>
          {document.sections_with_content > 0
            ? ` has ${document.sections_with_content} written ${document.sections_with_content === 1 ? 'section' : 'sections'}.`
            : ' has no written content yet.'}{' '}
          Its brief, outline and section text will be permanently removed. This cannot be undone.
        </p>
      </ConfirmDialog>
    </div>
  );
}
