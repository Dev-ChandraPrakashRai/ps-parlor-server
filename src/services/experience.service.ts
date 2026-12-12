import {ConsoleType,GamingExperience,GamingStation,Parlor} from '../models';
import {EXPERIENCE_DEFS,defFor,publicSlugFor,resolveExperienceStatus} from '../config/experiences';

// Rate resolution (rupees/hour/person): PS5/PS4 follow the console price so
// admin console-price edits reflect instantly; wheel/GTA6 follow the parlor
// doc rates (admin PUT /experiences/:slug), constants as defaults.
export async function ratePerHourFor(slugOrDbSlug:string):Promise<number>{
 const def=defFor(slugOrDbSlug);
 if(!def) throw Object.assign(new Error('Experience not found'),{status:404,code:'EXPERIENCE_NOT_FOUND'});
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
export function stationSupportsExperience(slugOrDbSlug:string,station:any):boolean{
 const def=defFor(slugOrDbSlug); if(!def||!station) return false;
 const consoleSlug=station.consoleTypeId?.slug;
 if(consoleSlug&&consoleSlug!==def.consoleSlug) return false;
 if(def.slug==='wheel'&&!(station.equipment||[]).includes('steering-wheel')) return false;
 return true;
}

// Canonical experiences list for GET /api/experiences (+ admin variant with
// mapped station counts). Merges config defs with stored GamingExperience
// docs (status/players/compatibility) and live rates.
export async function listExperiences(withStationCounts=false){
 // withStationCounts=true is the admin variant: includes hidden rows so the
 // owner can restore them. Public list excludes hidden entirely.
 const [docs,stations]:any[]=await Promise.all([
  GamingExperience.find({}),
  withStationCounts?GamingStation.find({status:'active'}).populate('consoleTypeId'):Promise.resolve([]),
 ]);
 const byDbSlug=new Map(docs.map((d:any)=>[d.slug,d]));
 const out:any[]=[];
 for(const def of EXPERIENCE_DEFS){
  const doc:any=byDbSlug.get(def.dbSlug);
  const ratePerHour=await ratePerHourFor(def.slug);
  const status=resolveExperienceStatus(doc,def);
  if(!withStationCounts&&status==='hidden') continue;
  const row:any={
   _id:doc?._id,slug:def.slug,name:doc?.name||def.name,
   ratePerHour,ratePaise:Math.round(ratePerHour*100),
   ratePerPersonPerHour:ratePerHour,pricePerHourPerPersonPaise:Math.round(ratePerHour*100),
   status,bookable:status==='active',consoleSlug:def.consoleSlug,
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
 return out;
}
export {publicSlugFor};
