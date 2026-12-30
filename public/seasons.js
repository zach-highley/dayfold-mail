'use strict';
// Deliberately tied to the reader's calendar. No location, tracking, service,
// message content or composer state is needed to decorate Dayfold.
const seasons=(()=>{
 function calendar(date){
  const day=(date.getMonth()+1)*100+date.getDate(),year=date.getFullYear();
  if(day>=1228||day<=103){
   const soon=day>=1228;
   return {key:'midnight',label:soon?'Almost '+(year+1):'Happy New Year',
    greeting:soon?'Here’s to '+(year+1):'Happy New Year'};
  }
  if(day>=1220&&day<=1227)return {key:'pine',label:day===1225?'Merry Christmas':'Happy holidays',
   greeting:day===1225?'Merry Christmas':'Happy holidays'};
  if(day>=1025&&day<=1031)return {key:'ghost',label:'Spooky season',
   greeting:day===1031?'Happy Halloween':'Boo, just mail.'};
  if(day>=319&&day<=323)return {key:'bloom',label:'First blossoms',greeting:'Hello, spring'};
  if(day>=620&&day<=623)return {key:'sun',label:'Golden hour',greeting:'Hello, sunshine'};
  return null;
 }
 function firework(x,y,r,color,n){
  const rays=Array.from({length:n},(_,i)=>{
   const a=(i/n)*2*Math.PI;
   const p=d=>[x+r*d*Math.cos(a),y+r*d*Math.sin(a)].map(n=>n.toFixed(1)).join(' ');
   return 'M'+p(.27)+' L'+p(i%2===0?1:.76);
  }).join(' ');
  return '<path d="'+rays+'" fill="none" stroke="'+color+'" stroke-linecap="round" stroke-width="1.8"/>';
 }
 function snow(){
  return [[8,9],[25,6],[31,18],[77,11],[64,7],[71,25],[17,20],[53,19]].map(
   ([x,y])=>'<circle cx="'+x+'" cy="'+y+'" r="1.35" fill="#7eabca"/>').join('');
 }
 function art(key){
  const scenes={
   midnight:firework(28,21,17,'#ea8640',14)+firework(57,14,10,'#4486db',11)+
   '<path d="M10 46q2-14 15-21M48 47q-8-16 6-28M64 49q-5-10 3-15" fill="none" stroke="#b6a0df" stroke-width="1.6"/>'+
   '<path d="m68 23 2 6 6 2-6 2-2 6-2-6-6-2 6-2zM8 6l1 3 4 1-4 1-1 4-1-4-4-1 4-1z" fill="#e2a326"/>'+
   '<path d="M36 48v-7h4v-9h3v-6h1v6h3v8h6v-3h6v6h7v-4h6v9z" fill="currentColor" opacity=".36"/>',
   pine:snow()+
   '<path d="M3 43 17 23l12 20zM57 43l9-15 12 15z" fill="#88bca7"/>'+
   '<path d="M21 44 32 29h-6l9-10h-4l9-12 9 12h-4l10 10h-7l12 15z" fill="#158168"/>'+
   '<path d="M40 10 31 27h6l-9 13h12z" fill="#64b89b"/>'+
   '<path d="m40 1 2 4 5 1-4 3 1 5-4-3-4 3 1-5-4-3 5-1z" fill="#f5ad35"/>'+
   '<g fill="#fa624b"><circle cx="35" cy="26" r="2.8"/><circle cx="47" cy="35" r="2.8"/></g>',
   ghost:'<circle cx="53" cy="21" r="17" fill="#f7ae45"/>'+
   '<path d="M5 19q4-4 9 1 3-7 10-5-5 2-7 6l-1 4-3-3q-4-4-8-3M66 8q4-3 7 0 2-4 7-3-6 3-6 7-4-5-8-4" fill="#8272ad"/>'+
   '<path d="M17 43c3-9 6-13 6-23C24 1 51 2 51 23q0 11 8 17-4 4-9 1l-5-3-5 6-7-4-6 5z" stroke="#8475b4" stroke-width="1.8" fill="#fbf9ff"/>'+
   '<path d="M31 20v2m9-2v2" stroke="#352c57" stroke-width="3.3" stroke-linecap="round"/>'+
   '<path d="m29 32 14-4 3 9-14 4z" fill="#f8ae53"/><path d="m29 32 9 3 5-7" fill="none" stroke="#a15a2d"/>',
   bloom:'<path d="M7 42Q40 26 63 12M30 33l-5-14m24 5 18 1" stroke="#558679" stroke-width="2.5" fill="none"/>'+
    [[24,18],[64,11],[45,23],[66,26]].map(([x,y])=>'<g transform="translate('+x+' '+y+')">'+
    [0,90,180,270].map(a=>'<ellipse cy="-4" rx="3.5" ry="5.5" fill="#e38fa2" transform="rotate('+a+')"/>').join('')+
    '<circle r="3" fill="#ffc354"/></g>').join(''),
   sun:'<circle cx="44" cy="23" r="15" fill="#f6ac3b"/><path d="M5 32q10-5 27-2t23-1 22-1v11H5z" fill="#4b99c7"/>'+
    '<path d="M22 39h35M10 43h30M46 43h12" stroke="#57b2c3" stroke-width="2"/>'+
    '<path d="M10 26h12V7z" fill="#ee7042"/><path d="M24 26h7l-7-10z" fill="#a8c5df"/>'
  };
  return '<svg focusable="false" aria-hidden="true" class="season-art" viewBox="0 0 82 50">'+scenes[key]+'</svg>';
 }
 let previous='';
 function paint(enabled=true,date=new Date()){
  const season=enabled&&calendar(date);
  const key=season?season.key+season.label:'none';
  if(previous===key)return;
  previous=key;
  const title=document.getElementById('seasonLabel'),stamp=document.getElementById('seasonArt');
  if(!title||!stamp)return;
  document.documentElement.dataset.season=season?season.key:'';
  title.textContent=season?season.label:'';
  stamp.innerHTML=season?art(season.key):'';
 }
 function greeting(enabled=true,date=new Date()){
  const season=enabled&&calendar(date);
  if(!season)return '';
  return '<div class="brief-greeting"><strong>'+season.greeting+'</strong>'+art(season.key)+'</div>';
 }
 return {calendar,paint,greeting};
})();
