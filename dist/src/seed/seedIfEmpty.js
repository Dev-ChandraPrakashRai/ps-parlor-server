"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.seedIfEmpty = seedIfEmpty;
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const models_1 = require("../models");
// Idempotent first-boot seed: fills an empty database with the launch data.
// Runs on server start so a fresh deploy (e.g. Render) is usable immediately.
async function seedIfEmpty() {
    // Rough demo login for exploring the customer app (owner's instruction).
    // Login with phone 9999999999 or email demo@psparlor.in, password Demo@123.
    const demoPhone = '9999999999';
    if (!(await models_1.User.findOne({ phone: demoPhone }))) {
        await models_1.User.create({ name: 'Demo User', phone: demoPhone, email: 'demo@psparlor.in', passwordHash: await bcryptjs_1.default.hash('Demo@123', 12), role: 'customer' });
        console.log('Demo user created (demo@psparlor.in / Demo@123)');
    }
    const existing = await models_1.Parlor.countDocuments();
    if (existing > 0)
        return;
    console.log('Empty database — seeding launch data…');
    const parlor = await models_1.Parlor.create({ name: 'PlayStation Gaming Parlor', description: 'Premium PS5 & PS4 lounge — 4K TVs, premium controllers, AC gaming zones.', images: ['https://images.unsplash.com/photo-1606813907291-d86efa9b94db?w=1200'], address: 'MG Road, Bengaluru', city: 'Bengaluru', lat: 12.9756, lng: 77.6066, phone: '', openTime: '10:00', closeTime: '23:00', facilities: ['AC', 'Comfortable seating', 'Gaming headset', 'High-speed internet', 'Snacks', 'Private gaming rooms'], rules: ['No outside food in gaming zone', 'Arrive 10 min early'], payAtParlor: true });
    const ps5 = await models_1.ConsoleType.create({ name: 'PS5 Premium', slug: 'ps5', description: '4K • 120 FPS • Latest Games', pricePerHour: 150, features: ['4K TV', 'DualSense controller', 'Latest games'] });
    const ps4 = await models_1.ConsoleType.create({ name: 'PS4 Classic', slug: 'ps4', description: 'Full HD • Great Games Collection', pricePerHour: 100, features: ['FHD TV', 'Classic library'] });
    for (let i = 1; i <= 4; i++)
        await models_1.GamingStation.create({ parlorId: parlor._id, name: `Station ${i}`, consoleTypeId: i <= 3 ? ps5._id : ps4._id, displaySpec: i <= 3 ? 'PS5 • 4K TV' : 'PS4 • FHD TV', features: ['Premium Controller'] });
    const games = [['FC 26', 'Sports', 'ps5', '/games/fc-26.jpg'], ['Spider-Man 2', 'Action', 'ps5', '/games/spider-man-2.jpg'], ['God of War Ragnarök', 'Action', 'ps5', '/games/god-of-war-ragnarok.jpg'], ['Mortal Kombat', 'Fighting', 'ps5', '/games/mortal-kombat.jpg'], ['GTA V', 'Open World', 'ps4', '/games/gta-v.jpg'], ['Call of Duty', 'Shooter', 'ps5', '/games/call-of-duty.jpg'], ['Tekken 8', 'Fighting', 'ps5', '/games/tekken-8.jpg'], ['WWE 2K', 'Sports', 'ps4', '/games/wwe-2k.jpg']];
    for (const [title, genre, slug, cover] of games)
        await models_1.Game.create({ title, genre, consoleSlugs: [slug], description: `${title} — available at the parlor.`, multiplayer: '1-2 players', featured: true, cover });
    await models_1.Coupon.create({ code: 'WELCOME10', type: 'percent', value: 10, minAmount: 100, maxDiscount: 100, endsAt: new Date(Date.now() + 90 * 86400000), title: '10% off', description: '10% off up to ₹100' });
    console.log('Seed complete, parlor', parlor._id.toString());
}
