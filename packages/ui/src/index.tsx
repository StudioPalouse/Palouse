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
  services:
    "M2.5 6h11v6.500a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1ZM5.500 6V3.500a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V6M2.500 9.500h11",
  vendors:
    "M3.500 13.500v-10a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v10M2 13.500h12M6 5.500h1M9 5.500h1M6 8h1M9 8h1M7 13.500v-2.500h2v2.500",
  "use-cases":
    "M5.500 8.300 7.200 10l3.500-4M3.500 2.500h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z",
  artifacts: "M8 2l5.500 3v6L8 14l-5.500-3V5ZM2.500 5 8 8l5.500-3M8 8v6",
  incidents: "M8 2 14 13H2ZM8 6.500v3M8 11.400v.100",
  findings: "M8 2 13 3.800V8c0 3-2 5-5 6-3-1-5-3-5-6V3.800ZM8 5.300v3M8 10.900v.100",
  members: "M8 7.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM3 13.500c.500-2.500 2.500-4 5-4s4.500 1.500 5 4",
  approvals: "M2.500 8.500 6 12l7.500-8",
  requests: "M2.500 3h11v7.500h-6L4.500 13.500v-3h-2ZM5.500 6h5M5.500 8h3",
  "ai-tools":
    "M8 2.500 9.300 6.700 13.500 8 9.300 9.300 8 13.500 6.700 9.300 2.500 8 6.700 6.700ZM12.800 2v2.400M11.600 3.200H14",
  activity: "M3 3.500h10M3 8h10M3 12.500h6",
  account:
    "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM8 8.200a1.700 1.700 0 1 0 0-3.400 1.700 1.700 0 0 0 0 3.400ZM4.800 12.200c.500-1.400 1.700-2 3.200-2s2.700.600 3.200 2",
  bell: "M8 2a4 4 0 0 1 4 4c0 3.200.600 4.200 1.500 5h-11C3.400 10.200 4 9.200 4 6a4 4 0 0 1 4-4ZM6.500 13.500a1.700 1.700 0 0 0 3 0",
  policies:
    "M4 2h8a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1ZM5.500 5.500h5M5.500 8h5M5.500 10.500h3",
  rules: "M8 2 13 3.800V8c0 3-2 5-5 6-3-1-5-3-5-6V3.800ZM5.700 8l1.600 1.600 3-3.200",
  design: "M3 2.500h4v11H3ZM5 11.300v.010M7 6.200 9.800 3.400l2.800 2.800L7 11.800M10.300 8.500H13.500v5H7",
  home: "M2.500 7.500 8 2.500l5.500 5M4 6.500v7h8v-7M6.700 13.500V9.700h2.600v3.800",
  people:
    "M6 7.500a2.300 2.300 0 1 0 0-4.600 2.300 2.300 0 0 0 0 4.600ZM1.800 13.300c.400-2.300 2-3.600 4.200-3.600s3.800 1.300 4.200 3.600M10.600 3.200a2.300 2.300 0 0 1 0 4.200M11.800 9.900c1.300.500 2.100 1.700 2.400 3.400",
  teams: "M6 2.500h4v3H6ZM2 10.500h4v3H2ZM10 10.500h4v3h-4ZM8 5.500V8M4 10.500V8h8v2.500",
  more: "M3.500 7.400a.600.600 0 1 0 0 1.200.600.600 0 0 0 0-1.200ZM8 7.400a.600.600 0 1 0 0 1.200.600.600 0 0 0 0-1.200ZM12.500 7.400a.600.600 0 1 0 0 1.200.600.600 0 0 0 0-1.200Z",
  settings: "M2.500 5h6M11.500 5h2M10 3.500v3M2.500 11h2M7.500 11h6M6 9.500v3",
  sidebar: "M3.500 3h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM6.500 3v10",
  plus: "M8 3v10M3 8h10",
  search: "M7 11.500a4.500 4.500 0 1 0 0-9 4.500 4.500 0 0 0 0 9ZM10.500 10.500l3 3",
  close: "M4 4l8 8M12 4l-8 8",
  back: "M10 3 5 8l5 5",
  down: "M4 6.500 8 10.500l4-4",
  "sign-out": "M6.500 2.500H3v11h3.500M6.500 8H13.500M10.500 5l3 3-3 3",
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
  passed: ["ok", "ok", "Passed"],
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
export function Severity({
  level,
  what,
}: {
  level: Level /** Said after the level, such as "risk". */;
  what?: string;
}) {
  const bars = SEVERITIES.length - SEVERITIES.indexOf(level);
  return (
    <span className={`severity severity-${level} ${what ? "w-auto!" : ""}`}>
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
      {what && ` ${what}`}
    </span>
  );
}

