import type { Prisma } from '@prisma/client';
import type { Role } from '../lib/enums';
import { prisma, type Db } from '../lib/db';
import { descendantIds } from './hierarchy';

export interface Actor {
  id: number;
  name: string;
  email: string;
  role: Role;
  canAssign: boolean;
  canAssignCrossDept: boolean;
  departmentId: number | null;
  managerId: number | null;
}

type InstRef = { assigneeId: number; task: { createdById: number; projectId?: number | null } };

/** Role inside a project: OWNER = Team Manager (TM), LEAD = Team Leader / co-owner (TL), MEMBER = Team Member (TME). */
export type ProjectRoleName = 'OWNER' | 'LEAD' | 'MEMBER';
interface ProjectScope {
  /** My role in every project I belong to. */
  mine: Map<number, ProjectRoleName>;
  /** For projects I own or lead: everyone's role (owner included). */
  teams: Map<number, Map<number, ProjectRoleName>>;
  /** Manager/Admin (T1) who is only a Team Member of a project: everyone's role there, for assigning work they received. */
  peers: Map<number, Map<number, ProjectRoleName>>;
}
const EMPTY_SCOPE: ProjectScope = { mine: new Map(), teams: new Map(), peers: new Map() };

/**
 * All authorisation decisions live here. Every route and service asks `Access` - never inspects roles ad hoc.
 *
 * Scope model:
 *  - SUPER_ADMIN: everything.
 *  - Everyone else sees ONLY tasks assigned to them and tasks they created. A task is private to its
 *    assigner and its assignee: managers higher up the reporting line do NOT see it unless they created it.
 *    The reporting tree only limits WHO you may assign to (and who you see in people pickers).
 *  - "Authority" over an instance (review / dispose / cancel / reassign / edit) = its creator OR super admin.
 *    The assignee never has authority over their own work unless they also created it (self-assigned).
 *
 * Project hierarchy (on top of the above, for tasks that belong to a project):
 *  - Project owner = Team Manager (TM): sees, edits, reassigns, reviews and deletes every task in the project.
 *  - LEAD = Team Leader / co-owner (TL): sees only their own tasks and their Team Members' tasks; creates tasks; edits,
 *    reassigns and reviews the work of Team Members. A TL's own work is reviewed by the TM. A TL never deletes tasks or the project.
 *  - MEMBER = Team Member (TME): sees only their own tasks; cannot create or assign.
 * Call `init()` (the auth middleware does) so the synchronous helpers know the actor's project roles.
 */
export class Access {
  private desc?: Set<number>;
  private scope?: ProjectScope;
  constructor(public actor: Actor, private db: Db = prisma) {}

  /** Loads the actor's project roles. Safe to call repeatedly. */
  async init(): Promise<this> {
    if (this.scope) return this;
    const me = this.actor.id;
    const [owned, memberships] = await Promise.all([
      this.db.project.findMany({ where: { ownerId: me }, select: { id: true } }),
      this.db.projectMember.findMany({ where: { userId: me }, select: { projectId: true, role: true } }),
    ]);
    const mine = new Map<number, ProjectRoleName>();
    for (const m of memberships) mine.set(m.projectId, m.role);
    for (const p of owned) mine.set(p.id, 'OWNER');
    const managed = [...mine].filter(([, r]) => r !== 'MEMBER').map(([id]) => id);
    const teams = new Map<number, Map<number, ProjectRoleName>>();
    const peers = new Map<number, Map<number, ProjectRoleName>>();
    const memberOf = this.isManagerRole ? [...mine].filter(([, r]) => r === 'MEMBER').map(([id]) => id) : [];
    if (managed.length || memberOf.length) {
      const rows = await this.db.project.findMany({ where: { id: { in: [...managed, ...memberOf] } }, select: { id: true, ownerId: true, members: { select: { userId: true, role: true } } } });
      for (const r of rows) {
        const t = new Map<number, ProjectRoleName>(r.members.map((m) => [m.userId, m.role]));
        t.set(r.ownerId, 'OWNER');
        (managed.includes(r.id) ? teams : peers).set(r.id, t);
      }
    }
    this.scope = { mine, teams, peers };
    return this;
  }
  private get S(): ProjectScope {
    return this.scope ?? EMPTY_SCOPE;
  }

