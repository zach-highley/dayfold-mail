'use strict';

// No geocoding or travel history. Use destination evidence in one booking,
// never the date it reached the inbox. Ambiguous messages stay in All travel.
const places = {
 'Morocco': ['Morocco','Maroc','Marrakech','Marrakesh','Casablanca','Tangier','Fes','Fez','Rabat','Agadir','Essaouira'],
 'London': ['London','London Heathrow','Heathrow','Gatwick','London City','Stansted'],
 'New York': ['New York','New York City','NYC','Manhattan','Brooklyn'],
 'Paris': ['Paris','Charles de Gaulle','Orly'],
 'Tokyo': ['Tokyo','Narita','Haneda'],
 'Lisbon': ['Lisbon','Lisboa'], 'Munich':['Munich','München'],
 'Rome': ['Rome','Roma'], 'Mexico City':['Mexico City','Ciudad de México'],
 'São Paulo':['São Paulo','Sao Paulo'],
 'Los Angeles':['Los Angeles','Santa Monica']
};
const airports = {
 LHR:'London',LGW:'London',LCY:'London',STN:'London',LTN:'London',
 RAK:'Morocco',CMN:'Morocco',RBA:'Morocco',TNG:'Morocco',FEZ:'Morocco',AGA:'Morocco',
 JFK:'New York',LGA:'New York',EWR:'New York',BOS:'Boston',SFO:'San Francisco',
 ORD:'Chicago',SEA:'Seattle',MIA:'Miami',LAX:'Los Angeles',PHL:'Philadelphia',
 LIS:'Lisbon',DUB:'Dublin',MAD:'Madrid',BCN:'Barcelona',CDG:'Paris',ORY:'Paris',
 AMS:'Amsterdam',FCO:'Rome',NRT:'Tokyo',HND:'Tokyo',SIN:'Singapore',SYD:'Sydney',
 DXB:'Dubai',YVR:'Vancouver',YYZ:'Toronto',FRA:'Frankfurt',MUC:'Munich'
};
const known=new Map();
for(const [group,names] of Object.entries(places))for(const name of names)known.set(name.toLowerCase(),group);
for(const name of ['Seattle','Boston','Los Angeles','Chicago','Miami','Philadelphia','Portland','Denver',
 'San Francisco','Atlanta','Dallas','Houston','Washington DC','Las Vegas','Orlando','Austin',
 'Nashville','San Diego','Vancouver','Toronto','Montreal','Dublin','Manchester','Edinburgh',
 'Amsterdam','Madrid','Barcelona','Milan','Florence','Venice','Vienna','Prague','Berlin','Frankfurt',
 'Zurich','Athens','Oslo','Copenhagen','Stockholm','Reykjavik','Dubai','Singapore','Sydney','Bangkok',
 'Hong Kong','Bali','Seoul','Taipei','Kyoto','Osaka','Istanbul','Buenos Aires','Rio de Janeiro','Cape Town']){
 known.set(name.toLowerCase(),name);
}
// Use built-in locale data for destinations outside the city and airport index.
const names=new Intl.DisplayNames('en',{type:'region',fallback:'none'});
for(let a=65;a<=90;a++)for(let b=65;b<=90;b++){
 const region=names.of(String.fromCharCode(a,b));
 if(region&&region.length<=40&&!known.has(region.toLowerCase()))known.set(region.toLowerCase(),region);
}
const phrase=[...known.keys()].sort((a,b)=>b.length-a.length).map(x=>x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|');
const destination=new RegExp('(?:^|\\b(?:to|in|visiting|arriv(?:ing|al) (?:in|at)|destination|bound for|trip:|stay:|itinerary:)\\s*|(?:→|–| - )\\s*)('+phrase+')(?=$|[^\\p{L}\\p{M}])','giu');
const beforeTrip=new RegExp('(?:^|\\b)('+phrase+')\\s+(?:trip|itinerary|arrival|booking|hotel|reservation|stay|confirmation)\\b','giu');
const booking=/\b(?:boarding pass|itinerary|your (?:upcoming )?(?:flight|stay|trip|journey)|flight (?:confirmation|itinerary|details|to|change|rescheduled|cancelled?|status|from)|hotel (?:booking|reservation|confirmation|in)|check[ -]?in for your flight|train (?:ticket|booking)|rail ticket|rental car|car rental (?:reservation|booking)|reservation (?:number|confirm(?:ed|ation))|booking (?:confirmed|confirmation|reference)|gate change|boarding time|departure (?:time|date)|ticket to|trip to)\b/i;
function itinerary(subject,preview){
 if(/\b(?:save up to|flash sale|travel deals|flights? from [£$€])\b/i.test(subject)&&!/\b(?:your (?:booking|reservation)|reservation number|ticket number)\b/i.test(preview))return false;
 return booking.test(subject)||booking.test(preview);
}
function placeIn(text) {
 // Prefer an explicit arrival over an airport or country appearing in an address.
 const arrival=new Set();
 for(const m of text.matchAll(/(?:\b[A-Z]{3}\s*(?:→|–|->|-|to)\s*|\bto\s+)([A-Z]{3})\b/g)){
  if(airports[m[1]])arrival.add(airports[m[1]]);
 }
 for(const m of text.matchAll(destination)){
  if(!m.index&&/^(?:to |→|–)/i.test(m[0])===false&&/\s+(?:to|→|–|[-])\s+/i.test(text.slice(m[0].length,m[0].length+6)))continue;
  const city=known.get(m[1].toLowerCase());
  if(city)arrival.add(city);
 }
 if(!arrival.size)for(const m of text.matchAll(beforeTrip)){
  const city=known.get(m[1].toLowerCase());
  if(city)arrival.add(city);
 }
 return [...arrival];
}
const month='(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const itineraryYear=new RegExp('(?:^|\\b)(?:'+month+'\\.?\\s+(?:\\d{1,2}(?:st|nd|rd|th)?(?:\\s*[-–]\\s*\\d{1,2})?(?:,)?\\s+)?|\\d{1,2}\\s+'+month+'[.,]?\\s+|\\d{1,2}[/.]\\d{1,2}[/.])((?:19|20)\\d\\d)\\b','gi');
function years(text,subject){
 const pairs=[];
 for (const re of [itineraryYear,/\b((?:19|20)\d\d)-\d{2}-\d{2}\b/g]){
  for (const m of text.matchAll(re)){
   const before=text.slice(Math.max(0,m.index-38),m.index);
   if(/(?:booked|purchased|paid|received|charged|issued|ordered)(?: on)?[: ]*$|(?:invoice|payment|order|booking|purchase) date[: ]*$/i.test(before))continue;
   const priority=/(?:depart(?:ure|ing)?|check[ -]?in|arriv(?:al|ing)|stay|flight|travel date)[: ,\w]{0,14}$/i.test(before);
   if(!subject&&!priority&&!/(?:stay|trip|reservation|booking|itinerary|from|travel|leave|flight|dates?|arrives?|train|return|night|hotel)\b/i.test(before))continue;
   pairs.push({year:Number(m[1]),priority});
  }
 }
 if(subject&&!pairs.length&&/\b(?:trip|itinerary|travel|flight|hotel|stay|reservation|booking)\b/i.test(text)&&!/\b(?:number|invoice|booked|order|paid|ref(?:erence)?)\b|#|\d{4}[-/]\d{1,2}/i.test(text)){
  for(const m of text.matchAll(/(?:^|[ ·(])((?:19|20)\d\d)(?=$|[ ·)])/g))pairs.push({year:Number(m[1]),priority:false});
 }
 return pairs;
}
function tripFor(row) {
 const subject=String(row.subject||'').normalize('NFKC').slice(0,480).replace(/\s+/g,' ').trim();
 const preview=String(row.snippet||'').normalize('NFKC').slice(0,900).replace(/\s+/g,' ').trim();
 const places=placeIn(subject);
 if(!places.length)places.push(...placeIn(preview));
 const place=places.length===1?places[0]:'';
 const evidence=[...years(subject,true),...years(preview,false)];
 const dated=evidence.some(x=>x.priority)?evidence.filter(x=>x.priority):evidence;
 const values=new Set(dated.map(x=>x.year));
 const year=values.size===1?[...values][0]:null;
 return {place,year};
}
module.exports={tripFor,itinerary};
