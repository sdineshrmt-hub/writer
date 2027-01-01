import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Eye,
  ListTree,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Target,
  Wand2,
  X,
} from 'lucide-react';
import type { Brief, GenerationIssue, Section } from '../../shared/types';
import { findBannedMatches } from '../../shared/banned';
import { countWords, htmlToPlainText } from '../../shared/words';
import { api, apiKeepalive, ApiError, errorMessage } from '../lib/api';
import {
  SECTION_STATUS_HINTS,
  SECTION_STATUS_LABELS,
  formatDateTime,
  formatNumber,
  targetRange,
  truncate,
} from '../lib/format';
import { useToast } from '../context/ToastContext';
import { Editor, type EditorUpdate } from '../components/Editor';
import { ConfirmDialog, Modal } from '../components/Modal';
import { Spinner, LoadingPanel } from '../components/Spinner';
import { AddSectionModal, type AddSectionResult } from '../components/AddSectionModal';
import { useDocument, type WorkspaceHandle } from './DocumentLayout';

const AUTOSAVE_MS = 900;

type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';
type AssistTab = 'assist' | 'checks' | 'brief';
type BusyState =
  | { kind: 'generate' | 'rewrite'; heading: string; startedAt: number }
  | { kind: 'bulk'; total: number; done: number; heading: string; startedAt: number };
type ConfirmState = { kind: 'regenerate' } | { kind: 'discard' } | null;

interface GenerationMeta {
  sectionId: string;
  provider: string;
  model: string;
  duration_ms: number;
  issues: GenerationIssue[];
  mode: 'generate' | 'rewrite' | 'bulk';
}

interface PendingPayload {
  sectionId: string;
  html: string;
  json: unknown;
}

interface GenerateResponse {
  section: Section;
  issues: GenerationIssue[];
  provider: string;
  model: string;
  duration_ms: number;
}

interface ChecksData {
  bannedWords: { id: string; term: string; suggestion: string | null; severity: 'warn' | 'error'; is_regex: boolean; enabled: boolean }[] | null;
  rules: { id: string; title: string; instruction: string; enabled: boolean }[] | null;
  error: string | null;
  loaded: boolean;
}

function buildSnippet(text: string, index: number, length: number, radius = 38): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  const before = text.slice(start, index + length);
  const after = text.slice(index + length, end);
  const cleanBefore = start > 0 ? `…${before.replace(/\s+/g, ' ')}` : before.replace(/\s+/g, ' ');
  const cleanAfter = `${after.replace(/\s+/g, ' ')}${end < text.length ? '…' : ''}`;
  return `${cleanBefore}${cleanAfter}`.trim();
}

