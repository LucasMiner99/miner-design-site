(()=>{
  const params=new URLSearchParams(location.search),preview=params.get('preview')==='1',key=params.get('key')||'';
  const requestedBpm=Number(params.get('bpm')),bpm=requestedBpm>=40&&requestedBpm<=240?requestedBpm:0;
  const requestedBeats=Number(params.get('beats')),beats=Number.isInteger(requestedBeats)&&requestedBeats>=4&&requestedBeats<=32?requestedBeats:8;
  const beatSlot=bpm?60000/bpm*beats:0;
  const plate=document.getElementById('plate'),role=document.getElementById('role'),names=document.getElementById('names'),note=document.getElementById('note');
  let cards=[],duration=90000,delay=0,startTime=0,index=-1,frame=0,generation=0,active=true;
  const sample={duration:60,delay:0,top:[{name:'Luna',count:428},{name:'Sofi',count:310},{name:'Nico',count:245},{name:'Valen',count:193},{name:'Juani',count:141}],followers:[{name:'Marcos'},{name:'Agus'},{name:'Meli'},{name:'Tomi'}],subs:[{name:'Sofi'},{name:'Luna'}],renewals:[],gifts:[{name:'Dasher',count:5}],kicks:[]};
  function paintCard(i){
    const card=cards[i];if(!card)return;index=i;role.textContent=card.role;names.replaceChildren();note.textContent=card.note||'';
    for(const value of card.names){const name=document.createElement('div');name.textContent=value;const base=card.closing?2.05:card.names.length>1?2.05:2.85;name.style.setProperty('--name-size',Math.max(.85,Math.min(base,68/(value.length*1.1)))+'vw');names.append(name);}
  }
  function tick(now){
    if(!active)return;const elapsed=now-startTime-delay,slot=beatSlot||duration/cards.length;
    if(elapsed<0){plate.style.opacity='1';frame=requestAnimationFrame(tick);return;}
    const last=cards.length-1,closingLength=Math.max(16000,slot);
    if(elapsed>=last*slot+closingLength){plate.style.opacity='0';return;}
    const i=Math.min(last,Math.floor(elapsed/slot));
    if(i!==index)paintCard(i);
    const local=elapsed-i*slot,fade=Math.min(850,slot*.18);
    if(cards[i].closing){
      // Hold the final thank-you, then let it slowly disappear into black.
      const progress=Math.max(0,Math.min(1,(local-4000)/(closingLength-4000)));
      const closingOpacity=1-progress*progress*(3-2*progress);
      plate.style.opacity=String(Math.min(closingOpacity,bpm?1:local/fade));
    }else plate.style.opacity=bpm?'1':String(Math.max(0,Math.min(1,i===0?1:local/fade,(slot-local)/fade)));
    frame=requestAnimationFrame(tick);
  }
  async function start(){
    const run=++generation,activatedAt=performance.now();cancelAnimationFrame(frame);
    // The opening credit is known locally: show it before requesting stream data.
    cards=window.buildCreditsCards({});paintCard(0);plate.style.opacity='1';
    let data;
    try{
      if(preview)data=sample;
      else{const response=await fetch('/api/streambot/credits/state?key='+encodeURIComponent(key),{cache:'no-store',signal:AbortSignal.timeout(10000)});if(!response.ok)throw new Error('Credits unavailable');data=await response.json();}
    }catch(error){console.warn('Credits unavailable; showing only the closing titles.');data={duration:30};}
    if(run!==generation||!active)return;
    cards=window.buildCreditsCards(data);duration=beatSlot?beatSlot*cards.length:Math.max(Number(data.duration||90)*1000,cards.length*4000);delay=bpm?0:Number(data.delay||0)*1000;
    // Musical timing starts on scene activation, not when the request finishes.
    startTime=bpm?activatedAt:performance.now();frame=requestAnimationFrame(tick);
  }
  function visibility(visible){if(active===visible)return;active=visible;if(active)start();else{generation++;cancelAnimationFrame(frame);plate.style.opacity='0';}}
  window.addEventListener('obsSourceVisibleChanged',e=>visibility(Boolean(e.detail.visible)));
  document.addEventListener('visibilitychange',()=>{if(!window.obsstudio)visibility(!document.hidden);});
  if(preview){document.getElementById('preview-tools').hidden=false;document.getElementById('replay').onclick=start;document.getElementById('next').onclick=()=>{const next=(index+1)%cards.length;startTime=performance.now()-delay-(next+.25)*duration/cards.length;cancelAnimationFrame(frame);frame=requestAnimationFrame(tick);};}
  if(preview&&bpm){document.querySelector('#preview-tools span').textContent=`PRUEBA · ${bpm} BPM · CAMBIO CADA ${beats} PULSOS · DATOS DE EJEMPLO`;document.getElementById('replay').textContent='Reiniciar en el drop';}
  if(!key&&!preview){document.getElementById('setup').hidden=true;cards=window.buildCreditsCards({});paintCard(0);plate.style.opacity='1';}
  else start();
})();
