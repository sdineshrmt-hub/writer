import type { ReactNode } from 'react';

export interface FieldProps {
  label: string;
  htmlFor: string;
  hint?: ReactNode;
  error?: string;
  optional?: boolean;
  counter?: string;
  children: ReactNode;
  className?: string;
}

/** Label + control + hint/error wrapper used by every form in the app. */
export function Field({ label, htmlFor, hint, error, optional, counter, children, className = '' }: FieldProps) {
  return (
    <div className={`field ${error ? 'field--error' : ''} ${className}`}>
      <div className="field__top">
        <label className="field__label" htmlFor={htmlFor}>
          {label}
          {optional ? <span className="field__optional">Optional</span> : null}
        </label>
        {counter ? <span className="field__counter">{counter}</span> : null}
      </div>
      {children}
      {error ? (
        <p className="field__error" id={`${htmlFor}-error`} role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="field__hint" id={`${htmlFor}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function describedBy(id: string, error?: string, hint?: ReactNode): string | undefined {
  if (error) return `${id}-error`;
  if (hint) return `${id}-hint`;
  return undefined;
}
