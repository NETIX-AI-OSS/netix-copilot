"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.StreamInterruptedError = exports.NotStreamableError = exports.SseTransport = exports.DEFAULT_SSE_ENDPOINTS = exports.isRouteMissing = exports.isResourceError = exports.CopilotHttpError = exports.AutoTransport = exports.DEFAULT_AGENTIC_ENDPOINTS = exports.AgenticTransport = void 0;
exports.createTransport = createTransport;
const agentic_transport_1 = require("./agentic-transport");
const auto_transport_1 = require("./auto-transport");
const sse_transport_1 = require("./sse-transport");
function createTransport(config) {
    const streaming = new sse_transport_1.SseTransport({ ...config, endpoints: config.sseEndpoints });
    const polling = new agentic_transport_1.AgenticTransport({ ...config, endpoints: config.agenticEndpoints });
    switch (config.transport ?? 'auto') {
        case 'sse':
            return streaming;
        case 'agentic':
            return polling;
        default:
            return new auto_transport_1.AutoTransport(streaming, polling);
    }
}
var agentic_transport_2 = require("./agentic-transport");
Object.defineProperty(exports, "AgenticTransport", { enumerable: true, get: function () { return agentic_transport_2.AgenticTransport; } });
Object.defineProperty(exports, "DEFAULT_AGENTIC_ENDPOINTS", { enumerable: true, get: function () { return agentic_transport_2.DEFAULT_AGENTIC_ENDPOINTS; } });
var auto_transport_2 = require("./auto-transport");
Object.defineProperty(exports, "AutoTransport", { enumerable: true, get: function () { return auto_transport_2.AutoTransport; } });
var http_1 = require("./http");
Object.defineProperty(exports, "CopilotHttpError", { enumerable: true, get: function () { return http_1.CopilotHttpError; } });
Object.defineProperty(exports, "isResourceError", { enumerable: true, get: function () { return http_1.isResourceError; } });
Object.defineProperty(exports, "isRouteMissing", { enumerable: true, get: function () { return http_1.isRouteMissing; } });
var sse_transport_2 = require("./sse-transport");
Object.defineProperty(exports, "DEFAULT_SSE_ENDPOINTS", { enumerable: true, get: function () { return sse_transport_2.DEFAULT_SSE_ENDPOINTS; } });
Object.defineProperty(exports, "SseTransport", { enumerable: true, get: function () { return sse_transport_2.SseTransport; } });
var types_1 = require("./types");
Object.defineProperty(exports, "NotStreamableError", { enumerable: true, get: function () { return types_1.NotStreamableError; } });
Object.defineProperty(exports, "StreamInterruptedError", { enumerable: true, get: function () { return types_1.StreamInterruptedError; } });
