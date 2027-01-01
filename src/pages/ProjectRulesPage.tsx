import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Pencil, Plus, ScrollText, ShieldBan, Trash2 } from 'lucide-react';
import {
  RULE_CATEGORIES,
  type BannedSeverity,
  type BannedWord,
  type RuleCategory,
  type WritingRule,
} from '../../shared/types';
import { isValidRegex } from '../../shared/banned';
import { api, ApiError, errorMessage } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog, Modal } from '../components/Modal';
import { Field, describedBy } from '../components/Field';
import { Toggle } from '../components/Toggle';
import { ErrorState } from '../components/EmptyState';
import { LoadingPanel, Spinner } from '../components/Spinner';
import { useProject } from './ProjectLayout';

type RulesTab = 'rules' | 'banned';

export function ProjectRulesPage() {
  const { project, refresh } = useProject();
  const [tab, setTab] = useState<RulesTab>('rules');

  return (
    <div className="stack-lg">
      <div className="section-head">
        <div>
          <h2 className="section-title">Writing rules &amp; banned words</h2>
          <p className="section-subtitle">
            Rules steer every AI prompt. Ban words and phrases you never want in a draft; enabled rules and banned
            words are checked after each section is generated.
          </p>
        </div>
      </div>

      <div className="segmented" role="tablist" aria-label="Rules and banned words">
        <button
          type="button"
          role="tab"
          id="tab-rules"
          aria-selected={tab === 'rules'}
          aria-controls="panel-rules"
          className={`segmented__btn ${tab === 'rules' ? 'segmented__btn--active' : ''}`}
          onClick={() => setTab('rules')}
        >
          <ScrollText size={16} aria-hidden="true" /> Writing rules
        </button>
        <button
          type="button"
          role="tab"
          id="tab-banned"
          aria-selected={tab === 'banned'}
          aria-controls="panel-banned"
          className={`segmented__btn ${tab === 'banned' ? 'segmented__btn--active' : ''}`}
          onClick={() => setTab('banned')}
        >
          <ShieldBan size={16} aria-hidden="true" /> Banned words
        </button>
      </div>

      {tab === 'rules' ? (
        <div id="panel-rules" role="tabpanel" aria-labelledby="tab-rules">
          <RulesPanel projectId={project.id} refresh={refresh} />
        </div>
      ) : (
        <div id="panel-banned" role="tabpanel" aria-labelledby="tab-banned">
          <BannedPanel projectId={project.id} refresh={refresh} />
        </div>
      )}
    </div>
  );
}

/* ------------------------------ writing rules ------------------------------ */

