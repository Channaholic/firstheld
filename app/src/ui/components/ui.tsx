/**
 * UI kit in the spirit of iOS: grouped lists, rows, switches, sheets and action sheets.
 * Plain React + CSS (styles.css); no component library.
 */
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Icon, type IconName, IconTile, type TileColor } from './icons';

// ------------------------------------------------------------------ buttons

type ButtonKind = 'primary' | 'secondary' | 'plain' | 'ghost' | 'danger';

export function Button({
  kind = 'primary',
  size = 'md',
  block,
  icon,
  busy,
  children,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: ButtonKind; size?: 'sm' | 'md' | 'lg'; block?: boolean; icon?: IconName; busy?: boolean }) {
  const k = kind === 'ghost' ? 'plain' : kind;
  return (
    <button
      type="button"
      className={`btn btn-${k} btn-${size}${block ? ' btn-block' : ''}${className ? ` ${className}` : ''}`}
      disabled={busy || rest.disabled}
      aria-busy={busy}
      {...rest}
    >
      {busy ? <span className="spinner" aria-hidden /> : icon ? <Icon name={icon} size={size === 'sm' ? 17 : 20} /> : null}
      {children}
    </button>
  );
}

export function IconButton({ icon, label, onClick, tone }: { icon: IconName; label: string; onClick: () => void; tone?: 'accent' | 'muted' }) {
  return (
    <button type="button" className={`icon-btn${tone === 'muted' ? ' muted' : ''}`} onClick={onClick} aria-label={label} title={label}>
      <Icon name={icon} size={22} />
    </button>
  );
}

// ------------------------------------------------------------------ page structure

export function PageHeader({ title, subtitle, action }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-head-row">
        <h1 className="large-title">{title}</h1>
        {action ? <div className="page-action">{action}</div> : null}
      </div>
      {subtitle ? <p className="page-sub">{subtitle}</p> : null}
    </header>
  );
}

/** Inset grouped list. Children are usually <Row>s. */
export function Group({
  header,
  footer,
  action,
  children,
  plain,
}: {
  header?: ReactNode;
  footer?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  plain?: boolean;
}) {
  return (
    <section className="group">
      {header || action ? (
        <div className="group-header">
          <h2>{header}</h2>
          {action}
        </div>
      ) : null}
      <div className={plain ? 'group-plain' : 'group-body'}>{children}</div>
      {footer ? <div className="group-footer">{footer}</div> : null}
    </section>
  );
}

/** A padded card inside a group, for free-form content. */
export const Pad = ({ children, center }: { children: ReactNode; center?: boolean }) => (
  <div className={`pad${center ? ' center' : ''}`}>{children}</div>
);

/** Kept for older call sites: a titled group with padded content. */
export function Section({ title, actions, children, footer }: { title: ReactNode; actions?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <Group header={title} action={actions} footer={footer}>
      <Pad>{children}</Pad>
    </Group>
  );
}

export function Row({
  icon,
  tile,
  title,
  subtitle,
  detail,
  chevron,
  href,
  onClick,
  tone,
  disabled,
  children,
  wrap,
}: {
  icon?: IconName;
  tile?: { name: IconName; color: TileColor };
  title: ReactNode;
  subtitle?: ReactNode;
  detail?: ReactNode;
  chevron?: boolean;
  href?: string;
  onClick?: () => void;
  tone?: 'accent' | 'danger';
  disabled?: boolean;
  children?: ReactNode;
  wrap?: boolean;
}) {
  const inner = (
    <>
      {tile ? (
        <IconTile name={tile.name} color={tile.color} />
      ) : icon ? (
        <span className="row-icon">
          <Icon name={icon} />
        </span>
      ) : null}
      <span className="row-main">
        <span className="row-title">{title}</span>
        {subtitle ? <span className="row-sub">{subtitle}</span> : null}
        {children}
      </span>
      {detail !== undefined && detail !== null ? <span className="row-detail">{detail}</span> : null}
      {chevron ? <Icon name="chevronRight" size={16} stroke={2.4} className="row-chev" /> : null}
    </>
  );
  const cls = `row-item${tone ? ` tone-${tone}` : ''}${tile || icon ? ' has-icon' : ''}${wrap ? ' wrap' : ''}`;
  if (href)
    return (
      <a className={`${cls} tappable`} href={href}>
        {inner}
      </a>
    );
  if (onClick)
    return (
      <button type="button" className={`${cls} tappable`} onClick={onClick} disabled={disabled}>
        {inner}
      </button>
    );
  return <div className={cls}>{inner}</div>;
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <span className="switch">
      <input type="checkbox" role="switch" checked={checked} aria-checked={checked} aria-label={label} onChange={(e) => onChange(e.target.checked)} />
      <span className="knob" aria-hidden />
    </span>
  );
}

