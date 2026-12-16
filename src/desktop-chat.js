// Owner-only desktop bridge. Kick credentials stay on the server; the app holds
// a revocable opaque session. A one-use PKCE exchange binds login to the device.
import { readDesktopActivity } from './desktop-activity.js';
import { creditsSettings, getCredits, updateCredits, reconcileCredits } from './stream-credits.js';
export const PREFIX = '/api/streambot/desktop';
const DAY = 86400000;
const SCOPES = 'user:read channel:read channel:write channel:rewards:read channel:rewards:write chat:write events:subscribe moderation:ban moderation:chat_message:manage';
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export const hash = async value => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
const validId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(value);
const ready = new WeakMap();
const pruned = new WeakMap();
async function body(request) {
  if (Number(request.headers.get('content-length') || 0) > 8192) fail('Solicitud demasiado grande.', 413);
  const text = await request.text();
  if (text.length > 8192) fail('Solicitud demasiado grande.', 413);
  try { return JSON.parse(text); } catch { fail('Solicitud inválida.'); }
}
async function moderationPermissions(db) {
  const row=await db.prepare("SELECT scope FROM streambot_oauth_tokens WHERE provider='kick'").first();
  const scopes=new Set(String(row?.scope||'').split(/\s+/));
  return {ban:scopes.has('moderation:ban'),delete:scopes.has('moderation:chat_message:manage')};
}
export async function ensureDesktopTables(db) {
  if (ready.has(db)) return ready.get(db);
  const promise = db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS desktop_logins (state TEXT PRIMARY KEY, verifier TEXT NOT NULL, challenge TEXT NOT NULL, client_state TEXT NOT NULL, expires INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS desktop_codes (hash TEXT PRIMARY KEY, challenge TEXT NOT NULL, owner TEXT NOT NULL, expires INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS desktop_sessions (hash TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS desktop_chat_messages (id TEXT PRIMARY KEY, created INTEGER NOT NULL, payload TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS desktop_channel_metadata (owner TEXT PRIMARY KEY, title TEXT, category TEXT, updated INTEGER NOT NULL DEFAULT 0, pending_until INTEGER NOT NULL DEFAULT 0, subscribed INTEGER NOT NULL DEFAULT 0)')
  ]).catch(error => { ready.delete(db); throw error; });
  ready.set(db, promise);
  return promise;
}
// Kick's channel endpoint can return empty metadata while offline. Keep only
// confirmed writes/events or nonempty API values; never erase them on logout.
export async function storeDesktopMetadata(db, owner, metadata, { observedAt = null, pending = false } = {}) {
  await ensureDesktopTables(db);
  const title = typeof metadata.title === 'string' && metadata.title.trim() ? metadata.title.trim().slice(0, 500) : null;
  const category = validId(metadata.category?.id) && metadata.category?.name?.trim()
    ? JSON.stringify({ id: Number(metadata.category.id), name: metadata.category.name.trim().slice(0, 200) }) : null;
  if (!title && !category) return;
  const now = Date.now();
  await db.prepare(`INSERT INTO desktop_channel_metadata (owner,title,category,updated,pending_until) VALUES (?,?,?,?,?)
    ON CONFLICT(owner) DO UPDATE SET title=COALESCE(excluded.title,title),category=COALESCE(excluded.category,category),updated=excluded.updated,pending_until=excluded.pending_until
    WHERE ? IS NULL OR (updated<=? AND pending_until<=?)`)
    .bind(String(owner), title, category, now, pending ? now + 60000 : 0, observedAt, observedAt, now).run();
}
export async function storeDesktopMetadataEvent(db, owner, payload) {
  if (String(payload.broadcaster?.user_id) !== String(owner)) return;
  await storeDesktopMetadata(db, owner, payload.metadata || {}, { pending: true });
}
async function ensureMetadataSubscription(db, owner, api) {
  const saved = await db.prepare('SELECT subscribed FROM desktop_channel_metadata WHERE owner=?').bind(String(owner)).first();
  const credits=await creditsSettings(db,owner);
  if (saved?.subscribed > Date.now() - 3600000 && saved.subscribed>=credits.created) return;
  const events = ['livestream.metadata.updated','livestream.status.updated','chat.message.sent','channel.followed','channel.subscription.new','channel.subscription.renewal','channel.subscription.gifts','channel.reward.redemption.updated','kicks.gifted'];
  const current = await api('/events/subscriptions');
  const missing=events.filter(event=>!(current.data || []).some(item => item.event === event && String(item.broadcaster_user_id) === String(owner)));
  if (missing.length) {
    const result = await api('/events/subscriptions', 'POST', { broadcaster_user_id: owner, events: missing.map(name=>({ name, version: 1 })), method: 'webhook' });
    if (result.data?.some(item => item.error)) throw new Error('Kick metadata subscription failed');
  }
  await db.prepare('INSERT INTO desktop_channel_metadata (owner,subscribed) VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET subscribed=excluded.subscribed').bind(String(owner), Date.now()).run();
}
export async function storeDesktopChat(db, message) {
  if (!message) return;
  await ensureDesktopTables(db);
  await db.prepare('INSERT OR IGNORE INTO desktop_chat_messages (id,created,payload) VALUES (?,?,?)').bind(message.id, message.createdAt, JSON.stringify(message)).run();
  if (Date.now() - (pruned.get(db) || 0) > 60000) {
    await db.prepare('DELETE FROM desktop_chat_messages WHERE id NOT IN (SELECT id FROM desktop_chat_messages ORDER BY created DESC LIMIT 250)').run();
    pruned.set(db, Date.now());
  }
}
export async function desktopCallback(request, env, deps) {
  const url = new URL(request.url), state = url.searchParams.get('state');
  if (!state?.startsWith('desktop_')) return null;
  await ensureDesktopTables(env.STREAMBOT_DB);
  const row = await env.STREAMBOT_DB.prepare('DELETE FROM desktop_logins WHERE state=? RETURNING *').bind(state).first();
  if (!row || row.expires < Date.now()) return json({ error: 'El ingreso expiró. Volvé a intentarlo desde Miner Chat.' }, 400);
  const back = new URL('http://localhost:47761/callback');
  back.searchParams.set('state', row.client_state);
  try {
    if (url.searchParams.has('error') || !url.searchParams.get('code')) fail('No autorizaste la conexión con Kick.');
    const token = await deps.exchange(url.searchParams.get('code'), { code_verifier: row.verifier, redirect_uri: url.origin + '/api/streambot/oauth/callback' });
    const userResponse = await fetch('https://api.kick.com/public/v1/users', { headers: { Authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(15000) });
    if (!userResponse.ok) fail('No se pudo verificar la cuenta de Kick.', 502);
    const user = (await userResponse.json()).data?.[0];
    const config = await deps.config();
    // Never let another Kick account replace the existing broadcaster's token.
    if (!validId(user?.user_id) || String(user.user_id) !== String(config.kick_user_id)) fail('Ingresá con la cuenta dueña de este canal.', 403);
    await deps.saveToken(token);
    const code = random();
    await env.STREAMBOT_DB.prepare('INSERT INTO desktop_codes (hash,challenge,owner,expires) VALUES (?,?,?,?)').bind(await hash(code), row.challenge, String(user.user_id), Date.now() + 120000).run();
    back.searchParams.set('code', code);
  } catch (error) { back.searchParams.set('error', error.status === 403 ? 'Ingresá con la cuenta dueña de este canal.' : 'No se pudo completar el ingreso. Intentá otra vez.'); }
  return Response.redirect(back, 302);
}
export async function handleDesktop(request, env, deps) {
  const url = new URL(request.url), route = url.pathname.slice(PREFIX.length), db = env.STREAMBOT_DB;
  try {
    if (route === '/health' && request.method === 'GET') return json({ service: 'miner-chat', version: 1 });
    await ensureDesktopTables(db);
    if (route === '/auth/start' && request.method === 'GET') {
      const challenge = url.searchParams.get('challenge'), clientState = url.searchParams.get('state');
      if (!/^[A-Za-z0-9_-]{43}$/.test(challenge || '') || !validToken(clientState)) fail('Solicitud de inicio inválida.');
      if (!env.KICK_CLIENT_ID || !env.KICK_CLIENT_SECRET) fail('La conexión de Kick todavía no está configurada.', 503);
      const verifier = random(), state = 'desktop_' + random();
      await db.batch(['desktop_logins', 'desktop_codes', 'desktop_sessions'].map(table => db.prepare(`DELETE FROM ${table} WHERE expires < ?`).bind(Date.now())));
      await db.prepare('INSERT INTO desktop_logins (state,verifier,challenge,client_state,expires) VALUES (?,?,?,?,?)').bind(state, verifier, challenge, clientState, Date.now() + 600000).run();
      const target = new URL('https://id.kick.com/oauth/authorize');
      // Preserve scopes already granted to the overlay/bot when reauthorizing.
      const existing = await db.prepare("SELECT scope FROM streambot_oauth_tokens WHERE provider='kick'").first();
      const scope = [...new Set((SCOPES + ' ' + (existing?.scope || '')).split(/\s+/).filter(Boolean))].join(' ');
      target.search = new URLSearchParams({ client_id: env.KICK_CLIENT_ID, response_type: 'code', redirect_uri: url.origin + '/api/streambot/oauth/callback', scope, state, code_challenge: await hash(verifier), code_challenge_method: 'S256' });
      return Response.redirect(target, 302);
    }
    if (route === '/auth/exchange' && request.method === 'POST') {
      const input = await body(request);
      if (!validToken(input.code) || !validToken(input.verifier)) fail('Código inválido.');
      const codeHash = await hash(input.code);
      const row = await db.prepare('SELECT * FROM desktop_codes WHERE hash=?').bind(codeHash).first();
      if (!row || row.expires < Date.now() || row.challenge !== await hash(input.verifier)) fail('El ingreso expiró o no pertenece a esta aplicación.', 401);
      const used = await db.prepare('DELETE FROM desktop_codes WHERE hash=? RETURNING hash').bind(codeHash).first();
      if (!used) fail('Código ya utilizado.', 401);
      const token = random();
      await db.prepare('INSERT INTO desktop_sessions (hash,owner,expires) VALUES (?,?,?)').bind(await hash(token), row.owner, Date.now() + 30 * DAY).run();
      return json({ token });
    }
    const token = request.headers.get('Authorization')?.replace(/^Bearer /, '');
    if (!validToken(token)) fail('Iniciá sesión con Kick.', 401);
    const tokenHash = await hash(token);
    const session = await db.prepare('SELECT * FROM desktop_sessions WHERE hash=?').bind(tokenHash).first();
    if (!session || session.expires < Date.now()) fail('Tu sesión venció. Volvé a conectar Kick.', 401);
    const config = await deps.config();
    if (session.owner !== String(config.kick_user_id)) fail('Esta sesión no es del dueño del canal.', 403);
    if (session.expires < Date.now() + 23 * DAY) await db.prepare('UPDATE desktop_sessions SET expires=? WHERE hash=?').bind(Date.now() + 30 * DAY, tokenHash).run();
    const owner = Number(session.owner);
    if(route==='/raid' && request.method==='POST'){
      const input=await body(request);
      if(input?.owner!==owner || typeof input.username!=='string' || !input.username.trim() || input.username.length>85 ||
        !Number.isSafeInteger(input.count) || input.count<0 || input.count>1000000 || !Number.isSafeInteger(input.observedAt) ||
        Math.abs(Date.now()-input.observedAt)>60000) fail('Aviso de raid inválido.');
      await deps.raid(owner,{type:'raid',username:input.username.trim(),count:input.count});
      return json({ok:true});
    }
    if(route==='/credits'&&request.method==='GET'){
      const settings=await creditsSettings(db,owner),data=await getCredits(db,owner);
      return json({...data,excluded:settings.excluded,sourceUrl:url.origin+'/stream-credits.html?key='+encodeURIComponent(settings.view_key)});
    }
    if(route==='/credits'&&request.method==='PATCH'){
      try{await updateCredits(db,owner,await body(request));}catch(error){return json({error:error.message},400);}
      return json({ok:true});
    }
    if (route === '/activity' && request.method === 'GET') return json({ activities:await readDesktopActivity(db,owner) });
    if (route === '/auth/logout' && request.method === 'POST') {
      await db.prepare('DELETE FROM desktop_sessions WHERE hash=?').bind(tokenHash).run();
      return json({ ok: true });
    }
    if (route === '/events' && request.method === 'GET') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') fail('Se requiere WebSocket.', 426);
      if (!env.OVERLAY_ROOM) fail('Chat en tiempo real no disponible.', 503);
      const headers = new Headers(request.headers);
      headers.delete('Authorization');
      headers.set('X-Miner-Role', 'desktop');
      return env.OVERLAY_ROOM.getByName('global').fetch(new Request(request, { headers }));
    }
    if (route === '/messages' && request.method === 'GET') {
      const rows = await db.prepare('SELECT payload FROM desktop_chat_messages WHERE created>? ORDER BY created DESC LIMIT 250').bind(Date.now() - DAY).all();
      return json({ messages: rows.results.reverse().map(row => JSON.parse(row.payload)) });
    }
    if (route === '/emotes' && request.method === 'GET') return json({ emotes: await deps.emotes({ ...config, chat_7tv_enabled: true }, {refresh:url.searchParams.get('refresh')==='1',strict:true}) });
    if (route === '/channel' && request.method === 'GET') {
      // Subscribe once per hour, including existing sessions, so edits made on
      // Kick itself are retained even when the channel is not broadcasting.
      const subscription=ensureMetadataSubscription(db, owner, deps.api).catch(() => console.warn('Desktop metadata subscription will retry'));
      if(deps.background)deps.background(subscription);else await subscription;
      const observedAt = Date.now();
      const result = await deps.api('/channels?broadcaster_user_id=' + owner);
      const channel = result.data?.[0];
      if (!channel) fail('Kick no devolvió tu canal.', 502);
      await reconcileCredits(db,owner,channel,observedAt);
      await storeDesktopMetadata(db, owner, { title: channel.stream_title, category: channel.category }, { observedAt });
      const saved = await db.prepare('SELECT title,category FROM desktop_channel_metadata WHERE owner=?').bind(String(owner)).first();
      return json({ channel: { id: owner, name: config.kick_username, slug: channel.slug, title: saved?.title || '', category: saved?.category ? JSON.parse(saved.category) : null, live: Boolean(channel.stream?.is_live), viewers: channel.stream?.is_live ? channel.stream.viewer_count : 0, permissions:await moderationPermissions(db) } });
    }
    if (route === '/categories' && request.method === 'GET') {
      const query = (url.searchParams.get('q') || '').trim().slice(0, 100);
      return json(query ? await deps.api('/categories?q=' + encodeURIComponent(query)) : { data: [] });
    }
    if (route === '/channel' && request.method === 'PATCH') {
      const input = await body(request), patch = {};
      if (typeof input.title === 'string' && input.title.trim().length > 0 && input.title.length <= 140) patch.stream_title = input.title.trim();
      if (validId(input.categoryId)) patch.category_id = Number(input.categoryId);
      if (!Object.keys(patch).length) fail('Ingresá un título o un juego válido.');
      let category;
      if (patch.category_id) {
        const result = await deps.api('/categories/' + patch.category_id);
        category = Array.isArray(result.data) ? result.data[0] : result.data;
        if (Number(category?.id) !== patch.category_id || !category?.name) fail('No se pudo verificar la categoría elegida.', 502);
      }
      await deps.api('/channels', 'PATCH', patch);
      await storeDesktopMetadata(db, owner, { title: patch.stream_title, category }, { pending: true });
      return json({ ok: true });
    }
    if (route === '/messages' && request.method === 'POST') {
      const input = await body(request), content = String(input.content || '').trim();
      if (!content || content.length > 500) fail('El mensaje debe tener entre 1 y 500 caracteres.');
      const result=await deps.api('/chat', 'POST', { broadcaster_user_id: owner, type: 'user', content });
      if(result.data?.is_sent!==true||!result.data?.message_id)fail('Kick no confirmó el envío. Revisá el chat antes de volver a mandarlo.',502);
      const message={id:result.data.message_id,userId:owner,username:config.kick_username,content,createdAt:Date.now(),badges:[{type:'broadcaster'}]};
      return json({ ok: true,message });
    }
    if (route === '/moderate' && request.method === 'POST') {
      const input = await body(request);
      const permissions=await moderationPermissions(db);
      if(!(input.action==='delete'?permissions.delete:permissions.ban))fail('Falta autorizar la moderación en Kick. Tocá «Habilitar moderación» para conectar los permisos.',403);
      if (input.action === 'delete') {
        if (!/^[a-f0-9-]{36}$/i.test(input.messageId || '')) fail('Mensaje inválido.');
        await deps.api('/chat/' + input.messageId, 'DELETE');
        await db.prepare('DELETE FROM desktop_chat_messages WHERE id=?').bind(input.messageId).run();
        await deps.broadcast({ type: 'chat.deleted', id: input.messageId }).catch(()=>console.warn('Desktop deletion notification will recover from history'));
      } else {
        if (!validId(input.userId) || Number(input.userId) === owner) fail('Usuario inválido.');
        if (!['ban', 'timeout', 'unban'].includes(input.action)) fail('Acción inválida.');
        const payload = { broadcaster_user_id: owner, user_id: Number(input.userId) };
        if (input.action === 'timeout') {
          if (![1, 5, 10, 30, 60, 1440].includes(input.minutes)) fail('Duración inválida.');
          payload.duration = input.minutes;
        }
        if (input.action !== 'unban') payload.reason = 'Moderación desde Miner Chat';
        await deps.api('/moderation/bans', input.action === 'unban' ? 'DELETE' : 'POST', payload);
        await deps.broadcast({ type: 'chat.moderated', userId: Number(input.userId), action: input.action }).catch(()=>console.warn('Desktop moderation notification failed'));
      }
      return json({ ok: true });
    }
    if (route === '/rewards' && request.method === 'GET') return json(await deps.api('/channels/rewards'));
    if (route === '/rewards' && request.method === 'PATCH') {
      const input = await body(request);
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(input.id || '')) fail('Recompensa inválida.');
      const patch = {};
      if (typeof input.title === 'string' && input.title.trim().length && input.title.length <= 50) patch.title = input.title.trim();
      if (Number.isInteger(input.cost) && input.cost > 0 && input.cost <= 1000000000) patch.cost = input.cost;
      if (typeof input.is_enabled === 'boolean') patch.is_enabled = input.is_enabled;
      if (!Object.keys(patch).length) fail('No hay cambios válidos.');
      await deps.api('/channels/rewards/' + input.id, 'PATCH', patch);
      return json({ ok: true });
    }
    return json({ error: 'Función no disponible.' }, 404);
  } catch (error) {
    const status = error.status || (/\(403\)/.test(error.message) ? 403 : /\(429\)/.test(error.message) ? 429 : 502);
    return json({ error: error.status ? error.message : status === 403 ? 'Kick no permitió esta acción. Volvé a conectar para revisar los permisos.' : status === 429 ? 'Kick pidió esperar unos segundos antes de repetir.' : 'No se pudo completar la solicitud a Kick. Intentá nuevamente.' }, status);
  }
}
