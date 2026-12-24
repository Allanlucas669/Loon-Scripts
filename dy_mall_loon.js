// 抖音商城积分中心每日签到（Loon 插件适配版）
// 机制：半自动抓包 + 原样重放
//   1) 打开抖音商城 → 积分中心 → 手动点一次「每日签到」，Loon 捕获并锁定成功请求
//   2) 定时任务重放该请求（含 Cookie / msToken / a_bogus 等签名头），完成自动签到
// 若某天重放因签名过期失败，重新打开积分中心点一次签到即可刷新快照。

const DY_NAME = "抖音商城签到";
const DY_COOKIE_KEY = "dy_mall_cookie";
const DY_REQ_KEY = "dy_mall_sign_req";
const DY_DIAG_KEY = "dy_mall_diag_last";

function dyLog(text) {
    console.log("[抖音商城] " + text);
}

function dyNotify(sub, body) {
    try { $notification.post(DY_NAME, sub, body || ""); } catch (e) {}
}

function dyError(e) {
    return (e && (e.message || e.error)) || String(e || "未知错误");
}

function dyHeader(headers, name) {
    const keys = Object.keys(headers || {});
    const target = String(name).toLowerCase();
    for (let i = 0; i < keys.length; i++) {
        if (String(keys[i]).toLowerCase() === target) return String(headers[keys[i]] || "");
    }
    return "";
}

function dyLoad(key) {
    try { return JSON.parse($persistentStore.read(key) || "null"); } catch (e) { return null; }
}

function dyRaw(key) {
    try { return $persistentStore.read(key) || ""; } catch (e) { return ""; }
}

function dySave(key, val) {
    try { $persistentStore.write(val, key); } catch (e) {}
}

function dyCleanHeaders(headers) {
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

function dyDiag(line) {
    const now = Date.now();
    const last = Number(dyRaw(DY_DIAG_KEY) || 0);
    if (now - last < 3000) return;
    dySave(DY_DIAG_KEY, String(now));
    dyLog(line);
}

const DY_SIGN_PATTERN = /sign_?in|check_?in|daily_?sign|签到|积分领取|领取积分| points?\b|integral|credit/i;

function dySnapshot(req) {
    const headers = (req && req.headers) || {};
    const cookie = dyHeader(headers, "cookie");
    if (cookie && cookie.length > dyRaw(DY_COOKIE_KEY).length) dySave(DY_COOKIE_KEY, cookie);
    const url = String((req && req.url) || "");
    const method = String((req && req.method) || "GET").toUpperCase();
    const body = (req && req.body != null) ? String(req.body) : "";
    return {
        url: url,
        method: method,
        headers: dyCleanHeaders(headers),
        body: body,
        cookie: cookie,
        ts: Date.now()
    };
}

function dySaveSnapshot(snap, source) {
    dySave(DY_REQ_KEY, JSON.stringify(snap));
    dyLog("已锁定签到请求（" + source + "）：" + snap.method + " " + snap.url.slice(0, 140));
    dyNotify("签到请求已捕获", "已保存完整请求，定时任务将自动重放");
}

function dyCaptureRequest(req) {
    const snap = dySnapshot(req);
    const hit = DY_SIGN_PATTERN.test(snap.url) || DY_SIGN_PATTERN.test(snap.body);
    if (hit && snap.url) {
        const old = dyLoad(DY_REQ_KEY);
        if (!old || old.url !== snap.url || old.ts < snap.ts - 60000) dySaveSnapshot(snap, "URL/请求体匹配");
    }
    dyDiag("请求 " + snap.method + " " + snap.url.slice(0, 130)
        + " | cookie=" + (snap.cookie ? "有(" + snap.cookie.length + ")" : "无")
        + " | body=" + snap.body.length
        + " | 签到关键词=" + (hit ? "命中" : "未命中"));
}

function dyCaptureResponse(resp, req) {
    const body = (resp && resp.body) != null ? String(resp.body) : "";
    const status = (resp && (resp.status || resp.statusCode)) || "?";
    let info = "";
    let isSuccess = false;
    try {
        const j = JSON.parse(body);
        const txt = JSON.stringify(j);
        const code = j.status_code != null ? j.status_code : j.code;
        isSuccess = (code === 0 || code === 200 || j.success === true)
            && /签到|已签|积分|成功|reward|point|score|award/i.test(txt);
        info = "code=" + String(code) + " | 响应长度=" + body.length;
    } catch (e) {
        info = "非JSON | 响应长度=" + body.length;
    }
    if (isSuccess && req && req.url) {
        dySaveSnapshot(dySnapshot(req), "响应确认签到成功");
    } else {
        dyDiag("响应 status=" + status + " " + info + " | " + String((req && req.url) || "").slice(0, 110));
    }
}

function dyHttpReplay(snap) {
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
            if (error) return reject(new Error(dyError(error)));
            const resp = response || {};
            resolve({
                status: resp.status != null ? resp.status : resp.statusCode,
                body: data != null ? String(data) : String(resp.body || "")
            });
        });
    });
}

async function dyExecute() {
    const snap = dyLoad(DY_REQ_KEY);
    const cookie = dyRaw(DY_COOKIE_KEY);
    if (!snap || !snap.url) {
        dyLog("未找到签到请求快照，请先打开抖音商城 → 积分中心 → 手动点一次签到");
        dyNotify("未捕获签到请求", "请打开抖音商城积分中心，手动点一次每日签到以捕获请求");
        return;
    }
    // 若抓到了更新的 cookie，重放时优先使用最新 cookie
    if (cookie && cookie.length > 20) {
        const keys = Object.keys(snap.headers || {});
        let ckKey = "";
        for (let i = 0; i < keys.length; i++) {
            if (String(keys[i]).toLowerCase() === "cookie") { ckKey = keys[i]; break; }
        }
        if (ckKey) snap.headers[ckKey] = cookie;
        else snap.headers["Cookie"] = cookie;
    }
    dyLog("开始重放签到请求：" + snap.method + " " + snap.url.slice(0, 140));
    const r = await dyHttpReplay(snap);
    const body = r.body || "";
    dyLog("响应 status=" + r.status + " body=" + body.slice(0, 600));
    let title = "签到请求已执行";
    let detail = "状态码 " + r.status;
    try {
        const j = JSON.parse(body);
        const code = j.status_code != null ? j.status_code : j.code;
        const msg = j.msg || j.message || j.description || "";
        detail = "code=" + String(code) + (msg ? " · " + msg : "") + (body.length > 400 ? "" : " · " + body.slice(0, 200));
        if (code === 0 || code === 200 || j.success === true) title = "签到成功";
        else if (/登录|过期|token|签名|bogus|msToken/i.test(detail)) title = "凭证/签名已失效";
        else title = "签到结果待确认";
    } catch (e) {
        title = "签到返回非JSON";
        detail = "状态码 " + r.status + " · " + body.slice(0, 150);
    }
    dyNotify(title, detail);
}

// 入口：Loon Response / Request / Cron 三阶段
if (typeof $response !== "undefined" && $response) {
    try { dyCaptureResponse($response, (typeof $request !== "undefined" && $request) || {}); }
    catch (e) { dyLog("响应抓包异常：" + dyError(e)); }
    $done({});
} else if (typeof $request !== "undefined" && $request) {
    try { dyCaptureRequest($request); }
    catch (e) { dyLog("请求抓包异常：" + dyError(e)); }
    $done({});
} else {
    dyExecute().catch(function (e) {
        dyLog("签到失败：" + dyError(e));
        dyNotify("签到失败", dyError(e));
    }).then(function () { $done(); }, function () { $done(); });
}
