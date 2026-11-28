import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertCircle, AlignLeft, BellRing, CalendarCheck, CheckCircle2, ChevronDown, FolderKanban, Lock, Paperclip, Plus, Repeat, Send, ShieldCheck, SlidersHorizontal, Sparkles, Users, X } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { ReminderEditor, reminderSummary, withDefaults } from './ReminderEditor';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { addDays, ALL_DAY, dateKey, fileSize, fmtDate, PRIORITY, todayKey, timeKey } from '../lib/format';
import { ProjectIcon } from '../lib/projects';
import type { Category, Department, Priority, Project, ProjectTask, Recurrence, Reminders, Settings } from '../lib/types';
import { RecurrenceEditor, recurrencePayload } from './RecurrenceEditor';
import { RichEditor } from './RichEditor';
import { Button, Field, Input, Modal, Select, Spinner, Toggle, useUi } from './ui';
import { UserPicker } from './UserPicker';

const defaultRecurrence = (): Recurrence => ({
  frequency: 'DAILY', interval: 1, byWeekday: [], monthMode: 'day', monthDay: new Date().getDate(), monthDays: [], monthNth: 1, monthWeekday: 1, yearMonth: new Date().getMonth() + 1, yearDay: new Date().getDate(),
  startDate: todayKey(), endDate: '', maxOccurrences: '', startTime: '09:00', endTime: '10:00',
});

interface FormState {
  title: string; description: string; assigneeIds: number[]; priority: Priority; type: 'ONE_TIME' | 'RECURRING';
  startDate: string; startTime: string; dueDate: string; dueTime: string; rec: Recurrence;
  departmentId: string; teamId: string; categoryId: string; tags: string; estimate: string;
  instructions: string; expectedOutcome: string; remarks: string;
  requiresApproval: boolean; evidenceRequired: boolean; assignmentMode: 'INDEPENDENT' | 'SHARED';
  rem: Reminders;
  projectId: string; parentId: string;
}


