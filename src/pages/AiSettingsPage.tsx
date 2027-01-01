import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import { PROVIDER_PRESETS, type AiProvider, type AiProviderKind } from '../../shared/types';
import { api, ApiError, errorMessage } from '../lib/api';
import { KIND_LABELS, relativeTime } from '../lib/format';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog, Modal } from '../components/Modal';
import { Field, describedBy } from '../components/Field';
import { ErrorState } from '../components/EmptyState';
import { Spinner } from '../components/Spinner';

interface TestResult {
  ok: boolean;
  model?: string;
  reply?: string;
  latency_ms: number;
  error?: { code: string; message: string };
}

interface TestState {
  status: 'testing' | 'done';
  result?: TestResult;
  requestError?: string;
}

const KIND_OPTIONS: AiProviderKind[] = ['openai', 'anthropic', 'gemini'];

export function AiSettingsPage() {
  const toast = useToast();
  const [providers, setProviders] = useState<AiProvider[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ provider: AiProvider | null } | null>(null);
  const [deleting, setDeleting] = useState<AiProvider | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [tests, setTests] = useState<Record<string, TestState>>({});

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await api<{ providers: AiProvider[] }>('/ai/providers');
      setProviders(res.providers);
    } catch (error) {
      setLoadError(errorMessage(error, 'Provider settings could not be loaded.'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function runTest(provider: AiProvider) {
    setTests((current) => ({ ...current, [provider.id]: { status: 'testing' } }));
    try {
      const result = await api<TestResult>(`/ai/providers/${provider.id}/test`, { method: 'POST', body: {} });
      setTests((current) => ({ ...current, [provider.id]: { status: 'done', result } }));
    } catch (error) {
      setTests((current) => ({
        ...current,
        [provider.id]: { status: 'done', requestError: errorMessage(error, 'The connection test could not be run.') },
      }));
    }
  }

  async function makeDefault(provider: AiProvider) {
    try {
      await api(`/ai/providers/${provider.id}/default`, { method: 'POST', body: {} });
      toast.success(`“${provider.name}” is now your default provider.`);
      await load();
    } catch (error) {
      toast.error(errorMessage(error, 'The default provider could not be changed.'));
    }
  }

  async function confirmDelete() {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await api(`/ai/providers/${deleting.id}`, { method: 'DELETE' });
      toast.success(`“${deleting.name}” was deleted.`);
      setDeleting(null);
      await load();
    } catch (error) {
      toast.error(errorMessage(error, 'The provider could not be deleted.'));
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Settings</p>
          <h1 className="page-title">AI providers</h1>
          <p className="page-subtitle">
            Bring your own AI provider. Generation uses your default provider; without one, AI actions stay disabled
            and nothing is simulated.
          </p>
        </div>
        <button type="button" className="btn btn--primary" onClick={() => setEditing({ provider: null })}>
          <Plus size={17} aria-hidden="true" />
          Add provider
        </button>
      </header>

      <div className="info-strip">
        <KeyRound size={18} aria-hidden="true" />
        <p>
          API keys are encrypted at rest with AES-256-GCM and are never returned by the API — only the last four
          characters are shown so you can recognise a key. Requests go straight from this server to the provider you
          configure.
        </p>
      </div>

      {loadError ? <ErrorState title="Provider settings could not be loaded" message={loadError} onRetry={() => void load()} /> : null}

      {!loadError && providers === null ? (
        <div className="provider-list" aria-hidden="true">
          {[0, 1].map((index) => (
            <div key={index} className="card provider-card provider-card--skeleton">
              <span className="skeleton skeleton--title" />
              <span className="skeleton skeleton--line" />
              <span className="skeleton skeleton--meta" />
            </div>
          ))}
        </div>
      ) : null}

      {!loadError && providers !== null && providers.length === 0 ? (
        <div className="card empty-card">
          <div className="empty-card__icon" aria-hidden="true">
            <Sparkles size={26} />
          </div>
          <h2 className="empty-card__title">Connect an AI provider to unlock generation</h2>
          <p className="empty-card__body">
            Briefs, outlines and section drafts are written by the provider you configure here. You can use OpenAI,
            OpenRouter, NVIDIA NIM, Anthropic, Google Gemini, or any OpenAI-compatible endpoint such as a local model.
          </p>
          <button type="button" className="btn btn--primary" onClick={() => setEditing({ provider: null })}>
            <Plus size={17} aria-hidden="true" />
            Add your first provider
          </button>
        </div>
      ) : null}

      {!loadError && providers !== null && providers.length > 0 ? (
        <div className="provider-list">
          {providers.map((provider) => {
            const test = tests[provider.id];
            return (
              <article key={provider.id} className="card provider-card">
                <header className="provider-card__head">
                  <div className="provider-card__title-wrap">
                    <h2 className="provider-card__name">{provider.name}</h2>
                    {provider.is_default ? (
                      <span className="badge badge--accent">
                        <Star size={12} aria-hidden="true" /> Default
                      </span>
                    ) : null}
                    <span className="badge badge--neutral">{KIND_LABELS[provider.kind] ?? provider.kind}</span>
                  </div>
                  <span className="provider-card__updated">Updated {relativeTime(provider.updated_at)}</span>
                </header>
                <dl className="provider-card__meta">
                  <div>
                    <dt>Base URL</dt>
                    <dd className="mono">{provider.base_url}</dd>
                  </div>
                  <div>
                    <dt>Model</dt>
                    <dd className="mono">{provider.model}</dd>
                  </div>
                  <div>
                    <dt>API key</dt>
                    <dd>
                      {provider.has_key ? (
                        <span className="key-mask">
                          <KeyRound size={14} aria-hidden="true" /> {provider.api_key_masked}
                        </span>
                      ) : (
                        <span className="muted">No key saved (local endpoint)</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Sampling</dt>
                    <dd>
                      temperature {provider.temperature} · max {provider.max_tokens.toLocaleString('en-US')} tokens
                    </dd>
                  </div>
                </dl>

                {test ? (
                  <div
                    className={`test-result ${
                      test.status === 'testing' ? 'test-result--pending' : test.result?.ok ? 'test-result--ok' : 'test-result--fail'
                    }`}
                    role="status"
                  >
                    {test.status === 'testing' ? (
                      <>
                        <Spinner size={15} label="Testing connection" /> Sending a tiny test message to the provider…
                      </>
                    ) : test.requestError ? (
                      <>
                        <AlertCircle size={16} aria-hidden="true" /> {test.requestError}
                      </>
                    ) : test.result?.ok ? (
                      <>
                        <CheckCircle2 size={16} aria-hidden="true" />
                        <span>
                          Connected in {test.result.latency_ms} ms · model <code>{test.result.model}</code> replied{' '}
                          <q>{test.result.reply}</q>
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertCircle size={16} aria-hidden="true" />
                        <span>
                          Connection failed{test.result?.error?.code ? ` (${test.result.error.code})` : ''}:{' '}
                          {test.result?.error?.message ?? 'The provider rejected the test request.'}
                        </span>
                      </>
                    )}
                  </div>
                ) : null}

                <footer className="provider-card__actions">
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() => void runTest(provider)}
                    disabled={test?.status === 'testing'}
                  >
                    {test?.status === 'testing' ? <Spinner size={13} label="Testing" /> : <Plug size={15} aria-hidden="true" />}
                    Test connection
                  </button>
                  {!provider.is_default ? (
                    <button type="button" className="btn btn--ghost btn--sm" onClick={() => void makeDefault(provider)}>
                      <Star size={15} aria-hidden="true" />
                      Make default
                    </button>
                  ) : null}
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setEditing({ provider })}>
                    <Pencil size={15} aria-hidden="true" />
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm btn--danger-text"
                    onClick={() => setDeleting(provider)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    Delete
                  </button>
                </footer>
              </article>
            );
          })}
        </div>
      ) : null}

      {editing ? (
        <ProviderFormModal
          key={editing.provider?.id ?? 'new'}
          provider={editing.provider}
          onClose={() => setEditing(null)}
          onSaved={async (saved, wasNew) => {
            setEditing(null);
            toast.success(wasNew ? `Provider “${saved.name}” added.` : `Provider “${saved.name}” saved.`);
            await load();
          }}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete provider?"
        confirmLabel="Delete provider"
        tone="danger"
        busy={deleteBusy}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      >
        <p className="confirm-text">
          <strong>{deleting?.name}</strong> and its encrypted API key will be removed. Existing briefs, outlines and
          drafts are not affected. If this was your default provider, another one becomes the default.
        </p>
      </ConfirmDialog>
    </div>
  );
}

interface ProviderFormState {
  preset: string;
  name: string;
  kind: AiProviderKind;
  base_url: string;
  api_key: string;
  clear_api_key: boolean;
  model: string;
  temperature: string;
  max_tokens: string;
  is_default: boolean;
}

function isLoopback(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function ProviderFormModal({
  provider,
  onClose,
  onSaved,
}: {
  provider: AiProvider | null;
  onClose: () => void;
  onSaved: (provider: AiProvider, wasNew: boolean) => void | Promise<void>;
}) {
  const isNew = provider === null;
  const ids = {
    preset: useId(),
    name: useId(),
    kind: useId(),
    base_url: useId(),
    api_key: useId(),
    model: useId(),
    temperature: useId(),
    max_tokens: useId(),
  };
  const [form, setForm] = useState<ProviderFormState>(() =>
    provider
      ? {
          preset: '',
          name: provider.name,
          kind: provider.kind,
          base_url: provider.base_url,
          api_key: '',
          clear_api_key: false,
          model: provider.model,
          temperature: String(provider.temperature),
          max_tokens: String(provider.max_tokens),
          is_default: false,
        }
      : {
          preset: 'openai',
          name: '',
          kind: PROVIDER_PRESETS.openai.kind,
          base_url: PROVIDER_PRESETS.openai.base_url,
          api_key: '',
          clear_api_key: false,
          model: PROVIDER_PRESETS.openai.model,
          temperature: '0.7',
          max_tokens: '4096',
          is_default: false,
        },
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [modelsState, setModelsState] = useState<{ status: 'idle' | 'loading' | 'done' | 'error'; message?: string }>({ status: 'idle' });

  function set<K extends keyof ProviderFormState>(key: K, value: ProviderFormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function applyPreset(key: string) {
    const preset = PROVIDER_PRESETS[key];
    if (!preset) {
      set('preset', key);
      return;
    }
    setForm((current) => ({
      ...current,
      preset: key,
      kind: preset.kind,
      base_url: preset.base_url,
      model: preset.model,
      name: current.name.trim() ? current.name : key === 'custom' ? '' : preset.label,
    }));
  }

  async function loadModels() {
    if (!provider) return;
    setModelsState({ status: 'loading' });
    try {
      const res = await api<{ models: { id: string }[] }>(`/ai/providers/${provider.id}/models`);
      setModels(res.models.map((model) => model.id));
      setModelsState({
        status: 'done',
        message: res.models.length
          ? `${res.models.length} model${res.models.length === 1 ? '' : 's'} loaded — start typing in the Model field to pick one.`
          : 'The provider returned no models. Type the model id manually.',
      });
    } catch (error) {
      setModelsState({ status: 'error', message: errorMessage(error, 'The model list could not be loaded.') });
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setFormError(null);

    const temperature = Number(form.temperature);
    const maxTokens = Number(form.max_tokens);
    const nextErrors: Record<string, string> = {};
    if (!form.name.trim()) nextErrors.name = 'Give the provider a name, such as “OpenAI”.';
    if (!form.base_url.trim()) nextErrors.base_url = 'Enter the provider base URL.';
    else {
      try {
        const url = new URL(form.base_url.trim());
        if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(form.base_url.trim()))) {
          nextErrors.base_url = 'Use an https:// URL. Plain http:// is only allowed for localhost.';
        }
      } catch {
        nextErrors.base_url = 'Enter a complete URL, starting with https://.';
      }
    }
    if (!form.model.trim()) nextErrors.model = 'Enter the model id.';
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) nextErrors.temperature = 'Use a value between 0 and 2.';
    if (!Number.isInteger(maxTokens) || maxTokens < 256 || maxTokens > 32768) nextErrors.max_tokens = 'Use a whole number between 256 and 32768.';
    if (isNew && !form.api_key.trim() && !isLoopback(form.base_url.trim())) {
      nextErrors.api_key = 'An API key is required for hosted providers.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    const common = {
      name: form.name.trim(),
      kind: form.kind,
      base_url: form.base_url.trim(),
      model: form.model.trim(),
      temperature,
      max_tokens: maxTokens,
    };

    setBusy(true);
    try {
      if (isNew) {
        const res = await api<{ provider: AiProvider }>('/ai/providers', {
          method: 'POST',
          body: { ...common, api_key: form.api_key.trim() || undefined, is_default: true },
        });
        await onSaved(res.provider, true);
      } else {
        const payload: Record<string, unknown> = { ...common };
        if (form.api_key.trim()) payload.api_key = form.api_key.trim();
        if (form.clear_api_key && !form.api_key.trim()) payload.clear_api_key = true;
        if (form.is_default) payload.is_default = true;
        const res = await api<{ provider: AiProvider }>(`/ai/providers/${provider.id}`, { method: 'PATCH', body: payload });
        await onSaved(res.provider, false);
      }
    } catch (error) {
      if (error instanceof ApiError) {
        const fieldErrors = error.fieldErrors();
        setErrors(fieldErrors);
        if (Object.keys(fieldErrors).length === 0) setFormError(error.message);
        else if (error.message) setFormError(error.message);
      } else {
        setFormError(errorMessage(error, 'The provider could not be saved.'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={isNew ? 'Add AI provider' : `Edit ${provider?.name}`}
      description={
        isNew
          ? 'Pick a preset to prefill the endpoint, or configure any OpenAI-compatible service.'
          : 'Leave the API key blank to keep the saved key.'
      }
      onClose={onClose}
      dismissable={!busy}
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="provider-form" className="btn btn--primary" disabled={busy}>
            {busy ? (
              <>
                <Spinner size={14} label="Saving provider" /> Saving…
              </>
            ) : isNew ? (
              'Add provider'
            ) : (
              'Save changes'
            )}
          </button>
        </>
      }
    >
      <form id="provider-form" className="form-stack" onSubmit={submit} noValidate>
        {formError ? (
          <div className="form-alert" role="alert">
            <AlertCircle size={17} aria-hidden="true" />
            <span>{formError}</span>
          </div>
        ) : null}

        {isNew ? (
          <Field
            label="Preset"
            htmlFor={ids.preset}
            hint={PROVIDER_PRESETS[form.preset]?.hint ?? 'Prefills the endpoint and a starting model. Everything stays editable.'}
          >
            <select id={ids.preset} className="select" value={form.preset} onChange={(event) => applyPreset(event.target.value)}>
              {Object.entries(PROVIDER_PRESETS).map(([key, preset]) => (
                <option key={key} value={key}>
                  {preset.label}
                </option>
              ))}
            </select>
          </Field>
        ) : null}

        <div className="form-grid form-grid--2">
          <Field label="Display name" htmlFor={ids.name} error={errors.name}>
            <input
              id={ids.name}
              className="input"
              value={form.name}
              onChange={(event) => set('name', event.target.value)}
              placeholder="OpenAI — production key"
              aria-invalid={Boolean(errors.name)}
              aria-describedby={describedBy(ids.name, errors.name)}
              data-autofocus
            />
          </Field>
          <Field label="API format" htmlFor={ids.kind} error={errors.kind}>
            <select
              id={ids.kind}
              className="select"
              value={form.kind}
              onChange={(event) => set('kind', event.target.value as AiProviderKind)}
            >
              {KIND_OPTIONS.map((kind) => (
                <option key={kind} value={kind}>
                  {KIND_LABELS[kind]}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <Field
          label="Base URL"
          htmlFor={ids.base_url}
          error={errors.base_url}
          hint="Include the API version path, e.g. https://api.openai.com/v1 or https://api.anthropic.com/v1. Plain http:// is only accepted for localhost."
        >
          <input
            id={ids.base_url}
            className="input mono"
            value={form.base_url}
            onChange={(event) => set('base_url', event.target.value)}
            placeholder="https://api.openai.com/v1"
            spellCheck={false}
            autoComplete="off"
            aria-invalid={Boolean(errors.base_url)}
            aria-describedby={describedBy(ids.base_url, errors.base_url, 'hint')}
          />
        </Field>

        <div className="form-grid form-grid--2">
          <Field
            label={form.clear_api_key && !form.api_key.trim() ? 'API key (will be removed)' : 'API key'}
            htmlFor={ids.api_key}
            error={errors.api_key}
            hint={
              provider?.has_key
                ? `A key is saved (${provider.api_key_masked}). Leave blank to keep it.`
                : 'Sent only to the provider. Encrypted at rest, never shown again in full. Localhost endpoints may omit a key.'
            }
          >
            <input
              id={ids.api_key}
              className="input"
              type="password"
              value={form.api_key}
              onChange={(event) => {
                set('api_key', event.target.value);
                if (event.target.value) set('clear_api_key', false);
              }}
              placeholder={provider?.has_key ? 'Leave blank to keep the saved key' : 'sk-…'}
              autoComplete="new-password"
              spellCheck={false}
              aria-invalid={Boolean(errors.api_key)}
              aria-describedby={describedBy(ids.api_key, errors.api_key, 'hint')}
            />
          </Field>
          <Field
            label="Model"
            htmlFor={ids.model}
            error={errors.model}
            hint={
              !isNew
                ? 'Use “Load models” to ask the provider which model ids your key can use.'
                : 'The model id as the provider names it, e.g. gpt-5-mini or claude-sonnet-4-5.'
            }
          >
            <div className="input-with-button">
              <input
                id={ids.model}
                className="input mono"
                value={form.model}
                onChange={(event) => set('model', event.target.value)}
                placeholder="gpt-5-mini"
                list={models.length ? `${ids.model}-list` : undefined}
                spellCheck={false}
                autoComplete="off"
                aria-invalid={Boolean(errors.model)}
                aria-describedby={describedBy(ids.model, errors.model, 'hint')}
              />
              {!isNew ? (
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => void loadModels()}
                  disabled={modelsState.status === 'loading'}
                >
                  {modelsState.status === 'loading' ? <Spinner size={13} label="Loading models" /> : <RefreshCw size={14} aria-hidden="true" />}
                  Load models
                </button>
              ) : null}
            </div>
            {models.length ? (
              <datalist id={`${ids.model}-list`}>
                {models.map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            ) : null}
          </Field>
        </div>

        {modelsState.status !== 'idle' && modelsState.status !== 'loading' ? (
          <p className={`inline-note ${modelsState.status === 'error' ? 'inline-note--error' : ''}`} role="status">
            {modelsState.message}
          </p>
        ) : null}
        {!isNew && modelsState.status === 'idle' ? (
          <p className="inline-note">
            The model list is fetched with the saved settings. Save your changes first, then reopen this dialog to load
            models from the provider.
          </p>
        ) : null}

        <div className="form-grid form-grid--2">
          <Field label="Temperature" htmlFor={ids.temperature} error={errors.temperature} hint="0 is focused and consistent; 1 is more varied. 0.3–0.8 works well for drafting.">
            <input
              id={ids.temperature}
              className="input"
              type="number"
              min={0}
              max={2}
              step={0.1}
              value={form.temperature}
              onChange={(event) => set('temperature', event.target.value)}
              aria-invalid={Boolean(errors.temperature)}
              aria-describedby={describedBy(ids.temperature, errors.temperature, 'hint')}
            />
          </Field>
          <Field label="Max output tokens" htmlFor={ids.max_tokens} error={errors.max_tokens} hint="Upper bound per request. Longer sections need more tokens.">
            <input
              id={ids.max_tokens}
              className="input"
              type="number"
              min={256}
              max={32768}
              step={256}
              value={form.max_tokens}
              onChange={(event) => set('max_tokens', event.target.value)}
              aria-invalid={Boolean(errors.max_tokens)}
              aria-describedby={describedBy(ids.max_tokens, errors.max_tokens, 'hint')}
            />
          </Field>
        </div>

        {provider?.has_key ? (
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.clear_api_key}
              onChange={(event) => set('clear_api_key', event.target.checked)}
            />
            <span>
              Remove the saved API key
              <span className="checkbox-row__hint">Only allowed if the base URL points at localhost.</span>
            </span>
          </label>
        ) : null}

        {isNew ? (
          <p className="form-note">Your first provider becomes the default automatically. You can add more later.</p>
        ) : provider && !provider.is_default ? (
          <label className="checkbox-row">
            <input type="checkbox" checked={form.is_default} onChange={(event) => set('is_default', event.target.checked)} />
            <span>Make this my default provider</span>
          </label>
        ) : (
          <p className="form-note">This is your default provider. It is used for briefs, outlines and section drafts.</p>
        )}
      </form>
    </Modal>
  );
}