export function DocumentWritePage() {
  const { document, updateSections, workspaceRef } = useDocument();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const instructionsId = useId();
  const sections = document.sections;
  const hasProvider = document.has_provider;

  const sectionParam = searchParams.get('section');
  const requestedId = sections.find((section) => section.id === sectionParam)?.id ?? sections[0]?.id ?? null;

  /* ------------------------------- UI state ------------------------------- */
  const [activeId, setActiveId] = useState<string | null>(requestedId);
  const [editorText, setEditorText] = useState('');
  const [revision, setRevision] = useState(0);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [instructions, setInstructions] = useState('');
  const [tab, setTab] = useState<AssistTab>('assist');
  const [busy, setBusy] = useState<BusyState | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [assistError, setAssistError] = useState<{ message: string; code?: string } | null>(null);
  const assistRef = useRef<HTMLElement | null>(null);
  // The assist panel scrolls; bring a new generation/save error into view at the top.
  useEffect(() => {
    if (assistError) assistRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [assistError]);
  const [genMeta, setGenMeta] = useState<GenerationMeta | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewNote, setPreviewNote] = useState<string | null>(null);
  const [checks, setChecks] = useState<ChecksData>({ bannedWords: null, rules: null, error: null, loaded: false });

  /* --------------------------------- refs --------------------------------- */
  const payloadRef = useRef<PendingPayload | null>(null);
  const timerRef = useRef<number | null>(null);
  const savingRef = useRef<Promise<boolean> | null>(null);
  const saveFailedRef = useRef(false);
  const liveRef = useRef<{ sectionId: string; html: string; json: unknown; text: string } | null>(null);
  const busyRef = useRef(false);
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;
  const sectionsRef = useRef<Section[]>(sections);
  sectionsRef.current = sections;

  const activeSection = sections.find((section) => section.id === activeId) ?? null;
  const isBusy = busy !== null;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /* ------------------------------ checks data ----------------------------- */
  const loadChecks = useCallback(async () => {
    try {
      const [bannedRes, rulesRes] = await Promise.all([
        api<{ banned_words: ChecksData['bannedWords'] }>(`/projects/${document.project_id}/banned-words`),
        api<{ rules: ChecksData['rules'] }>(`/projects/${document.project_id}/rules`),
      ]);
      setChecks({ bannedWords: bannedRes.banned_words, rules: rulesRes.rules, error: null, loaded: true });
    } catch (error) {
      setChecks((current) => ({
        ...current,
        error: errorMessage(error, 'Project checks could not be loaded.'),
        loaded: true,
      }));
    }
  }, [document.project_id]);

  useEffect(() => {
    void loadChecks();
  }, [loadChecks]);

  const enabledBanned = useMemo(
    () => (checks.bannedWords ?? []).filter((word) => word.enabled),
    [checks.bannedWords],
  );
  const enabledRules = useMemo(() => (checks.rules ?? []).filter((rule) => rule.enabled), [checks.rules]);

  const liveMatches = useMemo(() => findBannedMatches(editorText, enabledBanned), [editorText, enabledBanned]);

  /* -------------------------------- autosave ------------------------------- */
  const doSave = useCallback(
    async (payload: PendingPayload): Promise<boolean> => {
      setSaveStatus('saving');
      try {
        const res = await api<{ section: Section }>(`/sections/${payload.sectionId}`, {
          method: 'PATCH',
          body: { content_html: payload.html, content_json: payload.json },
        });
        updateSections((current) => current.map((section) => (section.id === payload.sectionId ? res.section : section)));
        if (payloadRef.current === payload) {
          payloadRef.current = null;
          saveFailedRef.current = false;
          if (activeIdRef.current === payload.sectionId) {
            setSaveStatus('saved');
            setSaveError(null);
          }
        } else if (activeIdRef.current === payload.sectionId) {
          setSaveStatus('dirty');
        }
        return true;
      } catch (error) {
        if (payloadRef.current === payload) {
          saveFailedRef.current = true;
          setSaveError(errorMessage(error, 'The section could not be saved.'));
          if (activeIdRef.current === payload.sectionId) setSaveStatus('error');
        }
        return false;
      }
    },
    [updateSections],
  );

  const flush = useCallback(async (): Promise<boolean> => {
    clearTimer();
    let ok = true;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (savingRef.current) {
        await savingRef.current.catch(() => false);
      }
      const payload = payloadRef.current;
      if (!payload) return saveFailedRef.current ? false : ok;
      const promise = doSave(payload);
      savingRef.current = promise;
      try {
        ok = await promise;
      } finally {
        savingRef.current = null;
      }
      if (!payloadRef.current) return ok;
      if (payloadRef.current === payload) {
        // Same payload still pending: the save failed and stays pending for Retry.
        return false;
      }
      // Newer edits arrived while the previous request was in flight — save those too.
    }
    return false;
  }, [clearTimer, doSave]);

  const flushRef = useRef(flush);
  flushRef.current = flush;

  const handleEditorUpdate = useCallback(
    (update: EditorUpdate) => {
      const id = activeIdRef.current;
      if (!id) return;
      liveRef.current = { sectionId: id, html: update.html, json: update.json, text: update.text };
      setEditorText(update.text);
      payloadRef.current = { sectionId: id, html: update.html, json: update.json };
      saveFailedRef.current = false;
      setSaveStatus('dirty');
      setSaveError(null);
      clearTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void flushRef.current();
      }, AUTOSAVE_MS);
    },
    [clearTimer],
  );

  // Flush on unmount (tab switch, navigation away from the workspace).
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (payloadRef.current || saveFailedRef.current) {
        void flushRef.current();
      }
    };
  }, []);

  // Warn before closing/reloading and attempt a keepalive save.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const payload = payloadRef.current;
      if (!payload) return;
      event.preventDefault();
      event.returnValue = '';
      apiKeepalive(`/sections/${payload.sectionId}`, {
        method: 'PATCH',
        body: { content_html: payload.html, content_json: payload.json },
      });
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // Expose flush + live HTML to the document header (export buttons).
  useEffect(() => {
    const handle: WorkspaceHandle = {
      flush: () => flushRef.current(),
      getLiveHtml: () => (liveRef.current && liveRef.current.sectionId === activeIdRef.current ? liveRef.current.html : null),
    };
    workspaceRef.current = handle;
    return () => {
      if (workspaceRef.current === handle) workspaceRef.current = null;
    };
  }, [workspaceRef]);

  /* --------------------------- URL + section switch ------------------------ */
  // Keep ?section= present and valid.
  useEffect(() => {
    if (!activeId) return;
    if (!sectionParam || !sections.some((section) => section.id === sectionParam)) {
      setSearchParams({ section: activeId }, { replace: true });
    }
  }, [activeId, sectionParam, sections, setSearchParams]);

  // Follow URL changes, flushing any unsaved edits from the section being left.
  useEffect(() => {
    if (sections.length === 0) {
      if (activeId !== null) setActiveId(null);
      return;
    }
    const target = requestedId;
    if (!target) return;
    const currentExists = activeId !== null && sections.some((section) => section.id === activeId);
    if (currentExists && target === activeId) return;

    const pending = payloadRef.current;
    const pendingBelongsToExisting =
      pending !== null && pending.sectionId !== target && sections.some((section) => section.id === pending.sectionId);

    const switchTo = () => {
      clearTimer();
      payloadRef.current = null;
      saveFailedRef.current = false;
      liveRef.current = null;
      const next = sectionsRef.current.find((section) => section.id === target) ?? null;
      setActiveId(target);
      setRevision((value) => value + 1);
      setEditorText(next ? htmlToPlainText(next.content_html) : '');
      setInstructions('');
      setAssistError(null);
      setConfirm(null);
      setAddOpen(false);
      setPreviewOpen(false);
      setSaveError(null);
      setSaveStatus('saved');
      if (sectionParam !== target) setSearchParams({ section: target }, { replace: true });
    };

    if (!pendingBelongsToExisting || !pending) {
      switchTo();
      return;
    }

    let cancelled = false;
    void flushRef.current().then((ok) => {
      if (cancelled) return;
      if (ok) {
        switchTo();
      } else {
        toast.error('Your edits in the previous section could not be saved. Fix the save error, then switch again.');
        if (activeId && sectionParam !== activeId) {
          setSearchParams({ section: activeId }, { replace: true });
        }
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedId, activeId]);

  // Seed the live word counter from the active section whenever the editor adopts server content.
  useEffect(() => {
    if (!activeId) {
      setEditorText('');
      return;
    }
    if (payloadRef.current && payloadRef.current.sectionId === activeId) return;
    if (liveRef.current && liveRef.current.sectionId === activeId) return;
    const section = sections.find((item) => item.id === activeId);
    if (section) setEditorText(htmlToPlainText(section.content_html));
  }, [activeId, sections]);

  // Elapsed timer while an AI request is running.
  const busyStartedAt = busy?.startedAt ?? null;
  useEffect(() => {
    if (busyStartedAt === null) {
      setElapsed(0);
      return;
    }
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [busyStartedAt]);

  const selectSection = useCallback(
    (id: string) => {
      if (busyRef.current) return;
      if (id === activeIdRef.current) return;
      setSearchParams({ section: id });
    },
    [setSearchParams],
  );

  const adoptServerSection = useCallback(
    (section: Section) => {
      if (activeIdRef.current !== section.id) return;
      clearTimer();
      payloadRef.current = null;
      saveFailedRef.current = false;
      liveRef.current = null;
      setEditorText(htmlToPlainText(section.content_html));
      setRevision((value) => value + 1);
      setSaveStatus('saved');
      setSaveError(null);
    },
    [clearTimer],
  );

  /* ------------------------------- generation ------------------------------ */
  async function runGenerate(mode: 'generate' | 'rewrite' | 'fix') {
    const section = activeSection;
    if (!section || busyRef.current) return;
    if (!hasProvider) {
      setAssistError({ message: 'No AI provider is configured. Add one in AI settings to generate content.', code: 'AI_NOT_CONFIGURED' });
      return;
    }
    const sectionId = section.id;
    const heading = section.heading;
    setConfirm(null);
    setAssistError(null);

    const liveHtml =
      liveRef.current && liveRef.current.sectionId === sectionId ? liveRef.current.html : section.content_html;

    // Persist any pending edits first so a failed generation can never lose them.
    const saved = await flush();
    if (!saved) {
      setAssistError({
        message: 'Your latest edits could not be saved, so generation was not started. Fix the save error and try again.',
        code: 'SAVE_FAILED',
      });
      return;
    }

    let requestInstructions = instructions.trim();
    if (mode === 'fix') {
      const terms = Array.from(new Set(liveMatches.map((match) => match.term)));
      const termsWithHints = liveMatches
        .filter((match, index, list) => list.findIndex((item) => item.term === match.term) === index)
        .map((match) => (match.suggestion ? `${match.term} (prefer: ${match.suggestion})` : match.term));
      const parts = [
        `Rewrite this section to remove these banned words and phrases, which the client has forbidden: ${termsWithHints.join('; ')}.`,
        'Replace each one with plain, specific wording that keeps the same meaning. Change only what is needed; keep the facts, structure and length target.',
      ];
      if (terms.length === 0) parts.push('');
      if (instructions.trim()) parts.push(`Additional instructions from the writer: ${instructions.trim()}`);
      requestInstructions = parts.filter(Boolean).join(' ');
    }

    const body: Record<string, unknown> = { mode: mode === 'generate' ? 'generate' : 'rewrite' };
    if (requestInstructions) body.instructions = requestInstructions;
    if (mode !== 'generate') {
      body.current_html = liveHtml || section.content_html;
    }

    busyRef.current = true;
    setBusy({ kind: mode === 'generate' ? 'generate' : 'rewrite', heading, startedAt: Date.now() });
    try {
      const res = await api<GenerateResponse>(`/sections/${sectionId}/generate`, { method: 'POST', body });
      updateSections((current) => current.map((item) => (item.id === sectionId ? res.section : item)));
      adoptServerSection(res.section);
      setGenMeta({
        sectionId,
        provider: res.provider,
        model: res.model,
        duration_ms: res.duration_ms,
        issues: res.issues,
        mode: mode === 'generate' ? 'generate' : 'rewrite',
      });
      const seconds = (res.duration_ms / 1000).toFixed(1);
      const issueNote = res.issues.length > 0 ? ` ${res.issues.length} item${res.issues.length === 1 ? '' : 's'} flagged — see Checks.` : '';
      toast.success(
        `${mode === 'generate' ? 'Generated' : 'Rewritten'} “${truncate(heading, 40)}” with ${res.provider} in ${seconds}s — ${formatNumber(res.section.word_count)} words.${issueNote}`,
      );
    } catch (error) {
      const message = errorMessage(error, 'The section could not be generated. Your existing text was not changed.');
      setAssistError({ message, code: error instanceof ApiError ? error.code : undefined });
      toast.error(message);
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  async function generateAllEmpty() {
    if (busyRef.current) return;
    if (!hasProvider) return;
    const targets = sectionsRef.current.filter((section) => {
      if (section.content_html.trim().length > 0) return false;
      if (section.id === activeIdRef.current && editorText.trim().length > 0) return false;
      return true;
    });
    if (targets.length === 0) {
      toast.info('Every section already has content.');
      return;
    }
    const saved = await flush();
    if (!saved) {
      toast.error('Your latest edits could not be saved, so generation was not started.');
      return;
    }

    busyRef.current = true;
    setAssistError(null);
    setTab('assist');
    let done = 0;
    try {
      for (const target of targets) {
        // Stop if the section was removed or filled in while the batch was running.
        const current = sectionsRef.current.find((section) => section.id === target.id);
        if (!current) continue;
        setBusy({ kind: 'bulk', total: targets.length, done, heading: current.heading, startedAt: Date.now() });
        try {
          // Sequential single-section calls preserve partial progress and isolate failures.
          // eslint-disable-next-line no-await-in-loop
          const res = await api<GenerateResponse>(`/sections/${target.id}/generate`, {
            method: 'POST',
            body: { mode: 'generate' },
          });
          updateSections((items) => items.map((item) => (item.id === target.id ? res.section : item)));
          if (activeIdRef.current === target.id) adoptServerSection(res.section);
          setGenMeta({
            sectionId: target.id,
            provider: res.provider,
            model: res.model,
            duration_ms: res.duration_ms,
            issues: res.issues,
            mode: 'bulk',
          });
          done += 1;
        } catch (error) {
          const message = errorMessage(error, 'Generation failed.');
          const code = error instanceof ApiError ? error.code : undefined;
          if (activeIdRef.current === target.id) {
            setAssistError({ message, code });
          } else {
            setAssistError({
              message: `Stopped at “${current.heading}”: ${message}`,
              code,
            });
          }
          toast.error(
            `Stopped at “${truncate(current.heading, 40)}”: ${message} ${done} of ${targets.length} section${targets.length === 1 ? '' : 's'} completed.`,
          );
          return;
        }
      }
      toast.success(`Generated ${done} section${done === 1 ? '' : 's'} with AI.`);
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  async function openPreview() {
    if (busyRef.current) return;
    const ok = await flush();
    setPreviewNote(ok ? null : 'Your latest edits could not be saved, so this preview shows the last saved version of each section.');
    setPreviewOpen(true);
  }

  function discardChanges() {
    const section = activeSection;
    setConfirm(null);
    if (!section) return;
    clearTimer();
    payloadRef.current = null;
    saveFailedRef.current = false;
    liveRef.current = null;
    setRevision((value) => value + 1);
    setEditorText(htmlToPlainText(section.content_html));
    setSaveStatus('saved');
    setSaveError(null);
    toast.info('Unsaved changes discarded. The last saved version is back in the editor.');
  }

  function onSectionCreated(res: AddSectionResult) {
    setAddOpen(false);
    updateSections(res.sections);
    setSearchParams({ section: res.section.id });
    toast.success(`Section “${truncate(res.section.heading, 48)}” added.`);
  }

  /* -------------------------------- derived -------------------------------- */
  const liveWordCount = useMemo(() => countWords(editorText), [editorText]);
  const target = activeSection?.target_words ?? 0;
  const range = targetRange(target);
  const isEmpty = editorText.trim().length === 0;
  const writtenCount = sections.filter((section) => section.content_html.trim().length > 0).length;
  const emptyCount = sections.length - writtenCount;
  const meta = genMeta && genMeta.sectionId === activeId ? genMeta : null;

  const lengthState = useMemo(() => {
    if (!target) return { tone: 'ok' as const, label: '' };
    if (liveWordCount === 0) return { tone: 'under' as const, label: `Empty — the target is ${range.min}–${range.max} words (±10% of ${target}).` };
    if (liveWordCount < range.min) return { tone: 'under' as const, label: `${formatNumber(range.min - liveWordCount)} words under the minimum (${range.min}).` };
    if (liveWordCount > range.max) return { tone: 'over' as const, label: `${formatNumber(liveWordCount - range.max)} words over the maximum (${range.max}).` };
    return { tone: 'ok' as const, label: `Within the target range (${range.min}–${range.max}).` };
  }, [liveWordCount, range.max, range.min, target]);

  const checksLoading = !checks.loaded;
  const checksError = checks.error;
  const issueCount = liveMatches.length + (meta?.issues.length ?? 0);

  const busyLabel = busy
    ? busy.kind === 'bulk'
      ? `Generating section ${Math.min(busy.done + 1, busy.total)} of ${busy.total}: “${truncate(busy.heading, 44)}” — ${elapsed}s`
      : `${busy.kind === 'generate' ? 'Generating' : 'Rewriting'} “${truncate(busy.heading, 44)}” — ${elapsed}s`
    : '';

  const previewTitle = document.brief?.recommended_title || document.title;
  const previewable = sections.filter((section) => section.content_html.trim().length > 0);
  const previewEmpty = sections.length - previewable.length;
  const previewWords = previewable.reduce((sum, section) => sum + section.word_count, 0);

  /* ------------------------------ empty outline ---------------------------- */
  if (sections.length === 0) {
    return (
      <div className="doc-tab-panel">
        <div className="card empty-card">
          <div className="empty-card__icon" aria-hidden="true">
            <ListTree size={26} />
          </div>
          <h2 className="empty-card__title">Add sections to start writing</h2>
          <p className="empty-card__body">
            The writing workspace follows the outline: one editor per section, in order. Add a first section here, or
            open the outline builder to use the brief’s proposed outline or generate one with AI.
          </p>
          <div className="button-row button-row--center">
            <button type="button" className="btn btn--primary" onClick={() => setAddOpen(true)}>
              <Plus size={17} aria-hidden="true" /> Add a section
            </button>
            <Link to={`/documents/${document.id}/outline`} className="btn btn--secondary">
              <ListTree size={17} aria-hidden="true" /> Open the outline builder
            </Link>
          </div>
        </div>
        {addOpen ? (
          <AddSectionModal
            documentId={document.id}
            defaultTarget={Math.max(120, Math.round(document.target_words / 5 / 10) * 10)}
            onClose={() => setAddOpen(false)}
            onCreated={onSectionCreated}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="doc-tab-panel write-panel">
      <div className="write-grid">
        {/* ------------------------------ left column ------------------------------ */}
        <aside className="write-nav" aria-label="Section navigator">
          <div className="write-nav__head">
            <div className="write-nav__head-row">
              <h2 className="write-nav__title">Sections</h2>
              <span className="write-nav__count">
                {writtenCount}/{sections.length} written
              </span>
            </div>
            <div
              className="progress"
              role="progressbar"
              aria-label="Sections written"
              aria-valuemin={0}
              aria-valuemax={sections.length}
              aria-valuenow={writtenCount}
            >
              <span className="progress__bar" style={{ width: `${(writtenCount / sections.length) * 100}%` }} />
            </div>
            <p className="write-nav__words">
              {formatNumber(document.total_words)} / {formatNumber(document.target_words_total)} saved words
            </p>
          </div>

          <ol className="write-nav__list">
            {sections.map((section, index) => {
              const isActive = section.id === activeId;
              return (
                <li key={section.id}>
                  <button
                    type="button"
                    className={`nav-section ${isActive ? 'nav-section--active' : ''} ${section.level === 3 ? 'nav-section--h3' : ''}`}
                    onClick={() => selectSection(section.id)}
                    disabled={isBusy}
                    aria-current={isActive ? 'true' : undefined}
                  >
                    <span className="nav-section__top">
                      <span className={`dot dot--${section.status}`} aria-hidden="true" title={SECTION_STATUS_LABELS[section.status]} />
                      <span className="nav-section__index">{index + 1}</span>
                      <span className="nav-section__heading">{section.heading}</span>
                    </span>
                    <span className="nav-section__meta">
                      {SECTION_STATUS_LABELS[section.status]} · {formatNumber(section.word_count)}/{formatNumber(section.target_words)} words
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>

          <div className="write-nav__actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm btn--block"
              onClick={() => setAddOpen(true)}
              disabled={isBusy}
            >
              <Plus size={15} aria-hidden="true" /> Add section
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm btn--block"
              onClick={() => void openPreview()}
              disabled={isBusy || sections.length === 0}
            >
              <Eye size={15} aria-hidden="true" /> Preview document
            </button>
            <Link to={`/documents/${document.id}/outline`} className="btn btn--ghost btn--sm btn--block">
              <ListTree size={15} aria-hidden="true" /> Edit full outline
            </Link>
            <button
              type="button"
              className="btn btn--primary btn--sm btn--block"
              onClick={() => void generateAllEmpty()}
              disabled={isBusy || !hasProvider || emptyCount === 0}
              title={
                !hasProvider
                  ? 'Configure an AI provider first'
                  : emptyCount === 0
                    ? 'Every section already has content'
                    : 'Generate each empty section one at a time with AI'
              }
            >
              <Sparkles size={15} aria-hidden="true" />
              {emptyCount > 0
                ? `Generate ${emptyCount} empty section${emptyCount === 1 ? '' : 's'}`
                : 'All sections written'}
            </button>
            {!hasProvider ? (
              <p className="write-nav__hint">
                AI generation is disabled.{' '}
                <Link to="/settings/ai" className="link">
                  Add a provider
                </Link>
              </p>
            ) : null}
          </div>
        </aside>

        {/* ------------------------------ center column ---------------------------- */}
        <section className="write-center" aria-label="Section editor">
          {activeSection ? (
            <>
              <header className="write-center__head">
                <div className="write-center__heading">
                  <span className="badge badge--neutral" title={activeSection.level === 3 ? 'Sub-section' : 'Main section'}>
                    H{activeSection.level}
                  </span>
                  <h2 className="write-center__title">{activeSection.heading}</h2>
                </div>
                <span className={`status-pill status-pill--${activeSection.status}`} title={SECTION_STATUS_HINTS[activeSection.status]}>
                  <span className={`dot dot--${activeSection.status}`} aria-hidden="true" />
                  {SECTION_STATUS_LABELS[activeSection.status]}
                </span>
              </header>

              {busy ? (
                <div className="gen-progress gen-progress--center" role="status" aria-live="polite">
                  <Spinner size={18} label="AI generation in progress" />
                  <div>
                    <strong>{busyLabel}</strong>
                    <p>You can keep reading, but editing is paused until this request finishes. If it fails, your text stays as it is.</p>
                  </div>
                </div>
              ) : null}

              {isEmpty && !isBusy ? (
                <div className="write-empty-hint">
                  <div>
                    <p className="write-empty-hint__title">This section hasn’t been written yet</p>
                    <p className="write-empty-hint__text">Generate a first draft from the outline spec, or start typing below.</p>
                  </div>
                  {hasProvider ? (
                    <button type="button" className="btn btn--primary btn--sm" onClick={() => void runGenerate('generate')}>
                      <Sparkles size={15} aria-hidden="true" /> Generate this section
                    </button>
                  ) : (
                    <Link to="/settings/ai" className="btn btn--secondary btn--sm">
                      <Sparkles size={15} aria-hidden="true" /> Set up AI to generate
                    </Link>
                  )}
                </div>
              ) : null}

              <Editor
                key={`${activeSection.id}:${revision}`}
                content={activeSection.content_html}
                editable={!isBusy}
                placeholder="Write this section, or generate a draft from the Assist panel…"
                onUpdate={handleEditorUpdate}
                ariaLabel={`Content for ${activeSection.heading}`}
              />

              <footer className="write-footer">
                <div className="write-footer__count" role="status" aria-live="polite">
                  <strong>{formatNumber(liveWordCount)}</strong> / {formatNumber(target)} words
                  <span className="muted"> · target range {formatNumber(range.min)}–{formatNumber(range.max)}</span>
                </div>
                <div className="write-footer__save">
                  {saveStatus === 'saved' ? (
                    <span className="save-state save-state--saved">
                      <Check size={15} aria-hidden="true" /> All changes saved
                    </span>
                  ) : null}
                  {saveStatus === 'dirty' ? (
                    <>
                      <span className="save-state save-state--dirty">
                        <span className="dot dot--dirty" aria-hidden="true" /> Unsaved changes
                      </span>
                      <button type="button" className="btn btn--ghost btn--sm" onClick={() => void flush()}>
                        Save now
                      </button>
                    </>
                  ) : null}
                  {saveStatus === 'saving' ? (
                    <span className="save-state save-state--saving">
                      <Spinner size={13} label="Saving" /> Saving…
                    </span>
                  ) : null}
                  {saveStatus === 'error' ? (
                    <>
                      <span className="save-state save-state--error" role="alert">
                        <AlertCircle size={15} aria-hidden="true" /> Save failed — {saveError ?? 'unknown error'}
                      </span>
                      <button type="button" className="btn btn--primary btn--sm" onClick={() => void flush()}>
                        Retry
                      </button>
                      <button type="button" className="btn btn--ghost btn--sm btn--danger-text" onClick={() => setConfirm({ kind: 'discard' })}>
                        Discard
                      </button>
                    </>
                  ) : null}
                </div>
              </footer>
            </>
          ) : (
            <LoadingPanel label="Opening section…" />
          )}
        </section>

        {/* ------------------------------ right column ----------------------------- */}
        <aside className="write-assist" aria-label="Writing assistant" ref={assistRef}>
          <div className="assist-tabs" role="tablist" aria-label="Assistant panels">
            {(
              [
                { key: 'assist', label: 'Assist' },
                { key: 'checks', label: 'Checks' },
                { key: 'brief', label: 'Brief' },
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                id={`assist-tab-${item.key}`}
                aria-selected={tab === item.key}
                aria-controls={`assist-panel-${item.key}`}
                className={`assist-tab ${tab === item.key ? 'assist-tab--active' : ''}`}
                onClick={() => setTab(item.key)}
              >
                {item.label}
                {item.key === 'checks' && issueCount > 0 ? (
                  <span className="tab-count" aria-label={`${issueCount} items to review`}>
                    {issueCount}
                  </span>
                ) : null}
              </button>
            ))}
          </div>

          <div className="assist-body" role="tabpanel" id={`assist-panel-${tab}`} aria-labelledby={`assist-tab-${tab}`}>
            {!activeSection ? null : tab === 'assist' ? (
              <>
                {!hasProvider ? (
                  <div className="inline-banner inline-banner--warn" role="status">
                    <AlertTriangle size={16} aria-hidden="true" />
                    <span>
                      No AI provider is configured, so generation is disabled. You can still write by hand.{' '}
                      <Link to="/settings/ai" className="link">
                        Open AI settings
                      </Link>
                    </span>
                  </div>
                ) : null}

                {assistError ? (
                  <div className="form-alert form-alert--row" role="alert">
                    <div>
                      <strong>
                        {assistError.code === 'SAVE_FAILED' ? 'Save needed first' : 'Generation failed'}
                        {assistError.code && assistError.code !== 'SAVE_FAILED' ? ` (${assistError.code})` : ''}.
                      </strong>
                      <p>{assistError.message}</p>
                      {assistError.code !== 'SAVE_FAILED' ? <p className="muted">Your section text was not changed.</p> : null}
                      {assistError.code === 'AI_NOT_CONFIGURED' ? (
                        <p>
                          <Link to="/settings/ai" className="link">
                            Open AI settings
                          </Link>
                        </p>
                      ) : null}
                    </div>
                    <button type="button" className="icon-btn" onClick={() => setAssistError(null)} aria-label="Dismiss error">
                      <X size={15} aria-hidden="true" />
                    </button>
                  </div>
                ) : null}

                {meta ? (
                  <div className={`gen-meta ${meta.issues.length > 0 ? 'gen-meta--issues' : ''}`}>
                    <p className="gen-meta__line">
                      <Sparkles size={14} aria-hidden="true" />
                      <span>
                        {meta.mode === 'generate' || meta.mode === 'bulk' ? 'Generated' : 'Rewritten'} with <strong>{meta.provider}</strong> ·{' '}
                        <span className="mono">{meta.model}</span> · {(meta.duration_ms / 1000).toFixed(1)}s
                      </span>
                    </p>
                    {meta.issues.length > 0 ? (
                      <>
                        <p className="gen-meta__issues">
                          <AlertTriangle size={14} aria-hidden="true" /> {meta.issues.length} item
                          {meta.issues.length === 1 ? '' : 's'} flagged in this draft.
                        </p>
                        <ul className="issue-list">
                          {meta.issues.map((issue, index) => (
                            <li key={`${issue.type}-${index}`}>{issue.message}</li>
                          ))}
                        </ul>
                        <button type="button" className="btn btn--ghost btn--sm" onClick={() => setTab('checks')}>
                          Review in Checks
                        </button>
                      </>
                    ) : (
                      <p className="gen-meta__ok">
                        <CheckCircle2 size={14} aria-hidden="true" /> No banned-word or word-count issues reported.
                      </p>
                    )}
                  </div>
                ) : null}

                <div className="assist-block">
                  <h3 className="assist-block__title">Section spec</h3>
                  {activeSection.summary ? (
                    <p className="assist-text">{activeSection.summary}</p>
                  ) : (
                    <p className="muted">
                      No summary for this section yet.{' '}
                      <Link to={`/documents/${document.id}/outline`} className="link">
                        Add one in the outline
                      </Link>{' '}
                      so drafts know what to cover.
                    </p>
                  )}
                  {activeSection.key_points.length > 0 ? (
                    <>
                      <h4 className="assist-subtitle">Key points</h4>
                      <ul className="assist-list">
                        {activeSection.key_points.map((point, index) => (
                          <li key={`${index}-${point}`}>{point}</li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                  {activeSection.keywords.length > 0 ? (
                    <>
                      <h4 className="assist-subtitle">Focus keywords</h4>
                      <div className="chip-row">
                        {activeSection.keywords.map((keyword) => (
                          <span key={keyword} className="chip">
                            {keyword}
                          </span>
                        ))}
                      </div>
                    </>
                  ) : null}
                  <p className="assist-target">
                    <Target size={14} aria-hidden="true" /> Target: {formatNumber(activeSection.target_words)} words{' '}
                    <span className="muted">
                      ({formatNumber(range.min)}–{formatNumber(range.max)} at ±10%)
                    </span>
                  </p>
                </div>

                <div className="assist-block">
                  <label className="field__label" htmlFor={instructionsId}>
                    Extra instructions for the next generation <span className="field__optional">Optional</span>
                  </label>
                  <textarea
                    id={instructionsId}
                    className="textarea"
                    rows={3}
                    value={instructions}
                    onChange={(event) => setInstructions(event.target.value)}
                    maxLength={3000}
                    placeholder="e.g. Emphasise what happens at the first visit and keep the tone reassuring."
                    disabled={isBusy}
                  />
                  <div className="field__top">
                    <span className="field__hint">Sent only with the next request for this section. Not saved.</span>
                    <span className="field__counter">{instructions.length} / 3000</span>
                  </div>
                </div>

                <div className="assist-actions">
                  {isEmpty ? (
                    <button
                      type="button"
                      className="btn btn--primary btn--block"
                      onClick={() => void runGenerate('generate')}
                      disabled={isBusy || !hasProvider}
                      title={!hasProvider ? 'Configure an AI provider first' : undefined}
                    >
                      {busy?.kind === 'generate' ? (
                        <>
                          <Spinner size={15} label="Generating section" /> Generating…
                        </>
                      ) : (
                        <>
                          <Sparkles size={16} aria-hidden="true" /> Generate section
                        </>
                      )}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn--primary btn--block"
                        onClick={() => void runGenerate('rewrite')}
                        disabled={isBusy || !hasProvider}
                        title={!hasProvider ? 'Configure an AI provider first' : 'Rewrite the text currently in the editor, following any extra instructions'}
                      >
                        {busy?.kind === 'rewrite' ? (
                          <>
                            <Spinner size={15} label="Rewriting section" /> Rewriting…
                          </>
                        ) : (
                          <>
                            <Wand2 size={16} aria-hidden="true" /> Rewrite with AI
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        className="btn btn--secondary btn--block"
                        onClick={() => setConfirm({ kind: 'regenerate' })}
                        disabled={isBusy || !hasProvider}
                        title="Write this section again from the outline spec, ignoring the current text"
                      >
                        <RefreshCw size={15} aria-hidden="true" /> Regenerate from scratch
                      </button>
                    </>
                  )}
                  {!isEmpty && liveMatches.length > 0 ? (
                    <button
                      type="button"
                      className="btn btn--warning btn--block"
                      onClick={() => void runGenerate('fix')}
                      disabled={isBusy || !hasProvider}
                      title="Rewrite this section to remove the banned words currently in it"
                    >
                      <ShieldAlert size={16} aria-hidden="true" /> Fix {liveMatches.length} banned word
                      {liveMatches.length === 1 ? '' : 's'} with AI
                    </button>
                  ) : null}
                </div>

                <p className="assist-footnote">
                  <strong>Rewrite</strong> works from the text in the editor, including unsaved edits.{' '}
                  <strong>Regenerate</strong> writes from the outline spec. Either way, the section is only replaced
                  when the AI returns a valid draft — a failure leaves your text untouched.
                </p>

                <p className="assist-provenance">
                  {activeSection.status === 'generated' && activeSection.generated_at
                    ? `This draft was generated with ${activeSection.generated_model ?? 'AI'} on ${formatDateTime(activeSection.generated_at)} and has not been edited since.`
                    : activeSection.status === 'edited'
                      ? activeSection.generated_at
                        ? `Generated on ${formatDateTime(activeSection.generated_at)}, then edited by hand.`
                        : 'Written or edited by hand.'
                      : 'Nothing written in this section yet.'}
                </p>
              </>
            ) : tab === 'checks' ? (
              <>
                <div className="assist-block">
                  <h3 className="assist-block__title">Length</h3>
                  <div className="word-meter">
                    <p className="word-meter__count">
                      <strong>{formatNumber(liveWordCount)}</strong> <span>/ {formatNumber(target)} words</span>
                    </p>
                    <div
                      className="progress progress--meter"
                      role="progressbar"
                      aria-label="Words vs target"
                      aria-valuemin={0}
                      aria-valuemax={target}
                      aria-valuenow={Math.min(liveWordCount, target)}
                    >
                      <span
                        className={`progress__bar progress__bar--${lengthState.tone}`}
                        style={{ width: `${Math.min(100, target ? (liveWordCount / target) * 100 : 0)}%` }}
                      />
                    </div>
                    <p className={`word-meter__note word-meter__note--${lengthState.tone}`}>{lengthState.label}</p>
                  </div>
                </div>

                {meta && meta.issues.length > 0 ? (
                  <div className="assist-block">
                    <div className="assist-block__head">
                      <h3 className="assist-block__title">Issues from the last generation</h3>
                      <span className="badge badge--warn">{meta.issues.length}</span>
                    </div>
                    <ul className="issue-list">
                      {meta.issues.map((issue, index) => (
                        <li key={`${issue.type}-${index}`}>{issue.message}</li>
                      ))}
                    </ul>
                    <p className="field__hint">Reported by the server after the generation (and its one corrective retry, if any).</p>
                  </div>
                ) : null}

                <div className="assist-block">
                  <div className="assist-block__head">
                    <h3 className="assist-block__title">Banned words</h3>
                    {!checksLoading && !checksError && enabledBanned.length > 0 ? (
                      <span className={`badge ${liveMatches.length ? 'badge--danger' : 'badge--ok'}`}>
                        {liveMatches.length ? `${liveMatches.length} found` : 'None found'}
                      </span>
                    ) : null}
                  </div>
                  {checksLoading ? (
                    <p className="muted assist-loading">
                      <Spinner size={13} label="Loading checks" /> Loading project checks…
                    </p>
                  ) : checksError ? (
                    <div className="inline-note inline-note--error" role="alert">
                      {checksError}{' '}
                      <button type="button" className="btn btn--ghost btn--sm" onClick={() => void loadChecks()}>
                        Try again
                      </button>
                    </div>
                  ) : enabledBanned.length === 0 ? (
                    <p className="muted">
                      No banned words are active for this project.{' '}
                      <Link to={`/projects/${document.project_id}/rules`} className="link">
                        Manage banned words
                      </Link>
                    </p>
                  ) : liveMatches.length === 0 ? (
                    <p className="assist-ok">
                      <CheckCircle2 size={16} aria-hidden="true" /> No banned words in the current text.
                    </p>
                  ) : (
                    <>
                      <ul className="match-list">
                        {liveMatches.slice(0, 30).map((match, index) => (
                          <li key={`${match.bannedWordId}-${match.index}-${index}`} className="match-item">
                            <div className="match-item__head">
                              <span className={`badge ${match.severity === 'error' ? 'badge--danger' : 'badge--warn'}`}>
                                {match.severity === 'error' ? 'Error' : 'Warn'}
                              </span>
                              <code className="term-code">{match.term}</code>
                              {match.matchedText.toLowerCase() !== match.term.toLowerCase() ? (
                                <span className="muted">matched “{match.matchedText}”</span>
                              ) : null}
                            </div>
                            <p className="match-item__snippet">{buildSnippet(editorText, match.index, match.matchedText.length)}</p>
                            {match.suggestion ? (
                              <p className="match-item__suggestion">
                                <strong>Try:</strong> {match.suggestion}
                              </p>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                      {liveMatches.length > 30 ? (
                        <p className="field__hint">Showing the first 30 of {liveMatches.length} matches.</p>
                      ) : null}
                    </>
                  )}
                  <p className="field__hint">
                    Checked live against the editor text, including unsaved edits. Matches are case-insensitive; single
                    words also catch common endings.
                  </p>
                </div>

                <div className="assist-block">
                  <h3 className="assist-block__title">Writing rules checklist</h3>
                  {checksLoading ? (
                    <p className="muted assist-loading">
                      <Spinner size={13} label="Loading rules" /> Loading writing rules…
                    </p>
                  ) : checksError ? (
                    <p className="muted">Writing rules could not be loaded.</p>
                  ) : enabledRules.length === 0 ? (
                    <p className="muted">
                      No writing rules are active for this project.{' '}
                      <Link to={`/projects/${document.project_id}/rules`} className="link">
                        Manage rules
                      </Link>
                    </p>
                  ) : (
                    <ul className="rule-checklist">
                      {enabledRules.map((rule) => (
                        <li key={rule.id}>
                          <Check size={14} aria-hidden="true" />
                          <div>
                            <strong>{rule.title}</strong>
                            <span>{rule.instruction}</span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="field__hint">
                    A reference to review the draft against. Enabled rules are also sent to the AI with every request.
                  </p>
                </div>
              </>
            ) : (
              <BriefReadPanel documentId={document.id} brief={document.brief} />
            )}
          </div>
        </aside>
      </div>

      {/* --------------------------------- modals -------------------------------- */}
      {addOpen ? (
        <AddSectionModal
          documentId={document.id}
          defaultTarget={Math.max(80, Math.round(document.target_words / Math.max(3, sections.length + 2) / 10) * 10)}
          onClose={() => setAddOpen(false)}
          onCreated={onSectionCreated}
        />
      ) : null}

      <ConfirmDialog
        open={confirm?.kind === 'regenerate'}
        title="Regenerate this section from scratch?"
        confirmLabel="Regenerate section"
        tone="danger"
        onCancel={() => setConfirm(null)}
        onConfirm={() => void runGenerate('generate')}
      >
        <p className="confirm-text">
          {activeSection ? (
            <>
              <strong>“{activeSection.heading}”</strong> already has content. Regenerating writes a new draft from the
              outline spec and replaces the text in the editor, including unsaved edits. This cannot be undone.
            </>
          ) : null}
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirm?.kind === 'discard'}
        title="Discard unsaved changes?"
        confirmLabel="Discard changes"
        tone="danger"
        onCancel={() => setConfirm(null)}
        onConfirm={discardChanges}
      >
        <p className="confirm-text">
          Your unsaved edits in this section will be replaced with the last saved version. This cannot be undone.
        </p>
      </ConfirmDialog>

      <Modal
        open={previewOpen}
        title="Preview document"
        description={
          <span>
            {previewable.length} written section{previewable.length === 1 ? '' : 's'} · {formatNumber(previewWords)} words
            {previewEmpty > 0 ? ` · ${previewEmpty} empty section${previewEmpty === 1 ? '' : 's'} not shown` : ''}
          </span>
        }
        onClose={() => setPreviewOpen(false)}
        size="xl"
        footer={
          <button type="button" className="btn btn--primary" onClick={() => setPreviewOpen(false)}>
            Close preview
          </button>
        }
      >
        {previewNote ? (
          <div className="inline-banner inline-banner--warn" role="status">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>{previewNote}</span>
          </div>
        ) : null}
        <article className="preview-article">
          <h1 className="preview-article__title">{previewTitle}</h1>
          {previewable.length === 0 ? (
            <p className="muted">No sections have been written yet, so there is nothing to preview.</p>
          ) : (
            previewable.map((section) => (
              <section key={section.id} className="preview-article__section">
                {section.level === 3 ? <h3>{section.heading}</h3> : <h2>{section.heading}</h2>}
                {/* Stored HTML comes from our sanitized API and is re-rendered read-only here. */}
                <div className="prose" dangerouslySetInnerHTML={{ __html: section.content_html }} />
              </section>
            ))
          )}
        </article>
      </Modal>
    </div>
  );
}

function BriefReadPanel({ documentId, brief }: { documentId: string; brief: Brief | null }) {
  if (!brief) {
    return (
      <div className="assist-block">
        <h3 className="assist-block__title">Brief</h3>
        <p className="muted">No brief has been generated for this piece yet. You can still write, but a brief gives the AI your angle, key points and audience.</p>
        <Link to={`/documents/${documentId}/brief`} className="btn btn--secondary btn--sm">
          Create the brief
        </Link>
      </div>
    );
  }
  return (
    <>
      <div className="assist-block">
        <div className="assist-block__head">
          <h3 className="assist-block__title">Brief</h3>
          <Link to={`/documents/${documentId}/brief`} className="link">
            Edit brief
          </Link>
        </div>
        <dl className="brief-read">
          <div>
            <dt>Recommended title</dt>
            <dd>{brief.recommended_title}</dd>
          </div>
          <div>
            <dt>Angle</dt>
            <dd>{brief.angle}</dd>
          </div>
          <div>
            <dt>Meta title</dt>
            <dd>{brief.meta_title}</dd>
          </div>
          <div>
            <dt>Meta description</dt>
            <dd>{brief.meta_description}</dd>
          </div>
          {brief.hook ? (
            <div>
              <dt>Hook</dt>
              <dd>{brief.hook}</dd>
            </div>
          ) : null}
          {brief.key_points.length > 0 ? (
            <div>
              <dt>Key points</dt>
              <dd>
                <ul>
                  {brief.key_points.map((point, index) => (
                    <li key={`${index}-${point}`}>{point}</li>
                  ))}
                </ul>
              </dd>
            </div>
          ) : null}
          {brief.questions_to_answer.length > 0 ? (
            <div>
              <dt>Questions to answer</dt>
              <dd>
                <ul>
                  {brief.questions_to_answer.map((question, index) => (
                    <li key={`${index}-${question}`}>{question}</li>
                  ))}
                </ul>
              </dd>
            </div>
          ) : null}
          {brief.cta_suggestion ? (
            <div>
              <dt>Call to action</dt>
              <dd>{brief.cta_suggestion}</dd>
            </div>
          ) : null}
          {brief.research_notes.length > 0 ? (
            <div>
              <dt>
                Research notes <span className="muted">(to verify — not live research)</span>
              </dt>
              <dd>
                <ul>
                  {brief.research_notes.map((note, index) => (
                    <li key={`${index}-${note}`}>{note}</li>
                  ))}
                </ul>
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
      <div className="assist-block assist-block--quiet">
        <h3 className="assist-block__title">Credit</h3>
        <p className="muted">
          Brief fields are generated by your AI provider and editable in the Brief tab. Research notes are items to
          verify, not facts gathered from the web.
        </p>
      </div>
    </>
  );
}