export function TaskForm({ onClose, draftId, initialTitle = '', initialAssignees = [], initialProjectId, initialParentId }: { onClose: () => void; draftId?: number; initialTitle?: string; initialAssignees?: number[]; initialProjectId?: number; initialParentId?: number }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useUi();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<{ settings: Settings }>('/settings'), staleTime: 300_000 });
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<{ departments: Department[] }>('/org/departments'), staleTime: 300_000 });
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api<{ categories: Category[] }>('/org/categories'), staleTime: 300_000 });
  const projects = useQuery({ queryKey: ['projects', 'contributable'], queryFn: () => api<{ projects: Project[] }>('/projects?contributable=true'), staleTime: 60_000 });
  const draft = useQuery({ queryKey: ['draft', draftId], queryFn: () => api<{ task: any }>(`/tasks/${draftId}`), enabled: !!draftId });

  const [f, setF] = useState<FormState | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const { canCreateProject } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => (s ? { ...s, [k]: v } : s));

  // Initialise once settings (and the draft, if editing) have loaded.
  useEffect(() => {
    if (f || !settings.data || (draftId && !draft.data)) return;
    const s = settings.data.settings;
    const base: FormState = {
      title: initialTitle, description: '', assigneeIds: initialAssignees, priority: 'MEDIUM', type: 'ONE_TIME',
      startDate: todayKey(), startTime: '09:00', dueDate: todayKey(), dueTime: '18:00', rec: defaultRecurrence(),
      departmentId: '', teamId: '', categoryId: '', tags: '', estimate: '', instructions: '', expectedOutcome: '', remarks: '',
      requiresApproval: s.defaultRequiresApproval, evidenceRequired: false, assignmentMode: s.defaultAssignmentMode,
      rem: withDefaults(s.defaultReminders),
      projectId: initialProjectId ? String(initialProjectId) : '', parentId: initialParentId ? String(initialParentId) : '',
    };
    const t = draft.data?.task;
    if (t) {
      const r = t.reminders ?? {};
      Object.assign(base, {
        title: t.title, description: t.description, assigneeIds: t.assignees.map((a: any) => a.userId), priority: t.priority, type: t.type,
        departmentId: t.departmentId ? String(t.departmentId) : '', teamId: t.teamId ? String(t.teamId) : '', categoryId: t.categoryId ? String(t.categoryId) : '',
        tags: (t.tags ?? []).join(', '), estimate: t.estimatedMinutes ? String(t.estimatedMinutes) : '', instructions: t.instructions, expectedOutcome: t.expectedOutcome, remarks: t.remarks,
        requiresApproval: t.requiresApproval, evidenceRequired: t.evidenceRequired, assignmentMode: t.assignmentMode,
        rem: withDefaults({ ...base.rem, ...r }),
        projectId: t.projectId ? String(t.projectId) : '', parentId: t.parentId ? String(t.parentId) : '',
      });
      if (t.startAt) { base.startDate = dateKey(t.startAt); base.startTime = timeKey(t.startAt); }
      if (t.dueAt) { base.dueDate = dateKey(t.dueAt); base.dueTime = timeKey(t.dueAt); }
      if (t.series) {
        const s2 = t.series;
        base.rec = {
          ...defaultRecurrence(),
          // A monthly rule every 6/12... months is shown as half-yearly, every 3/9... months as quarterly.
          ...(s2.frequency === 'MONTHLY' && s2.interval % 6 === 0 ? { frequency: 'HALF_YEARLY' as const, interval: s2.interval / 6 }
            : s2.frequency === 'MONTHLY' && s2.interval % 3 === 0 ? { frequency: 'QUARTERLY' as const, interval: s2.interval / 3 }
            : { frequency: s2.frequency, interval: s2.interval }),
          byWeekday: s2.byWeekday ?? [], monthMode: s2.monthDays?.length ? 'days' : s2.monthNth != null ? 'relative' : 'day', monthDay: s2.monthDay ?? 1, monthDays: s2.monthDays ?? [],
          monthNth: s2.monthNth ?? 1, monthWeekday: s2.monthWeekday ?? 1, yearMonth: s2.yearMonth ?? 1, yearDay: s2.yearDay ?? 1, startDate: s2.startDate, endDate: s2.endDate ?? '',
          maxOccurrences: s2.maxOccurrences ? String(s2.maxOccurrences) : '', startTime: s2.startTime, endTime: s2.endTime,
        };
      }
      setMore(true);
    }
    setF(base);
  }, [settings.data, draft.data, draftId, f, initialTitle, initialAssignees]);

  // Only one project this person can add to? Pick it for them.
  useEffect(() => {
    const list = (projects.data?.projects ?? []).filter((p) => !p.archived && p.canContribute);
    if (f && !f.projectId && list.length === 1) setF({ ...f, projectId: String(list[0].id) });
  }, [projects.data, f]);

  // Possible parents: top-level tasks of the chosen project that this user assigned.
  const parents = useQuery({
    queryKey: ['project-tasks', Number(f?.projectId), 'parents'],
    queryFn: () => api<{ items: ProjectTask[] }>(`/projects/tasks?projectId=${f!.projectId}`),
    enabled: !!f?.projectId,
    staleTime: 30_000,
  });
  const parentOptions = useMemo(() => [...new Map((parents.data?.items ?? []).filter((i) => i.parentTaskId == null && i.actions.includes('edit') && i.taskId !== draftId).map((i) => [i.taskId, i.title])).entries()], [parents.data, draftId]);


  const save = useMutation({
    mutationFn: async (saveAs: 'draft' | 'assign') => {
      const s = f!;
      const body: any = {
        title: s.title, description: s.description, instructions: s.instructions, expectedOutcome: s.expectedOutcome, remarks: s.remarks, assigneeIds: s.assigneeIds,
        departmentId: s.departmentId ? Number(s.departmentId) : null, teamId: s.teamId ? Number(s.teamId) : null, categoryId: s.categoryId ? Number(s.categoryId) : null,
        tags: s.tags.split(',').map((x) => x.trim()).filter(Boolean), priority: s.priority, type: s.type, estimatedMinutes: s.estimate ? Number(s.estimate) : null,
        evidenceRequired: s.evidenceRequired, requiresApproval: s.requiresApproval, assignmentMode: s.assignmentMode,
        reminders: { ...s.rem, customAt: s.type === 'ONE_TIME' ? s.rem.customAt : [] }, saveAs,
        projectId: s.projectId ? Number(s.projectId) : null, parentId: s.projectId && s.parentId ? Number(s.parentId) : null,
      };
      // Date-only: the task is open from the start of its start day until the end of its due day.
      if (s.type === 'ONE_TIME') Object.assign(body, { startDate: s.startDate || null, startTime: s.startDate ? ALL_DAY.startTime : null, dueDate: s.dueDate || null, dueTime: s.dueDate ? ALL_DAY.endTime : null });
      else body.recurrence = recurrencePayload(s.rec);
      const res = draftId ? await api<any>(`/tasks/${draftId}`, { method: 'PUT', body }).then((r) => ({ ...r, state: saveAs === 'assign' ? 'ACTIVE' : 'DRAFT' })) : await api<any>('/tasks', { body });
      for (const file of files) {
        const fd = new FormData();
        fd.append('file', file);
        await api(`/tasks/${res.taskId}/attachments`, { form: fd });
      }
      return res as { taskId: number; code: string; state: string; firstInstanceCodes?: string[] };
    },
    onSuccess: (r) => {
      qc.invalidateQueries();
      toast.success(r.state === 'ACTIVE' ? `Task ${r.code} assigned` : `Draft ${r.code} saved`);
      onClose();
    },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Could not save the task'),
  });

  if (!f) return <Modal title="New task" onClose={onClose}><div className="flex justify-center py-10"><Spinner /></div></Modal>;

  const busy = save.isPending;
  const projectList = (projects.data?.projects ?? []).filter((p) => !p.archived && p.canContribute);
  const chosenProject = projectList.find((p) => String(p.id) === f.projectId) ?? null;
  const locked = !!initialProjectId && !!chosenProject;
  const multi = settings.data?.settings.allowMultiAssign !== false;

  // Who approves when "Through review" is chosen: Team Member -> Team Leader(s); Team Leader -> Team Manager (owner).
  const leads = chosenProject?.members.filter((m) => m.role === 'LEAD') ?? [];
  const roleOf = (uid: number) => (chosenProject?.owner.id === uid ? 'OWNER' : chosenProject?.members.find((m) => m.id === uid)?.role ?? 'MEMBER');
  const approverText = (() => {
    if (!chosenProject) return 'The next level up approves';
    const tm = `Team Manager · ${chosenProject.owner.name}`;
    const tl = leads.length ? `Team Leader · ${leads.map((l) => l.name).join(', ')}` : tm;
    if (!f.assigneeIds.length) return leads.length ? 'Members → Team Leader, Team Leaders → Team Manager' : tm;
    const roles = new Set(f.assigneeIds.map(roleOf));
    if (roles.size === 1 && roles.has('OWNER')) return 'No review needed — you own this project';
    if (roles.has('MEMBER') && (roles.has('LEAD') || roles.has('OWNER'))) return 'Members → Team Leader, Team Leaders → Team Manager';
    return roles.has('MEMBER') ? tl : tm;
  })();

  const submit = (saveAs: 'draft' | 'assign') => {
    setErr(null);
    if (!f.title.trim()) return setErr('Give the task a title');
    if (!f.projectId) return setErr('Choose the project this task belongs to');
    if (saveAs === 'assign' && !f.assigneeIds.length) return setErr('Choose at least one person to assign this task to');
    if (saveAs === 'assign' && f.type === 'ONE_TIME' && !f.dueDate) return setErr('Pick a due date');
    save.mutate(saveAs);
  };
  const pickProject = (pid: string) => setF({ ...f, projectId: pid, parentId: '', assigneeIds: [] });
  const summary = [
    chosenProject?.name ?? 'No project',
    f.assigneeIds.length ? `${f.assigneeIds.length} ${f.assigneeIds.length === 1 ? 'person' : 'people'}` : 'Unassigned',
    f.type === 'ONE_TIME' ? (f.dueDate ? `Due ${fmtDate(f.dueDate + 'T12:00:00Z')}` : 'No due date') : 'Recurring',
    f.requiresApproval ? 'Review' : 'Direct',
  ].join(' · ');

  // No project to add to: explain, and let a Team Manager create one.
  if (!draftId && projects.isSuccess && !projectList.length) {
    return (
      <Modal title="New task" onClose={onClose} footer={<><Button onClick={onClose}>Close</Button>{canCreateProject && <Button variant="primary" onClick={() => { onClose(); navigate('/projects?new=1'); }}><Plus className="size-4" />Create a project</Button>}</>}>
        <div className="flex flex-col items-center gap-2 py-6 text-center">
          <span className="inline-flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent"><FolderKanban className="size-6" /></span>
          <p className="font-semibold">Tasks live inside projects</p>
          <p className="max-w-sm text-sm text-muted">{canCreateProject ? 'Create a project and add your team to it, then add tasks from the project.' : 'Only a project’s Team Manager or Team Leaders can add tasks. Ask your Team Manager to make you a Team Leader on a project.'}</p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      wide
      title={<span className="flex items-center gap-2.5"><span className="inline-flex size-8 items-center justify-center rounded-full bg-accent-soft text-accent"><Sparkles className="size-4" /></span>{draftId ? 'Edit draft' : 'New task'}</span>}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          <p className="mr-auto hidden min-w-0 truncate text-xs text-muted sm:block" aria-live="polite">{summary}</p>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => submit('draft')} disabled={busy}>Save draft</Button>
          <Button variant="primary" loading={busy} onClick={() => submit('assign')}><Send className="size-4" />Assign task</Button>
        </div>
      }
    >
      <form onSubmit={(e) => { e.preventDefault(); submit('assign'); }} className="space-y-4">
        {err && <div role="alert" className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger"><AlertCircle className="mt-0.5 size-4 shrink-0" />{err}</div>}

        {/* Project + title */}
        <div className="space-y-2">
          {locked ? (
            <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-line bg-surface-2/60 py-1 pl-1 pr-3 text-xs">
              <ProjectIcon p={chosenProject!} className="size-6" />
              <span className="text-muted">Adding to</span><span className="truncate font-semibold">{chosenProject!.name}</span>
              <Lock className="size-3 text-muted" aria-label="Fixed project" />
            </div>
          ) : (
            <div className="flex items-center gap-2">
              {chosenProject ? <ProjectIcon p={chosenProject} className="size-8" /> : <span className="inline-flex size-8 items-center justify-center rounded-lg bg-surface-2 text-muted"><FolderKanban className="size-4" /></span>}
              <Select aria-label="Project" value={f.projectId} onChange={(e) => pickProject(e.target.value)} className="!h-9 !w-auto min-w-[12rem] max-w-full font-medium">
                <option value="">Choose a project…</option>
                {projectList.map((p) => <option key={p.id} value={p.id}>{p.name}{p.myRole === 'LEAD' ? ' (Team Leader)' : ''}</option>)}
              </Select>
              {projects.isLoading && <Spinner className="size-4" />}
            </div>
          )}
          <label htmlFor="tf-title" className="sr-only">Task title</label>
          <input id="tf-title" data-autofocus style={{ outline: 'none' }} value={f.title} maxLength={200} onChange={(e) => set('title', e.target.value)} placeholder="What needs to be done?"
            className="w-full border-0 border-b-2 border-line bg-transparent px-0 pb-1.5 text-xl font-semibold tracking-tight text-ink transition-colors placeholder:font-medium placeholder:text-muted/60 focus:border-accent" />
        </div>

        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_16.5rem]">
          {/* Main column */}
          <div className="min-w-0 space-y-4">
            <Field label={<span className="inline-flex items-center gap-1.5"><Users className="size-3.5 text-accent" />Assign to</span>}
              hint={!f.projectId ? 'Choose a project first' : f.assigneeIds.length > 1 ? 'Each person gets their own copy unless you make it shared.' : undefined}>
              {(id) => f.projectId
                ? <UserPicker key={f.projectId} id={id} value={f.assigneeIds} onChange={(v) => set('assigneeIds', v)} multi={multi} projectId={Number(f.projectId)} placeholder="Search your team…" />
                : <Input id={id} disabled placeholder="Choose a project first" />}
            </Field>

            {f.type === 'RECURRING' && <RecurrenceEditor value={f.rec} onChange={(r) => set('rec', r)} />}

            <Field label={<span className="inline-flex items-center gap-1.5"><AlignLeft className="size-3.5 text-accent" />Description <span className="font-normal text-muted">(optional)</span></span>}>
              {() => <RichEditor label="Description" value={f.description} onChange={(v) => set('description', v)} placeholder="Details, context or links…" />}
            </Field>

            <div className="rounded-xl border border-line">
              <button type="button" onClick={() => setMore(!more)} aria-expanded={more} className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-sm">
                <SlidersHorizontal className="size-4 text-accent" /><span className="font-medium">More details</span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted">Instructions, files, reminders{files.length ? ` · ${files.length} file${files.length === 1 ? '' : 's'}` : ''}</span>
                <ChevronDown className={clsx('size-4 text-muted transition-transform', more && 'rotate-180')} />
              </button>
              {more && (
                <div className="space-y-4 border-t border-line p-3.5 anim-in">
                  <Field label="Instructions">{() => <RichEditor label="Instructions" value={f.instructions} onChange={(v) => set('instructions', v)} placeholder="Step-by-step guidance for the assignee" />}</Field>
                  <Field label="Expected outcome">{() => <RichEditor label="Expected outcome" value={f.expectedOutcome} onChange={(v) => set('expectedOutcome', v)} placeholder="What does ‘done’ look like?" />}</Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {parentOptions.length > 0 && (
                      <Field label="Sub-task of">{(id) => <Select id={id} value={f.parentId} onChange={(e) => set('parentId', e.target.value)}><option value="">— Top-level task</option>{parentOptions.map(([tid, title]) => <option key={tid} value={tid}>{title}</option>)}</Select>}</Field>
                    )}
                    <Field label="Category">{(id) => <Select id={id} value={f.categoryId} onChange={(e) => set('categoryId', e.target.value)}><option value="">—</option>{cats.data?.categories.filter((c) => c.isActive).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>}</Field>
                    <Field label="Department">{(id) => <Select id={id} value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value, teamId: '' })}><option value="">—</option>{depts.data?.departments.filter((d) => d.isActive).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>}</Field>
                    <Field label="Estimate (minutes)">{(id) => <Input id={id} type="number" min={1} value={f.estimate} onChange={(e) => set('estimate', e.target.value)} />}</Field>
                  </div>
                  <div>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium"><BellRing className="size-3.5 text-accent" />Reminders <span className="min-w-0 truncate font-normal text-muted">· {reminderSummary(f.rem)}</span></div>
                    <ReminderEditor value={f.rem} onChange={(r) => set('rem', r)} allowCustom={f.type === 'ONE_TIME'} />
                  </div>
                  <div>
                    <div className="mb-1.5 text-[13px] font-medium">Attachments</div>
                    <input ref={fileRef} type="file" multiple hidden onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])]); e.target.value = ''; }} />
                    <button type="button" onClick={() => fileRef.current?.click()}
                      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); setFiles([...files, ...Array.from(e.dataTransfer.files)]); }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line px-4 py-3 text-sm text-muted transition-colors hover:border-accent/60 hover:bg-surface-2">
                      <Paperclip className="size-4 text-accent" /><span><span className="font-medium text-ink">Add files</span> or drop them here · up to 10 MB each</span>
                    </button>
                    {!!files.length && (
                      <ul className="mt-2 space-y-1">
                        {files.map((file, i) => (
                          <li key={i} className="flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-1.5 text-sm">
                            <Paperclip className="size-3.5 text-muted" /><span className="flex-1 truncate">{file.name}</span><span className="text-xs text-muted">{fileSize(file.size)}</span>
                            <button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><X className="size-4 text-muted hover:text-ink" /></button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Side panel */}
          <aside className="space-y-4 rounded-2xl border border-line bg-surface-2/40 p-3.5">
            <PanelBlock label="Priority">
              <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Priority">
                {(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const).map((p) => (
                  <button key={p} type="button" role="radio" aria-checked={f.priority === p} onClick={() => set('priority', p)}
                    className={clsx('inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border text-xs font-semibold transition-all', f.priority === p ? clsx(PRIORITY[p].cls, 'border-current') : 'border-line bg-surface text-muted hover:text-ink')}>
                    <span className={clsx('size-1.5 rounded-full', PRIORITY[p].dot)} />{PRIORITY[p].label}
                  </button>
                ))}
              </div>
            </PanelBlock>

            <PanelBlock label="Schedule">
              <div className="mb-2 grid grid-cols-2 rounded-lg border border-line bg-surface p-0.5" role="radiogroup" aria-label="Task type">
                {(['ONE_TIME', 'RECURRING'] as const).map((t) => (
                  <button key={t} type="button" role="radio" aria-checked={f.type === t} onClick={() => set('type', t)}
                    className={clsx('inline-flex h-7 items-center justify-center gap-1 rounded-md text-xs font-semibold transition-colors', f.type === t ? 'bg-accent text-accent-ink shadow-sm' : 'text-muted hover:text-ink')}>
                    {t === 'ONE_TIME' ? <><CalendarCheck className="size-3.5" />One-time</> : <><Repeat className="size-3.5" />Recurring</>}
                  </button>
                ))}
              </div>
              {f.type === 'ONE_TIME' ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <Field label={<span className="text-xs text-muted">Start</span>}>{(id) => <Input id={id} type="date" value={f.startDate} onChange={(e) => set('startDate', e.target.value)} className="!h-9 !px-2 text-xs" />}</Field>
                    <Field label={<span className="text-xs text-muted">Due *</span>}>{(id) => <Input id={id} type="date" min={f.startDate} value={f.dueDate} onChange={(e) => set('dueDate', e.target.value)} className="!h-9 !px-2 text-xs" />}</Field>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {[{ l: 'Today', d: todayKey() }, { l: 'Tomorrow', d: addDays(todayKey(), 1) }, { l: '+1 week', d: addDays(todayKey(), 7) }, { l: '+2 weeks', d: addDays(todayKey(), 14) }].map((q) => (
                      <button key={q.l} type="button" onClick={() => setF({ ...f, dueDate: q.d, startDate: f.startDate > q.d ? q.d : f.startDate })}
                        className={clsx('rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors', f.dueDate === q.d ? 'border-accent bg-accent-soft text-accent' : 'border-line text-muted hover:bg-surface hover:text-ink')}>{q.l}</button>
                    ))}
                  </div>
                </div>
              ) : <p className="text-xs text-muted">Set the repeat pattern on the left.</p>}
            </PanelBlock>

            <PanelBlock label="How is it completed?">
              <div className="space-y-1.5" role="radiogroup" aria-label="Completion workflow">
                <CompletionOption active={!f.requiresApproval} onClick={() => set('requiresApproval', false)} icon={<CheckCircle2 className="size-4" />} title="Direct completion" hint="The assignee closes it — no approval" />
                <CompletionOption active={f.requiresApproval} onClick={() => set('requiresApproval', true)} icon={<ShieldCheck className="size-4" />} title="Through review" hint={approverText} />
              </div>
            </PanelBlock>

            <div className="space-y-0.5 border-t border-line pt-2">
              <Toggle checked={f.evidenceRequired} onChange={(v) => set('evidenceRequired', v)} label={<span className="text-xs font-medium">Evidence file required</span>} />
              {f.assigneeIds.length > 1 && f.type === 'ONE_TIME' && (
                <Toggle checked={f.assignmentMode === 'SHARED'} onChange={(v) => set('assignmentMode', v ? 'SHARED' : 'INDEPENDENT')} label={<span className="text-xs font-medium">Shared — one completion closes it for all</span>} />
              )}
            </div>
          </aside>
        </div>
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}

function PanelBlock({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">{label}</div>
      {children}
    </div>
  );
}

function CompletionOption({ active, onClick, icon, title, hint }: { active: boolean; onClick: () => void; icon: ReactNode; title: string; hint: string }) {
  return (
    <button type="button" role="radio" aria-checked={active} onClick={onClick}
      className={clsx('flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-all', active ? 'border-accent bg-accent-soft ring-1 ring-accent/25' : 'border-line bg-surface hover:border-accent/50')}>
      <span className={clsx('mt-0.5', active ? 'text-accent' : 'text-muted')}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-semibold">{title}</span>
        <span className="block text-[11px] leading-4 text-muted">{hint}</span>
      </span>
    </button>
  );
}
