import { alertFromKick } from './alerts.js';

const ready = new WeakMap(), pruned = new WeakMap();
const text = (value, limit) => String(value || '').trim().slice(0, limit);
export function activityFromKick(eventType, payload = {}, deliveryId, timestamp = Date.now()) {
  if (eventType === 'channel.reward.redemption.updated') {
    if (!payload.id || !['pending','accepted','rejected'].includes(payload.status)) return null;
    return { id:'reward:'+text(payload.id,100), kind:'reward', username:text(payload.redeemer?.username,85)||'Anónimo',
      title:text(payload.reward?.title,160)||'Recompensa', input:text(payload.user_input,500),
      cost:Math.max(0,Math.min(1e9,Number(payload.reward?.cost)||0)), status:payload.status,
      createdAt:Date.parse(payload.redeemed_at)||timestamp, updatedAt:timestamp };
  }
  const alert = alertFromKick(eventType,payload);
  if (!alert || !deliveryId) return null;
  return { id:'event:'+text(deliveryId,150), kind:alert.type, username:alert.username,
    count:alert.count||0, giftName:alert.giftName||'', createdAt:timestamp, updatedAt:timestamp };
}
export async function ensureActivityTable(db) {
  if (!ready.has(db)) ready.set(db, db.prepare(`CREATE TABLE IF NOT EXISTS desktop_activity (
    owner TEXT NOT NULL,id TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,payload TEXT NOT NULL,
    PRIMARY KEY(owner,id))`).run().catch(error=>{ready.delete(db);throw error;}));
  await ready.get(db);
}
export async function storeDesktopActivity(db,owner,activity) {
  await ensureActivityTable(db);
  // A redemption's pending/accepted/rejected notifications update the same card.
  // Ignore retries and out-of-order status deliveries.
  await db.prepare(`INSERT INTO desktop_activity(owner,id,created,updated,payload) VALUES(?,?,?,?,?)
    ON CONFLICT(owner,id) DO UPDATE SET updated=excluded.updated,payload=excluded.payload
    WHERE excluded.updated>updated AND NOT (json_extract(payload,'$.status') IN ('accepted','rejected') AND json_extract(excluded.payload,'$.status')='pending')`)
    .bind(String(owner),activity.id,activity.createdAt,activity.updatedAt,JSON.stringify(activity)).run();
  if (Date.now()-(pruned.get(db)||0)>60000) {
    await db.prepare('DELETE FROM desktop_activity WHERE owner=? AND id NOT IN (SELECT id FROM desktop_activity WHERE owner=? ORDER BY created DESC LIMIT 250)').bind(String(owner),String(owner)).run();
    pruned.set(db,Date.now());
  }
  const saved=await db.prepare('SELECT payload FROM desktop_activity WHERE owner=? AND id=?').bind(String(owner),activity.id).first();
  return saved ? JSON.parse(saved.payload) : null;
}
export async function readDesktopActivity(db,owner) {
  await ensureActivityTable(db);
  const rows=await db.prepare('SELECT payload FROM desktop_activity WHERE owner=? AND created>? ORDER BY created DESC LIMIT 250').bind(String(owner),Date.now()-86400000).all();
  return rows.results.reverse().map(row=>JSON.parse(row.payload));
}