  /** My role in a project (undefined = not part of it). */
  projectRole(projectId: number | null | undefined): ProjectRoleName | undefined {
    return projectId == null ? undefined : this.S.mine.get(projectId);
  }
  /** Someone's role in a project I own or lead (undefined when unknown to me / not in it). */
  roleOf(projectId: number, userId: number): ProjectRoleName | undefined {
    return this.S.teams.get(projectId)?.get(userId) ?? this.S.peers.get(projectId)?.get(userId);
  }
  /** Manager / Admin by account role (T1 in the hierarchy), whatever their role inside a given project. */
  get isManagerRole(): boolean {
    return this.actor.role === 'MANAGER' || this.actor.role === 'ADMIN';
  }
  /**
   * A Manager/Admin's own copy of a task someone else gave them (#14260): they may reassign, edit, cancel, add people
   * to and duplicate it, even in a project where they are only a Team Member. They still never approve their own work.
   */
  receivedByManager(i: InstRef): boolean {
    return this.isManagerRole && i.assigneeId === this.actor.id && i.task.createdById !== this.actor.id;
  }
  ownedProjectIds(): number[] {
    return [...this.S.mine].filter(([, r]) => r === 'OWNER').map(([id]) => id);
  }
  ledProjectIds(): number[] {
    return [...this.S.mine].filter(([, r]) => r === 'LEAD').map(([id]) => id);
  }
  /** Projects in which I may see every task (owned + led). */
  managedProjectIds(): number[] {
    return [...this.S.teams.keys()];
  }
  /** Team Members (MEMBER role) of a project I own or lead. */
  teamMembersOf(projectId: number): number[] {
    return [...(this.S.teams.get(projectId) ?? new Map<number, ProjectRoleName>())].filter(([, r]) => r === 'MEMBER').map(([u]) => u);
  }
  /**
   * Instance rows visible through the hierarchy: the owner (TM) sees every task in the project; a lead (TL) sees only
   * tasks assigned to Team Members of that project (their own tasks are covered by the "assigned to me" rule).
   */
  private hierarchyInstanceWhere(): Prisma.TaskInstanceWhereInput[] {
    const out: Prisma.TaskInstanceWhereInput[] = [];
    const owned = this.ownedProjectIds();
    if (owned.length) out.push({ task: { projectId: { in: owned }, state: { not: 'DRAFT' } } });
    for (const pid of this.ledProjectIds()) {
      const members = this.teamMembersOf(pid);
      if (members.length) out.push({ task: { projectId: pid, state: { not: 'DRAFT' } }, assigneeId: { in: members } });
    }
    return out;
  }
  /** Same idea for task definitions: a lead sees tasks in their project that have at least one Team Member assigned. */
  hierarchyTaskWhere(): Prisma.TaskWhereInput[] {
    const out: Prisma.TaskWhereInput[] = [];
    const owned = this.ownedProjectIds();
    if (owned.length) out.push({ state: { not: 'DRAFT' }, projectId: { in: owned } });
    for (const pid of this.ledProjectIds()) {
      const members = this.teamMembersOf(pid);
      if (members.length) out.push({ state: { not: 'DRAFT' }, projectId: pid, assignees: { some: { userId: { in: members } } } });
    }
    return out;
  }

  /** TM / TL / TME label for the UI. */
  hierarchyRole(): 'TM' | 'TL' | 'TME' {
    if (this.actor.role !== 'EMPLOYEE' || this.ownedProjectIds().length) return 'TM';
    if (this.ledProjectIds().length) return 'TL';
    return 'TME';
  }

  /** Projects are created by Team Managers (managers, admins, super admins) - never by employees. */
  canCreateProjects(): boolean {
    return this.actor.role !== 'EMPLOYEE';
  }
  /** Owner (TM) or lead (TL) of the project, or super admin. */
  canCreateTasksIn(projectId: number): boolean {
    const r = this.projectRole(projectId);
    return this.isSuper || r === 'OWNER' || r === 'LEAD' || (r === 'MEMBER' && this.isManagerRole);
  }
  /** Inside a project the owner may assign to anyone in it; a lead to Team Members (and themself). */
  canAssignInProject(projectId: number, userId: number): boolean {
    if (this.isSuper) return true;
    const mine = this.projectRole(projectId);
    const theirs = this.roleOf(projectId, userId);
    if (mine === 'OWNER') return !!theirs;
    if (mine === 'LEAD') return userId === this.actor.id || theirs === 'MEMBER';
    if (mine === 'MEMBER' && this.isManagerRole) return !!theirs; // T1 working inside someone else's project
    return false;
  }
  /** Assignment check that follows the project hierarchy when the task belongs to a project. */
  async canAssignToFor(target: { id: number; departmentId: number | null; isActive: boolean }, projectId: number | null | undefined): Promise<boolean> {
    await this.init();
    if (projectId == null) return this.canAssignTo(target);
    return target.isActive && this.canAssignInProject(projectId, target.id);
  }

