"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const db_1 = require("../config/db");
const models_1 = require("../models");
const seedIfEmpty_1 = require("./seedIfEmpty");
async function main() {
    await (0, db_1.connectDB)();
    await Promise.all([models_1.Parlor.deleteMany({}), models_1.ConsoleType.deleteMany({}), models_1.GamingStation.deleteMany({}), models_1.Game.deleteMany({}), models_1.Coupon.deleteMany({}), models_1.GamingExperience.deleteMany({})]);
    const parlor = await models_1.Parlor.create({ name: 'NOVYX', description: 'Premium PS5 & PS4 lounge — 4K TVs, premium controllers, AC gaming zones.', images: ['https://images.unsplash.com/photo-1606813907291-d86efa9b94db?w=1200'], address: 'MG Road, Bengaluru', city: 'Bengaluru', lat: 12.9756, lng: 77.6066, phone: '', openTime: '10:00', closeTime: '22:00', facilities: ['AC', 'Comfortable seating', 'Gaming headset', 'High-speed internet', 'Snacks', 'Private gaming rooms'], rules: ['No outside food in gaming zone', 'Arrive 10 min early'], payAtParlor: true });
    const ps5 = await models_1.ConsoleType.create({ name: 'PS5 Premium', slug: 'ps5', description: '4K • 120 FPS • Latest Games', pricePerHour: 120, features: ['4K TV', 'DualSense controller', 'Latest games'] });
    const ps4 = await models_1.ConsoleType.create({ name: 'PS4 Classic', slug: 'ps4', description: 'Full HD • Great Games Collection', pricePerHour: 70, features: ['FHD TV', 'Classic library'] });
    for (let i = 1; i <= 4; i++)
        await models_1.GamingStation.create({ parlorId: parlor._id, name: `Station ${i}`, consoleTypeId: i <= 3 ? ps5._id : ps4._id, displaySpec: i <= 3 ? 'PS5 • 4K TV' : 'PS4 • FHD TV', features: ['Premium Controller'], equipment: i === 1 ? ['steering-wheel'] : [] });
    const games = [['FC 26', 'Sports', 'ps5', '/games/fc-26.jpg'], ['Spider-Man 2', 'Action', 'ps5', '/games/spider-man-2.jpg'], ['God of War Ragnarök', 'Action', 'ps5', '/games/god-of-war-ragnarok.jpg'], ['Mortal Kombat', 'Fighting', 'ps5', '/games/mortal-kombat.jpg'], ['GTA V', 'Open World', 'ps4', '/games/gta-v.jpg'], ['Call of Duty', 'Shooter', 'ps5', '/games/call-of-duty.jpg'], ['Tekken 8', 'Fighting', 'ps5', '/games/tekken-8.jpg'], ['WWE 2K', 'Sports', 'ps4', '/games/wwe-2k.jpg']];
    for (const [title, genre, slug, cover] of games)
        await models_1.Game.create({ title, genre, consoleSlugs: [slug], description: `${title} — available at the parlor.`, multiplayer: '1-2 players', featured: true, cover });
    await models_1.Coupon.create({ code: 'WELCOME10', type: 'percent', value: 10, minAmount: 100, maxDiscount: 100, endsAt: new Date(Date.now() + 90 * 86400000), title: '10% off', description: '10% off up to ₹100' });
    await (0, seedIfEmpty_1.ensureNovyx)();
    console.log('Seeded parlor', parlor._id.toString());
    process.exit(0);
}
main();
