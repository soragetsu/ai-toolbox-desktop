"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __generator = (this && this.__generator) || function (thisArg, body) {
    var _ = { label: 0, sent: function() { if (t[0] & 1) throw t[1]; return t[1]; }, trys: [], ops: [] }, f, y, t, g = Object.create((typeof Iterator === "function" ? Iterator : Object).prototype);
    return g.next = verb(0), g["throw"] = verb(1), g["return"] = verb(2), typeof Symbol === "function" && (g[Symbol.iterator] = function() { return this; }), g;
    function verb(n) { return function (v) { return step([n, v]); }; }
    function step(op) {
        if (f) throw new TypeError("Generator is already executing.");
        while (g && (g = 0, op[0] && (_ = 0)), _) try {
            if (f = 1, y && (t = op[0] & 2 ? y["return"] : op[0] ? y["throw"] || ((t = y["return"]) && t.call(y), 0) : y.next) && !(t = t.call(y, op[1])).done) return t;
            if (y = 0, t) op = [op[0] & 2, t.value];
            switch (op[0]) {
                case 0: case 1: t = op; break;
                case 4: _.label++; return { value: op[1], done: false };
                case 5: _.label++; y = op[1]; op = [0]; continue;
                case 7: op = _.ops.pop(); _.trys.pop(); continue;
                default:
                    if (!(t = _.trys, t = t.length > 0 && t[t.length - 1]) && (op[0] === 6 || op[0] === 2)) { _ = 0; continue; }
                    if (op[0] === 3 && (!t || (op[1] > t[0] && op[1] < t[3]))) { _.label = op[1]; break; }
                    if (op[0] === 6 && _.label < t[1]) { _.label = t[1]; t = op; break; }
                    if (t && _.label < t[2]) { _.label = t[2]; _.ops.push(op); break; }
                    if (t[2]) _.ops.pop();
                    _.trys.pop(); continue;
            }
            op = body.call(thisArg, _);
        } catch (e) { op = [6, e]; y = 0; } finally { f = t = 0; }
        if (op[0] & 5) throw op[1]; return { value: op[0] ? op[1] : void 0, done: true };
    }
};
var _a;
Object.defineProperty(exports, "__esModule", { value: true });
var fastify_1 = require("fastify");
/**
 * 云端服务（必须）：
 * 1. 账号 / 卡密 / 积分 —— 授权与计费只能在服务端控制
 * 2. API Key 中转 —— exe 中不存放任何密钥
 * 3. 抖音开放平台 Webhook 接收 —— 需要公网地址
 * 4. 版本更新信息
 */
var app = (0, fastify_1.default)({ logger: true });
var DEEPSEEK = 'https://api.deepseek.com';
// --- 简易内存积分（MVP；上线换数据库） ---
var credits = new Map([['demo-token', 1000]]);
var douyinEvents = [];
app.addHook('preHandler', function (req, reply) { return __awaiter(void 0, void 0, void 0, function () {
    var token;
    var _a;
    return __generator(this, function (_b) {
        if (req.url.startsWith('/webhook') || req.url === '/health')
            return [2 /*return*/];
        token = ((_a = req.headers.authorization) !== null && _a !== void 0 ? _a : '').replace('Bearer ', '');
        if (!credits.has(token))
            return [2 /*return*/, reply.code(401).send({ error: '未登录或授权已过期' })];
        req.token = token;
        return [2 /*return*/];
    });
}); });
var charge = function (token, n) {
    var _a;
    var left = ((_a = credits.get(token)) !== null && _a !== void 0 ? _a : 0) - n;
    if (left < 0)
        throw Object.assign(new Error('积分不足'), { statusCode: 402 });
    credits.set(token, left);
};
app.get('/health', function () { return __awaiter(void 0, void 0, void 0, function () { return __generator(this, function (_a) {
    return [2 /*return*/, ({ ok: true })];
}); }); });
app.get('/v1/me', function (req) { return __awaiter(void 0, void 0, void 0, function () { return __generator(this, function (_a) {
    return [2 /*return*/, ({ credits: credits.get(req.token) })];
}); }); });
app.post('/v1/llm/chat', function (req) { return __awaiter(void 0, void 0, void 0, function () {
    var r;
    return __generator(this, function (_a) {
        switch (_a.label) {
            case 0:
                charge(req.token, 1);
                return [4 /*yield*/, fetch("".concat(DEEPSEEK, "/chat/completions"), {
                        method: 'POST',
                        headers: { 'content-type': 'application/json', authorization: "Bearer ".concat(process.env.DEEPSEEK_API_KEY) },
                        body: JSON.stringify(req.body),
                    })];
            case 1:
                r = _a.sent();
                return [2 /*return*/, r.json()];
        }
    });
}); });
// 抖音开放平台事件回调（评论、私信等），需在开放平台控制台配置此地址
app.post('/webhook/douyin', function (req) { return __awaiter(void 0, void 0, void 0, function () {
    var b;
    var _a, _b, _c, _d, _e, _f, _g;
    return __generator(this, function (_h) {
        b = req.body;
        // TODO: 校验签名；按 event 类型解析
        douyinEvents.push({ id: (_a = b.log_id) !== null && _a !== void 0 ? _a : String(Date.now()), kind: String(b.event).includes('comment') ? 'comment' : 'message',
            user: (_d = (_c = (_b = b.content) === null || _b === void 0 ? void 0 : _b.from_user) === null || _c === void 0 ? void 0 : _c.nickname) !== null && _d !== void 0 ? _d : '', open_id: b.from_user_id, text: (_f = (_e = b.content) === null || _e === void 0 ? void 0 : _e.text) !== null && _f !== void 0 ? _f : '', item_id: (_g = b.content) === null || _g === void 0 ? void 0 : _g.item_id, time: Date.now() });
        return [2 /*return*/, { ok: true }];
    });
}); });
app.post('/v1/douyin/events', function (req) { return __awaiter(void 0, void 0, void 0, function () {
    var since;
    var _a, _b;
    return __generator(this, function (_c) {
        since = (_b = (_a = req.body) === null || _a === void 0 ? void 0 : _a.since) !== null && _b !== void 0 ? _b : 0;
        return [2 /*return*/, { events: douyinEvents.filter(function (e) { return e.time > since; }) }];
    });
}); });
app.post('/v1/douyin/comment-reply', function () { return __awaiter(void 0, void 0, void 0, function () { return __generator(this, function (_a) {
    return [2 /*return*/, ({ todo: '调用开放平台 评论回复 接口' })];
}); }); });
app.post('/v1/douyin/message-send', function () { return __awaiter(void 0, void 0, void 0, function () { return __generator(this, function (_a) {
    return [2 /*return*/, ({ todo: '调用开放平台 私信发送 接口' })];
}); }); });
app.listen({ port: Number((_a = process.env.PORT) !== null && _a !== void 0 ? _a : 8787), host: '0.0.0.0' });
