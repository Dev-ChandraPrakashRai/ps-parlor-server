// Flexible Booking V2 migration: backfill exact UTC timestamps from the
// existing IST date + startMin/endMin. Dry-run by default; pass --apply to
// write. Never deletes or reprices anything; ambiguous rows are reported.
//   npx tsx src/seed/migrate-flexible.ts [--apply]
import mongoose from 'mongoose';
import {Booking,BookingHold} from '../models';
import {istToUtc} from '../services/flexible.service';

async function main(){
  const apply=process.argv.includes('--apply');
  const uri=process.env.MONGO_URI; if(!uri) throw new Error('MONGO_URI not set');
  await mongoose.connect(uri);
  let updated=0,skipped=0,ambiguous=0;
  for(const Model of [Booking,BookingHold] as any[]){
    const rows=await Model.find({scheduledStartAt:{$exists:false}});
    for(const r of rows){
      if(!r.date||r.startMin==null||r.endMin==null||r.endMin<=r.startMin){ ambiguous++; continue; }
      if(apply){
        r.scheduledStartAt=istToUtc(r.date,r.startMin);
        r.scheduledEndAt=istToUtc(r.date,r.endMin);
        r.durationMinutes=r.endMin-r.startMin;
        r.startMode=r.startMode||'SCHEDULED';
        await r.save(); updated++;
      } else skipped++;
    }
  }
  console.log(JSON.stringify({apply,updated,wouldUpdate:skipped,ambiguous},null,2));
  await mongoose.disconnect();
}
main().catch(e=>{ console.error(e); process.exit(1); });
