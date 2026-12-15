"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
// Flexible Booking V2 migration: backfill exact UTC timestamps from the
// existing IST date + startMin/endMin. Dry-run by default; pass --apply to
// write. Never deletes or reprices anything; ambiguous rows are reported.
//   npx tsx src/seed/migrate-flexible.ts [--apply]
const mongoose_1 = __importDefault(require("mongoose"));
const models_1 = require("../models");
const flexible_service_1 = require("../services/flexible.service");
async function main() {
    const apply = process.argv.includes('--apply');
    const uri = process.env.MONGO_URI;
    if (!uri)
        throw new Error('MONGO_URI not set');
    await mongoose_1.default.connect(uri);
    let updated = 0, skipped = 0, ambiguous = 0;
    for (const Model of [models_1.Booking, models_1.BookingHold]) {
        const rows = await Model.find({ scheduledStartAt: { $exists: false } });
        for (const r of rows) {
            if (!r.date || r.startMin == null || r.endMin == null || r.endMin <= r.startMin) {
                ambiguous++;
                continue;
            }
            if (apply) {
                r.scheduledStartAt = (0, flexible_service_1.istToUtc)(r.date, r.startMin);
                r.scheduledEndAt = (0, flexible_service_1.istToUtc)(r.date, r.endMin);
                r.durationMinutes = r.endMin - r.startMin;
                r.startMode = r.startMode || 'SCHEDULED';
                await r.save();
                updated++;
            }
            else
                skipped++;
        }
    }
    console.log(JSON.stringify({ apply, updated, wouldUpdate: skipped, ambiguous }, null, 2));
    await mongoose_1.default.disconnect();
}
main().catch(e => { console.error(e); process.exit(1); });
