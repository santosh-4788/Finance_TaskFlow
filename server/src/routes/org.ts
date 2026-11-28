import { Router } from 'express';
import { z } from 'zod';
import { superOnly } from '../auth/middleware';
import { audit } from '../lib/audit';
import { prisma } from '../lib/db';
import { ah, conflict, notFound } from '../lib/errors';
import { cleanText } from '../lib/html';
import { id, parse } from '../lib/validate';

export const orgRouter = Router();

const name = z.string().trim().min(1).max(100);

// Everyone can read the structure (needed by pickers); only the Super Administrator can change it.
orgRouter.get(
  '/departments',
  ah(async (_req, res) => {
    res.json({ departments: await prisma.department.findMany({ include: { teams: { orderBy: { name: 'asc' } }, _count: { select: { users: true } } }, orderBy: { name: 'asc' } }) });
  }),
);

orgRouter.post(
  '/departments',
  superOnly,
  ah(async (req, res) => {
    const b = parse(z.object({ name }), req.body);
    if (await prisma.department.findUnique({ where: { name: cleanText(b.name) } })) throw conflict('A department with that name already exists');
    const d = await prisma.department.create({ data: { name: cleanText(b.name) } });
    await audit(prisma, req.user!.id, 'department.create', 'Department', d.id, { name: d.name }, req.ip);
    res.status(201).json({ department: d });
  }),
);

orgRouter.patch(
  '/departments/:id',
  superOnly,
  ah(async (req, res) => {
    const did = parse(id, req.params.id);
    const b = parse(z.object({ name: name.optional(), isActive: z.boolean().optional() }), req.body);
    if (!(await prisma.department.findUnique({ where: { id: did } }))) throw notFound();
    const d = await prisma.department.update({ where: { id: did }, data: { ...(b.name ? { name: cleanText(b.name) } : {}), ...(b.isActive !== undefined ? { isActive: b.isActive } : {}) } });
    await audit(prisma, req.user!.id, 'department.update', 'Department', did, b, req.ip);
    res.json({ department: d });
  }),
);

orgRouter.post(
  '/teams',
  superOnly,
  ah(async (req, res) => {
    const b = parse(z.object({ name, departmentId: id }), req.body);
    if (!(await prisma.department.findUnique({ where: { id: b.departmentId } }))) throw notFound('Department not found');
    if (await prisma.team.findUnique({ where: { departmentId_name: { departmentId: b.departmentId, name: cleanText(b.name) } } })) throw conflict('That team already exists in the department');
    const t = await prisma.team.create({ data: { name: cleanText(b.name), departmentId: b.departmentId } });
    await audit(prisma, req.user!.id, 'team.create', 'Team', t.id, b, req.ip);
    res.status(201).json({ team: t });
  }),
);

orgRouter.patch(
  '/teams/:id',
  superOnly,
  ah(async (req, res) => {
    const tid = parse(id, req.params.id);
    const b = parse(z.object({ name: name.optional(), isActive: z.boolean().optional() }), req.body);
    if (!(await prisma.team.findUnique({ where: { id: tid } }))) throw notFound();
    const t = await prisma.team.update({ where: { id: tid }, data: { ...(b.name ? { name: cleanText(b.name) } : {}), ...(b.isActive !== undefined ? { isActive: b.isActive } : {}) } });
    await audit(prisma, req.user!.id, 'team.update', 'Team', tid, b, req.ip);
    res.json({ team: t });
  }),
);

orgRouter.get('/categories', ah(async (_req, res) => res.json({ categories: await prisma.category.findMany({ orderBy: { name: 'asc' } }) })));

orgRouter.post(
  '/categories',
  superOnly,
  ah(async (req, res) => {
    const b = parse(z.object({ name }), req.body);
    if (await prisma.category.findUnique({ where: { name: cleanText(b.name) } })) throw conflict('That category already exists');
    const c = await prisma.category.create({ data: { name: cleanText(b.name) } });
    await audit(prisma, req.user!.id, 'category.create', 'Category', c.id, b, req.ip);
    res.status(201).json({ category: c });
  }),
);

orgRouter.patch(
  '/categories/:id',
  superOnly,
  ah(async (req, res) => {
    const cid = parse(id, req.params.id);
    const b = parse(z.object({ name: name.optional(), isActive: z.boolean().optional() }), req.body);
    if (!(await prisma.category.findUnique({ where: { id: cid } }))) throw notFound();
    const c = await prisma.category.update({ where: { id: cid }, data: { ...(b.name ? { name: cleanText(b.name) } : {}), ...(b.isActive !== undefined ? { isActive: b.isActive } : {}) } });
    await audit(prisma, req.user!.id, 'category.update', 'Category', cid, b, req.ip);
    res.json({ category: c });
  }),
);
