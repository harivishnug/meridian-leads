import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, CircleAlert, CircleCheck, Loader2, Search, X } from 'lucide-react';
import { CLASSES, SITE_CONDITIONS, PLATFORMS, LEAD_STATUSES } from '../shared/constants.js';

// ---------- formatting ----------
export const fmtNum = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
export const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
export const fmtMoney = (v, currency = 'USD') => {
  if (v == null) return '—';
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(v); } catch { return `${fmtNum(v)} ${currency}`; }
};
export function timeAgo(iso) {
  if (!iso) return '—';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 14) return `${Math.floor(s / 86400)} d ago`;
  return fmtDate(iso);
}

// ---------- data loading ----------
export function useLoad(fn, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const seq = useRef(0);
  const run = useCallback((quiet) => {
    const id = ++seq.current;
    if (!quiet) setState((s) => ({ ...s, loading: true }));
    return fn().then(
      (data) => { if (id === seq.current) setState({ data, error: null, loading: false }); return data; },
      (error) => { if (id === seq.current) setState((s) => ({ data: quiet ? s.data : null, error, loading: false })); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { run(); }, [run]);
  return { ...state, reload: run };
}

// ---------- toasts, confirm, prompt ----------
const UICtx = createContext(null);
export const useUI = () => useContext(UICtx);

export function UIProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const [dialog, setDialog] = useState(null);
  const toast = useCallback((message, type = 'ok') => {
    const id = Math.random();
    setToasts((t) => [...t.slice(-2), { id, message, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), type === 'error' ? 6500 : 3200);
  }, []);
  const confirm = useCallback((opts) => new Promise((resolve) => setDialog({ kind: 'confirm', ...opts, resolve })), []);
  const prompt = useCallback((opts) => new Promise((resolve) => setDialog({ kind: 'prompt', ...opts, resolve })), []);
  /** Run an async action, toast its error, and return whether it succeeded. */
  const attempt = useCallback(async (fn, success) => {
    try { const r = await fn(); if (success) toast(typeof success === 'function' ? success(r) : success); return r ?? true; } catch (err) { toast(err.message, 'error'); return false; }
  }, [toast]);
  const value = useMemo(() => ({ toast, confirm, prompt, attempt }), [toast, confirm, prompt, attempt]);
  const close = (result) => { dialog.resolve(result); setDialog(null); };
  return (
    <UICtx.Provider value={value}>
      {children}
      {dialog && <Dialog dialog={dialog} close={close} />}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.type}`}>{t.type === 'error' ? <CircleAlert /> : <CircleCheck />}{t.message}</div>)}
      </div>
    </UICtx.Provider>
  );
}

function Dialog({ dialog, close }) {
  const [text, setText] = useState(dialog.initial || '');
  const isPrompt = dialog.kind === 'prompt';
  return (
    <Modal title={dialog.title} onClose={() => close(isPrompt ? null : false)} over
      footer={<>
        <button className="btn" onClick={() => close(isPrompt ? null : false)}>Cancel</button>
        <button className={`btn ${dialog.danger ? 'danger' : 'primary'}`} disabled={isPrompt && !text.trim()} onClick={() => close(isPrompt ? text.trim() : true)}>{dialog.action || 'Confirm'}</button>
      </>}>
      {dialog.body && <p style={{ marginBottom: isPrompt ? 12 : 0 }}>{dialog.body}</p>}
      {isPrompt && (
        <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) close(text.trim()); }}>
          <Field label={dialog.label}><input className="input" autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={dialog.placeholder} /></Field>
        </form>
      )}
    </Modal>
  );
}

export function Modal({ title, onClose, children, footer, wide, over }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className={`scrim ${over ? 'over' : ''}`} style={{ zIndex: 70 }} onClick={onClose} />
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head"><h2>{title}</h2><button className="btn ghost icon sm" onClick={onClose} aria-label="Close"><X /></button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </>
  );
}

// ---------- popover ----------
// `fixed` places the menu against the viewport instead of its wrapper, so a scrolling container (a table) cannot
// clip it. Such a menu opens upwards near the bottom of the window and closes when anything behind it scrolls.
export function Pop({ trigger, children, right, wide, className = '', fixed }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(null);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    const onMove = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDown); document.addEventListener('keydown', onKey);
    if (fixed) { window.addEventListener('scroll', onMove, true); window.addEventListener('resize', onMove); }
    return () => {
      document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onMove, true); window.removeEventListener('resize', onMove);
    };
  }, [open, fixed]);
  const toggle = () => {
    if (fixed && !open && ref.current) {
      const r = ref.current.getBoundingClientRect();
      const up = r.bottom > window.innerHeight - 260 && r.top > 260;
      setAt({
        position: 'fixed', ...(up ? { top: 'auto', bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
        // opens to the left when it would otherwise run off the right edge of the window
        ...(right || r.left + (wide ? 330 : 230) > window.innerWidth ? { left: 'auto', right: window.innerWidth - r.right } : { left: r.left }),
      });
    }
    setOpen((o) => !o);
  };
  return (
    <div className={`pop-wrap ${className}`} ref={ref}>
      {trigger({ open, toggle })}
      {open && <div className={`pop ${right ? 'right' : ''} ${wide ? 'wide' : ''}`} style={fixed ? at : undefined}>{typeof children === 'function' ? children(() => setOpen(false)) : children}</div>}
    </div>
  );
}

/** Searchable single or multi select. `onSearch` (optional) loads options remotely as the user types. */
export function Select({ value, values, options = [], onChange, placeholder = 'Select…', multiple, onSearch, searchable = true, disabled, renderValue, emptyText = 'No matches' }) {
  const [q, setQ] = useState('');
  const [remote, setRemote] = useState(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);
  useEffect(() => {
    if (!onSearch) return undefined;
    clearTimeout(timer.current);
    setBusy(true);
    timer.current = setTimeout(() => onSearch(q).then((r) => { setRemote(r); setBusy(false); }, () => setBusy(false)), 180);
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, onSearch]);
  const list = onSearch ? remote || [] : q ? options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase())) : options;
  const selected = multiple ? values || [] : value;
  const isSel = (o) => (multiple ? selected.includes(o.value) : selected === o.value);
  const current = !multiple && options.find((o) => o.value === value);
  return (
    <Pop wide trigger={({ toggle }) => (
      <button type="button" className="combo-btn" onClick={toggle} disabled={disabled}>
        <span className={`truncate ${(multiple ? selected.length : current || value) ? '' : 'ph'}`}>
          {renderValue ? renderValue() : multiple ? (selected.length ? `${selected.length} selected` : placeholder) : current?.label || value || placeholder}
        </span>
        <ChevronDown />
      </button>
    )}>
      {(close) => (
        <>
          {searchable && (
            <div className="input-icon" style={{ marginBottom: 6 }}>
              <Search /><input className="input sm" autoFocus placeholder="Type to search" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          )}
          <div className="pop-list" role="listbox">
            {busy && !list.length && <div className="pop-empty">Searching…</div>}
            {!busy && !list.length && <div className="pop-empty">{emptyText}</div>}
            {list.slice(0, 250).map((o) => (
              <button type="button" key={o.key || o.value} className="pop-item" role="option" aria-selected={isSel(o)}
                onClick={() => { if (multiple) onChange(isSel(o) ? selected.filter((v) => v !== o.value) : [...selected, o.value], o); else { onChange(o.value, o); close(); } }}>
                <span style={{ width: 15, flex: 'none', display: 'inline-flex' }}>{isSel(o) && <Check />}</span>
                <span className="grow truncate">{o.label}</span>
                {o.hint && <span className="muted small truncate">{o.hint}</span>}
              </button>
            ))}
          </div>
        </>
      )}
    </Pop>
  );
}

export function TagInput({ values, onChange, placeholder }) {
  const [text, setText] = useState('');
  const add = () => { const v = text.trim().replace(/,$/, ''); if (v && !values.some((x) => x.toLowerCase() === v.toLowerCase())) onChange([...values, v]); setText(''); };
  return (
    <label className="taginput">
      {values.map((v) => <span className="chip" key={v}>{v}<button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}><X /></button></span>)}
      <input value={text} placeholder={values.length ? '' : placeholder} onChange={(e) => setText(e.target.value)} onBlur={add}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } else if (e.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1)); }} />
    </label>
  );
}

export function Seg({ value, onChange, options, disabled, accent = [] }) {
  return (
    <div className={`seg ${disabled ? 'disabled' : ''}`} role="group">
      {options.map((o) => <button type="button" key={o.value} aria-pressed={value === o.value} className={accent.includes(o.value) ? 'on' : ''} onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  );
}
export const Tri = ({ value, onChange, yes = 'Yes', no = 'No', disabled }) => (
  <Seg value={value} onChange={onChange} disabled={disabled} accent={['yes', 'no']} options={[{ value: 'any', label: 'Any' }, { value: 'yes', label: yes }, { value: 'no', label: no }]} />
);
export const Switch = ({ checked, onChange, children, disabled }) => (
  <label className="switch"><input type="checkbox" checked={Boolean(checked)} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span className="track" /><span>{children}</span></label>
);
export const Field = ({ label, help, children, style }) => (
  <div className="field" style={style}>{label && <label>{label}</label>}{children}{help && <span className="help">{help}</span>}</div>
);
export function Range({ value, onChange, min, max, step = 1, disabled }) {
  const fill = `${((value - min) / (max - min)) * 100}%`;
  return <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} style={{ '--fill': fill }} onChange={(e) => onChange(Number(e.target.value))} />;
}
export const NumInput = ({ value, onChange, placeholder, min = 0, max, step, className = 'input', style }) => (
  <input type="number" className={className} style={style} min={min} max={max} step={step} placeholder={placeholder} value={value ?? ''}
    onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />
);

// ---------- display atoms ----------
export const Spinner = ({ label }) => <span className="row muted"><Loader2 className="spin" size={16} />{label}</span>;
export const Loading = ({ label = 'Loading…' }) => <div className="empty"><Spinner label={label} /></div>;
export const ErrorNote = ({ error, retry }) => (
  <div className="notice bad"><CircleAlert /><div className="grow">{error.message}</div>{retry && <button className="btn sm" onClick={() => retry()}>Try again</button>}</div>
);
export const Empty = ({ title, children, action }) => <div className="empty"><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;

export const ClassBadge = ({ id, short }) => {
  const c = CLASSES.find((x) => x.id === id);
  return c ? <span className={`badge cls-${id}`}>{short ? c.short : c.label}</span> : <span className="muted">—</span>;
};
export const Score = ({ score, cls }) => (score == null ? <span className="muted">—</span> : (
  <span className={`score c-${cls}`} title={`Lead score ${score} of 100`}><b>{score}</b><span className="bar"><i style={{ width: `${score}%` }} /></span></span>
));
export const ScoreRing = ({ score, cls, small }) => (score == null ? <span className="muted">—</span> : (
  <span className={`ring c-${cls}${small ? ' sm' : ''}`} style={{ '--p': score }} title={`Lead score ${score} of 100`}><b>{score}</b></span>
));
const COND_TONE = { none: 'neutral', social_only: 'info', pending: 'neutral', not_analyzed: 'neutral', unreachable: 'bad', blocked: 'neutral', outdated: 'bad', needs_work: 'warn', good: 'ok' };
export const ConditionBadge = ({ id, running }) => (
  <span className={`badge ${COND_TONE[id] || 'neutral'}`}>{running && <Loader2 className="spin" size={12} />}{running ? 'Analyzing' : SITE_CONDITIONS[id] || id}</span>
);
const SOC_ABBR = { facebook: 'f', instagram: 'ig', linkedin: 'in', youtube: 'yt', tiktok: 'tt', x: 'X', pinterest: 'p' };
export const Socials = ({ social }) => {
  const keys = PLATFORMS.filter((p) => social?.[p.id]);
  if (!keys.length) return <span className="muted">None found</span>;
  return <span className="soc">{keys.map((p) => <a key={p.id} href={social[p.id]} target="_blank" rel="noreferrer noopener" title={`${p.label}: ${social[p.id]}`} onClick={(e) => e.stopPropagation()}>{SOC_ABBR[p.id]}</a>)}</span>;
};
const SEARCH_TONE = { completed: 'ok', running: 'info', queued: 'info', partial: 'warn', cancelled: 'neutral', interrupted: 'warn', failed: 'bad' };
const SEARCH_LABEL = { completed: 'Completed', running: 'Running', queued: 'Starting', partial: 'Completed with errors', cancelled: 'Cancelled', interrupted: 'Interrupted', failed: 'Failed' };
export const SearchStatus = ({ status }) => <span className={`badge ${SEARCH_TONE[status] || 'neutral'}`}>{status === 'running' || status === 'queued' ? <Loader2 className="spin" size={12} /> : <span className="dot" />}{SEARCH_LABEL[status] || status}</span>;

export function StatusSelect({ value, onChange, allowEmpty, className = 'status-select' }) {
  return (
    <select className={`${className} ${value ? '' : 'unsaved'}`} value={value || ''} onClick={(e) => e.stopPropagation()} onChange={(e) => onChange(e.target.value)} aria-label="Lead status">
      {(allowEmpty || !value) && <option value="" disabled={!allowEmpty}>{allowEmpty ? 'Any status' : 'Not saved'}</option>}
      {LEAD_STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
    </select>
  );
}

export const ExtLink = ({ href, children, className }) => <a href={href} target="_blank" rel="noreferrer noopener" className={className} onClick={(e) => e.stopPropagation()}>{children}</a>;

// Faint globe graticule (meridians and parallels) behind the sign-in panel.
export function Graticule({ className }) {
  const R = 380;
  const rad = (d) => (d * Math.PI) / 180;
  return (
    <svg className={className} viewBox="0 0 800 800" aria-hidden="true">
      <circle cx="400" cy="400" r={R} />
      {[15, 30, 45, 60, 75].map((d) => <ellipse key={d} cx="400" cy="400" rx={R * Math.sin(rad(d))} ry={R} />)}
      {[-75, -60, -45, -30, -15, 0, 15, 30, 45, 60, 75].map((d) => {
        const y = 400 - R * Math.sin(rad(d)); const w = R * Math.cos(rad(d));
        return <line key={d} x1={400 - w} x2={400 + w} y1={y} y2={y} />;
      })}
      <line className="prime" x1="400" x2="400" y1={400 - R} y2={400 + R} />
    </svg>
  );
}
