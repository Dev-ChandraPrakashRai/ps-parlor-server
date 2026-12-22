import {ConsoleType,GamingExperience,GamingStation,Parlor} from '../models';
import {EXPERIENCE_DEFS,defFor,publicSlugFor,resolveExperienceStatus,isConsoleSlug} from '../config/experiences';

// Rate resolution (rupees/hour/person): PS5/PS4 follow the console price so
// admin console-price edits reflect instantly; wheel/GTA6 follow the parlor
// doc rates (admin PUT /experiences/:slug), constants as defaults.
export async function ratePerHourFor(slugOrDbSlug:string):Promise<number>{
 const def=defFor(slugOrDbSlug);
 if(!def){ const doc:any=await GamingExperience.findOne({slug:slugOrDbSlug});
  if(doc?.pricePerHourPerPersonPaise>0) return doc.pricePerHourPerPersonPaise/100;
  throw Object.assign(new Error('Experience not found'),{status:404,code:'EXPERIENCE_NOT_FOUND'}); }
 if(def.slug==='ps5'||def.slug==='ps4'){
  const ct:any=await ConsoleType.findOne({slug:def.consoleSlug});
  if(ct?.pricePerHour>0) return ct.pricePerHour;
 }else{
  const p:any=await Parlor.findOne();
  const r=def.slug==='wheel'?p?.wheelRate:p?.gta6Rate;
  if(r>0) return r;
 }
 return def.defaultRatePerHour;
}
export const ratePaiseFor=async(slugOrDbSlug:string)=>Math.round((await ratePerHourFor(slugOrDbSlug))*100);

// Station compatibility: PS5/PS4/GTA6 experiences need a station of that
// console; Steering Wheel additionally needs the equipment flag (Station 1).
export function stationSupportsExperience(slugOrDbSlug:string,station:any,expDoc?:any):boolean{
 if(!station) return false;
 const def=defFor(slugOrDbSlug);
 const want=def?def.consoleSlug:(expDoc?.consoleSlug||'any');
 const consoleSlug=station.consoleTypeId?.slug;
 if(want&&want!=='any'&&consoleSlug&&consoleSlug!==want) return false;
 if(def?.slug==='wheel'&&!(station.equipment||[]).includes('steering-wheel')) return false;
 return true;
}

// Canonical experiences list for GET /api/experiences (+ admin variant with
// mapped station counts). Merges config defs with stored GamingExperience
// docs (status/players/compatibility) and live rates.
export async function listExperiences(withStationCounts=false){
 // withStationCounts=true is the admin variant: includes hidden rows so the
 // owner can restore them. Public list excludes hidden entirely.
 const [docs,stations,consoles,parlor]:any[]=await Promise.all([
  GamingExperience.find({}).lean(),
  withStationCounts?GamingStation.find({status:'active'}).populate('consoleTypeId').lean():Promise.resolve([]),
  ConsoleType.find({}).select('slug pricePerHour').lean(),
  Parlor.findOne().select('wheelRate gta6Rate').lean(),
 ]);
 // Rates ek hi batch me (pehle har card ke liye alag sequential query thi).
 const rateOf=(def:any)=>{
  if(def.slug==='ps5'||def.slug==='ps4'){
   const ct=consoles.find((c:any)=>c.slug===def.consoleSlug);
   if(ct?.pricePerHour>0) return ct.pricePerHour;
  }else{
   const r=def.slug==='wheel'?parlor?.wheelRate:parlor?.gta6Rate;
   if(r>0) return r;
  }
  return def.defaultRatePerHour;
 };
 const byDbSlug=new Map(docs.map((d:any)=>[d.slug,d]));
 const out:any[]=[];
 for(const def of EXPERIENCE_DEFS){
  const doc:any=byDbSlug.get(def.dbSlug);
  const ratePerHour=rateOf(def);
  const status=resolveExperienceStatus(doc,def);
  if(!withStationCounts&&status==='hidden') continue;
  const row:any={
   _id:doc?._id,slug:def.slug,name:doc?.name||def.name,
   ratePerHour,ratePaise:Math.round(ratePerHour*100),
   ratePerPersonPerHour:ratePerHour,pricePerHourPerPersonPaise:Math.round(ratePerHour*100),
   // GTA6 showcase-only hai: booking PS5 console + GTA VI game se hoti hai.
   kind:isConsoleSlug(def.slug)?'console':'special',
   status,bookable:status==='active'&&isConsoleSlug(def.slug),consoleSlug:def.consoleSlug,
   description:doc?.description||def.description,
   minPlayers:doc?.minPlayers||1,maxPlayers:doc?.maxPlayers||4,
   compatibleStationIds:doc?.compatibleStationIds||[],
   compatibleGameIds:doc?.compatibleGameIds||[],
   sortOrder:def.sortOrder,
  };
  if(withStationCounts)
   row.mappedStationCount=stations.filter((s:any)=>stationSupportsExperience(def.slug,s)).length;
  out.push(row);
 }
 // Admin-created custom cards (DB-only docs, not in config defs).
 const defDbSlugs=new Set(EXPERIENCE_DEFS.map(d=>d.dbSlug));
 for(const doc of docs.filter((d:any)=>!defDbSlugs.has(d.slug))){
  const status=resolveExperienceStatus(doc,{status:'active'});
  if(!withStationCounts&&status==='hidden') continue;
  const ratePerHour=(doc.pricePerHourPerPersonPaise||0)/100;
  const row:any={_id:doc._id,slug:doc.slug,name:doc.name,ratePerHour,
   ratePaise:doc.pricePerHourPerPersonPaise||0,ratePerPersonPerHour:ratePerHour,
   pricePerHourPerPersonPaise:doc.pricePerHourPerPersonPaise||0,status,
   bookable:false,kind:'custom',consoleSlug:doc.consoleSlug||'any',custom:true,
   description:doc.description||'',minPlayers:doc.minPlayers||1,maxPlayers:doc.maxPlayers||4,
   compatibleStationIds:doc.compatibleStationIds||[],compatibleGameIds:doc.compatibleGameIds||[],
   sortOrder:doc.sortOrder??99};
  if(withStationCounts) row.mappedStationCount=stations.filter((st:any)=>stationSupportsExperience(doc.slug,st,doc)).length;
  out.push(row);
 }
 return out.sort((a,b)=>(a.sortOrder??99)-(b.sortOrder??99));
}
export {publicSlugFor};
