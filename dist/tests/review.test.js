"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const review_service_1 = require("../src/services/review.service");
(0, vitest_1.describe)('google review link validation', () => {
    (0, vitest_1.it)('empty link allowed (abhi nahi mila)', () => {
        (0, vitest_1.expect)((0, review_service_1.validateReviewUrl)('')).toBe('');
        (0, vitest_1.expect)((0, review_service_1.validateReviewUrl)(undefined)).toBe('');
        (0, vitest_1.expect)((0, review_service_1.validateReviewUrl)('   ')).toBe('');
    });
    (0, vitest_1.it)('https review short link accepted', () => {
        (0, vitest_1.expect)((0, review_service_1.validateReviewUrl)('https://g.page/r/Cabc123/review')).toBe('https://g.page/r/Cabc123/review');
        (0, vitest_1.expect)((0, review_service_1.validateReviewUrl)(' https://maps.app.goo.gl/xyz ')).toBe('https://maps.app.goo.gl/xyz');
    });
    (0, vitest_1.it)('http / garbage / javascript rejected', () => {
        (0, vitest_1.expect)(() => (0, review_service_1.validateReviewUrl)('http://g.page/r/x')).toThrowError(/https/);
        (0, vitest_1.expect)(() => (0, review_service_1.validateReviewUrl)('not a url')).toThrowError(/https/);
        (0, vitest_1.expect)(() => (0, review_service_1.validateReviewUrl)('javascript:alert(1)')).toThrowError(/https/);
    });
});
(0, vitest_1.describe)('private feedback sanitize (Google review nahi)', () => {
    (0, vitest_1.it)('stars 1-5 accepted, message/name/phone trimmed', () => {
        const f = (0, review_service_1.sanitizeFeedback)({ stars: 5, message: '  mast tha  ', name: ' Ravi ', phone: '+91 98765-43210' });
        (0, vitest_1.expect)(f).toEqual({ stars: 5, message: 'mast tha', name: 'Ravi', phone: '+919876543210' });
        (0, vitest_1.expect)((0, review_service_1.sanitizeFeedback)({ stars: 1 }).stars).toBe(1);
    });
    (0, vitest_1.it)('invalid stars rejected', () => {
        (0, vitest_1.expect)(() => (0, review_service_1.sanitizeFeedback)({ stars: 0 })).toThrowError(/Star/);
        (0, vitest_1.expect)(() => (0, review_service_1.sanitizeFeedback)({ stars: 6 })).toThrowError(/Star/);
        (0, vitest_1.expect)(() => (0, review_service_1.sanitizeFeedback)({})).toThrowError(/Star/);
    });
    (0, vitest_1.it)('long message capped', () => {
        (0, vitest_1.expect)((0, review_service_1.sanitizeFeedback)({ stars: 3, message: 'x'.repeat(5000) }).message.length).toBe(1000);
    });
});
