import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  FileText,
  ListPlus,
  ListTree,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { ContentDocumentDetail, Section } from '../../shared/types';
import { htmlToPlainText } from '../../shared/words';
import { api, ApiError, errorMessage } from '../lib/api';
import {
  SECTION_STATUS_HINTS,
  SECTION_STATUS_LABELS,
  formatNumber,
  targetRange,
  truncate,
} from '../lib/format';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog, Modal } from '../components/Modal';
import { Field } from '../components/Field';
import { Spinner } from '../components/Spinner';
import { AddSectionModal, type AddSectionResult } from '../components/AddSectionModal';
import { useDocument } from './DocumentLayout';

interface SectionDraft {
  heading: string;
  level: 2 | 3;
  summary: string;
  key_points: string;
  keywords: string;
  target_words: string;
}

function toDraft(section: Section): SectionDraft {
  return {
    heading: section.heading,
    level: section.level,
    summary: section.summary,
    key_points: section.key_points.join('\n'),
    keywords: section.keywords.join(', '),
    target_words: String(section.target_words),
  };
}

function splitListLoose(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[,\n]/)) {
    const value = raw.trim().replace(/\s+/g, ' ');
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function splitLinesLoose(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const value = raw.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function draftMatchesSection(section: Section, draft: SectionDraft): boolean {
  return (
    draft.heading.trim() === section.heading &&
    draft.level === section.level &&
    draft.summary.trim() === section.summary &&
    arraysEqual(splitLinesLoose(draft.key_points), section.key_points) &&
    arraysEqual(splitListLoose(draft.keywords), section.keywords) &&
    Number(draft.target_words) === section.target_words
  );
}

function draftError(draft: SectionDraft): string | null {
  if (!draft.heading.trim()) return 'Heading is required.';
  if (draft.heading.trim().length > 220) return 'Heading must be 220 characters or fewer.';
  const target = Number(draft.target_words);
  if (!Number.isInteger(target) || target < 20 || target > 3000) {
    return 'Target words must be a whole number between 20 and 3,000.';
  }
  return null;
}

type PendingAction =
  | { kind: 'outline'; force: boolean; reason: string }
  | { kind: 'from-brief'; force: boolean; reason: string }
  | { kind: 'generate-section'; sectionId: string; heading: string; words: number }
  | null;

export function DocumentOutlinePage() {
  const { document, replaceDocument, updateSections } = useDocument();
  const navigate = useNavigate();
  const toast = useToast();
  const sections = document.sections;
  const hasProvider = document.has_provider;
  const briefOutline = document.brief?.outline ?? [];

  const [drafts, setDrafts] = useState<Record<string, SectionDraft>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [savingIds, setSavingIds] = useState<string[]>([]);
  const [batchSaving, setBatchSaving] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [busy, setBusy] = useState<'outline' | 'from-brief' | null>(null);
  const [genSectionId, setGenSectionId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ message: string; code?: string } | null>(null);
  const [pending, setPending] = useState<PendingAction>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [deleting, setDeleting] = useState<Section | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const allowNavRef = useRef(false);

  // Keep drafts in sync with server sections, preserving unsaved edits.
  useEffect(() => {
    setDrafts((current) => {
      const next: Record<string, SectionDraft> = {};
      let changed = false;
      for (const section of sections) {
        const existing = current[section.id];
        if (existing && (!draftMatchesSection(section, existing) || cardErrors[section.id])) {
          next[section.id] = existing;
        } else {
          next[section.id] = toDraft(section);
          if (!existing) changed = true;
        }
      }
      if (Object.keys(current).length !== Object.keys(next).length) changed = true;
      return changed || Object.keys(next).some((id) => !current[id]) ? next : current;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sections]);

  const dirtyIds = useMemo(
    () => sections.filter((section) => drafts[section.id] && !draftMatchesSection(section, drafts[section.id])).map((section) => section.id),
    [sections, drafts],
  );
  const dirtySet = useMemo(() => new Set(dirtyIds), [dirtyIds]);
  const dirty = dirtyIds.length > 0;

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }: { currentLocation: { pathname: string }; nextLocation: { pathname: string } }) =>
        !allowNavRef.current && dirty && currentLocation.pathname !== nextLocation.pathname,
      [dirty],
    ),
  );

  function patchDraft(id: string, patch: Partial<SectionDraft>) {
    setDrafts((current) => {
      const base = current[id];
      if (!base) return current;
      return { ...current, [id]: { ...base, ...patch } };
    });
    setCardErrors((current) => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  async function saveSectionById(id: string): Promise<boolean> {
    const section = sections.find((item) => item.id === id);
    const draft = drafts[id];
    if (!section || !draft) return false;
    if (draftMatchesSection(section, draft)) return true;
    const error = draftError(draft);
    if (error) {
      setCardErrors((current) => ({ ...current, [id]: error }));
      return false;
    }
    setSavingIds((current) => [...current, id]);
    try {
      const res = await api<{ section: Section }>(`/sections/${id}`, {
        method: 'PATCH',
        body: {
          heading: draft.heading.trim(),
          level: draft.level,
          summary: draft.summary.trim(),
          key_points: splitLinesLoose(draft.key_points),
          keywords: splitListLoose(draft.keywords),
          target_words: Number(draft.target_words),
        },
      });
      // Apply the server's canonical section and normalise the local draft.
      updateSections((current) => current.map((item) => (item.id === id ? res.section : item)));
      setDrafts((current) => ({ ...current, [id]: toDraft(res.section) }));
      setCardErrors((current) => {
        if (!current[id]) return current;
        const next = { ...current };
        delete next[id];
        return next;
      });
      return true;
    } catch (err) {
      setCardErrors((current) => ({ ...current, [id]: errorMessage(err, 'The section could not be saved.') }));
      return false;
    } finally {
      setSavingIds((current) => current.filter((item) => item !== id));
    }
  }

  async function saveAll(): Promise<boolean> {
    if (batchSaving) return false;
    const ids = [...dirtyIds];
    if (ids.length === 0) return true;
    const invalid = ids.find((id) => drafts[id] && draftError(drafts[id]!));
    if (invalid) {
      setCardErrors((current) => ({ ...current, [invalid]: draftError(drafts[invalid]!) ?? 'Invalid section.' }));
      toast.error('Fix the highlighted section before saving.');
      return false;
    }
    setBatchSaving(true);
    const failures: string[] = [];
    for (const id of ids) {
      // Sequential saves keep the document updated_at and progress consistent.
      // eslint-disable-next-line no-await-in-loop
      const ok = await saveSectionById(id);
      if (!ok) failures.push(id);
    }
    setBatchSaving(false);
    if (failures.length > 0) {
      toast.error(`${failures.length} section${failures.length === 1 ? '' : 's'} could not be saved. Check the messages and try again.`);
      return false;
    }
    toast.success(`${ids.length} section${ids.length === 1 ? '' : 's'} saved.`);
    return true;
  }

  async function moveSection(index: number, direction: -1 | 1) {
    if (reordering || batchSaving) return;
    const target = index + direction;
    if (target < 0 || target >= sections.length) return;
    const ids = sections.map((section) => section.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    setReordering(true);
    setActionError(null);
    try {
      const res = await api<{ sections: Section[] }>(`/documents/${document.id}/sections/reorder`, {
        method: 'POST',
        body: { ids },
      });
      updateSections(res.sections);
    } catch (err) {
      toast.error(errorMessage(err, 'The sections could not be reordered.'));
    } finally {
      setReordering(false);
    }
  }

  async function runGenerateOutline(force: boolean) {
    setBusy('outline');
    setActionError(null);
    setPending(null);
    try {
      const res = await api<{ sections: Section[]; provider: string; model: string; duration_ms: number; replaced: number }>(
        `/documents/${document.id}/sections/generate`,
        { method: 'POST', body: { force } },
      );
      setDrafts({});
      updateSections(res.sections);
      setCardErrors({});
      toast.success(
        `Outline generated with ${res.provider} (${res.model}) in ${(res.duration_ms / 1000).toFixed(1)}s — ${res.sections.length} sections.` +
          (res.replaced > 0 ? ` Replaced ${res.replaced} previous section${res.replaced === 1 ? '' : 's'}.` : ''),
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === 'OUTLINE_HAS_CONTENT') {
        setPending({
          kind: 'outline',
          force: true,
          reason: 'Some sections already contain written content. Generating a new outline replaces the whole outline and permanently removes that text.',
        });
        setBusy(null);
        return;
      }
      setActionError({
        message: errorMessage(err, 'The outline could not be generated. Your current outline was not changed.'),
        code: err instanceof ApiError ? err.code : undefined,
      });
    } finally {
      setBusy(null);
    }
  }

  async function runFromBrief(force: boolean) {
    setBusy('from-brief');
    setActionError(null);
    setPending(null);
    try {
      const res = await api<{ document: ContentDocumentDetail }>(`/documents/${document.id}/sections/from-brief`, {
        method: 'POST',
        body: { force },
      });
      setDrafts({});
      replaceDocument(res.document);
      setCardErrors({});
      toast.success(`Outline restored from the brief — ${res.document.sections.length} sections.`);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'OUTLINE_HAS_CONTENT') {
        setPending({
          kind: 'from-brief',
          force: true,
          reason: 'Some sections already contain written content. Restoring the brief’s outline replaces the current outline and permanently removes that text.',
        });
        setBusy(null);
        return;
      }
      setActionError({
        message: errorMessage(err, 'The proposed outline could not be applied.'),
        code: err instanceof ApiError ? err.code : undefined,
      });
    } finally {
      setBusy(null);
    }
  }

  async function runGenerateSection(sectionId: string, heading: string) {
    setGenSectionId(sectionId);
    setPending(null);
    setActionError(null);
    try {
      const res = await api<{ section: Section; issues: { message: string }[]; provider: string; model: string; duration_ms: number }>(
        `/sections/${sectionId}/generate`,
        { method: 'POST', body: { mode: 'generate' } },
      );
      updateSections((current) => current.map((item) => (item.id === sectionId ? res.section : item)));
      setDrafts((current) => ({ ...current, [sectionId]: toDraft(res.section) }));
      const issueNote = res.issues.length > 0 ? ` ${res.issues.length} item${res.issues.length === 1 ? '' : 's'} to review in the editor’s Checks panel.` : '';
      toast.success(`“${truncate(heading, 40)}” generated — ${formatNumber(res.section.word_count)} words.${issueNote}`);
    } catch (err) {
      toast.error(errorMessage(err, 'The section could not be generated. Existing content was not changed.'));
    } finally {
      setGenSectionId(null);
    }
  }

  function requestGenerateSection(section: Section) {
    if (!hasProvider || genSectionId) return;
    if (section.content_html.trim().length > 0) {
      setPending({
        kind: 'generate-section',
        sectionId: section.id,
        heading: section.heading,
        words: section.word_count,
      });
      return;
    }
    void runGenerateSection(section.id, section.heading);
  }

  async function confirmOutline() {
    if (!pending || confirmBusy) return;
    setConfirmBusy(true);
    if (pending.kind === 'outline') {
      setConfirmBusy(false);
      await runGenerateOutline(pending.force);
    } else if (pending.kind === 'from-brief') {
      setConfirmBusy(false);
      await runFromBrief(pending.force);
    } else {
      const target = pending;
      setPending(null);
      setConfirmBusy(false);
      await runGenerateSection(target.sectionId, target.heading);
    }
  }

  async function confirmDeleteSection() {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    try {
      const res = await api<{ ok: boolean; sections: Section[] }>(`/sections/${deleting.id}`, { method: 'DELETE' });
      const removed = deleting;
      setDeleting(null);
      updateSections(res.sections);
      setDrafts((current) => {
        const next = { ...current };
        delete next[removed.id];
        return next;
      });
      toast.success(`Section “${truncate(removed.heading, 48)}” deleted.`);
    } catch (err) {
      toast.error(errorMessage(err, 'The section could not be deleted.'));
    } finally {
      setDeleteBusy(false);
    }
  }

  async function openInEditor(sectionId: string) {
    if (dirty) {
      const ok = await saveAll();
      if (!ok) return;
    }
    allowNavRef.current = true;
    navigate(`/documents/${document.id}/write?section=${sectionId}`);
  }

  const writtenCount = sections.filter((section) => section.content_html.trim().length > 0).length;
  const totalPlannedWords = sections.reduce((sum, section) => sum + section.target_words, 0);
  const anyDirtyInvalid = dirtyIds.some((id) => drafts[id] && draftError(drafts[id]!));

  return (
    <div className="doc-tab-panel">
      <div className="outline-toolbar card">
        <div className="outline-toolbar__info">
          <h2 className="section-title">
            <ListTree size={19} aria-hidden="true" /> Outline builder
          </h2>
          <p className="outline-toolbar__meta">
            {sections.length === 0
              ? 'No sections yet.'
              : `${sections.length} section${sections.length === 1 ? '' : 's'} · ${formatNumber(totalPlannedWords)} words planned · ${writtenCount} written`}
          </p>
        </div>
        <div className="outline-toolbar__actions">
          {dirty ? (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => void saveAll()}
              disabled={batchSaving || anyDirtyInvalid}
              title={anyDirtyInvalid ? 'Fix the highlighted section first.' : undefined}
            >
              {batchSaving ? <Spinner size={14} label="Saving outline changes" /> : <Save size={15} aria-hidden="true" />}
              {batchSaving ? 'Saving…' : `Save ${dirtyIds.length} change${dirtyIds.length === 1 ? '' : 's'}`}
            </button>
          ) : null}
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setAdding(true)} disabled={Boolean(busy)}>
            <Plus size={15} aria-hidden="true" /> Add section
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => (dirty ? setPending({ kind: 'from-brief', force: true, reason: 'You have unsaved outline edits. Restoring the proposed outline from the brief will discard them.' }) : void runFromBrief(false))}
            disabled={Boolean(busy) || Boolean(genSectionId) || briefOutline.length === 0}
            title={
              briefOutline.length === 0
                ? document.brief
                  ? 'This brief has no proposed outline.'
                  : 'Generate the brief first — the proposed outline comes from it.'
                : 'Replace the current outline with the sections proposed in the brief'
            }
          >
            {busy === 'from-brief' ? <Spinner size={14} label="Restoring outline from brief" /> : <ListPlus size={15} aria-hidden="true" />}
            Use brief’s proposed outline
          </button>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => {
              if (dirty) {
                setPending({
                  kind: 'outline',
                  force: writtenCount > 0,
                  reason: 'You have unsaved outline edits. Generating a new outline will discard them.',
                });
              } else {
                void runGenerateOutline(false);
              }
            }}
            disabled={Boolean(busy) || Boolean(genSectionId) || !hasProvider}
            title={!hasProvider ? 'Configure an AI provider first' : 'Ask the AI for a fresh outline based on the setup, brief and project context'}
          >
            {busy === 'outline' ? <Spinner size={14} label="Generating outline" /> : <Sparkles size={15} aria-hidden="true" />}
            {busy === 'outline' ? 'Generating outline…' : 'Generate outline with AI'}
          </button>
        </div>
      </div>

      {!hasProvider ? (
        <div className="inline-banner inline-banner--warn" role="status">
          <AlertTriangle size={17} aria-hidden="true" />
          <span>
            No AI provider is configured, so AI outline and section generation are disabled. You can still edit the
            outline, write sections by hand and export.{' '}
            <Link to="/settings/ai" className="link">
              Open AI settings
            </Link>
          </span>
        </div>
      ) : null}

      {busy === 'outline' ? (
        <p className="inline-note" role="status">
          Generating a validated outline from your setup, brief, knowledge and rules. This can take 10–60 seconds. The
          current outline stays in place until the new one succeeds.
        </p>
      ) : null}

      {actionError ? (
        <div className="form-alert" role="alert">
          <div>
            <strong>
              Something went wrong{actionError.code ? ` (${actionError.code})` : ''}.
            </strong>
            <p>{actionError.message}</p>
            {actionError.code === 'BRIEF_REQUIRED' ? (
              <p>
                <Link to={`/documents/${document.id}/brief`} className="link">
                  Generate or save the brief first
                </Link>
              </p>
            ) : null}
            {actionError.code === 'AI_NOT_CONFIGURED' ? (
              <p>
                <Link to="/settings/ai" className="link">
                  Open AI settings
                </Link>
              </p>
            ) : null}
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setActionError(null)}>
            Dismiss
          </button>
        </div>
      ) : null}

      {sections.length === 0 ? (
        <div className="card empty-card">
          <div className="empty-card__icon" aria-hidden="true">
            <ListTree size={26} />
          </div>
          <h3 className="empty-card__title">Build the outline</h3>
          <p className="empty-card__body">
            The outline is the table of contents every draft follows: each section has a heading, level, summary, key
            points, focus keywords and a target word count. Start from the brief’s proposal, ask the AI for a fresh
            outline, or add sections by hand.
          </p>
          <div className="button-row button-row--center">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => (dirty ? setPending({ kind: 'from-brief', force: true, reason: 'Unsaved outline edits will be discarded.' }) : void runFromBrief(false))}
              disabled={Boolean(busy) || briefOutline.length === 0}
            >
              <ListPlus size={17} aria-hidden="true" /> Use the brief’s proposed outline ({briefOutline.length})
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => void runGenerateOutline(false)}
              disabled={Boolean(busy) || !hasProvider}
              title={!hasProvider ? 'Configure an AI provider first' : undefined}
            >
              <Sparkles size={17} aria-hidden="true" /> Generate outline with AI
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setAdding(true)}>
              <Plus size={17} aria-hidden="true" /> Add section manually
            </button>
          </div>
        </div>
      ) : (
        <ol className="outline-list">
          {sections.map((section, index) => {
            const draft = drafts[section.id] ?? toDraft(section);
            const isDirty = dirtySet.has(section.id);
            const isSaving = savingIds.includes(section.id);
            const cardError = cardErrors[section.id];
            const isH3 = draft.level === 3;
            const hasContent = section.content_html.trim().length > 0;
            const range = targetRange(section.target_words);
            const generatingThis = genSectionId === section.id;
            return (
              <li key={section.id} className={`card outline-card ${isH3 ? 'outline-card--h3' : ''} ${isDirty ? 'outline-card--dirty' : ''}`}>
                <header className="outline-card__head">
                  <div className="outline-card__identity">
                    <span className="outline-card__index" aria-hidden="true">
                      {index + 1}
                    </span>
                    <div className="outline-card__level" role="group" aria-label={`Heading level for section ${index + 1}`}>
                      <button
                        type="button"
                        className={`level-btn ${draft.level === 2 ? 'level-btn--active' : ''}`}
                        aria-pressed={draft.level === 2}
                        onClick={() => patchDraft(section.id, { level: 2 })}
                        title="Main section (H2)"
                      >
                        H2
                      </button>
                      <button
                        type="button"
                        className={`level-btn ${draft.level === 3 ? 'level-btn--active' : ''}`}
                        aria-pressed={draft.level === 3}
                        onClick={() => patchDraft(section.id, { level: 3 })}
                        title="Sub-section (H3) — indented under the previous H2"
                      >
                        H3
                      </button>
                    </div>
                    <span
                      className={`status-pill status-pill--${section.status}`}
                      title={SECTION_STATUS_HINTS[section.status]}
                    >
                      <span className={`dot dot--${section.status}`} aria-hidden="true" />
                      {SECTION_STATUS_LABELS[section.status]}
                      {hasContent ? ` · ${formatNumber(section.word_count)} words` : ''}
                    </span>
                  </div>
                  <div className="outline-card__tools">
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void moveSection(index, -1)}
                      disabled={index === 0 || reordering || batchSaving}
                      aria-label={`Move ${section.heading} up`}
                      title="Move up"
                    >
                      <ArrowUp size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void moveSection(index, 1)}
                      disabled={index === sections.length - 1 || reordering || batchSaving}
                      aria-label={`Move ${section.heading} down`}
                      title="Move down"
                    >
                      <ArrowDown size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn--danger"
                      onClick={() => setDeleting(section)}
                      disabled={Boolean(genSectionId)}
                      aria-label={`Delete section ${section.heading}`}
                      title="Delete section"
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                </header>

                <div className="outline-card__fields">
                  <Field
                    label="Heading"
                    htmlFor={`section-heading-${section.id}`}
                    error={cardError && !draft.heading.trim() ? cardError : undefined}
                  >
                    <input
                      id={`section-heading-${section.id}`}
                      className="input input--heading"
                      value={draft.heading}
                      onChange={(event) => patchDraft(section.id, { heading: event.target.value })}
                      maxLength={220}
                      aria-invalid={Boolean(cardError)}
                    />
                  </Field>

                  <div className="form-grid form-grid--outline-body">
                    <Field label="Summary / brief for the writer" htmlFor={`section-summary-${section.id}`}>
                      <textarea
                        id={`section-summary-${section.id}`}
                        className="textarea"
                        rows={3}
                        value={draft.summary}
                        onChange={(event) => patchDraft(section.id, { summary: event.target.value })}
                        placeholder="What this section covers and the job it does for the reader."
                      />
                    </Field>
                    <div className="form-stack form-stack--tight">
                      <Field label="Key points" htmlFor={`section-points-${section.id}`} hint="One per line.">
                        <textarea
                          id={`section-points-${section.id}`}
                          className="textarea textarea--list"
                          rows={3}
                          value={draft.key_points}
                          onChange={(event) => patchDraft(section.id, { key_points: event.target.value })}
                          placeholder={'First point to make\nSecond point to make'}
                        />
                      </Field>
                      <div className="form-grid form-grid--2">
                        <Field label="Focus keywords" htmlFor={`section-keywords-${section.id}`} hint="Comma separated.">
                          <input
                            id={`section-keywords-${section.id}`}
                            className="input"
                            value={draft.keywords}
                            onChange={(event) => patchDraft(section.id, { keywords: event.target.value })}
                            placeholder="exam cost, dental checkup"
                          />
                        </Field>
                        <Field
                          label="Target words"
                          htmlFor={`section-words-${section.id}`}
                          error={cardError && draft.heading.trim() ? cardError : undefined}
                          hint={hasContent ? `±10%: ${range.min}–${range.max}` : '20–3,000'}
                        >
                          <input
                            id={`section-words-${section.id}`}
                            className="input"
                            type="number"
                            min={20}
                            max={3000}
                            step={10}
                            value={draft.target_words}
                            onChange={(event) => patchDraft(section.id, { target_words: event.target.value })}
                          />
                        </Field>
                      </div>
                    </div>
                  </div>

                  {hasContent ? (
                    <p className="outline-card__excerpt">
                      <FileText size={14} aria-hidden="true" />
                      <span>{truncate(htmlToPlainText(section.content_html).replace(/\s+/g, ' '), 240)}</span>
                    </p>
                  ) : null}

                  {cardError && draft.heading.trim() && Number(draft.target_words) >= 20 ? (
                    <p className="inline-note inline-note--error" role="alert">
                      {cardError}
                    </p>
                  ) : null}
                </div>

                <footer className="outline-card__foot">
                  <div className="outline-card__save">
                    {isDirty ? (
                      <>
                        <span className="save-state save-state--dirty">
                          <span className="dot dot--dirty" aria-hidden="true" /> Unsaved changes
                        </span>
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          onClick={() => void saveSectionById(section.id)}
                          disabled={isSaving || batchSaving}
                        >
                          {isSaving ? (
                            <>
                              <Spinner size={13} label="Saving section" /> Saving…
                            </>
                          ) : (
                            <>
                              <Save size={14} aria-hidden="true" /> Save section
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => {
                            setDrafts((current) => ({ ...current, [section.id]: toDraft(section) }));
                            setCardErrors((current) => {
                              if (!current[section.id]) return current;
                              const next = { ...current };
                              delete next[section.id];
                              return next;
                            });
                          }}
                          disabled={isSaving || batchSaving}
                        >
                          Discard
                        </button>
                      </>
                    ) : (
                      <span className="save-state save-state--saved">
                        <Check size={14} aria-hidden="true" /> Saved
                      </span>
                    )}
                  </div>
                  <div className="outline-card__actions">
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() => requestGenerateSection(section)}
                      disabled={!hasProvider || Boolean(genSectionId) || batchSaving}
                      title={
                        !hasProvider
                          ? 'Configure an AI provider first'
                          : hasContent
                            ? 'Replace this section’s text with a fresh AI draft (asks first)'
                            : 'Write this section with AI now'
                      }
                    >
                      {generatingThis ? (
                        <>
                          <Spinner size={13} label="Generating section" /> Generating…
                        </>
                      ) : (
                        <>
                          {hasContent ? <RefreshCw size={14} aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}
                          {hasContent ? 'Regenerate' : 'Generate'}
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() => void openInEditor(section.id)}
                      disabled={Boolean(genSectionId) || batchSaving || isSaving}
                    >
                      <Pencil size={14} aria-hidden="true" /> Open in editor
                    </button>
                  </div>
                </footer>
              </li>
            );
          })}
        </ol>
      )}

      {sections.length > 0 ? (
        <div className="outline-footnote">
          <p className="muted">
            Need to change the plan? Reorder with the arrows, add a section, or regenerate the outline. Section
            generation runs one section at a time — never the whole document.
          </p>
        </div>
      ) : null}

      {adding ? (
        <AddSectionModal
          documentId={document.id}
          defaultTarget={Math.max(80, Math.round(document.target_words / Math.max(3, sections.length + 2) / 10) * 10)}
          onClose={() => setAdding(false)}
          onCreated={(res: AddSectionResult) => {
            setAdding(false);
            updateSections(res.sections);
            setDrafts((current) => ({ ...current, [res.section.id]: toDraft(res.section) }));
            toast.success(`Section “${truncate(res.section.heading, 48)}” added.`);
          }}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(pending)}
        title={
          pending?.kind === 'outline'
            ? pending.reason.includes('unsaved')
              ? 'Generate a new outline?'
              : 'Replace the outline and delete written text?'
            : pending?.kind === 'from-brief'
              ? pending.reason.includes('contain written content')
                ? 'Replace the outline and delete written text?'
                : 'Replace the current outline?'
              : 'Regenerate this section?'
        }
        confirmLabel={
          pending?.kind === 'generate-section'
            ? 'Replace section text'
            : pending?.kind === 'outline'
              ? 'Generate outline'
              : 'Use proposed outline'
        }
        tone={pending?.kind === 'generate-section' || (pending && pending.force && pending.reason.includes('content')) ? 'danger' : 'primary'}
        busy={confirmBusy}
        onCancel={() => setPending(null)}
        onConfirm={() => void confirmOutline()}
      >
        <p className="confirm-text">
          {pending?.kind === 'generate-section'
            ? `“${pending.heading}” already has ${formatNumber(pending.words)} words of written content. Generating again replaces that text with a new AI draft. This cannot be undone.`
            : pending?.reason}
        </p>
        {pending?.kind !== 'generate-section' ? (
          <p className="confirm-text confirm-text--soft">Any section text in the current outline is permanently removed.</p>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete this section?"
        confirmLabel="Delete section"
        tone="danger"
        busy={deleteBusy}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void confirmDeleteSection()}
      >
        <p className="confirm-text">
          <strong>{deleting?.heading}</strong>
          {deleting && deleting.content_html.trim().length > 0
            ? ` has ${formatNumber(deleting.word_count)} words of written content. Deleting the section permanently removes that text.`
            : ' has no written content. Deleting it removes the section from the outline.'}
        </p>
      </ConfirmDialog>

      {/* Leave-with-unsaved-changes guard */}
      <Modal
        open={blocker.state === 'blocked'}
        title="Leave the outline with unsaved changes?"
        onClose={() => blocker.reset?.()}
        size="sm"
        footer={
          <>
            <button type="button" className="btn btn--ghost" onClick={() => blocker.reset?.()}>
              Stay on outline
            </button>
            <button type="button" className="btn btn--danger" onClick={() => blocker.proceed?.()}>
              Leave without saving
            </button>
          </>
        }
      >
        <p className="confirm-text">
          {dirtyIds.length} section{dirtyIds.length === 1 ? ' has' : 's have'} edits that are not saved yet. If you leave
          now, those edits are lost.
        </p>
        <button
          type="button"
          className="btn btn--secondary"
          disabled={batchSaving}
          onClick={async () => {
            const ok = await saveAll();
            if (!ok) return;
            allowNavRef.current = true;
            if (blocker.state === 'blocked') blocker.proceed?.();
          }}
        >
          {batchSaving ? <Spinner size={14} label="Saving changes" /> : <Save size={15} aria-hidden="true" />}
          Save changes and leave
        </button>
      </Modal>
    </div>
  );
}