  /** Synchronous authority check (needs init): creator, super admin, project owner, or a lead over a Team Member's task. */
  authoritySync(i: InstRef, viaReceipt = true): boolean {
    if (this.isSuper || i.task.createdById === this.actor.id) return true;
    if (viaReceipt && this.receivedByManager(i)) return true;
    const pid = i.task.projectId;
    if (pid == null) return false;
    const mine = this.projectRole(pid);
    if (mine === 'OWNER') return true;
    if (mine === 'LEAD') {
      const theirs = this.roleOf(pid, i.assigneeId);
      return i.assigneeId !== this.actor.id && theirs !== 'LEAD' && theirs !== 'OWNER';
    }
    return false;
  }
  /**
   * Task-level (definition) management: creator, super admin, the project owner, or a lead when the task is assigned to
   * at least one of their Team Members. Drafts stay private to their creator.
   */
  canManageTask(t: { createdById: number; projectId?: number | null; state?: string; assignees?: { userId: number }[] }): boolean {
    if (this.isSuper || t.createdById === this.actor.id) return true;
    if (t.state === 'DRAFT') return false;
    if (this.isManagerRole && t.assignees?.some((a) => a.userId === this.actor.id)) return true;
    const r = this.projectRole(t.projectId);
    if (r === 'OWNER') return true;
    if (r === 'LEAD' && t.projectId != null) {
      const members = new Set(this.teamMembersOf(t.projectId));
      return !!t.assignees?.some((a) => members.has(a.userId));
    }
    return false;
  }
  /** Hard delete: super admin, the project owner (TM), or a manager who created a task outside any project. Never a TL / TME. */
  canDeleteTask(t: { createdById: number; projectId?: number | null; assignees?: { userId: number }[] }): boolean {
    if (this.isSuper) return true;
    // A Manager/Admin may delete a task given only to them; never one that also holds other people's work.
    if (this.isManagerRole && t.assignees?.length && t.assignees.every((a) => a.userId === this.actor.id)) return true;
    if (t.projectId != null) return this.projectRole(t.projectId) === 'OWNER';
    return t.createdById === this.actor.id && this.actor.role !== 'EMPLOYEE';
  }

  get isSuper() {
    return this.actor.role === 'SUPER_ADMIN';
  }

  async descendants(): Promise<Set<number>> {
    if (!this.desc) this.desc = new Set(await descendantIds(this.db, this.actor.id));
    return this.desc;
  }

  canCreateTasks(): boolean {
    return this.actor.role !== 'EMPLOYEE' || this.actor.canAssign;
  }

  /** May the actor see this user in pickers / team views? */
  async canSeeUser(userId: number): Promise<boolean> {
    return this.isSuper || userId === this.actor.id || (await this.descendants()).has(userId);
  }

  async canAssignTo(target: { id: number; departmentId: number | null; isActive: boolean }): Promise<boolean> {
    if (!target.isActive || !this.canCreateTasks()) return false;
    if (this.isSuper || this.actor.canAssignCrossDept) return true;
    if (target.id === this.actor.id) return true;
    if ((await this.descendants()).has(target.id)) return true;
    // An employee explicitly granted assign rights may hand work to colleagues in their own department.
    return this.actor.role === 'EMPLOYEE' && this.actor.canAssign && !!this.actor.departmentId && target.departmentId === this.actor.departmentId;
  }

  async canViewInstance(i: InstRef): Promise<boolean> {
    if (this.isSuper || i.assigneeId === this.actor.id || i.task.createdById === this.actor.id) return true;
    await this.init();
    const pid = i.task.projectId;
    if (pid == null) return false;
    const mine = this.projectRole(pid);
    // Team Manager: everything in the project. Team Leader: only work assigned to their Team Members.
    return mine === 'OWNER' || (mine === 'LEAD' && this.roleOf(pid, i.assigneeId) === 'MEMBER');
  }

  /**
   * Delegation: a manager who RECEIVED a task may hand their own open work on to someone they are allowed to assign to
   * (outside projects: anyone who can create tasks; in a project: its owner or a lead). Needs init().
   */
  canDelegateSync(i: InstRef): boolean {
    if (i.assigneeId !== this.actor.id) return false;
    if (this.isSuper) return true;
    const pid = i.task.projectId;
    if (pid != null) {
      const r = this.projectRole(pid);
      return r === 'OWNER' || r === 'LEAD';
    }
    return this.canCreateTasks();
  }
  async canDelegate(i: InstRef): Promise<boolean> {
    await this.init();
    return this.canDelegateSync(i);
  }

