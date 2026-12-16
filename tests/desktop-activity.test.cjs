const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
function database(){const sql=new DatabaseSync(':memory:');return {sql,prepare(text){let args=[];return {bind(...a){args=a;return this;},async run(){return sql.prepare(text).run(...args);},async first(){return sql.prepare(text).get(...args);},async all(){return {results:sql.prepare(text).all(...args)};}};}};}
test('redemptions update once, survive retries/out-of-order notifications, and remain owner-scoped',async()=>{
  const {activityFromKick,storeDesktopActivity,readDesktopActivity}=await import('../src/desktop-activity.js');
  const db=database(),now=Date.now();
  const payload={id:'redeem1',status:'pending',redeemer:{username:'Sofi'},reward:{title:'Canción',cost:1000},user_input:'Hola',redeemed_at:new Date(now).toISOString()};
  const first=activityFromKick('channel.reward.redemption.updated',payload,'delivery1',now);
  await storeDesktopActivity(db,42,first);await storeDesktopActivity(db,42,first);
  assert.equal((await readDesktopActivity(db,42)).length,1);
  const accepted=activityFromKick('channel.reward.redemption.updated',{...payload,status:'accepted'},'delivery2',now+1);
  await storeDesktopActivity(db,42,accepted);await storeDesktopActivity(db,42,first);
  await storeDesktopActivity(db,42,{...first,updatedAt:now+1000});
  const rows=await readDesktopActivity(db,42);assert.equal(rows.length,1);assert.equal(rows[0].status,'accepted');assert.equal(rows[0].createdAt,now);assert.equal(rows[0].input,'Hola');
  assert.deepEqual(await readDesktopActivity(db,77),[]);
  const auto=activityFromKick('channel.reward.redemption.updated',{...payload,id:'auto',status:'accepted'},'delivery3',now+2);
  await storeDesktopActivity(db,42,auto);assert.equal((await readDesktopActivity(db,42)).length,2);
  assert.equal(activityFromKick('channel.reward.redemption.updated',{...payload,status:'invented'},'x'),null);db.sql.close();
});
test('activity uses real event types and keeps separate follows/subscription deliveries',async()=>{
  const {activityFromKick,storeDesktopActivity,readDesktopActivity}=await import('../src/desktop-activity.js');
  const db=database(),now=Date.now();
  const follow=activityFromKick('channel.followed',{follower:{username:'Luna'}},'id1',now);
  const sub=activityFromKick('channel.subscription.new',{subscriber:{username:'Luna'}},'id2',now+1);
  const gift=activityFromKick('channel.subscription.gifts',{gifter:{username:'Someone',is_anonymous:true},giftees:[{},{}]},'id3',now+2);
  assert.equal(gift.username,'Anónimo');assert.equal(gift.count,2);
  for(const a of [follow,sub,gift,follow])await storeDesktopActivity(db,42,a);
  assert.deepEqual((await readDesktopActivity(db,42)).map(a=>a.kind),['follow','sub','gift']);
  assert.equal(activityFromKick('chat.message.sent',{content:'raid de hacker'},'id4'),null);
  assert.equal(activityFromKick('channel.raid',{},'id5'),null,'do not pretend unsupported raid webhook exists');db.sql.close();
});