export function ToggleRow({
  title,
  subtitle,
  checked,
  onChange,
  icon,
  tile,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  icon?: IconName;
  tile?: { name: IconName; color: TileColor };
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children
    <label className={`row-item tappable${tile || icon ? ' has-icon' : ''}`}>
      {tile ? (
        <IconTile name={tile.name} color={tile.color} />
      ) : icon ? (
        <span className="row-icon">
          <Icon name={icon} />
        </span>
      ) : null}
      <span className="row-main">
        <span className="row-title">{title}</span>
        {subtitle ? <span className="row-sub">{subtitle}</span> : null}
      </span>
      <Toggle checked={checked} onChange={onChange} />
    </label>
  );
}

/** One option of a single-choice list; shows a check mark when selected. */
export function ChoiceRow({
  title,
  subtitle,
  selected,
  onSelect,
  tile,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  selected: boolean;
  onSelect: () => void;
  tile?: { name: IconName; color: TileColor };
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: list-row radio (ARIA radio pattern on a button)
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className={`row-item tappable choice-row${tile ? ' has-icon' : ''}${selected ? ' selected' : ''}`}
      onClick={onSelect}
    >
      {tile ? <IconTile name={tile.name} color={tile.color} /> : null}
      <span className="row-main">
        <span className="row-title">{title}</span>
        {subtitle ? <span className="row-sub">{subtitle}</span> : null}
      </span>
      <span className="row-check">{selected ? <Icon name="check" size={20} stroke={2.6} /> : null}</span>
    </button>
  );
}

/** Label on the left, borderless input on the right (iOS form row). */
export function FieldRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children
    <label className="row-item field-row">
      <span className="field-row-label">{label}</span>
      <span className="field-row-input">{children}</span>
    </label>
  );
}

/** Stacked field for standalone forms. */
export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: segmented control (ARIA radio pattern on buttons)
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? 'on' : undefined}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Collapsible group ("Details"), closed by default. */
export function Disclosure({ title, children, open }: { title: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details className="disclosure" {...(open ? { open: true } : {})}>
      <summary>
        <span>{title}</span>
        <Icon name="chevronDown" size={16} stroke={2.4} className="disclosure-chev" />
      </summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}

export function KeyValue({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v], i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows are a fixed list, never reordered
        <div key={i} className="kv-row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

// ------------------------------------------------------------------ feedback

const NOTICE_ICON: Record<'info' | 'warn' | 'error' | 'ok', IconName> = { info: 'info', warn: 'warn', error: 'warn', ok: 'check' };

export function Notice({ tone = 'info', title, children }: { tone?: 'info' | 'warn' | 'error' | 'ok'; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : 'note'}>
      <Icon name={NOTICE_ICON[tone]} size={20} stroke={2} className="notice-icon" />
      <div className="notice-text">
        {title ? <strong className="notice-title">{title}</strong> : null}
        {children ? <div>{children}</div> : null}
      </div>
    </div>
  );
}

export const ErrorNotice = ({ error }: { error: string | null | undefined }) => (error ? <Notice tone="error">{error}</Notice> : null);

export function Badge({
  tone = 'neutral',
  children,
  title,
}: {
  tone?: 'neutral' | 'ok' | 'warn' | 'bad' | 'accent';
  children: ReactNode;
  title?: string;
}) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {children}
    </span>
  );
}

export function Progress({ value, label }: { value?: number; label?: string }) {
  return (
    <div className="progress" role="progressbar" aria-valuenow={value === undefined ? undefined : Math.round(value * 100)} aria-label={label}>
      {label ? (
        <span className="progress-label">
          {value === undefined ? <span className="spinner" aria-hidden /> : null}
          {label}
        </span>
      ) : null}
      {value !== undefined ? (
        <span className="progress-track">
          <span className="progress-bar" style={{ width: `${Math.max(2, value * 100)}%` }} />
        </span>
      ) : null}
    </div>
  );
}

