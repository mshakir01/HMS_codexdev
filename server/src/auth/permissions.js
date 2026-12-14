/**
 * Roles, modules and permissions.
 *
 * - super_admin: the platform owner. Only the Super Admin panel; never clinic data.
 * - Clinic roles: limited to their own clinic by the data layer (tenancy/scoped.js).
 *   What each role may do inside the clinic is a list of "<module>.<action>" permissions.
 *
 * Each clinic can change the defaults below for its own roles (Staff & roles → Permissions).
 * Clinic Admin always has every permission. A module the Super Admin switches off for a clinic
 * removes its permissions for everyone in that clinic.
 */
export const SUPER_ADMIN = 'super_admin';
export const CLINIC_ROLES = ['clinic_admin', 'doctor', 'receptionist', 'lab_technician', 'pharmacist', 'nurse', 'accountant'];
export const ROLES = [SUPER_ADMIN, ...CLINIC_ROLES];
export const ROLE_LABELS = {
  super_admin: 'Super admin',
  clinic_admin: 'Clinic admin',
  doctor: 'Doctor',
  receptionist: 'Receptionist',
  lab_technician: 'Lab technician',
  pharmacist: 'Pharmacist',
  nurse: 'Nurse',
  accountant: 'Accountant',
};

export const ACTIONS = ['view', 'create', 'edit', 'delete'];

/**
 * Areas of the system. `toggle` = the Super Admin can switch it on or off per clinic.
 * `built` = the phase it ships in (screens exist from that phase on).
 */
export const MODULES = {
  patients: { label: 'Patients', phase: 1, toggle: false },
  appointments: { label: 'Appointments & OPD', phase: 1, toggle: true },
  doctors: { label: 'Doctors & services', phase: 1, toggle: false },
  emr: { label: 'Consultation & prescriptions (EMR)', phase: 2, toggle: true },
  lab: { label: 'Laboratory', phase: 3, toggle: true },
  billing: { label: 'Billing & payments', phase: 1, toggle: true },
  pharmacy: { label: 'Pharmacy', phase: 5, toggle: true },
  inventory: { label: 'Inventory', phase: 5, toggle: true },
  ipd: { label: 'IPD / admissions', phase: 6, toggle: true },
  reports: { label: 'Reports', phase: 1, toggle: true },
  notifications: { label: 'WhatsApp / SMS notifications', phase: 7, toggle: true },
  portal: { label: 'Patient portal', phase: 7, toggle: true, optional: true },
  radiology: { label: 'Radiology', phase: 8, toggle: true, optional: true },
  ot: { label: 'Operation theatre & emergency', phase: 8, toggle: true, optional: true },
  accounts: { label: 'Accounts & HR', phase: 8, toggle: true, optional: true },
  inbox: { label: 'Website messages', phase: 1, toggle: true },
  website: { label: 'Public website', phase: 1, toggle: true },
  staff: { label: 'Staff & roles', phase: 1, toggle: false },
  settings: { label: 'Clinic settings', phase: 1, toggle: false },
  activity: { label: 'Audit log', phase: 1, toggle: false },
};
/** The latest phase whose screens are built. Modules up to it are on for a new clinic. */
export const BUILT_PHASE = 8;
// Optional modules (patient portal, radiology, OT & emergency, accounts & HR) start off; the Super Admin switches them on per clinic.
export const DEFAULT_MODULES = Object.fromEntries(Object.entries(MODULES).filter(([, m]) => m.toggle).map(([k, m]) => [k, m.phase <= BUILT_PHASE && !m.optional]));

/**
 * Finer permissions inside a module, beyond view/create/edit/delete. Pharmacy:
 * - view: stock and sales lists · create: sell at the counter (POS) · edit: medicines, prices and
 *   stock adjustments · delete: deactivate medicines
 * - return: sales returns and refunds · purchase: suppliers, purchase orders, receiving stock,
 *   purchase returns and supplier payments · reports: pharmacy reports, profit and cash closing
 */
export const EXTRA_PERMISSIONS = {
  pharmacy: [
    { action: 'return', label: 'Sales returns & refunds' },
    { action: 'purchase', label: 'Purchases & suppliers' },
    { action: 'reports', label: 'Pharmacy reports' },
  ],
};

export const ALL_PERMISSIONS = [
  ...Object.keys(MODULES).flatMap((m) => ACTIONS.map((a) => `${m}.${a}`)),
  ...Object.entries(EXTRA_PERMISSIONS).flatMap(([m, list]) => list.map((x) => `${m}.${x.action}`)),
];

const p = (spec) =>
  Object.entries(spec).flatMap(([mod, acts]) => (acts === '*' ? ACTIONS : acts.split(',')).map((a) => `${mod}.${a}`));

/** Default permissions per role. Each clinic can change these (except Clinic Admin). */
export const DEFAULT_ROLE_PERMISSIONS = {
  clinic_admin: ALL_PERMISSIONS,
  doctor: p({ patients: 'view,create,edit', appointments: 'view,edit', doctors: 'view', emr: '*', lab: 'view,create', radiology: 'view,create', pharmacy: 'view', ipd: 'view,create,edit', ot: 'view,create,edit' }),
  receptionist: p({ patients: 'view,create,edit', appointments: '*', doctors: 'view,edit', billing: 'view,create,edit', lab: 'view,create', radiology: 'view,create', ipd: 'view,create', ot: 'view,create', inbox: 'view,edit', portal: 'view', notifications: 'view,edit' }),
  lab_technician: p({ patients: 'view', doctors: 'view', lab: 'view,create,edit', radiology: 'view,create,edit', inventory: 'view,edit' }),
  // Pharmacist: counter sales (POS), stock view and sales returns. Prices, purchases, adjustments
  // and reports are the Clinic Admin's unless the clinic gives them to the role.
  pharmacist: p({ patients: 'view', doctors: 'view', emr: 'view', pharmacy: 'view,create,return', inventory: 'view,create,edit', billing: 'view,create' }),
  nurse: p({ patients: 'view,edit', appointments: 'view,edit', doctors: 'view', emr: 'view,edit', lab: 'view', ipd: 'view,create,edit', ot: 'view,edit', inventory: 'view' }),
  accountant: p({ patients: 'view', doctors: 'view', billing: '*', accounts: '*', reports: 'view', pharmacy: 'view,reports', inventory: 'view' }),
};

/**
 * The permissions a role really has in a clinic: the clinic's own list for the role (or the
 * default), minus anything in a module the clinic has switched off.
 */
export function permissionsFor(role, { rolePermissions = {}, modules = {} } = {}) {
  if (role === 'clinic_admin') return ALL_PERMISSIONS.filter((x) => modules[x.split('.')[0]] !== false);
  const list = Array.isArray(rolePermissions[role]) ? rolePermissions[role] : DEFAULT_ROLE_PERMISSIONS[role] ?? [];
  return list.filter((x) => ALL_PERMISSIONS.includes(x) && modules[x.split('.')[0]] !== false);
}
export const can = (perms, permission) => perms.includes(permission);
