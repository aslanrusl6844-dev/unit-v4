/** Таблицы входа по коду в памяти: коды и паузы по номеру (для тестов). */
type Row = Record<string, any>;
const put = (r: Row, d: Row) => { for (const [k, v] of Object.entries(d)) r[k] = v && typeof v === 'object' && !(v instanceof Date) && 'increment' in v ? (r[k] ?? 0) + v.increment : v; r.updatedAt = new Date(); return { ...r }; };
export let guards: Row[] = [];
export const clearGuards = () => { guards = []; };
export const guardTable: Row = {
  findUnique: async (a: Row) => { const r = guards.find((x) => x.phone === a.where.phone); return r ? { ...r } : null; },
  upsert: async (a: Row) => { const r = guards.find((x) => x.phone === a.where.phone); if (r) return put(r, a.update); const n = { fails: 0, strikes: 0, sends: 0, sendsSince: null, blockedUntil: null, updatedAt: new Date(), ...a.create }; guards.push(n); return { ...n }; },
  update: async (a: Row) => put(guards.find((x) => x.phone === a.where.phone)!, a.data),
  updateMany: async (a: Row) => { const l = guards.filter((x) => x.phone === a.where.phone); l.forEach((r) => put(r, a.data)); return { count: l.length }; },
};
/** updateMany / deleteMany кодов с условиями сервера. */
export const codeOps = (get: () => Row[], set: (l: Row[]) => void): Row => {
  const fit = (x: Row, w: Row) => x.phone === w.phone && (!w.codeHash || x.codeHash === w.codeHash) && (!w.attempts || (x.attempts ?? 0) < w.attempts.lt);
  return {
    updateMany: async (a: Row) => { const l = get().filter((x) => fit(x, a.where)); l.forEach((r) => put(r, a.data)); return { count: l.length }; },
    deleteMany: async (a: Row) => { const n = get().length; set(get().filter((x) => !fit(x, a.where))); return { count: n - get().length }; },
  };
};
