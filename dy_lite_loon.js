// 抖音极速版「赚钱 → 每日签到」Loon 插件脚本
// 机制：半自动抓包 + 原样重放（与 dy_mall_loon.js 同架构，加强防误锁）
//   1) 打开抖音极速版 → 赚钱 → 每日签到，手动点一次「签到」
//   2) Loon 捕获并锁定真实签到请求（严格强签到特征 + 响应确认）
//   3) 定时任务重放锁定请求，自动套用最新 Cookie
// 注意：抖音系接口常带 a_bogus / msToken 等动态签名，重放若报签名失效，
//       需重新打开页面手动点一次签到刷新快照；日志会打印具体原因。

const DL_NAME = "抖音极速版签到";
const DL_COOKIE_KEY = "dy_lite_cookie";
const DL_REQ_KEY = "dy_lite_sign_req";
const DL_CAND_KEY = "dy_lite_candidates";
const DL_DIAG_KEY = "dy_lite_diag_last";
const DL_NOTIFY_KEY = "dy_lite_notify_last";

// 强签到特征：URL 路径或查询参数里明确出现签到动作
const DL_STRONG = /\/sign_?in|\/check_?in|\/daily_?sign|\/signIn\b|\/clock_?in|(?:^|[?&])(?:sign_?in|check_?in|daily_?sign|is_sign)(?:=|&|$)/i;
// 签到语义词：用于请求体与响应确认
const DL_SEMANTIC = /签到|已签|连续签到|补签|sign.?in|check.?in|daily.?sign/i;
// 系统 / 首页 / 上报 / 内容流接口，一律排除，避免误锁
const DL_EXCLUDE = /apkversion|iosplugin|androidplugin|\/atlas\/|\/v1\/config|abtest|telemetry|monitor|beacon|report|log\/|appconfig|getbundle|\/home\/v1\/index|\/feed\/|\/aweme\/v1\/feed|\/play\//i;

function dlLog(text) {
    console.log("[抖音极速版] " + text);
}
function dlNotify(sub, body) {
    try { $notification.post(DL_NAME, sub, body || ""); } catch (e) {}
}
function dlError(e) {
    return (e && (e.message || e.error)) || String(e || "未知错误");
}
function dlHeader(headers, name) {
    const keys = Object.keys(headers || {});
    const target = String(name).toLowerCase();
    for (let i = 0; i < keys.length; i++) {
        if (String(keys[i]).toLowerCase() === target) return String(headers[keys[i]] || "");
    }
    return "";
}
function dlLoad(key) {
    try { return JSON.parse($persistentStore.read(key) || "null"); } catch (e) { return null; }
}
function dlRaw(key) {
    try { return $persistentStore.read(key) || ""; } catch (e) { return ""; }
}
function dlSave(key, val) {
    try { $persistentStore.write(val, key); } catch (e) {}
}
function dlCleanHeaders(headers) {
    const out = {};
    const keys = Object.keys(headers || {});
    for (let i = 0; i < keys.length; i++) {
        const k = String(keys[i]);
        if (k.charAt(0) === ":") continue;
        const lk = k.toLowerCase();
        if (lk === "content-length" || lk === "accept-encoding" || lk === "connection") continue;
        const v = headers[k];
        if (v !== undefined && v !== null) out[k] = String(v);
    }
    return out;
}
function dlDiag(line) {
    const now = Date.now();
    if (now - (Number(dlRaw(DL_DIAG_KEY) || 0) || 0) < 3000) return;
    dlSave(DL_DIAG_KEY, String(now));
    dlLog(line);
}
function dlNotifyOnce(key, sub, body) {
    const now = Date.now();
    if (now - (Number(dlRaw(key) || 0) || 0) < 120000) return;
    dlSave(key, String(now));
    dlNotify(sub, body);
}
function dlSnapshot(req) {
    const headers = (req && req.headers) || {};
    const cookie = dlHeader(headers, "cookie");
    if (cookie && cookie.length > dlRaw(DL_COOKIE_KEY).length) dlSave(DL_COOKIE_KEY, cookie);
    const url = String((req && req.url) || "");
    const method = String((req && req.method) || "GET").toUpperCase();
    const body = (req && req.body != null) ? String(req.body) : "";
    return {
        url: url,
        method: method,
        headers: dlCleanHeaders(headers),
        body: body,
        cookie: cookie,
        ts: Date.now()
    };
}
function dlSaveSnapshot(snap, source) {
    dlSave(DL_REQ_KEY, JSON.stringify(snap));
    dlLog("已锁定签到请求（" + source + "）：" + snap.method + " " + snap.url.slice(0, 150));
    dlNotifyOnce(DL_NOTIFY_KEY, "签到请求已捕获", "来源：" + source + "\n定时任务将自动重放该请求");
}
function dlAddCandidate(snap, strong) {
    try {
        let list = dlLoad(DL_CAND_KEY);
        if (!Array.isArray(list)) list = [];
        list.unshift({
            t: new Date().toISOString().slice(5, 16),
            m: snap.method,
            u: snap.url.slice(0, 220),
            b: snap.body.slice(0, 300),
            strong: !!strong
        });
        if (list.length > 30) list = list.slice(0, 30);
        dlSave(DL_CAND_KEY, JSON.stringify(list));
    } catch (e) {}
}

