const ready=new WeakMap(),pruned=new WeakMap(),owners=new WeakMap();
const DAY=86400000;
export async function ensureCredits(db){
  if(!ready.has(db))ready.set(db,db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS credits_settings(owner TEXT PRIMARY KEY,view_key TEXT UNIQUE NOT NULL,created INTEGER NOT NULL,duration INTEGER NOT NULL DEFAULT 90,delay INTEGER NOT NULL DEFAULT 0,excluded TEXT NOT NULL DEFAULT 'minerbot,botrix,nightbot,streamelements,streamlabs')`),
    db.prepare(`CREATE TABLE IF NOT EXISTS credits_streams(owner TEXT NOT NULL,started INTEGER NOT NULL,ended INTEGER,ended_confirmed INTEGER NOT NULL DEFAULT 0,title TEXT NOT NULL DEFAULT '',PRIMARY KEY(owner,started))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS credits_events(owner TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,kind TEXT NOT NULL,username TEXT NOT NULL,user_id TEXT NOT NULL DEFAULT '',amount INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(owner,id))`),
    db.prepare('CREATE INDEX IF NOT EXISTS credits_events_time ON credits_events(owner,at,kind)')
  ]).catch(error=>{ready.delete(db);throw error;}));
  await ready.get(db);
}
export async function creditsSettings(db,owner){
  await ensureCredits(db);
  const key=Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join('');
  await db.prepare('INSERT OR IGNORE INTO credits_settings(owner,view_key,created) VALUES(?,?,?)').bind(String(owner),key,Date.now()).run();
  return db.prepare('SELECT * FROM credits_settings WHERE owner=?').bind(String(owner)).first();
}
async function prepareOwner(db,owner){
  let pending=owners.get(db);if(!pending){pending=new Map();owners.set(db,pending);}
  const id=String(owner);if(!pending.has(id))pending.set(id,creditsSettings(db,id).catch(error=>{pending.delete(id);throw error;}));
  await pending.get(id);
}
export async function syncCreditsStream(db,owner,stream){
  const started=Date.parse(stream.started_at);if(!Number.isFinite(started)||started<=0)return;
  await prepareOwner(db,owner);
  const ended=stream.is_live?null:Date.parse(stream.ended_at);
  if(!stream.is_live&&!Number.isFinite(ended))return;
  if(ended!==null&&ended<started)return;
  // An old start notification must not reopen a transmission already ended.
  await db.prepare(`INSERT INTO credits_streams(owner,started,ended,ended_confirmed,title) VALUES(?,?,?,?,?)
    ON CONFLICT(owner,started) DO UPDATE SET ended=CASE WHEN excluded.ended IS NOT NULL THEN excluded.ended WHEN ended_confirmed=0 THEN NULL ELSE ended END,ended_confirmed=MAX(ended_confirmed,excluded.ended_confirmed),title=CASE WHEN excluded.title<>'' THEN excluded.title ELSE title END`)
    .bind(String(owner),started,ended,ended===null?0:1,String(stream.title||'').slice(0,200)).run();
}
export async function recordCreditsEvent(db,owner,eventType,payload,deliveryId,deliveredAt=Date.now()){
  if(String(payload.broadcaster?.user_id)!==String(owner))return;
  if(eventType==='livestream.status.updated'){await syncCreditsStream(db,owner,payload);return;}
  const kinds={'chat.message.sent':'chat','channel.followed':'follow','channel.subscription.new':'sub','channel.subscription.renewal':'renewal','channel.subscription.gifts':'gift','kicks.gifted':'kicks'};
  const kind=kinds[eventType];if(!kind||!deliveryId)return;
  const user=kind==='chat'||kind==='kicks'?payload.sender:kind==='follow'?payload.follower:kind==='gift'?payload.gifter:payload.subscriber;
  const username=String(user?.is_anonymous?'Anónimo':user?.username||'').trim().slice(0,85);if(!username)return;
  const at=Date.parse(payload.created_at)||deliveredAt;
  const amount=kind==='gift'?Math.max(1,payload.giftees?.length||1):kind==='kicks'?Math.max(1,Number(payload.gift?.amount)||1):1;
  await prepareOwner(db,owner);
  await db.prepare('INSERT OR IGNORE INTO credits_events(owner,id,at,kind,username,user_id,amount) VALUES(?,?,?,?,?,?,?)')
    .bind(String(owner),String(kind==='chat'?payload.message_id||deliveryId:deliveryId).slice(0,150),at,kind,username,String(user?.user_id||''),Math.min(amount,1e9)).run();
  if(Date.now()-(pruned.get(db)||0)>3600000){
    await db.batch([db.prepare('DELETE FROM credits_events WHERE at<?').bind(Date.now()-30*DAY),db.prepare('DELETE FROM credits_streams WHERE started<?').bind(Date.now()-30*DAY)]);pruned.set(db,Date.now());
  }
}
export async function reconcileCredits(db,owner,channel,observedAt=Date.now()){
  await creditsSettings(db,owner);
  if(channel.stream?.is_live){await syncCreditsStream(db,owner,{is_live:true,started_at:channel.stream.start_time,title:channel.stream_title});return;}
  // Polling is a fallback when Kick misses the stream-ended webhook. Do not
  // close a newer stream that began after this request was sent.
  await db.prepare('UPDATE credits_streams SET ended=? WHERE owner=? AND ended IS NULL AND started<=?').bind(observedAt,String(owner),observedAt).run();
}
export async function getCredits(db,owner){
  const settings=await creditsSettings(db,owner);
  const stream=await db.prepare('SELECT * FROM credits_streams WHERE owner=? ORDER BY started DESC LIMIT 1').bind(String(owner)).first();
  const result={director:'MINER',duration:settings.duration,delay:settings.delay,session:stream?{started:stream.started,ended:stream.ended,title:stream.title,partial:settings.created>stream.started+60000}:null,top:[],followers:[],subs:[],renewals:[],gifts:[],kicks:[]};
  if(!stream)return result;
  const excluded=settings.excluded.split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
  const rows=await db.prepare(`SELECT kind,username,user_id,SUM(amount) AS count FROM credits_events
    WHERE owner=? AND at>=? AND at<=? GROUP BY kind,username,user_id ORDER BY count DESC,username COLLATE NOCASE`)
    .bind(String(owner),stream.started,stream.ended||Date.now()).all();
  const groups={chat:'top',follow:'followers',sub:'subs',renewal:'renewals',gift:'gifts',kicks:'kicks'};
  for(const row of rows.results){
    if(String(row.user_id)===String(owner)||excluded.includes(row.username.toLowerCase()))continue;
    const list=result[groups[row.kind]];if(!list)continue;
    const existing=list.find(x=>x.name.toLowerCase()===row.username.toLowerCase());
    if(existing)existing.count+=Number(row.count);else list.push({name:row.username,count:Number(row.count)});
  }
  result.top.sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name));result.top=result.top.slice(0,5);
  for(const key of ['followers','subs','renewals'])result[key].sort((a,b)=>a.name.localeCompare(b.name));
  return result;
}
export async function updateCredits(db,owner,input){
  await creditsSettings(db,owner);
  const values={};
  if(input.duration!==undefined){if(!Number.isInteger(input.duration)||input.duration<30||input.duration>300)throw new Error('La duración debe estar entre 30 y 300 segundos.');values.duration=input.duration;}
  if(input.delay!==undefined){if(!Number.isInteger(input.delay)||input.delay<0||input.delay>60)throw new Error('El inicio debe estar entre 0 y 60 segundos.');values.delay=input.delay;}
  if(input.excluded!==undefined){if(typeof input.excluded!=='string'||input.excluded.length>1000)throw new Error('La lista de bots es demasiado larga.');values.excluded=input.excluded.toLowerCase().split(',').map(x=>x.trim()).filter(Boolean).join(',');}
  for(const [key,value]of Object.entries(values))await db.prepare(`UPDATE credits_settings SET ${key}=? WHERE owner=?`).bind(value,String(owner)).run();
}
export async function creditsOverlay(request,db){
  const key=new URL(request.url).searchParams.get('key')||'';
  if(!/^[0-9a-f]{48}$/.test(key))return Response.json({error:'Fuente no autorizada.'},{status:401});
  await ensureCredits(db);
  const settings=await db.prepare('SELECT owner FROM credits_settings WHERE view_key=?').bind(key).first();
  if(!settings)return Response.json({error:'Fuente no autorizada.'},{status:401});
  return Response.json(await getCredits(db,settings.owner),{headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
}
