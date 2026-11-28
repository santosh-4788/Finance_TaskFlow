import clsx from 'clsx';
import { AlertTriangle, CheckCircle2, PlayCircle, Sun } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { CountUp, ProgressRing } from './Motion';

export interface TodayCounts { myDay: number; overdue: number; dueToday: number; doneToday: number; inProgress: number }

/** "Today at a glance" for My Day: how much is done, and clickable chips for what needs attention. */
export function TodayGlance({ c }: { c: TodayCounts }) {
  const nav = useNavigate();
  const total = c.doneToday + c.myDay;
  const chips = [
    { label: 'Overdue', value: c.overdue, icon: AlertTriangle, cls: 'border-danger/30 bg-danger-soft text-danger', to: '/tasks/my-day?overdue=true', hint: 'Do these first' },
    { label: 'Due today', value: c.dueToday, icon: Sun, cls: 'border-warn/30 bg-warn-soft text-warn', to: '/tasks/my-day', hint: 'Before the day ends' },
    { label: 'In progress', value: c.inProgress, icon: PlayCircle, cls: 'border-accent/30 bg-accent-soft text-accent', to: '/tasks/in-progress', hint: 'You have started' },
    { label: 'Done today', value: c.doneToday, icon: CheckCircle2, cls: 'border-ok/30 bg-ok-soft text-ok', to: '/tasks/completed', hint: 'Nice work' },
  ];
  const message = total === 0 ? 'Nothing planned for today. Enjoy the calm.'
    : c.myDay === 0 ? 'All done for today. Great job!'
      : c.overdue ? `${c.overdue} overdue — start with those.`
        : `${c.myDay} to go. You've got this.`;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-4 rounded-[18px] border border-line bg-surface p-4 shadow-card anim-in">
      <div className="flex items-center gap-3">
        <ProgressRing value={c.doneToday} total={total} label={`${c.doneToday} of ${total} done today`} />
        <div>
          <div className="text-sm font-semibold"><CountUp value={c.doneToday} /> of {total} done today</div>
          <div className="text-xs text-muted">{message}</div>
        </div>
      </div>
      <ul className="stagger ml-auto grid w-full grid-cols-2 gap-2 sm:w-auto sm:grid-cols-4">
        {chips.map((x, i) => (
          <li key={x.label} style={{ ['--i' as string]: i }}>
            <button onClick={() => nav(x.to)} title={x.hint}
              className={clsx('lift flex w-full min-w-[7.5rem] items-center gap-2.5 rounded-2xl border px-3 py-2 text-left', x.cls, x.label === 'Overdue' && x.value > 0 && 'pulse-danger')}>
              <x.icon className="size-4 shrink-0" />
              <span className="leading-tight"><span className="block text-lg font-bold"><CountUp value={x.value} /></span><span className="block text-[11px] font-medium opacity-90">{x.label}</span></span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
