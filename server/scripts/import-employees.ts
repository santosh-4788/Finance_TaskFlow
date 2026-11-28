/**
 * Create / update employee accounts from a JSON file (see scripts/employees.json).
 *
 *   npx tsx scripts/import-employees.ts scripts/employees.json
 *
 * - Username = name.surname@<emailDomain> (first and last name, middle names ignored), e.g.
 *   "Akshay Subhash Chaudhari" -> akshay.chaudhari@oneinsure.com. A row may set "email" explicitly.
 *   The employee code (e.g. 110166) also works as a sign-in name.
 * - New accounts get the default password and MUST change it at first sign-in.
 * - Existing accounts (same employee code) keep their password; name, designation, role and manager are updated.
 * - Reporting manager is linked by employee code when that person exists in TaskFlow (otherwise left empty).
 * Idempotent: safe to run again after editing the file.
 */
import bcrypt from 'bcryptjs';
import fs from 'fs';
import { audit } from '../src/lib/audit';
import { prisma } from '../src/lib/db';

type Row = { code: string; name: string; designation?: string; short?: string; managerCode?: string; role?: 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'EMPLOYEE'; email?: string };
const file = process.argv[2] ?? 'scripts/employees.json';
const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { defaultPassword: string; emailDomain: string; employees: Row[] };

/** "Akshay Subhash Chaudhari" -> "akshay.chaudhari@oneinsure.com" */
function usernameFor(name: string, domain: string) {
  const parts = name.toLowerCase().normalize('NFKD').replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean);
  const local = parts.length > 1 ? `${parts[0]}.${parts[parts.length - 1]}` : parts[0];
  return `${local}@${domain}`;
}

async function main() {
  const hash = await bcrypt.hash(data.defaultPassword, 12);
  const admin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN' }, orderBy: { id: 'asc' } });
  const created: string[] = [], updated: string[] = [];
  // pass 1: accounts
  for (const r of data.employees) {
    let email = (r.email ?? usernameFor(r.name, data.emailDomain)).toLowerCase();
    const existing = (await prisma.user.findUnique({ where: { employeeCode: r.code } })) ?? (await prisma.user.findUnique({ where: { email } }));
    // Two different people with the same first + last name: fall back to adding the employee code.
    const clash = await prisma.user.findUnique({ where: { email } });
    if (clash && clash.id !== existing?.id) email = email.replace('@', `.${r.code}@`);
    const fields = { name: r.name.trim(), employeeCode: r.code, designation: r.designation ?? null, role: r.role ?? 'EMPLOYEE', email };
    if (existing) {
      await prisma.user.update({ where: { id: existing.id }, data: fields });
      updated.push(`${r.code} ${r.name} <${email}>`);
    } else {
      const u = await prisma.user.create({ data: { ...fields, passwordHash: hash, mustChangePassword: true, canAssign: (r.role ?? 'EMPLOYEE') !== 'EMPLOYEE' } });
      await audit(prisma, admin?.id ?? null, 'user.create', 'User', u.id, { employeeCode: r.code, via: 'import-employees' });
      created.push(`${r.code} ${r.name} <${email}>`);
    }
  }
  // pass 2: reporting lines (managers may appear later in the file)
  const missingManagers = new Set<string>();
  for (const r of data.employees) {
    if (!r.managerCode) continue;
    const mgr = await prisma.user.findUnique({ where: { employeeCode: r.managerCode } });
    if (!mgr) { missingManagers.add(r.managerCode); continue; }
    await prisma.user.update({ where: { employeeCode: r.code }, data: { managerId: mgr.id } });
  }
  console.log(`Created ${created.length}: ${created.join(', ') || '-'}`);
  console.log(`Updated ${updated.length}: ${updated.join(', ') || '-'}`);
  if (missingManagers.size) console.log(`Managers not in TaskFlow yet (left without a manager): ${[...missingManagers].join(', ')}`);
  console.log(`Sign in with name.surname@${data.emailDomain} (or the employee code); default password "${data.defaultPassword}" (must be changed at first sign-in).`);
}

main().finally(() => prisma.$disconnect());
