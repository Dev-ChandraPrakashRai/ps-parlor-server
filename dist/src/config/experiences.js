"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_PLAYERS = exports.defFor = exports.publicSlugFor = exports.dbSlugFor = exports.EXPERIENCE_DEFS = void 0;
exports.validatePlayerCount = validatePlayerCount;
// NOVYX experiences — business source of truth (Master Prompt §01/§07).
// Rates are PER HOUR PER PERSON: total = rate × hours × playerCount − coupon.
// PS5/PS4 rates live on ConsoleType.pricePerHour (admin price edits reflect
// immediately); Steering Wheel / GTA 6 rates live on the Parlor doc
// (wheelRate/gta6Rate) with these constants as defaults.
// Money note (documented deviation): the booking engine keeps rupees as the
// primary amount fields (subtotal/discount/total) with paise snapshots
// alongside, and IST date strings — full paise-only accounting + Mongo
// transactions from the blueprint need a replica set, which the local
// built-in single-node MongoDB does not provide.
exports.EXPERIENCE_DEFS = [
    { slug: 'ps5', dbSlug: 'ps5', name: 'PS5', consoleSlug: 'ps5', defaultRatePerHour: 120, status: 'active', description: '4K • 120 FPS • latest games', sortOrder: 1 },
    { slug: 'ps4', dbSlug: 'ps4', name: 'PS4', consoleSlug: 'ps4', defaultRatePerHour: 70, status: 'active', description: 'Full HD gaming, classic library', sortOrder: 2 },
    { slug: 'gta6', dbSlug: 'gta6', name: 'GTA 6 Special', consoleSlug: 'ps5', defaultRatePerHour: 200, status: 'coming_soon', description: 'GTA VI special session — coming soon', sortOrder: 3 },
    { slug: 'wheel', dbSlug: 'steering-wheel', name: 'Steering Wheel Racing', consoleSlug: 'ps5', defaultRatePerHour: 150, status: 'active', description: 'Racing rig with steering wheel (Station 1)', sortOrder: 4 },
];
// Public slug 'wheel' maps to the stored GamingExperience slug
// 'steering-wheel' (seeded in the ASTRANOVA era); accept both everywhere.
const dbSlugFor = (slug) => slug === 'wheel' ? 'steering-wheel' : slug;
exports.dbSlugFor = dbSlugFor;
const publicSlugFor = (dbSlug) => dbSlug === 'steering-wheel' ? 'wheel' : dbSlug;
exports.publicSlugFor = publicSlugFor;
const defFor = (slugOrDbSlug) => exports.EXPERIENCE_DEFS.find(d => d.slug === slugOrDbSlug || d.dbSlug === slugOrDbSlug);
exports.defFor = defFor;
exports.MAX_PLAYERS = 4;
function validatePlayerCount(raw) {
    const n = Number(raw ?? 1);
    if (!Number.isInteger(n) || n < 1 || n > exports.MAX_PLAYERS)
        throw Object.assign(new Error(`Player count 1-${exports.MAX_PLAYERS} ke beech hona chahiye`), { status: 422, code: 'PLAYER_COUNT_INVALID' });
    return n;
}
