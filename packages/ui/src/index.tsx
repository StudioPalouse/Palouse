import { type AppStatus, type Severity as Level, SEVERITIES } from "@palouse/schemas";
import {
  type ComponentProps,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useId,
} from "react";

const PATHS = {
  apps: "M2 3.2A1.2 1.2 0 0 1 3.200 2h2.600A1.200 1.200 0 0 1 7 3.200v2.600A1.200 1.200 0 0 1 5.800 7H3.200A1.200 1.200 0 0 1 2 5.800ZM9 3.200A1.200 1.200 0 0 1 10.200 2h2.600A1.200 1.200 0 0 1 14 3.200v2.600A1.200 1.200 0 0 1 12.800 7h-2.600A1.200 1.200 0 0 1 9 5.800ZM2 10.200A1.200 1.200 0 0 1 3.200 9h2.600A1.200 1.200 0 0 1 7 10.200v2.600A1.200 1.200 0 0 1 5.800 14H3.200A1.200 1.200 0 0 1 2 12.800ZM9 10.200A1.200 1.200 0 0 1 10.200 9h2.600a1.200 1.200 0 0 1 1.200 1.200v2.600a1.200 1.200 0 0 1-1.200 1.200h-2.600A1.200 1.200 0 0 1 9 12.800Z",
  systems:
    "M13 4c0 1.100-2.200 2-5 2S3 5.100 3 4s2.200-2 5-2 5 .900 5 2ZM3 4v8c0 1.100 2.200 2 5 2s5-.900 5-2V4M3 8c0 1.100 2.200 2 5 2s5-.900 5-2",
  findings: "M8 2 13 3.800V8c0 3-2 5-5 6-3-1-5-3-5-6V3.800ZM8 5.300v3M8 10.900v.100",
  members: "M8 7.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM3 13.500c.500-2.500 2.500-4 5-4s4.500 1.500 5 4",
  activity: "M3 3.500h10M3 8h10M3 12.500h6",
  account:
    "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM8 8.200a1.700 1.700 0 1 0 0-3.400 1.700 1.700 0 0 0 0 3.400ZM4.800 12.200c.500-1.400 1.700-2 3.200-2s2.700.600 3.200 2",
  bell: "M8 2a4 4 0 0 1 4 4c0 3.200.600 4.200 1.500 5h-11C3.400 10.200 4 9.200 4 6a4 4 0 0 1 4-4ZM6.500 13.500a1.700 1.700 0 0 0 3 0",
  policies:
    "M4 2h8a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1ZM5.500 5.500h5M5.500 8h5M5.500 10.500h3",
  plus: "M8 3v10M3 8h10",
  search: "M7 11.500a4.500 4.500 0 1 0 0-9 4.500 4.500 0 0 0 0 9ZM10.500 10.500l3 3",
  back: "M10 3 5 8l5 5",
  block: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM5 8h6",
  wait: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM8 4.800V8l2.200 1.600",
  ok: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM5.300 8.300l1.900 1.900 3.500-4",
  none: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12Z",
  warn: "M8 2 14 13H2ZM8 6.500v3M8 11.400v.100",
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={name === "none" ? "2.4 2.6" : undefined}
      className="shrink-0"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

const STATUS: Record<AppStatus, [tone: string, icon: IconName, label: string]> = {
  not_scanned: ["muted", "none", "Not scanned"],
  scanning: ["muted", "wait", "Scanning"],
  blocked: ["critical", "block", "Blocked"],
  needs_review: ["medium", "wait", "Needs review"],
  approved: ["ok", "ok", "Approved"],
  scan_failed: ["critical", "warn", "Scan failed"],
  retired: ["muted", "block", "Retired"],
};
export function Status({ status }: { status: AppStatus }) {
  const [tone, icon, label] = STATUS[status];
  return (
    <span className={`pill pill-${tone}`}>
      <Icon name={icon} size={14} />
      {label}
    </span>
  );
}

const LEVEL: Record<Level, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
/** A word and a number of bars, so it doesn't depend on seeing the color. */
export function Severity({ level }: { level: Level }) {
  const bars = SEVERITIES.length - SEVERITIES.indexOf(level);
  return (
    <span className={`severity severity-${level}`}>
      <svg aria-hidden="true" width="14" height="12" viewBox="0 0 14 12" className="shrink-0">
        {[1, 2, 3, 4].map((n) => (
          <rect
            key={n}
            x={(n - 1) * 3.7}
            y={12 - n * 3}
            width="2.6"
            height={n * 3}
            rx=".6"
            fill="currentColor"
            opacity={n <= bars ? 1 : 0.28}
          />
        ))}
      </svg>
      {LEVEL[level]}
    </span>
  );
}

/** The low rolling field contours behind the glass. */
export function Horizon() {
  return (
    <svg aria-hidden="true" className="horizon" viewBox="0 0 1440 460" preserveAspectRatio="none">
      <path d="M0 0H1440V190C1240 90 1050 210 800 150S330 60 0 200Z" fill="var(--hill1)" />
      <path
        d="M0 120C260 10 480 150 760 90S1230 20 1440 110V300C1200 190 960 330 690 260S240 190 0 320Z"
        fill="var(--hill3)"
        opacity=".75"
      />
      <path d="M0 210C230 110 520 260 820 180S1260 130 1440 220V460H0Z" fill="var(--hill2)" />
    </svg>
  );
}

type FieldProps = { label: string; required?: boolean | undefined; hint?: ReactNode; error?: string | undefined };
/** A label, its control and what's wrong with it, tied together for screen readers. */
function Field({
  label,
  hint,
  error,
  required,
  children,
}: FieldProps & {
  children: (props: { id: string; "aria-describedby": string | undefined; "aria-invalid": boolean }) => ReactNode;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="field">
      <label htmlFor={id} data-required={required || undefined}>
        {label}
      </label>
      {children({ id, "aria-describedby": note ? `${id}-note` : undefined, "aria-invalid": !!error })}
      {note && (
        <p id={`${id}-note`} className={`small font-normal ${error ? "danger" : "muted"}`}>
          {note}
        </p>
      )}
    </div>
  );
}
/** Put this first in a form where only some fields are required, inside an element with the class "marks-required". */
export const RequiredNote = () => (
  <p className="small muted" data-required="">
    You need to fill in the fields marked
  </p>
);

export function TextField({ label, hint, error, required, ...rest }: FieldProps & ComponentProps<"input">) {
  return (
    <Field label={label} hint={hint} error={error} required={required}>
      {(props) => <input className="input" required={required} {...rest} {...props} />}
    </Field>
  );
}
export function TextArea({
  label,
  hint,
  error,
  required,
  ...rest
}: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <Field label={label} hint={hint} error={error} required={required}>
      {(props) => <textarea className="input" required={required} {...rest} {...props} />}
    </Field>
  );
}
export function SelectField({
  label,
  hint,
  error,
  required,
  ...rest
}: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <Field label={label} hint={hint} error={error} required={required}>
      {(props) => <select className="input" required={required} {...rest} {...props} />}
    </Field>
  );
}

/** Where something will be, while it's on its way. */
export const Loading = () => (
  <p role="status" className="muted p-5">
    Loading
  </p>
);

export function Alert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="pill-critical rounded-[9px] px-3 py-2 font-medium">
      {children}
    </p>
  );
}
