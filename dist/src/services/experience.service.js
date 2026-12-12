"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.publicSlugFor = exports.ratePaiseFor = void 0;
exports.ratePerHourFor = ratePerHourFor;
exports.stationSupportsExperience = stationSupportsExperience;
exports.listExperiences = listExperiences;
const models_1 = require("../models");
const experiences_1 = require("../config/experiences");
Object.defineProperty(exports, "publicSlugFor", { enumerable: true, get: function () { return experiences_1.publicSlugFor; } });
// Rate resolution (rupees/hour/person): PS5/PS4 follow the console price so
// admin console-price edits reflect instantly; wheel/GTA6 follow the parlor
// doc rates (admin PUT /experiences/:slug), constants as defaults.
async function ratePerHourFor(slugOrDbSlug) {
    const def = (0, experiences_1.defFor)(slugOrDbSlug);
    if (!def)
        throw Object.assign(new Error('Experience not found'), { status: 404, code: 'EXPERIENCE_NOT_FOUND' });
    if (def.slug === 'ps5' || def.slug === 'ps4') {
        const ct = await models_1.ConsoleType.findOne({ slug: def.consoleSlug });
        if (ct?.pricePerHour > 0)
            return ct.pricePerHour;
    }
    else {
        const p = await models_1.Parlor.findOne();
        const r = def.slug === 'wheel' ? p?.wheelRate : p?.gta6Rate;
        if (r > 0)
            return r;
    }
    return def.defaultRatePerHour;
}
const ratePaiseFor = async (slugOrDbSlug) => Math.round((await ratePerHourFor(slugOrDbSlug)) * 100);
exports.ratePaiseFor = ratePaiseFor;
// Station compatibility: PS5/PS4/GTA6 experiences need a station of that
// console; Steering Wheel additionally needs the equipment flag (Station 1).
function stationSupportsExperience(slugOrDbSlug, station) {
    const def = (0, experiences_1.defFor)(slugOrDbSlug);
    if (!def || !station)
        return false;
    const consoleSlug = station.consoleTypeId?.slug;
    if (consoleSlug && consoleSlug !== def.consoleSlug)
        return false;
    if (def.slug === 'wheel' && !(station.equipment || []).includes('steering-wheel'))
        return false;
    return true;
}
// Canonical experiences list for GET /api/experiences (+ admin variant with
// mapped station counts). Merges config defs with stored GamingExperience
// docs (status/players/compatibility) and live rates.
async function listExperiences(withStationCounts = false) {
    // withStationCounts=true is the admin variant: includes hidden rows so the
    // owner can restore them. Public list excludes hidden entirely.
    const [docs, stations] = await Promise.all([
        models_1.GamingExperience.find({}),
        withStationCounts ? models_1.GamingStation.find({ status: 'active' }).populate('consoleTypeId') : Promise.resolve([]),
    ]);
    const byDbSlug = new Map(docs.map((d) => [d.slug, d]));
    const out = [];
    for (const def of experiences_1.EXPERIENCE_DEFS) {
        const doc = byDbSlug.get(def.dbSlug);
        const ratePerHour = await ratePerHourFor(def.slug);
        const status = (0, experiences_1.resolveExperienceStatus)(doc, def);
        if (!withStationCounts && status === 'hidden')
            continue;
        const row = {
            _id: doc?._id, slug: def.slug, name: doc?.name || def.name,
            ratePerHour, ratePaise: Math.round(ratePerHour * 100),
            ratePerPersonPerHour: ratePerHour, pricePerHourPerPersonPaise: Math.round(ratePerHour * 100),
            status, bookable: status === 'active', consoleSlug: def.consoleSlug,
            description: doc?.description || def.description,
            minPlayers: doc?.minPlayers || 1, maxPlayers: doc?.maxPlayers || 4,
            compatibleStationIds: doc?.compatibleStationIds || [],
            compatibleGameIds: doc?.compatibleGameIds || [],
            sortOrder: def.sortOrder,
        };
        if (withStationCounts)
            row.mappedStationCount = stations.filter((s) => stationSupportsExperience(def.slug, s)).length;
        out.push(row);
    }
    return out;
}