function RulesPanel({ projectId, refresh }: { projectId: string; refresh: () => Promise<void> }) {
  const toast = useToast();
  const [rules, setRules] = useState<WritingRule[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ rule: WritingRule | null } | null>(null);
  const [deleting, setDeleting] = useState<WritingRule | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await api<{ rules: WritingRule[] }>(`/projects/${projectId}/rules`);
      setRules(res.rules);
    } catch (error) {
      setLoadError(errorMessage(error, 'Writing rules could not be loaded.'));
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(rule: WritingRule) {
    setTogglingId(rule.id);
    try {
      const res = await api<{ rule: WritingRule }>(`/rules/${rule.id}`, {
        method: 'PATCH',
        body: { enabled: !rule.enabled },
      });
      setRules((current) => current?.map((item) => (item.id === rule.id ? res.rule : item)) ?? null);
      void refresh();
    } catch (error) {
      toast.error(errorMessage(error, 'The rule could not be updated.'));
    } finally {
      setTogglingId(null);
    }
  }

  async function confirmDelete() {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await api(`/rules/${deleting.id}`, { method: 'DELETE' });
      toast.success(`Rule “${deleting.title}” deleted.`);
      setDeleting(null);
      await Promise.all([load(), refresh()]);
    } catch (error) {
      toast.error(errorMessage(error, 'The rule could not be deleted.'));
    } finally {
      setDeleteBusy(false);
    }
  }

  const enabledCount = rules?.filter((rule) => rule.enabled).length ?? 0;

  return (
    <div className="stack-md">
      <div className="toolbar-row">
        <p className="inline-note">
          {rules && rules.length > 0
            ? `${enabledCount} of ${rules.length} ${rules.length === 1 ? 'rule is' : 'rules are'} sent to the AI.`
            : 'Writing rules tell the model how to write — structure, tone, length and what not to claim.'}
        </p>
        <button type="button" className="btn btn--primary btn--sm" onClick={() => setEditing({ rule: null })}>
          <Plus size={16} aria-hidden="true" /> Add rule
        </button>
      </div>

      {loadError ? <ErrorState title="Writing rules could not be loaded" message={loadError} onRetry={() => void load()} /> : null}
      {!loadError && rules === null ? <LoadingPanel label="Loading writing rules…" /> : null}

      {!loadError && rules !== null && rules.length === 0 ? (
        <div className="card empty-card empty-card--compact">
          <div className="empty-card__icon" aria-hidden="true">
            <ScrollText size={24} />
          </div>
          <h3 className="empty-card__title">No writing rules yet</h3>
          <p className="empty-card__body">
            Add instructions such as “Use short, direct sentences” or “Never invent statistics”. Rules are included in
            every brief, outline and section prompt.
          </p>
          <button type="button" className="btn btn--primary" onClick={() => setEditing({ rule: null })}>
            <Plus size={17} aria-hidden="true" /> Add your first rule
          </button>
        </div>
      ) : null}

      {!loadError && rules !== null && rules.length > 0 ? (
        <ol className="rule-list">
          {rules.map((rule, index) => (
            <li key={rule.id} className={`card rule-card ${rule.enabled ? '' : 'rule-card--disabled'}`}>
              <div className="rule-card__num" aria-hidden="true">
                {index + 1}
              </div>
              <div className="rule-card__body">
                <div className="rule-card__head">
                  <h3 className="rule-card__title">{rule.title}</h3>
                  <span className="badge badge--neutral">{rule.category}</span>
                </div>
                <p className="rule-card__instruction">{rule.instruction}</p>
              </div>
              <div className="rule-card__actions">
                <div className="rule-card__toggle">
                  <span className="rule-card__state">{rule.enabled ? 'Active' : 'Off'}</span>
                  <Toggle
                    checked={rule.enabled}
                    onChange={() => void toggle(rule)}
                    label={`${rule.enabled ? 'Disable' : 'Enable'} rule ${rule.title}`}
                    disabled={togglingId === rule.id}
                  />
                </div>
                <button type="button" className="icon-btn" onClick={() => setEditing({ rule })} aria-label={`Edit rule ${rule.title}`} title="Edit rule">
                  <Pencil size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn--danger"
                  onClick={() => setDeleting(rule)}
                  aria-label={`Delete rule ${rule.title}`}
                  title="Delete rule"
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      {editing ? (
        <RuleFormModal
          key={editing.rule?.id ?? 'new'}
          projectId={projectId}
          rule={editing.rule}
          onClose={() => setEditing(null)}
          onSaved={async (saved, wasNew) => {
            setEditing(null);
            toast.success(wasNew ? `Rule “${saved.title}” added.` : `Rule “${saved.title}” updated.`);
            await Promise.all([load(), refresh()]);
          }}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete writing rule?"
        confirmLabel="Delete rule"
        tone="danger"
        busy={deleteBusy}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      >
        <p className="confirm-text">
          <strong>{deleting?.title}</strong> will be removed from every future prompt.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function RuleFormModal({
  projectId,
  rule,
  onClose,
  onSaved,
}: {
  projectId: string;
  rule: WritingRule | null;
  onClose: () => void;
  onSaved: (rule: WritingRule, wasNew: boolean) => void | Promise<void>;
}) {
  const ids = { title: useId(), instruction: useId(), category: useId() };
  const [title, setTitle] = useState(rule?.title ?? '');
  const [instruction, setInstruction] = useState(rule?.instruction ?? '');
  const [category, setCategory] = useState<string>(rule?.category ?? 'Style');
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setFormError(null);
    const nextErrors: Record<string, string> = {};
    if (!title.trim()) nextErrors.title = 'Give the rule a short title.';
    if (!instruction.trim()) nextErrors.instruction = 'Write the instruction the AI should follow.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setBusy(true);
    try {
      const body = { title: title.trim(), instruction: instruction.trim(), category, enabled };
      const res = rule
        ? await api<{ rule: WritingRule }>(`/rules/${rule.id}`, { method: 'PATCH', body })
        : await api<{ rule: WritingRule }>(`/projects/${projectId}/rules`, { method: 'POST', body });
      await onSaved(res.rule, !rule);
    } catch (error) {
      if (error instanceof ApiError) {
        const fieldErrors = error.fieldErrors();
        setErrors(fieldErrors);
        if (Object.keys(fieldErrors).length === 0) setFormError(error.message);
      } else {
        setFormError(errorMessage(error, 'The rule could not be saved.'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={rule ? 'Edit writing rule' : 'Add writing rule'}
      description="Write it as an instruction to a writer: short, specific and checkable."
      onClose={onClose}
      dismissable={!busy}
      size="md"
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="rule-form" className="btn btn--primary" disabled={busy}>
            {busy ? (
              <>
                <Spinner size={14} label="Saving rule" /> Saving…
              </>
            ) : rule ? (
              'Save changes'
            ) : (
              'Add rule'
            )}
          </button>
        </>
      }
    >
      <form id="rule-form" className="form-stack" onSubmit={submit} noValidate>
        {formError ? (
          <div className="form-alert" role="alert">
            {formError}
          </div>
        ) : null}
        <div className="form-grid form-grid--2">
          <Field label="Title" htmlFor={ids.title} error={errors.title}>
            <input
              id={ids.title}
              className="input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Short, direct sentences"
              aria-invalid={Boolean(errors.title)}
              aria-describedby={describedBy(ids.title, errors.title)}
              data-autofocus
            />
          </Field>
          <Field label="Category" htmlFor={ids.category} error={errors.category}>
            <select id={ids.category} className="select" value={category} onChange={(event) => setCategory(event.target.value)}>
              {RULE_CATEGORIES.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field
          label="Instruction"
          htmlFor={ids.instruction}
          error={errors.instruction}
          hint="This text is passed to the AI verbatim. Be concrete about what to do, not just what to avoid."
        >
          <textarea
            id={ids.instruction}
            className="textarea"
            rows={4}
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            placeholder="Keep most sentences under 22 words. Prefer the active voice and name the actor."
            aria-invalid={Boolean(errors.instruction)}
            aria-describedby={describedBy(ids.instruction, errors.instruction, 'hint')}
          />
        </Field>
        <label className="checkbox-row">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          <span>
            Active
            <span className="checkbox-row__hint">Turn off to keep the rule saved without sending it to the AI.</span>
          </span>
        </label>
      </form>
    </Modal>
  );
}

/* ------------------------------- banned words ------------------------------ */

function BannedPanel({ projectId, refresh }: { projectId: string; refresh: () => Promise<void> }) {
  const toast = useToast();
  const [words, setWords] = useState<BannedWord[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ word: BannedWord | null } | null>(null);
  const [deleting, setDeleting] = useState<BannedWord | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await api<{ banned_words: BannedWord[] }>(`/projects/${projectId}/banned-words`);
      setWords(res.banned_words);
    } catch (error) {
      setLoadError(errorMessage(error, 'Banned words could not be loaded.'));
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(word: BannedWord) {
    setTogglingId(word.id);
    try {
      const res = await api<{ banned_word: BannedWord }>(`/banned-words/${word.id}`, {
        method: 'PATCH',
        body: { enabled: !word.enabled },
      });
      setWords((current) => current?.map((item) => (item.id === word.id ? res.banned_word : item)) ?? null);
      void refresh();
    } catch (error) {
      toast.error(errorMessage(error, 'The banned word could not be updated.'));
    } finally {
      setTogglingId(null);
    }
  }

  async function confirmDelete() {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await api(`/banned-words/${deleting.id}`, { method: 'DELETE' });
      toast.success(`“${deleting.term}” removed from the banned list.`);
      setDeleting(null);
      await Promise.all([load(), refresh()]);
    } catch (error) {
      toast.error(errorMessage(error, 'The banned word could not be deleted.'));
    } finally {
      setDeleteBusy(false);
    }
  }

  const enabledCount = words?.filter((word) => word.enabled).length ?? 0;

  return (
    <div className="stack-md">
      <div className="toolbar-row">
        <p className="inline-note">
          {words && words.length > 0
            ? `${enabledCount} of ${words.length} ${words.length === 1 ? 'entry is' : 'entries are'} active. Matching is case-insensitive; single words also catch common endings (unlock → unlocking).`
            : 'Ban filler words, clichés or claims that must never appear. The editor flags them live and the AI gets one corrective retry.'}
        </p>
        <button type="button" className="btn btn--primary btn--sm" onClick={() => setEditing({ word: null })}>
          <Plus size={16} aria-hidden="true" /> Add banned word
        </button>
      </div>

      {loadError ? <ErrorState title="Banned words could not be loaded" message={loadError} onRetry={() => void load()} /> : null}
      {!loadError && words === null ? <LoadingPanel label="Loading banned words…" /> : null}

      {!loadError && words !== null && words.length === 0 ? (
        <div className="card empty-card empty-card--compact">
          <div className="empty-card__icon" aria-hidden="true">
            <ShieldBan size={24} />
          </div>
          <h3 className="empty-card__title">No banned words yet</h3>
          <p className="empty-card__body">
            Add words, phrases or regular expressions you never want in a draft. You can give each one a replacement
            hint that appears in the editor’s checks panel.
          </p>
          <button type="button" className="btn btn--primary" onClick={() => setEditing({ word: null })}>
            <Plus size={17} aria-hidden="true" /> Add a banned word
          </button>
        </div>
      ) : null}

      {!loadError && words !== null && words.length > 0 ? (
        <div className="card table-card">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Term or pattern</th>
                <th scope="col">Replacement hint</th>
                <th scope="col">Severity</th>
                <th scope="col">Match</th>
                <th scope="col">Active</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {words.map((word) => (
                <tr key={word.id} className={word.enabled ? '' : 'data-table__row--muted'}>
                  <td>
                    <code className="term-code">{word.term}</code>
                  </td>
                  <td>{word.suggestion || <span className="muted">No hint</span>}</td>
                  <td>
                    <span className={`badge ${word.severity === 'error' ? 'badge--danger' : 'badge--warn'}`}>
                      {word.severity === 'error' ? 'Error' : 'Warn'}
                    </span>
                  </td>
                  <td>
                    <span className="badge badge--neutral">{word.is_regex ? 'Regex' : 'Term'}</span>
                  </td>
                  <td>
                    <Toggle
                      checked={word.enabled}
                      onChange={() => void toggle(word)}
                      label={`${word.enabled ? 'Disable' : 'Enable'} banned word ${word.term}`}
                      disabled={togglingId === word.id}
                    />
                  </td>
                  <td>
                    <div className="table-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setEditing({ word })}
                        aria-label={`Edit banned word ${word.term}`}
                        title="Edit"
                      >
                        <Pencil size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn--danger"
                        onClick={() => setDeleting(word)}
                        aria-label={`Delete banned word ${word.term}`}
                        title="Delete"
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {editing ? (
        <BannedFormModal
          key={editing.word?.id ?? 'new'}
          projectId={projectId}
          word={editing.word}
          onClose={() => setEditing(null)}
          onSaved={async (saved, wasNew) => {
            setEditing(null);
            toast.success(wasNew ? `“${saved.term}” added to the banned list.` : `“${saved.term}” updated.`);
            await Promise.all([load(), refresh()]);
          }}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete banned word?"
        confirmLabel="Delete entry"
        tone="danger"
        busy={deleteBusy}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      >
        <p className="confirm-text">
          <code className="term-code">{deleting?.term}</code> will no longer be flagged in the editor or sent to the AI.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function BannedFormModal({
  projectId,
  word,
  onClose,
  onSaved,
}: {
  projectId: string;
  word: BannedWord | null;
  onClose: () => void;
  onSaved: (word: BannedWord, wasNew: boolean) => void | Promise<void>;
}) {
  const ids = { term: useId(), suggestion: useId(), severity: useId() };
  const [term, setTerm] = useState(word?.term ?? '');
  const [suggestion, setSuggestion] = useState(word?.suggestion ?? '');
  const [severity, setSeverity] = useState<BannedSeverity>(word?.severity ?? 'warn');
  const [isRegex, setIsRegex] = useState(word?.is_regex ?? false);
  const [enabled, setEnabled] = useState(word?.enabled ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const regexInvalid = isRegex && term.trim().length > 0 && !isValidRegex(term.trim());

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setFormError(null);
    const nextErrors: Record<string, string> = {};
    if (!term.trim()) nextErrors.term = 'Enter the word, phrase or pattern to ban.';
    else if (isRegex && !isValidRegex(term.trim())) nextErrors.term = 'That regular expression is not valid.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setBusy(true);
    try {
      const body = {
        term: term.trim(),
        suggestion: suggestion.trim() || null,
        severity,
        is_regex: isRegex,
        enabled,
      };
      const res = word
        ? await api<{ banned_word: BannedWord }>(`/banned-words/${word.id}`, { method: 'PATCH', body })
        : await api<{ banned_word: BannedWord }>(`/projects/${projectId}/banned-words`, { method: 'POST', body });
      await onSaved(res.banned_word, !word);
    } catch (error) {
      if (error instanceof ApiError) {
        const fieldErrors = error.fieldErrors();
        setErrors(fieldErrors);
        if (Object.keys(fieldErrors).length === 0) setFormError(error.message);
      } else {
        setFormError(errorMessage(error, 'The banned word could not be saved.'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={word ? 'Edit banned word' : 'Add banned word'}
      description="Banned entries are flagged in the editor as you type and included in every AI prompt."
      onClose={onClose}
      dismissable={!busy}
      size="md"
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="banned-form" className="btn btn--primary" disabled={busy || regexInvalid}>
            {busy ? (
              <>
                <Spinner size={14} label="Saving banned word" /> Saving…
              </>
            ) : word ? (
              'Save changes'
            ) : (
              'Add to banned list'
            )}
          </button>
        </>
      }
    >
      <form id="banned-form" className="form-stack" onSubmit={submit} noValidate>
        {formError ? (
          <div className="form-alert" role="alert">
            {formError}
          </div>
        ) : null}
        <Field
          label={isRegex ? 'Regular expression' : 'Word or phrase'}
          htmlFor={ids.term}
          error={errors.term}
          hint={
            isRegex
              ? 'Case-insensitive JavaScript regular expression, e.g. \\b(very|really) unique\\b. Invalid patterns are rejected before saving.'
              : 'Case-insensitive. A single word also matches common endings: “elevate” catches elevating and elevated; “unlock” catches unlocks and unlocked. Spaces and hyphens are interchangeable.'
          }
        >
          <input
            id={ids.term}
            className={`input ${isRegex ? 'mono' : ''}`}
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            placeholder={isRegex ? '\\b(very|really) unique\\b' : 'game-changer'}
            spellCheck={!isRegex}
            autoComplete="off"
            aria-invalid={Boolean(errors.term) || regexInvalid}
            aria-describedby={describedBy(ids.term, errors.term, 'hint')}
            data-autofocus
          />
        </Field>
        {regexInvalid ? (
          <p className="inline-note inline-note--error" role="alert">
            This regular expression can’t be compiled. Check brackets and escapes, or turn off regex mode.
          </p>
        ) : null}
        <Field label="Replacement hint" htmlFor={ids.suggestion} optional error={errors.suggestion} hint="Shown in the editor’s checks panel to suggest a plainer alternative.">
          <input
            id={ids.suggestion}
            className="input"
            value={suggestion}
            onChange={(event) => setSuggestion(event.target.value)}
            placeholder="Say what actually changes"
          />
        </Field>
        <div className="form-grid form-grid--2">
          <Field label="Severity" htmlFor={ids.severity} error={errors.severity} hint="Errors trigger a corrective AI retry; warnings are reported only.">
            <select
              id={ids.severity}
              className="select"
              value={severity}
              onChange={(event) => setSeverity(event.target.value as BannedSeverity)}
            >
              <option value="warn">Warning — flag it</option>
              <option value="error">Error — retry the AI</option>
            </select>
          </Field>
          <div className="checkbox-stack">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={isRegex}
                onChange={(event) => {
                  setIsRegex(event.target.checked);
                  setErrors((current) => ({ ...current, term: '' }));
                }}
              />
              <span>
                Match as regular expression
                <span className="checkbox-row__hint">Use for flexible patterns instead of a fixed term.</span>
              </span>
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
              <span>
                Active
                <span className="checkbox-row__hint">Uncheck to keep it saved but ignored.</span>
              </span>
            </label>
          </div>
        </div>
      </form>
    </Modal>
  );
}

// Keep the type import referenced for consumers that pass categories explicitly.
export type { RuleCategory };
