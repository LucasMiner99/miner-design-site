const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
test('send acknowledgement, missing moderation scopes and fresh emote requests are explicit',async()=>{
  const {handleDesktop,ensureDesktopTables,hash}=await import('../src/desktop-chat.js');const db=d1();await ensureDesktopTables(db);
  const token='f'.repeat(64);await db.prepare('INSERT INTO desktop_sessions VALUES (?,?,?)').bind(await hash(token),'42',Date.now()+86400000).run();
  let sent=true,moderations=0,emoteOptions;
  const deps={config:async()=>({kick_user_id:'42',kick_username:'owner'}),api:async(route)=>{if(route==='/chat')return {data:{is_sent:sent,message_id:'kick-message-id'}};moderations++;return {};},broadcast:async()=>{throw new Error('socket unavailable');},emotes:async(_config,options)=>{emoteOptions=options;return {Pog:'https://cdn.7tv.app/emote/test/2x.webp'};}};
  const request=(route,method='GET',body)=>handleDesktop(new Request('https://minerdesign.xyz/api/streambot/desktop'+route,{method,headers:{Authorization:'Bearer '+token},body:body?JSON.stringify(body):undefined}),{STREAMBOT_DB:db},deps);
  const ack=await(await request('/messages','POST',{content:'hola'})).json();assert.equal(ack.message.id,'kick-message-id');assert.equal(ack.message.userId,42);
  sent=false;assert.equal((await request('/messages','POST',{content:'hola'})).status,502);
  await db.prepare("UPDATE streambot_oauth_tokens SET scope='chat:write'").run();
  const denied=await request('/moderate','POST',{action:'ban',userId:99});assert.equal(denied.status,403);assert.match((await denied.json()).error,/Habilitar moderación/);assert.equal(moderations,0);
  await db.prepare("UPDATE streambot_oauth_tokens SET scope='moderation:ban'").run();assert.equal((await request('/moderate','POST',{action:'ban',userId:99})).status,200,'notification failure must not report a successful ban as failed');assert.equal(moderations,1);
  assert.equal((await request('/emotes?refresh=1')).status,200);assert.deepEqual(emoteOptions,{refresh:true,strict:true});db.sql.close();
});
test('manual emote reload bypasses cache and does not replace existing emotes on upstream failure',async()=>{
  const {sevenTvMap}=await import('../src/chat.js');const previous=global.fetch;const options=[];
  try{global.fetch=async(_url,init)=>{options.push(init);return Response.json({emotes:[{name:'NewEmote',id:'test1234'}]});};
    const map=await sevenTvMap({}, {chat_7tv_enabled:true,kick_user_id:42},{refresh:true,strict:true});assert(map.NewEmote);assert.equal(options.length,2);assert(options.every(x=>x.cache==='no-store'&&!x.cf&&x.signal));
    global.fetch=async()=>new Response('',{status:503});await assert.rejects(sevenTvMap({}, {chat_7tv_enabled:true,kick_user_id:42},{refresh:true,strict:true}));
  }finally{global.fetch=previous;}
});
function d1() {
  const sql = new DatabaseSync(':memory:');
  sql.exec("CREATE TABLE streambot_oauth_tokens(provider TEXT,scope TEXT); INSERT INTO streambot_oauth_tokens VALUES ('kick','custom:existing moderation:ban moderation:chat_message:manage');");
  return { sql, prepare(text) { let args = []; return { bind(...values) { args = values; return this; }, async first() { return sql.prepare(text).get(...args) || null; }, async all() { return { results: sql.prepare(text).all(...args) }; }, async run() { return sql.prepare(text).run(...args); } }; }, async batch(queries) { return Promise.all(queries.map(q=>q.run())); } };
}
test('desktop auth, persistence, authorization and moderation use actual SQL and validated bodies', async () => {
  const { handleDesktop, ensureDesktopTables, storeDesktopChat, hash } = await import('../src/desktop-chat.js');
  const db = d1(), calls=[], broadcasts=[];
  const env = { STREAMBOT_DB: db, KICK_CLIENT_ID: 'client', KICK_CLIENT_SECRET: 'test-secret' };
  const deps = { config: async()=>({kick_user_id:'42',kick_username:'owner'}), api:async(...args)=>{calls.push(args);return {data:[{slug:'owner',stream_title:'Título',category:{id:3,name:'Art'},stream:{is_live:true,viewer_count:17}}]};}, broadcast:async e=>broadcasts.push(e), emotes:async()=>({}) };
  await ensureDesktopTables(db);
  const request = (route, method='GET', body, token) => handleDesktop(new Request('https://minerdesign.xyz/api/streambot/desktop'+route,{method,headers:token?{Authorization:'Bearer '+token}:{},body:body?JSON.stringify(body):undefined}),env,deps);
  assert.equal((await request('/channel')).status,401);
  const verifier='a'.repeat(64), code='c'.repeat(64), challenge=await hash(verifier);
  const start=await request('/auth/start?'+new URLSearchParams({challenge,state:'s'.repeat(64)}));
  assert.equal(start.status,302);const target=new URL(start.headers.get('Location'));
  assert.equal(target.origin,'https://id.kick.com');assert.ok(target.searchParams.get('scope').includes('custom:existing'));assert.ok(target.searchParams.get('scope').includes('moderation:ban'));
  await db.prepare('INSERT INTO desktop_codes VALUES (?,?,?,?)').bind(await hash(code),challenge,'42',Date.now()+120000).run();
  assert.equal((await request('/auth/exchange','POST',{code,verifier:'b'.repeat(64)})).status,401);
  const exchange=await request('/auth/exchange','POST',{code,verifier});assert.equal(exchange.status,200);const token=(await exchange.json()).token;
  assert.equal((await request('/auth/exchange','POST',{code,verifier})).status,401,'one-time login code');
  assert.equal(db.sql.prepare('SELECT hash FROM desktop_sessions').get().hash,await hash(token),'server never stores raw session');
  const channel=await request('/channel','GET',null,token);assert.equal((await channel.json()).channel.viewers,17);
  await request('/moderate','POST',{action:'timeout',userId:99,minutes:10},token);
  assert.deepEqual(calls.at(-1),['/moderation/bans','POST',{broadcaster_user_id:42,user_id:99,duration:10,reason:'Moderación desde Miner Chat'}]);
  await request('/moderate','POST',{action:'ban',userId:99},token);assert.equal('duration' in calls.at(-1)[2],false,'permanent ban omits timeout duration');
  assert.equal((await request('/moderate','POST',{action:'ban',userId:42},token)).status,400,'cannot ban broadcaster');
  assert.equal((await request('/moderate','POST',{action:'timeout',userId:99,minutes:-1},token)).status,400);
  assert.equal((await request('/messages','POST',{content:'a'.repeat(501)},token)).status,400);
  assert.equal((await request('/channel','PATCH',{title:'',categoryId:-1},token)).status,400);
  const id='12345678-1234-1234-1234-123456789abc';
  await storeDesktopChat(db,{id,username:'viewer',userId:99,content:'!hello',createdAt:Date.now()});
  assert.equal((await (await request('/messages','GET',null,token)).json()).messages[0].userId,99);
  await request('/moderate','POST',{action:'delete',messageId:id},token);
  assert.equal((await (await request('/messages','GET',null,token)).json()).messages.length,0);
  assert.equal(broadcasts.at(-1).type,'chat.deleted');
  await db.prepare('UPDATE desktop_sessions SET owner=?').bind('77').run();
  assert.equal((await request('/channel','GET',null,token)).status,403,'another owner cannot use broadcaster token');
  await db.prepare('UPDATE desktop_sessions SET owner=?,expires=?').bind('42',Date.now()+1000).run();
  assert.equal((await request('/channel','GET',null,token)).status,200);
  assert.ok(db.sql.prepare('SELECT expires FROM desktop_sessions').get().expires>Date.now()+29*86400000,'session renews on use');
  await request('/auth/logout','POST',{},token);assert.equal((await request('/channel','GET',null,token)).status,401);
  db.sql.close();
});
test('OAuth callback refuses another account before changing the bot token', async()=>{
  const { desktopCallback, ensureDesktopTables }=await import('../src/desktop-chat.js');
  const db=d1();await ensureDesktopTables(db);let saved=false;
  const deps={config:async()=>({kick_user_id:'42'}),exchange:async()=>({access_token:'test'}),saveToken:async()=>{saved=true;}};
  const previous=global.fetch;global.fetch=async()=>Response.json({data:[{user_id:100}]});
  try {
    await db.prepare('INSERT INTO desktop_logins VALUES (?,?,?,?,?)').bind('desktop_test','verifier','challenge','clientState',Date.now()+10000).run();
    const response=await desktopCallback(new Request('https://minerdesign.xyz/api/streambot/oauth/callback?state=desktop_test&code=code'),{STREAMBOT_DB:db},deps);
    assert.equal(saved,false);assert.ok(new URL(response.headers.get('Location')).searchParams.has('error'));
    assert.equal((await desktopCallback(new Request('https://minerdesign.xyz/api/streambot/oauth/callback?state=desktop_test&code=code'),{STREAMBOT_DB:db},deps)).status,400);
  } finally {global.fetch=previous;db.sql.close();}
});

