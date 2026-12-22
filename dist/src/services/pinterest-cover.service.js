"use strict";
// Pinterest pin link -> direct cover image URL.
//
// Admin Games cover field me Pinterest pin page ka link (pinterest.com/pin/…
// ya pin.it short link) dalne par photo khud nikalti hai: pin page fetch karke
// og:image (i.pinimg.com) nikala jata hai aur cover me wahi direct image URL
// save hota hai. Direct image link pehle jaisa chalta hai.
//
// Security: sirf Pinterest domains resolve hote hain (pin.it, pinterest.*),
// har redirect hop bhi allowlist me hona chahiye, aur final image sirf
// i.pinimg.com par honi chahiye. Arbitrary URL fetch / SSRF nahi khulta.
Object.defineProperty(exports, "__esModule", { value: true });
exports.PinterestCoverError = void 0;
exports.isPinterestPinUrl = isPinterestPinUrl;
exports.extractPinImageFromHtml = extractPinImageFromHtml;
exports.isPinimgUrl = isPinimgUrl;
exports.resolvePinterestCover = resolvePinterestCover;
const PINTEREST_HOST = /^(www\.)?pinterest\.[a-z]{2,}(\.[a-z]{2})?$/i;
function isPinterestPinUrl(value) {
    if (typeof value !== 'string')
        return false;
    let u;
    try {
        u = new URL(value.trim());
    }
    catch {
        return false;
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:')
        return false;
    const host = u.hostname.toLowerCase();
    if (host === 'pin.it')
        return u.pathname.length > 1;
    // country subdomains: in.pinterest.com, jp.pinterest.com, uk.pinterest.com…
    const bare = host.replace(/^[a-z]{2}\./, '');
    if (PINTEREST_HOST.test(host) || PINTEREST_HOST.test(bare)) {
        return /^\/pin\/[^/]+/.test(u.pathname);
    }
    return false;
}
function isAllowedFetchHost(host) {
    const h = host.toLowerCase();
    if (h === 'pin.it')
        return true;
    const bare = h.replace(/^[a-z]{2}\./, '');
    return PINTEREST_HOST.test(h) || PINTEREST_HOST.test(bare);
}
function decodeEntities(s) {
    return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}
// og:image / twitter:image pehle, warna page me pehla bada i.pinimg.com image.
function extractPinImageFromHtml(html) {
    const meta = (key) => {
        const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`, 'i');
        const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`, 'i');
        const m = html.match(re1) || html.match(re2);
        return m ? decodeEntities(m[1]) : null;
    };
    for (const key of ['og:image', 'twitter:image']) {
        const v = meta(key);
        // Galat/deleted pin par Pinterest apna logo og:image me deta hai — wo
        // cover nahi hai, use photo mat mano.
        if (v && isPinimgUrl(v) && !v.includes('d53b014d86a6b6761bf649a0ed813c2b'))
            return upgradePinimgSize(v);
    }
    // Page ke andar ke dusre i.pinimg.com links related pins ke ho sakte hain,
    // isliye sirf og:image/twitter:image hi asal pin ki photo mani jati hai.
    return null;
}
function isPinimgUrl(value) {
    try {
        const u = new URL(value);
        return u.protocol === 'https:' && u.hostname.toLowerCase() === 'i.pinimg.com'
            && /\.(jpe?g|png|webp)$/i.test(u.pathname);
    }
    catch {
        return false;
    }
}
// Chhota thumbnail aaya ho to 736x wala size lo (cover card ke liye saaf).
function upgradePinimgSize(url) {
    return url.replace(/i\.pinimg\.com\/(236x|474x|564x)\//, 'i.pinimg.com/736x/');
}
class PinterestCoverError extends Error {
    code = 'PINTEREST_COVER_FAILED';
}
exports.PinterestCoverError = PinterestCoverError;
// Pin link ko direct i.pinimg.com image URL me badlo. Fail par
// PinterestCoverError throw hota hai taaki galat cover save na ho.
async function resolvePinterestCover(rawUrl, fetchFn = fetch) {
    if (!isPinterestPinUrl(rawUrl)) {
        throw new PinterestCoverError('Ye Pinterest pin link nahi lag raha. Pin khol kar uska link copy karo (pinterest.com/pin/… ya pin.it/…).');
    }
    let current = rawUrl.trim();
    for (let hop = 0; hop <= 5; hop++) {
        const u = new URL(current);
        if (!isAllowedFetchHost(u.hostname)) {
            throw new PinterestCoverError('Pinterest link kisi aur site par ja raha hai, isliye photo nahi li gayi.');
        }
        let res;
        try {
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), 12000) : null;
            try {
                res = await fetchFn(current, {
                    redirect: 'manual',
                    signal: ctrl?.signal,
                    headers: {
                        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
                        'accept': 'text/html,application/xhtml+xml',
                        'accept-language': 'en-US,en;q=0.9',
                    },
                });
            }
            finally {
                if (timer)
                    clearTimeout(timer);
            }
        }
        catch {
            throw new PinterestCoverError('Pinterest se photo nahi aa payi (network/timeout). Dobara try karo ya photo ka direct link dalo.');
        }
        if (res.status >= 300 && res.status < 400) {
            const loc = res.headers?.get ? res.headers.get('location') : res.headers?.location;
            if (!loc)
                throw new PinterestCoverError('Pinterest link aage nahi badh raha. Pin ka sahi link dalo.');
            current = new URL(loc, current).toString();
            continue;
        }
        if (!res.ok) {
            throw new PinterestCoverError(`Pinterest pin khul nahi paya (${res.status}). Pin public hai ya nahi check karo, ya photo ka direct link dalo.`);
        }
        const html = String(await res.text()).slice(0, 3_000_000);
        const image = extractPinImageFromHtml(html);
        if (!image) {
            throw new PinterestCoverError('Is pin se photo nahi mili. Dusra pin try karo ya photo ka direct link (i.pinimg.com/…jpg) dalo.');
        }
        return image;
    }
    throw new PinterestCoverError('Pinterest link bahut baar redirect ho raha hai. Pin ka seedha link dalo.');
}