export function EmptyState({ icon, title, text, action }: { icon: IconName; title: ReactNode; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={56} stroke={1.3} />
      <h2>{title}</h2>
      {text ? <p>{text}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

export function CopyText({ value, display, mono = true }: { value: string; display?: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="copy">
      <span className={mono ? 'mono' : undefined} title={value}>
        {display ?? value}
      </span>
      <button
        type="button"
        className="copy-btn"
        onClick={async (e) => {
          e.preventDefault();
          await navigator.clipboard?.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
        aria-label={copied ? 'Copied' : 'Copy'}
        title="Copy"
      >
        {copied ? <Icon name="check" size={17} stroke={2.4} /> : <Icon name="copy" size={17} />}
      </button>
    </span>
  );
}

// ------------------------------------------------------------------ files

/** Drag & drop or click to pick files. */
export function DropZone({
  onFiles,
  multiple = true,
  accept,
  label,
  compact,
  tile,
}: {
  onFiles: (files: File[]) => void;
  multiple?: boolean;
  accept?: string;
  label: ReactNode;
  compact?: boolean;
  tile?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <button
      type="button"
      className={`drop${over ? ' over' : ''}${compact ? ' compact' : ''}${tile ? ' tile-drop' : ''}`}
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length) onFiles(multiple ? files : files.slice(0, 1));
      }}
    >
      <input
        ref={input}
        type="file"
        hidden
        multiple={multiple}
        {...(accept ? { accept } : {})}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
      {label}
    </button>
  );
}

/** Opens the system file picker from any trigger. */
export function useFilePicker(onFiles: (files: File[]) => void, opts: { multiple?: boolean; accept?: string } = {}) {
  return () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = opts.multiple ?? true;
    if (opts.accept) input.accept = opts.accept;
    input.onchange = () => {
      const files = Array.from(input.files ?? []);
      if (files.length) onFiles(files);
    };
    input.click();
  };
}

// ------------------------------------------------------------------ modals

function useEscape(onClose: () => void) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);
}

/** Modal sheet: bottom sheet on phones, centred card on larger screens. */
export function Sheet({
  title,
  onClose,
  left,
  right,
  children,
}: {
  title: ReactNode;
  onClose: () => void;
  left?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  useEscape(onClose);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-outside to close; Escape and the Close button cover keyboard users
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby={id}>
        <div className="sheet-head">
          <span className="sheet-left">{left ?? null}</span>
          <h2 id={id}>{title}</h2>
          <span className="sheet-right">
            {right ?? (
              <button type="button" className="sheet-close" onClick={onClose} aria-label="Close">
                <Icon name="x" size={16} stroke={2.6} />
              </button>
            )}
          </span>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

/**
 * Confirmation as an action sheet. By default the trigger is a button; pass `render` to use
 * any element (for example a list row).
 */
export function Confirm({
  children,
  confirmLabel,
  onConfirm,
  danger,
  busy,
  render,
}: {
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  danger?: boolean;
  busy?: boolean;
  render?: (open: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      {render ? (
        render(() => setOpen(true))
      ) : (
        <Button kind={danger ? 'danger' : 'secondary'} onClick={() => setOpen(true)} busy={!!busy}>
          {confirmLabel}
        </Button>
      )}
      {open ? (
        <ActionSheet
          message={children}
          confirmLabel={confirmLabel}
          danger={!!danger}
          onConfirm={() => {
            close();
            onConfirm();
          }}
          onCancel={close}
        />
      ) : null}
    </>
  );
}

function ActionSheet({
  message,
  confirmLabel,
  danger,
  onConfirm,
  onCancel,
}: {
  message: ReactNode;
  confirmLabel: string;
  danger: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEscape(onCancel);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-outside to cancel; Escape and the Cancel button cover keyboard users
    <div className="backdrop action-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="action-sheet" role="alertdialog" aria-modal="true">
        <div className="action-group">
          <div className="action-msg">{message}</div>
          <button type="button" className={`action-btn${danger ? ' destructive' : ''}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
        <button type="button" className="action-btn action-cancel" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
