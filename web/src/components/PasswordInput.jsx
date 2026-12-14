import { useState } from 'react';
import { passwordStrength, STRENGTH_LABELS, PASSWORD_RULE } from '../lib/password.js';

/**
 * Password field with a show/hide eye button inside it and a Caps Lock warning.
 * Hidden by default. The button is a real button (keyboard and screen-reader friendly) and
 * keeps focus in the field on touch screens. Pass `strength` to show the strength meter.
 */
export function PasswordInput({ value, onChange, strength = false, autoComplete = 'current-password', id, className = '', ...rest }) {
  const [shown, setShown] = useState(false);
  const [caps, setCaps] = useState(false);
  const onKey = (e) => setCaps(Boolean(e.getModifierState?.('CapsLock')));
  return (
    <span className="pwwrap">
      <span className="pwfield">
        <input
          {...rest}
          id={id}
          className={`in ${className}`}
          type={shown ? 'text' : 'password'}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={value}
          onChange={onChange}
          onKeyDown={onKey}
          onKeyUp={onKey}
          onBlur={() => setCaps(false)}
        />
        <button
          type="button"
          className="pweye"
          aria-label={shown ? 'Hide password' : 'Show password'}
          aria-pressed={shown}
          aria-controls={id}
          title={shown ? 'Hide password' : 'Show password'}
          onMouseDown={(e) => e.preventDefault() /* keep the cursor in the field */}
          onClick={() => setShown((s) => !s)}
        >
          {shown ? (
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A9.8 9.8 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.3 2.5-2.7 3.8M6.2 6.3C4.2 7.6 2.7 9.6 2 12c1 2.5 5 7 10 7 1.7 0 3.2-.5 4.6-1.3" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 12c1-2.5 5-7 10-7s9 4.5 10 7c-1 2.5-5 7-10 7S3 14.5 2 12z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          )}
        </button>
      </span>
      {caps && (
        <span className="pwcaps" role="status">
          Caps Lock is on
        </span>
      )}
      {strength && <StrengthMeter value={value} />}
    </span>
  );
}

/** Four bars and a word; the rule underneath until it is met. */
export function StrengthMeter({ value }) {
  const s = passwordStrength(value);
  if (!value) return <span className="note">{PASSWORD_RULE}</span>;
  return (
    <span className="pwmeter" data-s={s} aria-live="polite">
      <span className="pwbars" aria-hidden="true">
        {[1, 2, 3, 4].map((i) => (
          <i key={i} className={i <= s ? 'on' : ''} />
        ))}
      </span>
      <span className="note">Strength: {STRENGTH_LABELS[s]}</span>
    </span>
  );
}
