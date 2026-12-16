const {test}=require('node:test'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
function db(){const sql=new DatabaseSync(':memory:');return {sql,prepare(text){let a=[];return {bind(...v){a=v;return this;},async run(){return sql.prepare(text).run(...a);},async first(){return sql.prepare(text).get(...a);},async all(){return {results:sql.prepare(text).all(...a)};}};},async batch(q){return Promise.all(q.map(x=>x.run()));}};}
test('credits count the whole transmission once, exclude owner/bots, and isolate sessions',async()=>{
  const {recordCreditsEvent,getCredits,updateCredits,creditsSettings,creditsOverlay}=await import('../src/stream-credits.js');
  const d=db(),now=Date.now(),start=now-10000,owner=42,broadcaster={user_id:owner};
  await recordCreditsEvent(d,owner,'livestream.status.updated',{broadcaster,is_live:true,started_at:new Date(start).toISOString(),title:'Test'},'s',start);
  const chat=(id,name,user_id,at)=>recordCreditsEvent(d,owner,'chat.message.sent',{broadcaster,sender:{username:name,user_id},message_id:id,created_at:new Date(at).toISOString()},id,at);
  await chat('old','Prior',33,start-1);await chat('a','Sofi',1,start+1);await chat('a','Sofi',1,start+1);await chat('b','Sofi',1,start+2);await chat('c','Luna',2,start+3);await chat('self','MinerArg',42,start+4);await chat('bot','BotRix',3,start+5);
  await recordCreditsEvent(d,owner,'channel.followed',{broadcaster,follower:{username:'New',user_id:11}},'follow',start+6);
  let data=await getCredits(d,owner);assert.deepEqual(data.top,[{name:'Sofi',count:2},{name:'Luna',count:1}]);assert.equal(data.followers.length,1);assert.equal(data.subs.length,0);
  await updateCredits(d,owner,{excluded:'botrix,sofi',duration:75,delay:3});data=await getCredits(d,owner);assert.equal(data.top[0].name,'Luna');assert.equal(data.duration,75);
  await assert.rejects(()=>updateCredits(d,owner,{duration:0}));
  await recordCreditsEvent(d,owner,'livestream.status.updated',{broadcaster,is_live:false,started_at:new Date(start).toISOString(),ended_at:new Date(start+7).toISOString()},'stop',start+7);
  await chat('after','After',4,start+8);data=await getCredits(d,owner);assert.equal(data.top.some(x=>x.name==='After'),false);
  await recordCreditsEvent(d,owner,'livestream.status.updated',{broadcaster,is_live:true,started_at:new Date(start).toISOString()},'retry',now);assert.equal((await getCredits(d,owner)).session.ended,start+7);
  const settings=await creditsSettings(d,owner);assert.equal((await creditsOverlay(new Request('https://x/state?key=bad'),d)).status,401);
  const response=await creditsOverlay(new Request('https://x/state?key='+settings.view_key),d);assert.equal(response.status,200);assert.equal('view_key' in await response.json(),false);
  await recordCreditsEvent(d,owner,'livestream.status.updated',{broadcaster,is_live:true,started_at:new Date(start+9).toISOString()},'s2',now);assert.equal((await getCredits(d,owner)).top.length,0);
  await recordCreditsEvent(d,owner,'channel.followed',{broadcaster:{user_id:77},follower:{username:'Other'}},'other',now);assert.equal((await getCredits(d,owner)).followers.length,0);d.sql.close();
});
test('cards omit empty event sections and split long casts into readable plates',async()=>{
  const {readFile}=require('node:fs/promises'),vm=require('node:vm');const context={module:{exports:{}},globalThis:{}};
  vm.runInNewContext(await readFile(require('node:path').join(__dirname,'../public/stream-credits-plan.js'),'utf8'),context);
  const {buildCreditsCards}=context.module.exports;
  const empty=buildCreditsCards({});assert.equal(empty.length,2);assert.equal(empty[0].names[0],'MINER');
  const full=buildCreditsCards({top:[{name:'Sofi',count:12}],followers:Array.from({length:13},(_,i)=>({name:'User'+i})),subs:[],gifts:[{name:'Luna',count:5}]});
  assert.equal(full.filter(x=>x.role==='NUEVAS CARAS').length,3);assert.equal(full.some(x=>x.role==='PRODUCIDO POR'),false);assert.ok(full.some(x=>x.names[0]==='Luna · 5 SUBS'));
});
