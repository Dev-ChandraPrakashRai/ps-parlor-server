"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ensureAstranova = void 0;
exports.seedIfEmpty = seedIfEmpty;
exports.ensureNovyx = ensureNovyx;
const password_1 = require("../utils/password");
const walkin_service_1 = require("../services/walkin.service");
const models_1 = require("../models");
// Idempotent first-boot seed: fills an empty database with the launch data.
// Runs on server start so a fresh deploy (e.g. Render) is usable immediately.
async function seedIfEmpty() {
    // Rough demo login for exploring the customer app (owner's instruction).
    // Login with phone 9999999999 or email demo@psparlor.in, password Demo@123.
    const demoPhone = '9999999999';
    if (!(await models_1.User.findOne({ phone: demoPhone }))) {
        await models_1.User.create({ name: 'Demo User', phone: demoPhone, email: 'demo@psparlor.in', passwordHash: await (0, password_1.hashPassword)('Demo@123'), role: 'customer' });
        console.log('Demo user created (demo@psparlor.in / Demo@123)');
    }
    const existing = await models_1.Parlor.countDocuments();
    if (existing > 0) {
        await ensureNovyx();
        return;
    }
    console.log('Empty database — seeding launch data…');
    const parlor = await models_1.Parlor.create({ name: 'NOVYX', description: 'PS5 & PS4 gaming — 4K TVs, premium controllers and steering-wheel racing.', images: ['https://images.unsplash.com/photo-1606813907291-d86efa9b94db?w=1200'], address: 'MG Road, Bengaluru', city: 'Bengaluru', lat: 12.9756, lng: 77.6066, phone: '', openTime: '10:00', closeTime: '23:00', facilities: ['AC', 'Comfortable seating', 'Gaming headset', 'High-speed internet', 'Snacks', 'Private gaming rooms'], rules: ['No outside food in gaming zone', 'Arrive 10 min early'], payAtParlor: true, walkinCode: (0, walkin_service_1.generateWalkinCode)() });
    const ps5 = await models_1.ConsoleType.create({ name: 'PS5 Premium', slug: 'ps5', description: '4K • 120 FPS • Latest Games', pricePerHour: 120, features: ['4K TV', 'DualSense controller', 'Latest games'] });
    const ps4 = await models_1.ConsoleType.create({ name: 'PS4 Classic', slug: 'ps4', description: 'Full HD • Great Games Collection', pricePerHour: 70, features: ['FHD TV', 'Classic library'] });
    for (let i = 1; i <= 4; i++)
        await models_1.GamingStation.create({ parlorId: parlor._id, name: `Station ${i}`, consoleTypeId: i <= 3 ? ps5._id : ps4._id, displaySpec: i <= 3 ? 'PS5 • 4K TV' : 'PS4 • FHD TV', features: ['Premium Controller'], equipment: i === 1 ? ['steering-wheel'] : [] });
    const games = [['FC 26', 'Sports', 'ps5', '/games/fc-26.jpg'], ['Spider-Man 2', 'Action', 'ps5', '/games/spider-man-2.jpg'], ['God of War Ragnarök', 'Action', 'ps5', '/games/god-of-war-ragnarok.jpg'], ['Mortal Kombat', 'Fighting', 'ps5', '/games/mortal-kombat.jpg'], ['GTA V', 'Open World', 'ps4', '/games/gta-v.jpg'], ['Call of Duty', 'Shooter', 'ps5', '/games/call-of-duty.jpg'], ['Tekken 8', 'Fighting', 'ps5', '/games/tekken-8.jpg'], ['WWE 2K', 'Sports', 'ps4', '/games/wwe-2k.jpg']];
    for (const [title, genre, slug, cover] of games)
        await models_1.Game.create({ title, genre, consoleSlugs: [slug], description: `${title} — available at the parlor.`, multiplayer: '1-2 players', featured: true, cover });
    await models_1.Coupon.create({ code: 'WELCOME10', type: 'percent', value: 10, minAmount: 100, maxDiscount: 100, endsAt: new Date(Date.now() + 90 * 86400000), title: '10% off', description: '10% off up to ₹100' });
    await (0, exports.ensureAstranova)();
    console.log('Seed complete, parlor', parlor._id.toString());
}
// Idempotent NOVYX migration: runs on every boot so an existing database
// (old PlayStation/ATOM/ASTRANOVA branding + per-station pricing) picks up
// the NOVYX brand, per-person rates and the four gaming experiences.
async function ensureNovyx() {
    const parlor = await models_1.Parlor.findOne().select('+walkinCode');
    await (0, walkin_service_1.ensureWalkinCode)(parlor); // walk-in QR code exists from first boot
    if (parlor && (/playstation gaming parlor|^atom|astranova/i.test(parlor.name || ''))) {
        parlor.name = 'NOVYX';
        await parlor.save();
    }
    // Console display rates follow the new per-person rates (only when they
    // still hold the superseded launch values, never overriding owner edits).
    await models_1.ConsoleType.updateOne({ slug: 'ps5', pricePerHour: 150 }, { $set: { pricePerHour: 120 } });
    await models_1.ConsoleType.updateOne({ slug: 'ps4', pricePerHour: 100 }, { $set: { pricePerHour: 70 } });
    const stations = await models_1.GamingStation.find({ status: 'active' }).populate('consoleTypeId');
    // Steering wheel lives on Station 1 (first PS5 station as fallback).
    if (!stations.some(st => (st.equipment || []).includes('steering-wheel'))) {
        const rig = stations.find(st => st.name === 'Station 1') || stations.find(st => st.consoleTypeId?.slug === 'ps5');
        if (rig) {
            rig.equipment = [...(rig.equipment || []), 'steering-wheel'];
            await rig.save();
        }
    }
    const games = await models_1.Game.find({});
    const slugOf = (st) => st.consoleTypeId?.slug || '';
    const stBy = (slug) => stations.filter(st => slugOf(st) === slug).map(st => st._id);
    const gmBy = (slug) => games.filter(g => g.status === 'active' && (g.consoleSlugs || []).includes(slug)).map(g => g._id);
    const racing = games.filter(g => g.status === 'active' && /racing/i.test(g.genre || '')).map(g => g._id);
    // GTA VI: pehle sirf Coming Soon experience tha; ab PS5 ke andar game hai
    // (2026-12-22). Ek-baari migration (slug marker se): showcase total
    // (gta6Rate, jaise 150) - PS5 rate (120) = game extra (30). Admin ki
    // current status preserve hoti hai — Active card hai to game Active,
    // Coming Soon hai to game Coming Soon. Uske baad admin Games page se
    // price/status badalta hai, boot kabhi overwrite nahi karta.
    let gtaGame = games.find(g => g.slug === 'gta6') || games.find(g => /gta\s*(vi|6)/i.test(g.title || ''));
    if (!gtaGame) {
        gtaGame = await models_1.Game.create({ title: 'GTA VI', slug: 'gta6', genre: 'Open World', consoleSlugs: ['ps5'], pricePerHour: 30, description: 'GTA VI — PS5 special game at NOVYX.', multiplayer: '1-2 players', minPlayers: 1, maxPlayers: 2, featured: true, status: 'coming_soon', cover: '/games/gta-v.jpg' });
    }
    else if (!gtaGame.slug) {
        const [ps5ct, gtaExp] = await Promise.all([models_1.ConsoleType.findOne({ slug: 'ps5' }), models_1.GamingExperience.findOne({ slug: 'gta6' })]);
        const total = parlor?.gta6Rate > 0 ? parlor.gta6Rate : 150;
        gtaGame.slug = 'gta6';
        gtaGame.pricePerHour = Math.max(0, Math.round(total - (ps5ct?.pricePerHour || 120)));
        const expStatus = gtaExp?.status || 'coming_soon';
        gtaGame.status = expStatus === 'active' ? 'active' : expStatus === 'hidden' || expStatus === 'inactive' ? 'hidden' : 'coming_soon';
        if (!(gtaGame.consoleSlugs || []).includes('ps5'))
            gtaGame.consoleSlugs = [...(gtaGame.consoleSlugs || []), 'ps5'];
        await gtaGame.save();
    }
    const defs = [
        { slug: 'ps4', name: 'PS4', description: 'Full HD gaming, classic library', pricePerHourPerPersonPaise: 7000, compatibleStationIds: stBy('ps4'), compatibleGameIds: gmBy('ps4'), minPlayers: 1, maxPlayers: 4, status: 'active', sortOrder: 1 },
        { slug: 'ps5', name: 'PS5', description: '4K • 120 FPS • latest games', pricePerHourPerPersonPaise: 12000, compatibleStationIds: stBy('ps5'), compatibleGameIds: gmBy('ps5'), minPlayers: 1, maxPlayers: 4, status: 'active', sortOrder: 2 },
        { slug: 'gta6', name: 'GTA 6 Special', description: 'GTA VI — PS5 ka special game', pricePerHourPerPersonPaise: 15000, compatibleStationIds: stBy('ps5'), compatibleGameIds: [], minPlayers: 1, maxPlayers: 2, status: 'coming_soon', sortOrder: 3 },
        { slug: 'steering-wheel', name: 'Steering Wheel Racing', description: 'Racing rig with steering wheel (Station 1)', pricePerHourPerPersonPaise: 15000, compatibleStationIds: stations.filter(st => (st.equipment || []).includes('steering-wheel')).map(st => st._id), compatibleGameIds: racing, minPlayers: 1, maxPlayers: 2, status: 'active', sortOrder: 4 },
    ];
    for (const d of defs) {
        // status + rate are owner-controlled from admin: set only on first
        // insert, never overwrite on boot (else Hidden/Coming Soon resets).
        const { status, pricePerHourPerPersonPaise, ...rest } = d;
        await models_1.GamingExperience.findOneAndUpdate({ slug: d.slug }, { $set: { ...rest, isActive: true }, $setOnInsert: { status, pricePerHourPerPersonPaise } }, { upsert: true, new: true });
    }
}
exports.ensureAstranova = ensureNovyx;
