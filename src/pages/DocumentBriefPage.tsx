import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Info,
  ListTree,
  RefreshCw,
  Save,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { Brief, ContentDocumentDetail } from '../../shared/types';
import { api, ApiError, errorMessage } from '../lib/api';
import { formatDateTime, splitLines, splitList, truncate } from '../lib/format';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog } from '../components/Modal';
import { Field, describedBy } from '../components/Field';
import { EmptyState } from '../components/EmptyState';
import { Spinner } from '../components/Spinner';
import { useDocument } from './DocumentLayout';

interface BriefGenResponse {
  document: ContentDocumentDetail;
  provider: string;
  model: string;
  duration_ms: number;
  sections_created: number;
}

function briefToDraft(brief: Brief): BriefDraft {
  return {
    recommended_title: brief.recommended_title,
    meta_title: brief.meta_title,
    meta_description: brief.meta_description,
    slug: brief.slug,
    primary_keyword: brief.primary_keyword,
    secondary_keywords: brief.secondary_keywords.join(', '),
    entities_or_terms: brief.entities_or_terms.join(', '),
    search_intent_summary: brief.search_intent_summary,
    audience_summary: brief.audience_summary,
    angle: brief.angle,
    hook: brief.hook,
    tone_guidance: brief.tone_guidance,
    cta_suggestion: brief.cta_suggestion,
    key_points: brief.key_points.join('\n'),
    questions_to_answer: brief.questions_to_answer.join('\n'),
    research_notes: brief.research_notes.join('\n'),
  };
}

interface BriefDraft {
  recommended_title: string;
  meta_title: string;
  meta_description: string;
  slug: string;
  primary_keyword: string;
  secondary_keywords: string;
  entities_or_terms: string;
  search_intent_summary: string;
  audience_summary: string;
  angle: string;
  hook: string;
  tone_guidance: string;
  cta_suggestion: string;
  key_points: string;
  questions_to_answer: string;
  research_notes: string;
}

