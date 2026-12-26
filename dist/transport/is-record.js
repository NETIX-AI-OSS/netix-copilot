"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isRecord = isRecord;
// A plain JSON object: not null and not an array.
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