/** "Palouse" in the logo's own lettering, in the color of the text around it. */
export const Wordmark = () => (
  <svg role="img" aria-label="Palouse" viewBox="1 4.3 50.2 9.9" height="18" fill="currentColor">
    <path d="M5.03 4.31L1.02 4.31L1.02 14L2.55 14L2.55 10.58L5.03 10.58C6.93 10.58 8.25 9.31 8.25 7.43C8.25 5.57 6.93 4.31 5.03 4.31ZM4.87 9.28L2.55 9.28L2.55 5.67L4.87 5.67C5.96 5.67 6.68 6.37 6.68 7.46C6.68 8.54 5.96 9.28 4.87 9.28ZM14.70 7.11L14.70 8.11C14.10 7.41 13.22 6.99 12.19 6.99C10.25 6.99 8.82 8.48 8.82 10.56C8.82 12.63 10.25 14.13 12.19 14.13C13.22 14.13 14.10 13.71 14.70 13.01L14.70 14L16.13 14L16.13 7.11ZM12.49 12.88C11.21 12.88 10.29 11.91 10.29 10.56C10.29 9.21 11.21 8.23 12.49 8.23C13.78 8.23 14.70 9.21 14.70 10.56C14.70 11.91 13.78 12.88 12.49 12.88ZM17.89 4.31L17.89 14L19.32 14L19.32 4.31ZM24.36 6.99C22.23 6.99 20.68 8.48 20.68 10.56C20.68 12.63 22.23 14.13 24.36 14.13C26.49 14.13 28.03 12.63 28.03 10.56C28.03 8.48 26.49 6.99 24.36 6.99ZM24.35 8.23C25.63 8.23 26.56 9.21 26.56 10.56C26.56 11.91 25.63 12.88 24.35 12.88C23.07 12.88 22.15 11.91 22.15 10.56C22.15 9.21 23.07 8.23 24.35 8.23ZM35.60 7.11L34.17 7.11L34.17 11.16C34.17 12.24 33.49 12.94 32.45 12.94C31.42 12.94 30.74 12.24 30.74 11.16L30.74 7.11L29.32 7.11L29.32 11.16C29.32 12.92 30.59 14.13 32.47 14.13C34.33 14.13 35.60 12.92 35.60 11.16ZM39.86 6.99C38.25 6.99 37.16 7.81 37.16 9.06C37.16 10.68 38.79 10.99 39.83 11.14C40.61 11.28 41.30 11.40 41.30 12.11C41.30 12.68 40.73 13.06 39.93 13.06C39.07 13.06 38.46 12.63 38.43 11.97L37.03 11.97C37.04 13.24 38.22 14.13 39.89 14.13C41.54 14.13 42.71 13.27 42.71 12.03C42.71 10.37 40.98 10.08 40.00 9.90C39.20 9.74 38.57 9.63 38.57 8.92C38.57 8.40 39.10 8.04 39.83 8.04C40.63 8.04 41.17 8.46 41.20 9.07L42.55 9.07C42.55 7.84 41.43 6.99 39.86 6.99ZM51.10 10.57C51.09 8.48 49.56 6.99 47.43 6.99C45.30 6.99 43.75 8.48 43.75 10.56C43.75 12.63 45.30 14.13 47.43 14.13C49.13 14.13 50.60 13.03 50.99 11.51L49.53 11.51C49.27 12.33 48.43 12.95 47.45 12.95C46.26 12.95 45.35 12.15 45.16 11.00L51.06 11.00C51.09 10.86 51.10 10.71 51.10 10.57ZM47.45 8.16C48.58 8.16 49.49 8.88 49.73 9.90L45.21 9.90C45.46 8.86 46.33 8.16 47.45 8.16Z" />
  </svg>
);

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
    <p role="alert" className="pill-critical rounded-(--radius-control) px-3 py-2 font-medium">
      {children}
    </p>
  );
}
