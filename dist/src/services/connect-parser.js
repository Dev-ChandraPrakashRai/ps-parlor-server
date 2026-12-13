"use strict";
// Navi Connect evidence parsing (pure functions, no I/O).
//
// The Android observer normally sends structured fields parsed on-device.
// This server-side parser is the fallback for rawText-only evidence and for
// bank-statement CSV import. It extracts ONLY what the text plainly carries:
// a credit amount, a bank reference (UTR/txn id) and a payer hint. Anything
// it cannot read stays undefined — matching then relies on amount + account
// + time window and can at best reach POSSIBLE_MATCH.
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseEvidenceText = parseEvidenceText;
exports.parseCsv = parseCsv;
exports.parseStatementCsv = parseStatementCsv;
const normRef = (v) => v.trim().toUpperCase().replace(/[\s-]/g, '');
function parseEvidenceText(raw) {
    const text = String(raw || '').replace(/\s+/g, ' ').trim();
    const out = {};
    if (!text)
        return out;
    if (/\b(credited|received|credit)\b/i.test(text))
        out.isCredit = true;
    else if (/\b(debited|debit|sent|paid to)\b/i.test(text))
        out.isCredit = false;
    // Amount: ₹480, Rs. 480.00, INR 1,200.50 — first money-looking number.
    const amt = text.match(/(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i)
        || text.match(/([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:₹|Rs\.?|INR)\b/i);
    if (amt) {
        const rupees = parseFloat(amt[1].replace(/,/g, ''));
        if (Number.isFinite(rupees) && rupees > 0)
            out.amountPaise = Math.round(rupees * 100);
    }
    // Reference: labelled UTR / ref / txn id first, else a bare 12-digit UPI
    // reference (RRN). Booking codes (PSB…) are also exact references.
    const labelled = text.match(/\b(?:UTR|UPI\s*Ref(?:erence)?(?:\s*No\.?)?|Ref(?:erence)?\s*(?:No\.?|ID)?|Txn\s*(?:ID|No\.?)?|Transaction\s*ID)\s*[:#-]?\s*([A-Za-z0-9]{6,22})\b/i);
    const bookingCode = text.match(/\b(PSB[A-Za-z0-9]{4,})\b/i);
    const rrn = text.match(/\b([0-9]{12})\b/);
    const ref = labelled?.[1] || bookingCode?.[1] || rrn?.[1];
    if (ref)
        out.reference = normRef(ref);
    const vpa = text.match(/\b([A-Za-z0-9._-]{2,}@[A-Za-z]{2,}[A-Za-z0-9]*)\b/);
    if (vpa)
        out.payerVpa = vpa[1].toLowerCase();
    const from = text.match(/\bfrom\s+([A-Za-z][A-Za-z .]{1,40}?)(?:\s+(?:via|on|at|UPI|Ref|UTR)\b|[.,]|$)/i);
    if (from)
        out.payerName = from[1].trim();
    return out;
}
function parseCsv(text) {
    const rows = [];
    let row = [], cell = '', quoted = false;
    const src = String(text || '').replace(/\r\n?/g, '\n');
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (quoted) {
            if (ch === '"' && src[i + 1] === '"') {
                cell += '"';
                i++;
            }
            else if (ch === '"')
                quoted = false;
            else
                cell += ch;
        }
        else if (ch === '"')
            quoted = true;
        else if (ch === ',') {
            row.push(cell);
            cell = '';
        }
        else if (ch === '\n') {
            row.push(cell);
            cell = '';
            rows.push(row);
            row = [];
        }
        else
            cell += ch;
    }
    if (cell !== '' || row.length) {
        row.push(cell);
        rows.push(row);
    }
    return rows.filter(r => r.some(c => c.trim() !== ''));
}
const moneyToPaise = (v) => {
    const n = parseFloat(String(v || '').replace(/[₹,\s]/g, '').replace(/\((.*)\)/, '-$1'));
    return Number.isFinite(n) ? Math.round(n * 100) : null;
};
function parseStatementDate(v) {
    const s = String(v || '').trim();
    if (!s)
        return null;
    const iso = new Date(s);
    if (!isNaN(iso.getTime()) && /\d{4}/.test(s))
        return iso;
    const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m)
        return null;
    const year = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    // Indian statements are DD/MM/YYYY, IST.
    const d = new Date(Date.UTC(year, +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) - 330 * 60000);
    return isNaN(d.getTime()) ? null : d;
}
function parseStatementCsv(csv) {
    const grid = parseCsv(csv);
    const rows = [];
    const errors = [];
    if (!grid.length)
        return { rows, errors: ['empty CSV'] };
    const header = grid[0].map(h => h.trim().toLowerCase());
    const col = (...names) => header.findIndex(h => names.some(n => h.includes(n)));
    const cDate = col('date'), cDesc = col('description', 'narration', 'particular', 'details'), cRef = col('utr', 'reference', 'ref no', 'txn'), cCredit = col('credit', 'deposit'), cDebit = col('debit', 'withdrawal'), cAmount = col('amount'), cBal = col('balance');
    if (cDate < 0 || (cCredit < 0 && cDebit < 0 && cAmount < 0)) {
        errors.push('CSV header must include a date column and credit/debit or amount column');
        return { rows, errors };
    }
    for (let i = 1; i < grid.length; i++) {
        const cells = grid[i];
        const raw = {};
        header.forEach((h, j) => { raw[h] = String(cells[j] || '').trim(); });
        const observedAt = parseStatementDate(cells[cDate] || '');
        let amountPaise = null, direction = 'credit';
        const credit = cCredit >= 0 ? moneyToPaise(cells[cCredit] || '') : null;
        const debit = cDebit >= 0 ? moneyToPaise(cells[cDebit] || '') : null;
        if (credit && credit > 0) {
            amountPaise = credit;
            direction = 'credit';
        }
        else if (debit && debit > 0) {
            amountPaise = -debit;
            direction = 'debit';
        }
        else if (cAmount >= 0) {
            const a = moneyToPaise(cells[cAmount] || '');
            if (a) {
                amountPaise = a;
                direction = a >= 0 ? 'credit' : 'debit';
            }
        }
        if (!observedAt || !amountPaise) {
            errors.push(`row ${i + 1}: unparseable date/amount, skipped`);
            continue;
        }
        const desc = cDesc >= 0 ? String(cells[cDesc] || '').trim() : undefined;
        let reference = cRef >= 0 ? normRef(String(cells[cRef] || '')) : undefined;
        if (!reference && desc)
            reference = parseEvidenceText(desc).reference;
        rows.push({ observedAt, amountPaise, direction,
            reference: reference || undefined, description: desc || undefined,
            balancePaise: cBal >= 0 ? (moneyToPaise(cells[cBal] || '') ?? undefined) : undefined, raw });
    }
    return { rows, errors };
}