  /** Creator, super admin, the project owner, or a project lead over a Team Member's task. */
  async hasAuthority(i: InstRef): Promise<boolean> {
    await this.init();
    return this.authoritySync(i);
  }

  /**
   * Who approves a submission. Outside projects: the assigner (never your own work unless self-assigned).
   * In a project: Team Member -> Team Leader (or the owner); Team Leader -> Team Manager (owner). Nobody reviews their own work.
   */
  async canReview(i: InstRef): Promise<boolean> {
    await this.init();
    return this.reviewSync(i);
  }
  reviewSync(i: InstRef): boolean {
    const pid = i.task.projectId;
    if (pid != null && !this.isSuper) {
      const mine = this.projectRole(pid);
      if (mine === 'OWNER') return i.assigneeId !== this.actor.id || i.task.createdById === this.actor.id;
      if (mine === 'LEAD') {
        const theirs = this.roleOf(pid, i.assigneeId);
        return i.assigneeId !== this.actor.id && theirs !== 'LEAD' && theirs !== 'OWNER';
      }
    }
    if (i.assigneeId === this.actor.id && i.task.createdById !== this.actor.id) return false;
    return this.authoritySync(i);
  }

  /** Prisma filter restricting instance queries to what the actor may see. Always AND this into list queries. */
  async visibleInstanceWhere(): Promise<Prisma.TaskInstanceWhereInput> {
    if (this.isSuper) return {};
    await this.init();
    return { OR: [{ assigneeId: this.actor.id }, { task: { createdById: this.actor.id } }, ...this.hierarchyInstanceWhere()] };
  }

  /** Instances whose submissions this actor may approve ("Pending my review"). */
  async reviewableWhere(): Promise<Prisma.TaskInstanceWhereInput> {
    if (this.isSuper) return {};
    await this.init();
    const or: Prisma.TaskInstanceWhereInput[] = [{ task: { createdById: this.actor.id, projectId: null } }];
    const owned = this.ownedProjectIds();
    if (owned.length) or.push({ task: { projectId: { in: owned } } });
    for (const pid of this.ledProjectIds()) or.push({ task: { projectId: pid }, assigneeId: { in: this.teamMembersOf(pid) } });
    return { OR: or };
  }

  /** Instances this actor manages: assigned by them, or below them in a project hierarchy ("Team tasks"). */
  async managedWhere(): Promise<Prisma.TaskInstanceWhereInput> {
    if (this.isSuper) return {};
    await this.init();
    const or: Prisma.TaskInstanceWhereInput[] = [{ task: { createdById: this.actor.id } }];
    const owned = this.ownedProjectIds();
    if (owned.length) or.push({ task: { projectId: { in: owned } } });
    for (const pid of this.ledProjectIds()) or.push({ task: { projectId: pid }, assigneeId: { in: this.teamMembersOf(pid) } });
    return { OR: or };
  }

  /** People the actor may assign within a project, with their project role (for the picker). */
  async assignableInProject(projectId: number) {
    await this.init();
    const p = await this.db.project.findUnique({ where: { id: projectId }, select: { ownerId: true, members: { select: { userId: true, role: true } } } });
    if (!p) return [];
    const roleOf = new Map<number, ProjectRoleName>(p.members.map((m) => [m.userId, m.role]));
    roleOf.set(p.ownerId, 'OWNER');
    const mine = this.isSuper ? 'OWNER' : this.projectRole(projectId);
    const ids = [...roleOf.keys()].filter((uid) => (mine === 'OWNER' ? true : mine === 'LEAD' ? uid === this.actor.id || roleOf.get(uid) === 'MEMBER' : false));
    const users = await this.db.user.findMany({ where: { id: { in: ids }, isActive: true }, select: { id: true, name: true, email: true, role: true, departmentId: true, teamId: true }, orderBy: { name: 'asc' } });
    return users.map((u) => ({ ...u, projectRole: roleOf.get(u.id)! }));
  }

  /** Users the actor may assign tasks to (for the picker). */
  async assignableUsers() {
    const where: Prisma.UserWhereInput = { isActive: true };
    if (!(this.isSuper || this.actor.canAssignCrossDept)) {
      const below = [...(await this.descendants())];
      const or: Prisma.UserWhereInput[] = [{ id: this.actor.id }, ...(below.length ? [{ id: { in: below } }] : [])];
      if (this.actor.role === 'EMPLOYEE' && this.actor.canAssign && this.actor.departmentId) or.push({ departmentId: this.actor.departmentId });
      where.OR = or;
    }
    return this.db.user.findMany({
      where,
      select: { id: true, name: true, email: true, role: true, departmentId: true, teamId: true },
      orderBy: { name: 'asc' },
    });
  }
}
