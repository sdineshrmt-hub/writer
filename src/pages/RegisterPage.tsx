import { useId, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle } from 'lucide-react';
import { AuthLayout } from '../components/AuthLayout';
import { Field, describedBy } from '../components/Field';
import { Spinner } from '../components/Spinner';
import { useAuth } from '../context/AuthContext';
import { ApiError, errorMessage } from '../lib/api';

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const fromState = (location.state as { from?: string } | null)?.from;
  const redirectTo = typeof fromState === 'string' && fromState.startsWith('/') ? fromState : '/';

  const nameId = useId();
  const emailId = useId();
  const passwordId = useId();
  const confirmId = useId();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);
    const errors: Record<string, string> = {};
    if (!name.trim()) errors.name = 'Enter your name.';
    if (!email.trim()) errors.email = 'Enter your email address.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errors.email = 'Enter a valid email address.';
    if (password.length < 8) errors.password = 'Use at least 8 characters for your password.';
    if (confirm !== password) errors.confirm = 'The passwords do not match.';
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setSubmitting(true);
    try {
      await register(name.trim(), email.trim(), password);
      navigate(redirectTo, { replace: true });
    } catch (error) {
      if (error instanceof ApiError) {
        setFieldErrors(error.fieldErrors());
      }
      setFormError(errorMessage(error, 'Account creation failed. Please try again.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      title="Create your account"
      subtitle={
        <>
          Already registered? <Link to="/login">Sign in</Link>
        </>
      }
    >
      <form className="form-stack" onSubmit={onSubmit} noValidate>
        {formError ? (
          <div className="form-alert" role="alert">
            <AlertCircle size={17} aria-hidden="true" />
            <span>{formError}</span>
          </div>
        ) : null}
        <Field label="Name" htmlFor={nameId} error={fieldErrors.name}>
          <input
            id={nameId}
            className="input"
            name="name"
            autoComplete="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={Boolean(fieldErrors.name)}
            aria-describedby={describedBy(nameId, fieldErrors.name)}
            placeholder="Ada Lovelace"
            autoFocus
          />
        </Field>
        <Field label="Email" htmlFor={emailId} error={fieldErrors.email}>
          <input
            id={emailId}
            className="input"
            type="email"
            name="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            aria-invalid={Boolean(fieldErrors.email)}
            aria-describedby={describedBy(emailId, fieldErrors.email)}
            placeholder="you@example.com"
          />
        </Field>
        <Field
          label="Password"
          htmlFor={passwordId}
          error={fieldErrors.password}
          hint="At least 8 characters. Stored as a salted scrypt hash, never in plain text."
        >
          <input
            id={passwordId}
            className="input"
            type="password"
            name="new-password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={Boolean(fieldErrors.password)}
            aria-describedby={describedBy(passwordId, fieldErrors.password, 'hint')}
            placeholder="Choose a password"
          />
        </Field>
        <Field label="Confirm password" htmlFor={confirmId} error={fieldErrors.confirm}>
          <input
            id={confirmId}
            className="input"
            type="password"
            name="confirm-password"
            autoComplete="new-password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            aria-invalid={Boolean(fieldErrors.confirm)}
            aria-describedby={describedBy(confirmId, fieldErrors.confirm)}
            placeholder="Repeat your password"
          />
        </Field>
        <button type="submit" className="btn btn--primary btn--block" disabled={submitting}>
          {submitting ? (
            <>
              <Spinner size={14} label="Creating account" /> Creating account…
            </>
          ) : (
            'Create account'
          )}
        </button>
      </form>
    </AuthLayout>
  );
}
