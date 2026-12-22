"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const pinterest_cover_service_1 = require("../src/services/pinterest-cover.service");
const OG = 'https://i.pinimg.com/736x/0c/d6/81/0cd681074c0f8fbc6af29c449a8b76e7.jpg';
const PIN_HTML = `<html><head><meta property="og:image" content="${OG}"></head><body>pin</body></html>`;
(0, vitest_1.describe)('pinterest pin link pehchan', () => {
    (0, vitest_1.it)('pin page aur pin.it link pehchanta hai', () => {
        (0, vitest_1.expect)((0, pinterest_cover_service_1.isPinterestPinUrl)('https://www.pinterest.com/pin/1062779212079545273/')).toBe(true);
        (0, vitest_1.expect)((0, pinterest_cover_service_1.isPinterestPinUrl)('https://in.pinterest.com/pin/1062779212079545273/')).toBe(true);
        (0, vitest_1.expect)((0, pinterest_cover_service_1.isPinterestPinUrl)('https://pinterest.co.uk/pin/123--456/')).toBe(true);
        (0, vitest_1.expect)((0, pinterest_cover_service_1.isPinterestPinUrl)('https://pin.it/4AbCdEf')).toBe(true);
    });
    (0, vitest_1.it)('direct image aur dusri site ko pin nahi manta', () => {
        (0, vitest_1.expect)((0, pinterest_cover_service_1.isPinterestPinUrl)(OG)).toBe(false);
        (0, vitest_1.expect)((0, pinterest_cover_service_1.isPinterestPinUrl)('https://example.com/pin/123')).toBe(false);
        (0, vitest_1.expect)((0, pinterest_cover_service_1.isPinterestPinUrl)('https://www.pinterest.com/search/pins/?q=gta')).toBe(false);
        (0, vitest_1.expect)((0, pinterest_cover_service_1.isPinterestPinUrl)('not a url')).toBe(false);
        (0, vitest_1.expect)((0, pinterest_cover_service_1.isPinterestPinUrl)('')).toBe(false);
    });
});
(0, vitest_1.describe)('pin page se photo nikalna', () => {
    (0, vitest_1.it)('og:image nikalta hai', () => {
        (0, vitest_1.expect)((0, pinterest_cover_service_1.extractPinImageFromHtml)(PIN_HTML)).toBe(OG);
        (0, vitest_1.expect)((0, pinterest_cover_service_1.extractPinImageFromHtml)(`<meta content="${OG}" property="og:image">`)).toBe(OG);
    });
    (0, vitest_1.it)('chhota thumbnail 736x ho jata hai, galat host nahi leta', () => {
        (0, vitest_1.expect)((0, pinterest_cover_service_1.extractPinImageFromHtml)('<meta property="og:image" content="https://i.pinimg.com/236x/ab/cd/ef.jpg">'))
            .toBe('https://i.pinimg.com/736x/ab/cd/ef.jpg');
        (0, vitest_1.expect)((0, pinterest_cover_service_1.extractPinImageFromHtml)('<meta property="og:image" content="https://evil.example.com/x.jpg">')).toBeNull();
        (0, vitest_1.expect)((0, pinterest_cover_service_1.extractPinImageFromHtml)('<html>no image</html>')).toBeNull();
    });
});
(0, vitest_1.describe)('resolvePinterestCover', () => {
    (0, vitest_1.it)('pin link se direct image URL deta hai', async () => {
        const fetchFn = async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => PIN_HTML });
        await (0, vitest_1.expect)((0, pinterest_cover_service_1.resolvePinterestCover)('https://in.pinterest.com/pin/1062779212079545273/', fetchFn)).resolves.toBe(OG);
    });
    (0, vitest_1.it)('pin.it redirect follow karke photo lata hai', async () => {
        const fetchFn = async (url) => url.includes('pin.it')
            ? { ok: false, status: 302, headers: { get: (h) => h === 'location' ? 'https://www.pinterest.com/pin/123/' : null }, text: async () => '' }
            : { ok: true, status: 200, headers: { get: () => null }, text: async () => PIN_HTML };
        await (0, vitest_1.expect)((0, pinterest_cover_service_1.resolvePinterestCover)('https://pin.it/4AbCdEf', fetchFn)).resolves.toBe(OG);
    });
    (0, vitest_1.it)('redirect dusri site par jaye to rok deta hai (SSRF nahi)', async () => {
        const fetchFn = async () => ({ ok: false, status: 302, headers: { get: () => 'https://169.254.169.254/latest/meta-data/' }, text: async () => '' });
        await (0, vitest_1.expect)((0, pinterest_cover_service_1.resolvePinterestCover)('https://pin.it/4AbCdEf', fetchFn)).rejects.toBeInstanceOf(pinterest_cover_service_1.PinterestCoverError);
    });
    (0, vitest_1.it)('galat link / photo na mile to saaf error', async () => {
        await (0, vitest_1.expect)((0, pinterest_cover_service_1.resolvePinterestCover)('https://example.com/pin/1')).rejects.toBeInstanceOf(pinterest_cover_service_1.PinterestCoverError);
        const noImg = async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '<html></html>' });
        await (0, vitest_1.expect)((0, pinterest_cover_service_1.resolvePinterestCover)('https://www.pinterest.com/pin/123/', noImg)).rejects.toBeInstanceOf(pinterest_cover_service_1.PinterestCoverError);
        const gone = async () => ({ ok: false, status: 404, headers: { get: () => null }, text: async () => '' });
        await (0, vitest_1.expect)((0, pinterest_cover_service_1.resolvePinterestCover)('https://www.pinterest.com/pin/123/', gone)).rejects.toBeInstanceOf(pinterest_cover_service_1.PinterestCoverError);
    });
});
