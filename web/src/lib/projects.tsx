import clsx from 'clsx';
import {
  BadgeIndianRupee, BadgePercent, Banknote, BarChart3, BookOpenCheck, Briefcase, CalendarCheck, Calculator, ChartPie, Code2, CreditCard, FileSpreadsheet, Folder, FlaskConical, HandCoins, Landmark, Megaphone,
  Palette, PiggyBank, ReceiptText, Rocket, Scale, ShieldCheck, Target, TrendingUp, Users, Vault, Wallet,
} from 'lucide-react';
import type { ProjectLite, ProjectStatus, Status, StatusGroup } from './types';

/** Finance & Accounts icon set (shown in the picker), then the older generic icons (kept so existing projects still render). */
export const FINANCE_ICONS = {
  ledger: { I: BookOpenCheck, label: 'Ledger / books' }, rupee: { I: BadgeIndianRupee, label: 'Revenue / collections' }, invoice: { I: ReceiptText, label: 'Invoices & bills' },
  calculator: { I: Calculator, label: 'Accounting' }, bank: { I: Landmark, label: 'Banking & reconciliation' }, wallet: { I: Wallet, label: 'Payments / payables' },
  tax: { I: BadgePercent, label: 'GST & TDS' }, audit: { I: ShieldCheck, label: 'Audit' }, compliance: { I: Scale, label: 'Compliance / statutory' },
  payroll: { I: HandCoins, label: 'Payroll & reimbursements' }, budget: { I: PiggyBank, label: 'Budgeting' }, cash: { I: Banknote, label: 'Cash & petty cash' },
  card: { I: CreditCard, label: 'Cards & expenses' }, report: { I: ChartPie, label: 'MIS & reporting' }, growth: { I: TrendingUp, label: 'Forecasting' },
  spreadsheet: { I: FileSpreadsheet, label: 'Schedules & workings' }, closing: { I: CalendarCheck, label: 'Month-end close' }, vault: { I: Vault, label: 'Treasury & investments' },
} as const;
const LEGACY_ICONS = { folder: Folder, rocket: Rocket, megaphone: Megaphone, flask: FlaskConical, target: Target, briefcase: Briefcase, code: Code2, palette: Palette, chart: BarChart3, users: Users } as const;
export const PROJECT_ICONS = { ...Object.fromEntries(Object.entries(FINANCE_ICONS).map(([k, v]) => [k, v.I])), ...LEGACY_ICONS } as Record<keyof typeof FINANCE_ICONS | keyof typeof LEGACY_ICONS, typeof Folder>;
export type ProjectIconKey = keyof typeof PROJECT_ICONS;
export const PICKER_ICONS = Object.keys(FINANCE_ICONS) as ProjectIconKey[];
export const iconLabel = (k: string) => (FINANCE_ICONS as Record<string, { label: string }>)[k]?.label ?? k;

// Full class strings so Tailwind can see them.
export const PROJECT_COLORS: Record<string, { label: string; chip: string; bar: string }> = {
  blue: { label: 'Blue', chip: 'pc-blue pc-chip', bar: 'pc-blue pc-bar' },
  green: { label: 'Green', chip: 'pc-green pc-chip', bar: 'pc-green pc-bar' },
  orange: { label: 'Orange', chip: 'pc-orange pc-chip', bar: 'pc-orange pc-bar' },
  red: { label: 'Red', chip: 'pc-red pc-chip', bar: 'pc-red pc-bar' },
  purple: { label: 'Purple', chip: 'pc-purple pc-chip', bar: 'pc-purple pc-bar' },
  pink: { label: 'Pink', chip: 'pc-pink pc-chip', bar: 'pc-pink pc-bar' },
  teal: { label: 'Teal', chip: 'pc-teal pc-chip', bar: 'pc-teal pc-bar' },
  gray: { label: 'Gray', chip: 'pc-gray pc-chip', bar: 'pc-gray pc-bar' },
};

export function ProjectIcon({ p, className = 'size-7' }: { p: Pick<ProjectLite, 'icon' | 'color'>; className?: string }) {
  const I = PROJECT_ICONS[p.icon as ProjectIconKey] ?? Folder;
  return <span className={clsx('inline-flex shrink-0 items-center justify-center rounded-lg', PROJECT_COLORS[p.color]?.chip ?? PROJECT_COLORS.blue.chip, className)} aria-hidden><I className="size-[60%]" /></span>;
}

export const PROJECT_STATUS: Record<ProjectStatus, { label: string; cls: string }> = {
  PLANNING: { label: 'Planning', cls: 'bg-surface-2 text-muted' },
  ACTIVE: { label: 'Active', cls: 'bg-accent-soft text-accent' },
  ON_HOLD: { label: 'On hold', cls: 'bg-warn-soft text-warn' },
  COMPLETED: { label: 'Completed', cls: 'bg-ok-soft text-ok' },
};

export const GROUPS: { id: StatusGroup; label: string; dot: string; cls: string }[] = [
  { id: 'TODO', label: 'To do', dot: 'bg-muted/60', cls: 'bg-surface-2 text-ink' },
  { id: 'IN_PROGRESS', label: 'In progress', dot: 'bg-accent', cls: 'bg-accent-soft text-accent' },
  { id: 'REVIEW', label: 'In review', dot: 'bg-warn', cls: 'bg-warn-soft text-warn' },
  { id: 'DONE', label: 'Done', dot: 'bg-ok', cls: 'bg-ok-soft text-ok' },
  { id: 'CLOSED', label: 'Cancelled', dot: 'bg-muted/30', cls: 'bg-surface-2 text-muted' },
];
export const GROUP = Object.fromEntries(GROUPS.map((g) => [g.id, g])) as Record<StatusGroup, (typeof GROUPS)[number]>;

const TAG_CLS = ['blue', 'green', 'pink', 'gold', 'purple', 'teal', 'orange', 'gray'].map((k) => `pc-${k} pc-chip`);
/** Stable colour per tag name (same tag = same colour everywhere). */
export const tagCls = (t: string) => TAG_CLS[[...t.toLowerCase()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % TAG_CLS.length];

/** Categorical chart slots, fixed order (validated palette; dark steps defined in index.css). */
export const CHART_SLOTS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)', 'var(--chart-7)', 'var(--chart-8)'];

/** Same grouping the server uses (services/projects.ts statusGroup). */
export const groupOf = (s: Status): StatusGroup =>
  s === 'IN_PROGRESS' ? 'IN_PROGRESS' : s === 'PENDING_REVIEW' ? 'REVIEW' : ['COMPLETED', 'APPROVED', 'DISPOSED'].includes(s) ? 'DONE' : ['CANCELLED', 'SKIPPED'].includes(s) ? 'CLOSED' : 'TODO';
