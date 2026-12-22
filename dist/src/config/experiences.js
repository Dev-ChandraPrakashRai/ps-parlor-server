"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_PLAYERS = exports.defFor = exports.publicSlugFor = exports.dbSlugFor = exports.isValidExperienceStatus = exports.EXPERIENCE_STATUSES = exports.gameConsoleKey = exports.isConsoleSlug = exports.CONSOLE_SLUGS = exports.EXPERIENCE_DEFS = void 0;
exports.resolveExperienceStatus = resolveExperienceStatus;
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
    { slug: 'gta6', dbSlug: 'gta6', name: 'GTA 6 Special', consoleSlug: 'ps5', defaultRatePerHour: 150, status: 'coming_soon', description: 'GTA VI — PS5 ka special game', sortOrder: 3 },
    { slug: 'wheel', dbSlug: 'steering-wheel', name: 'Steering Wheel Racing', consoleSlug: 'ps5', defaultRatePerHour: 150, status: 'active', description: 'Racing rig with steering wheel (Station 1)', sortOrder: 4 },
];
// Booking console select me sirf ye teen dikhte hain (2026-12-22).
// GTA6 console card nahi hai — wo PS5 ke andar ek game hai (extra price
// ke saath); uska card sirf splash/login showcase ke liye rehta hai.
exports.CONSOLE_SLUGS = ['ps4', 'ps5', 'wheel'];
const isConsoleSlug = (slug) => exports.CONSOLE_SLUGS.includes((slug === 'steering-wheel' ? 'wheel' : slug));
exports.isConsoleSlug = isConsoleSlug;
// Game consoleSlugs me 'wheel' use hota hai; experience slug 'wheel' /
// db slug 'steering-wheel' dono usi par map hote hain.
const gameConsoleKey = (expSlug) => expSlug === 'steering-wheel' ? 'wheel' : expSlug;
exports.gameConsoleKey = gameConsoleKey;
// Owner-controlled visibility (admin Experiences page): active = bookable,
// coming_soon/maintenance = shown with badge, not bookable, hidden = removed from user
// app entirely. DB doc status is authoritative; def.status is only the
// default when no doc exists yet (GTA6 defaults coming_soon, owner can
// activate it from admin).
exports.EXPERIENCE_STATUSES = ['active', 'coming_soon', 'maintenance', 'hidden'];
const isValidExperienceStatus = (v) => exports.EXPERIENCE_STATUSES.includes(v);
exports.isValidExperienceStatus = isValidExperienceStatus;
// Legacy 'inactive' (old admin toggle) maps to hidden.
function resolveExperienceStatus(doc, def) {
    if (doc) {
        if (doc.isActive === false || doc.status === 'inactive')
            return 'hidden';
        if ((0, exports.isValidExperienceStatus)(doc.status))
            return doc.status;
    }
    return (0, exports.isValidExperienceStatus)(def.status) ? def.status : 'active';
}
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
