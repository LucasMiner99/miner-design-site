(function(root){
  function buildCreditsCards(data={}){
    const cards=[{role:'DIRIGIDO POR',names:['MINER']}];
    const top=(data.top||[]).filter(x=>x.name);
    if(top.length)cards.push({role:'PROTAGONIZADO POR',names:[top[0].name],note:Number(top[0].count).toLocaleString('es-AR')+' MENSAJES EN EL CHAT'});
    if(top.length>1)cards.push({role:'EL ELENCO PRINCIPAL',names:top.slice(1,5).map(x=>x.name)});
    for(const [key,role]of [['followers','NUEVAS CARAS'],['subs','PRODUCIDO POR'],['renewals','SUSCRIPCIONES RENOVADAS'],['gifts','PRODUCTORES EJECUTIVOS'],['kicks','APOYO EXTRA']]){
      const entries=(data[key]||[]).filter(x=>x.name);
      for(let i=0;i<entries.length;i+=6)cards.push({role,names:entries.slice(i,i+6).map(x=>x.name+(key==='gifts'?' · '+x.count+' SUBS':key==='kicks'?' · '+Number(x.count).toLocaleString('es-AR')+' KICKS':''))});
    }
    cards.push({role:'GRACIAS POR SER PARTE',names:['NOS VEMOS EN EL PRÓXIMO DIRECTO'],closing:true});
    return cards;
  }
  if(typeof module!=='undefined')module.exports={buildCreditsCards};else root.buildCreditsCards=buildCreditsCards;
})(globalThis);
