"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.applyCoupon = applyCoupon;
exports.priceFor = priceFor;
function applyCoupon(subtotal, c) { if (!c)
    return { discount: 0, total: subtotal, valid: true }; if (subtotal < c.minAmount)
    return { discount: 0, total: subtotal, valid: false, reason: 'Minimum booking amount not reached' }; let d = c.type === 'percent' ? Math.floor(subtotal * c.value / 100) : c.value; if (c.maxDiscount)
    d = Math.min(d, c.maxDiscount); d = Math.min(d, subtotal); return { discount: d, total: subtotal - d, valid: true }; }
function priceFor(hours, perHour, taxRate = 0) { const subtotal = Math.round(hours * perHour); const tax = Math.round(subtotal * taxRate); return { subtotal, tax, total: subtotal + tax }; }
