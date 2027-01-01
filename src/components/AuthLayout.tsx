import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { BrandMark } from './AppShell';

const POINTS = [
  'A content brief grounded in your business knowledge, writing rules and banned words.',
  'A flexible outline you can reorder, extend or generate with AI.',
  'Section-by-section drafting with autosave, banned-word checks and Markdown or HTML export.',
];

export function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="auth-page">
      <section className="auth-story" aria-label="About RankMeTop Writer">
        <div className="auth-story__top">
          <BrandMark />
        </div>
        <div className="auth-story__body">
          <p className="eyebrow eyebrow--light">Editorial workspace</p>
          <h1 className="auth-story__headline">From client brief to finished draft, without the busywork.</h1>
          <ul className="auth-story__points">
            {POINTS.map((point) => (
              <li key={point}>
                <span className="auth-story__tick" aria-hidden="true">
                  <Check size={13} strokeWidth={3} />
                </span>
                <span>{point}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="auth-story__foot">
          Runs on this machine. Provider keys are encrypted at rest and never shown back in full. Generated copy is
          always labelled until you edit it.
        </p>
      </section>
      <section className="auth-panel">
        <div className="auth-card">
          <header className="auth-card__head">
            <h2 className="auth-card__title">{title}</h2>
            <p className="auth-card__subtitle">{subtitle}</p>
          </header>
          {children}
        </div>
      </section>
    </div>
  );
}