export function DocumentBriefPage() {
  const { document, replaceDocument, refreshDocument } = useDocument();
  const toast = useToast();
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<{ message: string; code?: string } | null>(null);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const brief = document.brief;

  async function runGenerate() {
    if (generating) return;
    setGenerating(true);
    setGenError(null);
    try {
      const res = await api<BriefGenResponse>(`/documents/${document.id}/brief/generate`, {
        method: 'POST',
        body: {},
      });
      replaceDocument(res.document);
      const extra =
        res.sections_created > 0
          ? ` ${res.sections_created} proposed ${res.sections_created === 1 ? 'section was' : 'sections were'} added to the outline.`
          : '';
      toast.success(`Brief generated with ${res.provider} (${res.model}) in ${(res.duration_ms / 1000).toFixed(1)}s.${extra}`);
    } catch (error) {
      setGenError({
        message: errorMessage(error, 'The brief could not be generated. Your existing brief was not changed.'),
        code: error instanceof ApiError ? error.code : undefined,
      });
    } finally {
      setGenerating(false);
    }
  }

  if (!brief) {
    return (
      <div className="doc-tab-panel">
        <div className="card brief-empty">
          <EmptyState
            icon={<Sparkles size={28} />}
            title="Generate the content brief"
            action={
              <div className="button-row button-row--center">
                <button
                  type="button"
                  className="btn btn--primary btn--lg"
                  onClick={() => void runGenerate()}
                  disabled={generating || !document.has_provider}
                >
                  {generating ? (
                    <>
                      <Spinner size={16} label="Generating brief" /> Writing the brief…
                    </>
                  ) : (
                    <>
                      <Sparkles size={18} aria-hidden="true" /> Generate brief with AI
                    </>
                  )}
                </button>
                <Link to={`/documents/${document.id}/setup`} className="btn btn--ghost">
                  Review setup first
                </Link>
              </div>
            }
          >
            <p>
              The AI reads your setup, the project’s enabled knowledge entries, writing rules and banned words, then
              proposes a title, meta copy, angle, key points, questions to answer, items to verify and an outline.
              Nothing is generated unless you have configured a provider.
            </p>
            {!document.has_provider ? (
              <div className="inline-banner inline-banner--warn" role="status">
                <AlertTriangle size={17} aria-hidden="true" />
                <span>
                  No AI provider is configured yet, so generation is disabled.{' '}
                  <Link to="/settings/ai" className="link">
                    Add a provider in AI settings
                  </Link>{' '}
                  first.
                </span>
              </div>
            ) : null}
            {generating ? (
              <p className="inline-note" role="status">
                This can take 10–60 seconds depending on your provider. You can stay on this page; nothing is saved
                unless the full response validates.
              </p>
            ) : null}
            {genError ? (
              <div className="form-alert" role="alert">
                <div>
                  <strong>Brief generation failed{genError.code ? ` (${genError.code})` : ''}.</strong>
                  <p>{genError.message}</p>
                  {genError.code === 'AI_NOT_CONFIGURED' ? (
                    <p>
                      <Link to="/settings/ai" className="link">
                        Open AI settings
                      </Link>
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}
          </EmptyState>
        </div>
      </div>
    );
  }

  return (
    <div className="doc-tab-panel">
      <div className="brief-topline">
        <div className="brief-provenance">
          <Sparkles size={16} aria-hidden="true" />
          <span>
            {document.brief_generated_at ? (
              <>
                Generated <strong>{formatDateTime(document.brief_generated_at)}</strong>
                {document.brief_provider ? (
                  <>
                    {' '}
                    with <strong>{document.brief_provider}</strong>
                  </>
                ) : null}
                {document.brief_model ? <span className="mono"> · {document.brief_model}</span> : null}
              </>
            ) : (
              'Edited by hand'
            )}
          </span>
        </div>
        <div className="brief-topline__actions">
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => setConfirmRegenerate(true)}
            disabled={generating || !document.has_provider}
            title={!document.has_provider ? 'Configure an AI provider to regenerate the brief' : undefined}
          >
            {generating ? <Spinner size={14} label="Regenerating brief" /> : <RefreshCw size={14} aria-hidden="true" />}
            {generating ? 'Regenerating…' : 'Regenerate brief'}
          </button>
        </div>
      </div>

      {!document.has_provider ? (
        <div className="inline-banner inline-banner--warn" role="status">
          <AlertTriangle size={17} aria-hidden="true" />
          <span>
            No AI provider is configured, so regeneration is disabled. Your saved brief is still editable.{' '}
            <Link to="/settings/ai" className="link">
              Open AI settings
            </Link>
          </span>
        </div>
      ) : null}

      {generating ? (
        <p className="inline-note" role="status">
          Writing a fresh brief and validating it. This can take 10–60 seconds. The saved brief stays as it is until the
          new one succeeds.
        </p>
      ) : null}

      {genError ? (
        <div className="form-alert" role="alert">
          <div>
            <strong>Brief generation failed{genError.code ? ` (${genError.code})` : ''}.</strong>
            <p>{genError.message}</p>
            <p>The previously saved brief below is unchanged.</p>
            {genError.code === 'AI_NOT_CONFIGURED' ? (
              <p>
                <Link to="/settings/ai" className="link">
                  Open AI settings
                </Link>
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      <BriefForm
        key={`${document.id}:${document.brief_generated_at ?? 'manual'}:${brief.outline.length}`}
        document={document}
        brief={brief}
        regenerating={generating}
        onSaved={(next) => replaceDocument(next)}
        onOpenOutline={() => void refreshDocument()}
      />

      <ConfirmDialog
        open={confirmRegenerate}
        title="Regenerate the brief with AI?"
        confirmLabel="Regenerate brief"
        busy={generating}
        onCancel={() => setConfirmRegenerate(false)}
        onConfirm={() => {
          setConfirmRegenerate(false);
          void runGenerate();
        }}
      >
        <p className="confirm-text">
          The saved brief will be replaced with a new AI-generated one. Any unsaved edits in the form below are lost.
          Your outline and any written section drafts are kept.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function BriefForm({
  document,
  brief,
  regenerating,
  onSaved,
  onOpenOutline,
}: {
  document: ContentDocumentDetail;
  brief: Brief;
  regenerating: boolean;
  onSaved: (doc: ContentDocumentDetail) => void;
  onOpenOutline: () => void;
}) {
  const toast = useToast();
  const ids = {
    recommendedTitle: useId(),
    metaTitle: useId(),
    metaDescription: useId(),
    slug: useId(),
    primaryKeyword: useId(),
    secondaryKeywords: useId(),
    entities: useId(),
    searchIntent: useId(),
    audience: useId(),
    angle: useId(),
    hook: useId(),
    tone: useId(),
    cta: useId(),
    keyPoints: useId(),
    questions: useId(),
    researchNotes: useId(),
  };

  const [draft, setDraft] = useState<BriefDraft>(() => briefToDraft(brief));
  const initialRef = useRef(JSON.stringify(briefToDraft(brief)));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(draft) !== initialRef.current;

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  function set<K extends keyof BriefDraft>(key: K, value: BriefDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || regenerating) return;
    setFormError(null);
    const nextErrors: Record<string, string> = {};
    if (draft.recommended_title.trim().length < 3) nextErrors.recommended_title = 'Recommended title must be at least 3 characters.';
    if (draft.meta_title.trim().length < 3) nextErrors.meta_title = 'Meta title must be at least 3 characters.';
    if (draft.meta_description.trim().length < 10) nextErrors.meta_description = 'Meta description must be at least 10 characters.';
    if (draft.angle.trim().length < 5) nextErrors.angle = 'Describe the angle in at least 5 characters.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      setFormError('Please fix the highlighted fields before saving.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        recommended_title: draft.recommended_title.trim(),
        meta_title: draft.meta_title.trim(),
        meta_description: draft.meta_description.trim(),
        slug: draft.slug.trim(),
        search_intent_summary: draft.search_intent_summary.trim(),
        audience_summary: draft.audience_summary.trim(),
        angle: draft.angle.trim(),
        hook: draft.hook.trim(),
        tone_guidance: draft.tone_guidance.trim(),
        primary_keyword: draft.primary_keyword.trim(),
        secondary_keywords: splitList(draft.secondary_keywords),
        entities_or_terms: splitList(draft.entities_or_terms),
        key_points: splitLines(draft.key_points),
        questions_to_answer: splitLines(draft.questions_to_answer),
        cta_suggestion: draft.cta_suggestion.trim(),
        research_notes: splitLines(draft.research_notes),
        outline: brief.outline,
      };
      const res = await api<{ document: ContentDocumentDetail }>(`/documents/${document.id}/brief`, {
        method: 'PUT',
        body: payload,
      });
      const saved = res.document.brief;
      const nextDraft = saved ? briefToDraft(saved) : payloadToDraft(payload);
      initialRef.current = JSON.stringify(nextDraft);
      setDraft(nextDraft);
      setErrors({});
      setFormError(null);
      onSaved(res.document);
      toast.success('Brief saved.');
    } catch (error) {
      if (error instanceof ApiError) {
        const fieldErrors = error.fieldErrors();
        setErrors(fieldErrors);
        setFormError(error.message);
      } else {
        setFormError(errorMessage(error, 'The brief could not be saved.'));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="brief-layout" onSubmit={submit} noValidate>
      <div className="brief-main form-stack">
        {formError ? (
          <div className="form-alert" role="alert">
            {formError}
          </div>
        ) : null}

        <section className="card form-card form-stack" aria-labelledby="brief-titles-heading">
          <div className="panel-heading panel-heading--row">
            <div>
              <h2 id="brief-titles-heading" className="section-title">
                Title &amp; search
              </h2>
              <p className="section-subtitle">How the piece will appear in search and on the page.</p>
            </div>
          </div>
          <Field label="Recommended title" htmlFor={ids.recommendedTitle} error={errors.recommended_title} hint="Used as the H1 in exports.">
            <input
              id={ids.recommendedTitle}
              className="input input--lg"
              value={draft.recommended_title}
              onChange={(event) => set('recommended_title', event.target.value)}
              aria-invalid={Boolean(errors.recommended_title)}
              aria-describedby={describedBy(ids.recommendedTitle, errors.recommended_title, 'hint')}
            />
          </Field>
          <div className="form-grid form-grid--2">
            <Field
              label="Meta title"
              htmlFor={ids.metaTitle}
              error={errors.meta_title}
              counter={`${draft.meta_title.trim().length} / 70`}
              hint="Shortened to 70 characters at a word boundary when saved."
            >
              <input
                id={ids.metaTitle}
                className="input"
                value={draft.meta_title}
                onChange={(event) => set('meta_title', event.target.value)}
                aria-invalid={Boolean(errors.meta_title)}
                aria-describedby={describedBy(ids.metaTitle, errors.meta_title, 'hint')}
              />
            </Field>
            <Field label="Slug" htmlFor={ids.slug} error={errors.slug} hint="Used for the export filename. Lowercase words joined by hyphens.">
              <input
                id={ids.slug}
                className="input mono"
                value={draft.slug}
                onChange={(event) => set('slug', event.target.value)}
                spellCheck={false}
              />
            </Field>
          </div>
          <Field
            label="Meta description"
            htmlFor={ids.metaDescription}
            error={errors.meta_description}
            counter={`${draft.meta_description.trim().length} / 170`}
            hint="Shortened to 170 characters at a word boundary when saved."
          >
            <textarea
              id={ids.metaDescription}
              className="textarea"
              rows={2}
              value={draft.meta_description}
              onChange={(event) => set('meta_description', event.target.value)}
              aria-invalid={Boolean(errors.meta_description)}
              aria-describedby={describedBy(ids.metaDescription, errors.meta_description, 'hint')}
            />
          </Field>
          <div className="form-grid form-grid--2">
            <Field label="Primary keyword" htmlFor={ids.primaryKeyword} error={errors.primary_keyword}>
              <input
                id={ids.primaryKeyword}
                className="input"
                value={draft.primary_keyword}
                onChange={(event) => set('primary_keyword', event.target.value)}
              />
            </Field>
            <Field label="Secondary keywords" htmlFor={ids.secondaryKeywords} optional hint="Separate with commas.">
              <input
                id={ids.secondaryKeywords}
                className="input"
                value={draft.secondary_keywords}
                onChange={(event) => set('secondary_keywords', event.target.value)}
              />
            </Field>
          </div>
          <Field label="Entities and terms to mention" htmlFor={ids.entities} optional hint="Separate with commas. Concepts, tools or named things a knowledgeable answer should reference.">
            <input
              id={ids.entities}
              className="input"
              value={draft.entities_or_terms}
              onChange={(event) => set('entities_or_terms', event.target.value)}
            />
          </Field>
        </section>

        <section className="card form-card form-stack" aria-labelledby="brief-strategy-heading">
          <div className="panel-heading">
            <h2 id="brief-strategy-heading" className="section-title">
              Strategy
            </h2>
            <p className="section-subtitle">Who the piece is for, the angle it takes and how it should read.</p>
          </div>
          <div className="form-grid form-grid--2">
            <Field label="Search intent summary" htmlFor={ids.searchIntent} optional error={errors.search_intent_summary}>
              <textarea
                id={ids.searchIntent}
                className="textarea"
                rows={3}
                value={draft.search_intent_summary}
                onChange={(event) => set('search_intent_summary', event.target.value)}
              />
            </Field>
            <Field label="Audience summary" htmlFor={ids.audience} optional error={errors.audience_summary}>
              <textarea
                id={ids.audience}
                className="textarea"
                rows={3}
                value={draft.audience_summary}
                onChange={(event) => set('audience_summary', event.target.value)}
              />
            </Field>
          </div>
          <Field label="Angle" htmlFor={ids.angle} error={errors.angle} hint="The specific point of view that sets this piece apart.">
            <textarea
              id={ids.angle}
              className="textarea"
              rows={3}
              value={draft.angle}
              onChange={(event) => set('angle', event.target.value)}
              aria-invalid={Boolean(errors.angle)}
              aria-describedby={describedBy(ids.angle, errors.angle, 'hint')}
            />
          </Field>
          <div className="form-grid form-grid--2">
            <Field label="Hook" htmlFor={ids.hook} optional hint="How the opening earns attention.">
              <textarea
                id={ids.hook}
                className="textarea"
                rows={2}
                value={draft.hook}
                onChange={(event) => set('hook', event.target.value)}
              />
            </Field>
            <Field label="Tone guidance" htmlFor={ids.tone} optional hint="Specific to this piece, on top of the project tone.">
              <textarea
                id={ids.tone}
                className="textarea"
                rows={2}
                value={draft.tone_guidance}
                onChange={(event) => set('tone_guidance', event.target.value)}
              />
            </Field>
          </div>
          <Field label="Call-to-action suggestion" htmlFor={ids.cta} optional>
            <textarea
              id={ids.cta}
              className="textarea"
              rows={2}
              value={draft.cta_suggestion}
              onChange={(event) => set('cta_suggestion', event.target.value)}
            />
          </Field>
        </section>

        <section className="card form-card form-stack" aria-labelledby="brief-content-heading">
          <div className="panel-heading">
            <h2 id="brief-content-heading" className="section-title">
              Content plan
            </h2>
            <p className="section-subtitle">One item per line. Lists are de-duplicated and trimmed when saved.</p>
          </div>
          <Field
            label="Key points to cover"
            htmlFor={ids.keyPoints}
            error={errors.key_points}
            hint="The non-negotiable points every draft should make."
          >
            <textarea
              id={ids.keyPoints}
              className="textarea textarea--list"
              rows={6}
              value={draft.key_points}
              onChange={(event) => set('key_points', event.target.value)}
            />
          </Field>
          <Field label="Questions to answer" htmlFor={ids.questions} optional hint="Real questions readers ask. Answering them shapes the sections.">
            <textarea
              id={ids.questions}
              className="textarea textarea--list"
              rows={5}
              value={draft.questions_to_answer}
              onChange={(event) => set('questions_to_answer', event.target.value)}
            />
          </Field>
        </section>

        <section className="card form-card form-stack research-card" aria-labelledby="brief-research-heading">
          <div className="panel-heading">
            <h2 id="brief-research-heading" className="section-title">
              <ShieldAlert size={18} aria-hidden="true" /> Research notes — to verify, not live research
            </h2>
            <p className="section-subtitle">
              These are items the model thinks a writer should check before publishing, based on its own training
              knowledge. They are <strong>not</strong> live research, verified facts, statistics or sources. Verify each
              one independently before you use it.
            </p>
          </div>
          <Field
            label="Items to verify"
            htmlFor={ids.researchNotes}
            optional
            hint="One item per line. Treat every line as an unverified lead, never as a citable source."
          >
            <textarea
              id={ids.researchNotes}
              className="textarea textarea--list"
              rows={5}
              value={draft.research_notes}
              onChange={(event) => set('research_notes', event.target.value)}
            />
          </Field>
        </section>

        <div className="brief-savebar card">
          <div className="brief-savebar__status" role="status" aria-live="polite">
            {saving ? (
              <>
                <Spinner size={14} label="Saving brief" /> Saving brief…
              </>
            ) : dirty ? (
              <>
                <span className="dot dot--dirty" aria-hidden="true" /> Unsaved changes
              </>
            ) : (
              <>
                <span className="dot dot--saved" aria-hidden="true" /> All changes saved
              </>
            )}
          </div>
          <div className="brief-savebar__actions">
            {dirty ? (
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  setDraft(JSON.parse(initialRef.current) as BriefDraft);
                  setErrors({});
                  setFormError(null);
                }}
                disabled={saving}
              >
                Discard changes
              </button>
            ) : null}
            <Link to={`/documents/${document.id}/outline`} className="btn btn--secondary">
              Go to outline <ArrowRight size={16} aria-hidden="true" />
            </Link>
            <button type="submit" className="btn btn--primary" disabled={saving || regenerating || !dirty}>
              {saving ? (
                <>
                  <Spinner size={14} label="Saving brief" /> Saving…
                </>
              ) : (
                <>
                  <Save size={16} aria-hidden="true" /> Save brief
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      <aside className="brief-side" aria-label="Proposed outline and preview">
        <section className="card side-card" aria-labelledby="proposed-outline-heading">
          <div className="panel-heading panel-heading--row">
            <div>
              <h2 id="proposed-outline-heading" className="side-card__title">
                <ListTree size={16} aria-hidden="true" /> Proposed outline
              </h2>
              <p className="side-card__hint">
                {brief.outline.length} {brief.outline.length === 1 ? 'section' : 'sections'} ·{' '}
                {brief.outline.reduce((sum, item) => sum + item.target_words, 0)} words planned
              </p>
            </div>
          </div>
          {brief.outline.length > 0 ? (
            <ol className="proposed-outline">
              {brief.outline.map((item, index) => (
                <li key={`${index}-${item.heading}`} className={item.level === 3 ? 'proposed-outline__item proposed-outline__item--h3' : 'proposed-outline__item'}>
                  <span className="proposed-outline__tag">H{item.level}</span>
                  <div>
                    <p className="proposed-outline__heading">{item.heading}</p>
                    <p className="proposed-outline__meta">{item.target_words} words</p>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">This brief has no proposed outline yet. Generate an outline with AI from the Outline tab.</p>
          )}
          <p className="side-card__note">
            <Info size={14} aria-hidden="true" /> Edit or reorder sections in the{' '}
            <Link to={`/documents/${document.id}/outline`} className="link" onClick={onOpenOutline}>
              Outline tab
            </Link>
            . Saving the brief here does not overwrite the current outline.
          </p>
        </section>

        <section className="card side-card side-card--quiet" aria-labelledby="seo-preview-heading">
          <h2 id="seo-preview-heading" className="side-card__title">
            Search result preview
          </h2>
          <div className="serp-preview" aria-label="Approximate search result appearance">
            <p className="serp-preview__url">yourdomain.com › {draft.slug || 'slug'}</p>
            <p className="serp-preview__title">{truncate(draft.meta_title || draft.recommended_title || 'Meta title', 70)}</p>
            <p className="serp-preview__desc">{truncate(draft.meta_description || 'Meta description', 170)}</p>
          </div>
          <p className="side-card__note">Approximate appearance only — search engines rewrite titles and descriptions often.</p>
        </section>
      </aside>
    </form>
  );
}

function payloadToDraft(payload: {
  recommended_title: string;
  meta_title: string;
  meta_description: string;
  slug: string;
  search_intent_summary: string;
  audience_summary: string;
  angle: string;
  hook: string;
  tone_guidance: string;
  primary_keyword: string;
  secondary_keywords: string[];
  entities_or_terms: string[];
  key_points: string[];
  questions_to_answer: string[];
  cta_suggestion: string;
  research_notes: string[];
}): BriefDraft {
  return {
    recommended_title: payload.recommended_title,
    meta_title: payload.meta_title,
    meta_description: payload.meta_description,
    slug: payload.slug,
    primary_keyword: payload.primary_keyword,
    secondary_keywords: payload.secondary_keywords.join(', '),
    entities_or_terms: payload.entities_or_terms.join(', '),
    search_intent_summary: payload.search_intent_summary,
    audience_summary: payload.audience_summary,
    angle: payload.angle,
    hook: payload.hook,
    tone_guidance: payload.tone_guidance,
    cta_suggestion: payload.cta_suggestion,
    key_points: payload.key_points.join('\n'),
    questions_to_answer: payload.questions_to_answer.join('\n'),
    research_notes: payload.research_notes.join('\n'),
  };
}
