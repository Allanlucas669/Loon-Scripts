// 小米「米金商城」抓包诊断版（Loon 插件适配）
// 目的：记录米金商城的签到 / 浏览任务真实请求，供精确定制签到脚本。
// 不做自动重放，不根据响应内容猜测签到接口，避免误锁页面配置或系统接口。

const MJ_NAME = "米金商城抓包诊断";
const MJ_COOKIE_KEY = "mijin_cookie";
const MJ_CANDS_KEY = "mijin_candidates";
const MJ_DIAG_KEY = "mijin_diag_last";

// 强签到接口路径特征（只看 URL 路径，不看响应内容）
const MJ_STRONG_PATH = /\/sign_?in|\/check_?in|\/daily_?sign|\/signIn|\/sign\b|\/clock_?in/i;
// 明确排除的系统/版本/上报接口
const MJ_EXCLUDE = /apkversion|iosplugin|androidplugin|\/atlas\/|\/v1\/config|abtest|telemetry|monitor|beacon|report|log\/|appconfig|getbundle/i;

function mjLog(text) { console.log("[米金商城] " + text); }
function mjNotify(sub, body) { try { $notification.post(MJ_NAME, sub, body || ""); } catch (e) {} }
function mjRaw(key) { try { return $persistentStore.read(key) || ""; } catch (e) { return ""; } }
function mjLoad(key) { try { return JSON.parse(mjRaw(key) || "null"); } catch (e) { return null; } }
function mjSave(key, val) { try { $persistentStore.write(val, key); } catch (e) {} }

function mjHeader(headers, name) {
    const keys = Object.keys(headers || {});
    const target = String(name).toLowerCase();
    for (let i = 0; i < keys.length; i++) {
        if (String(keys[i]).toLowerCase() === target) return String(headers[keys[i]] || "");
    }
    return "";
}

function mjCleanHeaders(headers) {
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

function mjCaptureRequest(req) {
    const url = String((req && req.url) || "");
    if (!url || MJ_EXCLUDE.test(url)) return;
    const method = String((req && req.method) || "GET").toUpperCase();
    const headers = mjCleanHeaders((req && req.headers) || {});
    const cookie = mjHeader(headers, "cookie");
    if (cookie && cookie.length >= mjRaw(MJ_COOKIE_KEY).length) mjSave(MJ_COOKIE_KEY, cookie);
    const body = (req && req.body != null) ? String(req.body) : "";
    const path = url.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "");
    const strong = MJ_STRONG_PATH.test(path);

    let list = mjLoad(MJ_CANDS_KEY) || [];
    if (!Array.isArray(list)) list = [];
    const key = method + " " + url;
    list = list.filter(x => (x.method + " " + x.url) !== key);
    list.unshift({
        method: method,
        url: url,
        body: body.slice(0, 1500),
        headers: headers,
        cookie: cookie,
        strong: strong,
        ts: Date.now()
    });
    mjSave(MJ_CANDS_KEY, JSON.stringify(list.slice(0, 30)));

    if (strong || method === "POST") {
        mjLog("请求 " + method + " " + url.slice(0, 180)
            + " | cookie=" + (cookie ? "有(" + cookie.length + ")" : "无")
            + " | body=" + body.slice(0, 300)
            + (strong ? " | ★强签到特征" : ""));
        if (strong) mjNotify("签到接口已捕获", method + " " + url.slice(0, 160));
    } else {
        const now = Date.now();
        const last = Number(mjRaw(MJ_DIAG_KEY) || 0);
        if (now - last >= 5000) {
            mjSave(MJ_DIAG_KEY, String(now));
            mjLog("GET " + url.slice(0, 160));
        }
    }
}

function mjCaptureResponse(resp, req) {
    const url = String((req && req.url) || "");
    if (!url || MJ_EXCLUDE.test(url)) return;
    const path = url.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "");
    if (!MJ_STRONG_PATH.test(path)) return;
    const body = (resp && resp.body) != null ? String(resp.body) : "";
    const status = (resp && (resp.status || resp.statusCode)) || "?";
    mjLog("★签到响应 status=" + status + " " + url.slice(0, 160) + " | " + body.slice(0, 500));
}

// 入口：只做抓包诊断，不重放
if (typeof $response !== "undefined" && $response) {
    try { mjCaptureResponse($response, (typeof $request !== "undefined" && $request) || {}); }
    catch (e) { mjLog("响应抓包异常：" + (e && e.message || e)); }
    $done({});
} else if (typeof $request !== "undefined" && $request) {
    try { mjCaptureRequest($request); }
    catch (e) { mjLog("请求抓包异常：" + (e && e.message || e)); }
    $done({});
} else {
    const cands = mjLoad(MJ_CANDS_KEY) || [];
    mjLog("诊断版仅抓包，不执行定时重放。已记录候选 " + (Array.isArray(cands) ? cands.length : 0) + " 条");
    if (Array.isArray(cands)) {
        cands.slice(0, 10).forEach(function (c, i) {
            mjLog("候选" + (i + 1) + " " + c.method + " " + String(c.url || "").slice(0, 160) + (c.strong ? " ★" : ""));
        });
    }
    $done();
}