function dlCaptureRequest(req) {
    const snap = dlSnapshot(req);
    const url = snap.url;
    if (!url || DL_EXCLUDE.test(url)) return;
    const strong = DL_STRONG.test(url);
    const semantic = DL_SEMANTIC.test(url) || DL_SEMANTIC.test(snap.body);
    if (strong && snap.method === "POST") {
        dlSaveSnapshot(snap, "强签到特征");
        dlAddCandidate(snap, true);
        return;
    }
    if (strong || (snap.method === "POST" && semantic)) {
        dlAddCandidate(snap, strong);
        dlDiag("候选 " + snap.method + " " + url.slice(0, 160)
            + " | cookie=" + (snap.cookie ? "有(" + snap.cookie.length + ")" : "无")
            + " | body=" + snap.body.slice(0, 200)
            + (strong ? " | ★强签到特征" : ""));
    }
}

function dlCaptureResponse(resp, req) {
    const url = String((req && req.url) || "");
    if (!url || DL_EXCLUDE.test(url)) return;
    const body = (resp && resp.body) != null ? String(resp.body) : "";
    const status = (resp && (resp.status || resp.statusCode)) || "?";
    let info = "";
    let ok = false;
    try {
        const j = JSON.parse(body);
        const txt = JSON.stringify(j);
        const code = j.status_code != null ? j.status_code : j.code;
        ok = (code === 0 || code === 200 || j.success === true)
            && DL_SEMANTIC.test(txt)
            && (DL_STRONG.test(url) || DL_SEMANTIC.test(String((req && req.body) || "")));
        info = "code=" + String(code) + " | 长度=" + body.length;
    } catch (e) {
        info = "非JSON | 长度=" + body.length;
    }
    if (ok) {
        const snap = dlSnapshot(req);
        const old = dlLoad(DL_REQ_KEY);
        // 若已锁定同一 URL，保留请求阶段抓到的完整 method / headers / body
        if (old && old.url === snap.url && old.method === snap.method && old.body) {
            old.ts = Date.now();
            dlSave(DL_REQ_KEY, JSON.stringify(old));
            dlLog("响应确认签到成功，沿用已锁定的完整请求快照");
        } else {
            dlSaveSnapshot(snap, "响应确认签到成功");
        }
    } else {
        dlDiag("响应 status=" + status + " " + info + " | " + url.slice(0, 130));
    }
}

function dlHttpReplay(snap) {
    return new Promise(function (resolve, reject) {
        const method = String(snap.method || "GET").toUpperCase();
        const fn = method === "POST" ? $httpClient.post : $httpClient.get;
        if (typeof fn !== "function") return reject(new Error("当前环境不支持 $httpClient"));
        const opts = {
            url: snap.url,
            headers: snap.headers || {},
            timeout: 20000,
            "auto-redirect": true,
            "auto-cookie": false
        };
        if (method === "POST") opts.body = snap.body || "";
        fn(opts, function (error, response, data) {
            if (error) return reject(new Error(dlError(error)));
            const resp = response || {};
            resolve({
                status: resp.status != null ? resp.status : resp.statusCode,
                body: data != null ? String(data) : String(resp.body || "")
            });
        });
    });
}

async function dlExecute() {
    const snap = dlLoad(DL_REQ_KEY);
    const cookie = dlRaw(DL_COOKIE_KEY);
    if (!snap || !snap.url) {
        dlLog("未找到签到请求快照，请先打开抖音极速版 → 赚钱 → 每日签到，手动点一次签到");
        dlNotify("未捕获签到请求", "请打开抖音极速版赚钱页，手动点一次每日签到以捕获请求");
        return;
    }
    if (DL_EXCLUDE.test(snap.url)) {
        dlSave(DL_REQ_KEY, undefined);
        dlLog("已清除误锁的系统接口快照：" + snap.url.slice(0, 120));
        dlNotify("快照已重置", "此前误锁了系统接口，请重新手动点一次每日签到");
        return;
    }
    if (cookie && cookie.length > 20) {
        const keys = Object.keys(snap.headers || {});
        let ckKey = "";
        for (let i = 0; i < keys.length; i++) {
            if (String(keys[i]).toLowerCase() === "cookie") { ckKey = keys[i]; break; }
        }
        if (ckKey) snap.headers[ckKey] = cookie;
        else snap.headers["Cookie"] = cookie;
    }
    dlLog("开始重放签到请求：" + snap.method + " " + snap.url.slice(0, 150));
    const r = await dlHttpReplay(snap);
    const body = r.body || "";
    dlLog("响应 status=" + r.status + " body=" + body.slice(0, 600));
    let title = "签到请求已执行";
    let detail = "状态码 " + r.status;
    try {
        const j = JSON.parse(body);
        const code = j.status_code != null ? j.status_code : j.code;
        const msg = j.msg || j.message || j.description || "";
        detail = "code=" + String(code) + (msg ? " · " + msg : "") + (body.length > 400 ? "" : " · " + body.slice(0, 200));
        if (code === 0 || code === 200 || j.success === true) title = "签到成功";
        else if (/登录|过期|token|签名|bogus|msToken|verifyFp/i.test(detail)) {
            title = "凭证/签名已失效";
            detail += "\n请打开抖音极速版手动点一次签到以刷新快照";
        } else title = "签到结果待确认";
    } catch (e) {
        title = "签到返回非JSON";
        detail = "状态码 " + r.status + " · " + body.slice(0, 150);
    }
    dlNotify(title, detail);
}

if (typeof $response !== "undefined" && $response) {
    try { dlCaptureResponse($response, (typeof $request !== "undefined" && $request) || {}); }
    catch (e) { dlLog("响应抓包异常：" + dlError(e)); }
    $done({});
} else if (typeof $request !== "undefined" && $request) {
    try { dlCaptureRequest($request); }
    catch (e) { dlLog("请求抓包异常：" + dlError(e)); }
    $done({});
} else {
    dlExecute().catch(function (e) {
        dlLog("签到失败：" + dlError(e));
        dlNotify("签到失败", dlError(e));
    }).then(function () { $done(); }, function () { $done(); });
}