test('offline metadata persists successful edits and Kick events without erasing them on refresh', async()=>{
  const {handleDesktop,ensureDesktopTables,hash,storeDesktopMetadataEvent}=await import('../src/desktop-chat.js');
  const db=d1();await ensureDesktopTables(db);
  const token='t'.repeat(64);await db.prepare('INSERT INTO desktop_sessions VALUES (?,?,?)').bind(await hash(token),'42',Date.now()+86400000).run();
  let live=false, failPatch=false, apiTitle='', apiCategory={id:0,name:''}, subscriptions=0;
  const deps={config:async()=>({kick_user_id:'42',kick_username:'owner'}),api:async(route,method)=>{
    if(route==='/events/subscriptions') {if(method==='POST')subscriptions++;return {data:[]};}
    if(route==='/categories/3')return {data:{id:3,name:'Art'}};
    if(method==='PATCH'){if(failPatch)throw new Error('Kick unavailable');return {};}
    return {data:[{slug:'owner',stream_title:apiTitle,category:apiCategory,stream:{is_live:live,viewer_count:83}}]};
  }};
  const req=(method='GET',body)=>handleDesktop(new Request('https://minerdesign.xyz/api/streambot/desktop/channel',{method,headers:{Authorization:'Bearer '+token},body:body?JSON.stringify(body):undefined}),{STREAMBOT_DB:db},deps);
  const read=async()=>{const response=await req();assert.equal(response.status,200);return (await response.json()).channel;};
  assert.equal((await read()).title,'','no invented metadata before any known value');
  assert.equal((await req('PATCH',{title:'Preparando el directo',categoryId:3})).status,200);
  let channel=await read();assert.equal(channel.title,'Preparando el directo');assert.equal(channel.category.name,'Art');assert.equal(channel.live,false);assert.equal(channel.viewers,0);
  assert.equal(subscriptions,1,'subscription is not recreated on each refresh');
  failPatch=true;assert.equal((await req('PATCH',{title:'Not saved'})).status,502);
  assert.equal((await read()).title,'Preparando el directo','failed save never becomes displayed metadata');failPatch=false;
  await storeDesktopMetadataEvent(db,77,{broadcaster:{user_id:42},metadata:{title:'Wrong owner'}});
  assert.equal((await read()).title,'Preparando el directo');
  await storeDesktopMetadataEvent(db,42,{broadcaster:{user_id:42},metadata:{title:'Desde Kick',category:{id:4,name:'Just Chatting'}}});
  channel=await read();assert.equal(channel.title,'Desde Kick');assert.equal(channel.category.id,4);
  live=true;apiTitle='Stale title';apiCategory={id:3,name:'Art'};
  assert.equal((await read()).title,'Desde Kick','recent confirmed event beats lagging API');
  await db.prepare('UPDATE desktop_channel_metadata SET pending_until=0').run();apiTitle='En vivo actualizado';
  channel=await read();assert.equal(channel.title,apiTitle);assert.equal(channel.viewers,83);
  live=false;apiTitle='';apiCategory={id:0,name:''};channel=await read();assert.equal(channel.title,'En vivo actualizado');assert.equal(channel.category.name,'Art');assert.equal(channel.viewers,0);
  // An API read started before a newer event must not replace that event.
  const before=Date.now()-100;
  const {storeDesktopMetadata}=await import('../src/desktop-chat.js');
  await storeDesktopMetadata(db,42,{title:'Old request'}, {observedAt:before});
  assert.equal((await read()).title,'En vivo actualizado');
  db.sql.close();
});
