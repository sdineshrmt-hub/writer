import { useId, useState, type FormEvent } from 'react';
import type { Section } from '../../shared/types';
import { api, ApiError, errorMessage } from '../lib/api';
import { Field, describedBy } from '../components/Field';
import { Modal } from '../components/Modal';
import { Spinner } from '../components/Spinner';

export interface AddSectionResult {
  section: Section;
  sections: Section[];
}

/** Modal used by the outline builder and the writing workspace to add a section at the end of the outline. */
export function AddSectionModal({
  documentId,
  defaultTarget,
  onClose,
  onCreated,
}: {
  documentId: string;
  defaultTarget: number;
  onClose: () => void;
  onCreated: (res: AddSectionResult) => void;
}) {
  const ids = { heading: useId(), level: useId(), target: useId(), summary: useId() };
  const [heading, setHeading] = useState('');
  const [level, setLevel] = useState<2 | 3>(2);
  const [target, setTarget] = useState(String(defaultTarget));
  const [summary, setSummary] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setFormError(null);
    const targetWords = Number(target);
    const nextErrors: Record<string, string> = {};
    if (!heading.trim()) nextErrors.heading = 'Enter a heading for the new section.';
    if (!Number.isInteger(targetWords) || targetWords < 20 || targetWords > 3000) {
      nextErrors.target_words = 'Use a whole number between 20 and 3,000.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setBusy(true);
    try {
      const res = await api<AddSectionResult>(`/documents/${documentId}/sections`, {
        method: 'POST',
        body: {
          heading: heading.trim(),
          level,
          summary: summary.trim(),
          target_words: targetWords,
          key_points: [],
          keywords: [],
        },
      });
      onCreated(res);
    } catch (error) {
      if (error instanceof ApiError) {
        const fieldErrors = error.fieldErrors();
        setErrors(fieldErrors);
        if (Object.keys(fieldErrors).length === 0) setFormError(error.message);
      } else {
        setFormError(errorMessage(error, 'The section could not be added.'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title="Add a section"
      description="New sections are added at the end of the outline. You can reorder them in the outline builder afterwards."
      onClose={onClose}
      dismissable={!busy}
      size="md"
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="add-section-form" className="btn btn--primary" disabled={busy}>
            {busy ? (
              <>
                <Spinner size={14} label="Adding section" /> Adding…
              </>
            ) : (
              'Add section'
            )}
          </button>
        </>
      }
    >
      <form id="add-section-form" className="form-stack" onSubmit={submit} noValidate>
        {formError ? (
          <div className="form-alert" role="alert">
            {formError}
          </div>
        ) : null}
        <Field label="Heading" htmlFor={ids.heading} error={errors.heading}>
          <input
            id={ids.heading}
            className="input input--heading"
            value={heading}
            onChange={(event) => setHeading(event.target.value)}
            placeholder="How much does a new patient exam cost?"
            maxLength={220}
            aria-invalid={Boolean(errors.heading)}
            aria-describedby={describedBy(ids.heading, errors.heading)}
            data-autofocus
          />
        </Field>
        <div className="form-grid form-grid--2">
          <Field label="Level" htmlFor={ids.level} error={errors.level} hint="H3 sections sit under the previous H2.">
            <select
              id={ids.level}
              className="select"
              value={level}
              onChange={(event) => setLevel(Number(event.target.value) === 3 ? 3 : 2)}
            >
              <option value={2}>H2 — main section</option>
              <option value={3}>H3 — sub-section</option>
            </select>
          </Field>
          <Field label="Target words" htmlFor={ids.target} error={errors.target_words}>
            <input
              id={ids.target}
              className="input"
              type="number"
              min={20}
              max={3000}
              step={10}
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              aria-invalid={Boolean(errors.target_words)}
              aria-describedby={describedBy(ids.target, errors.target_words)}
            />
          </Field>
        </div>
        <Field
          label="Summary / brief"
          htmlFor={ids.summary}
          optional
          hint="What this section should cover. You can refine it in the outline builder or after adding."
        >
          <textarea
            id={ids.summary}
            className="textarea"
            rows={3}
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            placeholder="Explain what the fee includes and what happens at the appointment."
          />
        </Field>
      </form>
    </Modal>
  );
}
