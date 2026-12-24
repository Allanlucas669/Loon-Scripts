// 小米「米金商城」每日签到（Loon 插件适配版）
// 机制：抓包诊断 + 自动锁定签到请求 + 定时重放
//   1) 打开小米商城 APP → 米金商城 → 点「签到」，Loon 捕获并锁定真实签到请求
//   2) 定时任务重放该请求（含 Cookie 与签名），完成每日签到
//   3) 候选请求与诊断日志用于定位接口，凭证值不写入日志

const MJ_NAME = "米金商城签到";
const MJ_COOKIE_KEY = "mijin_cookie";
const MJ_REQ_KEY = "mijin_sign_req";
const MJ_CANDS_KEY = "mijin_candidates";
const MJ_DIAG_KEY = "mijin_diag_last";
const MJ_SIGN_PATTERN = /sign_?in|check_?in|daily|mijin|mi_jin|point|coin|credit|task|award|reward|签到|米金|福利|浏览/i;
// 排除系统/版本/上报类接口，避免「成功」等通用字段误判为签到
const MJ_EXCLUDE_PATTERN = /apkversion|iosplugin|androidplugin|\/v1\/config|abtest|telemetry|monitor|beacon|report|log\/|getconfig|appconfig/i;
// 响应中必须出现明确签到语义，不能只凭「成功」二字
const MJ_RESP_SIGN_PATTERN = /签到|已签|连续签|米金|mijin|sign_?in|check_?in|领取成功|奖励已发/i;

function mjLog(text) { console.log("[米金商城] " + text); }
function mjNotify(sub, body) { try { $notification.post(MJ_NAME, sub, body || ""); } catch (e) {} }
function mjError(e) { return (e && (e.message || e.error)) || String(e || "未知错误"); }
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

function mjDiag(line, force) {
    const now = Date.now();
    const last = Number(mjRaw(MJ_DIAG_KEY) || 0);
    if (!force && now - last < 3000) return;
    mjSave(MJ_DIAG_KEY, String(now));
    mjLog(line);
}

function mjSnapshot(req) {
    const headers = (req && req.headers) || {};
    const cookie = mjHeader(headers, "cookie");
    if (cookie && cookie.length >= mjRaw(MJ_COOKIE_KEY).length) mjSave(MJ_COOKIE_KEY, cookie);
    return {
        url: String((req && req.url) || ""),
        method: String((req && req.method) || "GET").toUpperCase(),
        headers: mjCleanHeaders(headers),
        body: (req && req.body != null) ? String(req.body) : "",
        cookie: cookie,
        ts: Date.now()
    };
}

function mjLock(snap, source) {
    mjSave(MJ_REQ_KEY, JSON.stringify(snap));
    mjLog("已锁定签到请求（" + source + "）：" + snap.method + " " + snap.url.slice(0, 150));
    mjNotify("签到请求已捕获", "已保存完整请求，定时任务将自动重放");
}

function mjAddCandidate(snap) {
    let list = mjLoad(MJ_CANDS_KEY) || [];
    if (!Array.isArray(list)) list = [];
    const key = snap.method + " " + snap.url;
    const filtered = list.filter(x => (x.method + " " + x.url) !== key);
    filtered.unshift({
        method: snap.method,
        url: snap.url,
        body: snap.body.slice(0, 600),
        headerKeys: Object.keys(snap.headers || {}),
        ts: snap.ts
    });
    mjSave(MJ_CANDS_KEY, JSON.stringify(filtered.slice(0, 20)));
}

function mjCaptureRequest(req) {
    const snap = mjSnapshot(req);
    if (!snap.url || MJ_EXCLUDE_PATTERN.test(snap.url)) return;
    const hit = MJ_SIGN_PATTERN.test(snap.url) || MJ_SIGN_PATTERN.test(snap.body);
    mjAddCandidate(snap);
    const old = mjLoad(MJ_REQ_KEY);
    if (hit && (!old || old.url !== snap.url || MJ_EXCLUDE_PATTERN.test(old.url || "")) && snap.method !== "GET") {
        // 仅作候选锁定，响应阶段若确认签到成功会覆盖为精确请求
        if (!old || MJ_EXCLUDE_PATTERN.test(old.url || "") || old.ts < snap.ts - 60000) mjLock(snap, "关键词匹配");
    }
    mjDiag("请求 " + snap.method + " " + snap.url.slice(0, 140)
        + " | cookie=" + (snap.cookie ? "有(" + snap.cookie.length + ")" : "无")
        + " | body=" + snap.body.length
        + " | 关键词=" + (hit ? "命中" : "未命中"), !!hit);
}

function mjCaptureResponse(resp, req) {
    const body = (resp && resp.body) != null ? String(resp.body) : "";
    const status = (resp && (resp.status || resp.statusCode)) || "?";
    const reqUrl = String((req && req.url) || "");
    if (MJ_EXCLUDE_PATTERN.test(reqUrl)) return;
    let isSuccess = false;
    let info = "";
    try {
        const j = JSON.parse(body);
        const txt = JSON.stringify(j);
        const code = j.status_code != null ? j.status_code : j.code;
        info = "code=" + String(code) + " | 响应长度=" + body.length;
        isSuccess = (code === 0 || code === 200 || j.success === true)
            && MJ_RESP_SIGN_PATTERN.test(txt);
    } catch (e) {
        info = "非JSON | 响应长度=" + body.length;
    }
    if (isSuccess && req && req.url) {
        mjLock(mjSnapshot(req), "响应确认签到成功");
    } else {
        mjDiag("响应 status=" + status + " " + info + " | " + reqUrl.slice(0, 110));
    }
}

function mjHttpReplay(snap) {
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
            if (error) return reject(new Error(mjError(error)));
            const resp = response || {};
            resolve({
                status: resp.status != null ? resp.status : resp.statusCode,
                body: data != null ? String(data) : String(resp.body || "")
            });
        });
    });
}

async function mjExecute() {
    const snap = mjLoad(MJ_REQ_KEY);
    const cookie = mjRaw(MJ_COOKIE_KEY);
    if (snap && snap.url && MJ_EXCLUDE_PATTERN.test(snap.url)) {
        mjSave(MJ_REQ_KEY, "");
        mjLog("已清除误锁定的系统接口快照：" + snap.url.slice(0, 120));
        mjNotify("快照已重置", "上次锁定的是系统版本接口，请重新打开米金商城点一次签到");
        return;
    }
    if (!snap || !snap.url) {
        mjLog("未找到签到请求快照，请先打开小米商城 → 米金商城 → 手动点一次签到");
        const cands = mjLoad(MJ_CANDS_KEY) || [];
        if (Array.isArray(cands) && cands.length) {
            cands.slice(0, 10).forEach(function (c, i) {
                mjLog("候选" + (i + 1) + " " + c.method + " " + String(c.url || "").slice(0, 150));
            });
        }
        mjNotify("未捕获签到请求", "请打开小米商城米金商城，手动点一次签到以捕获请求");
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
    mjLog("开始重放签到请求：" + snap.method + " " + snap.url.slice(0, 150));
    const r = await mjHttpReplay(snap);
    const body = r.body || "";
    mjLog("响应 status=" + r.status + " body=" + body.slice(0, 600));
    let title = "签到请求已执行";
    let detail = "状态码 " + r.status;
    try {
        const j = JSON.parse(body);
        const code = j.status_code != null ? j.status_code : j.code;
        const msg = j.msg || j.message || j.description || "";
        detail = "code=" + String(code) + (msg ? " · " + msg : "") + " · " + body.slice(0, 200);
        if (code === 0 || code === 200 || j.success === true) title = "签到成功";
        else if (/登录|过期|token|签名/i.test(detail)) title = "凭证/签名已失效";
        else title = "签到结果待确认";
    } catch (e) {
        title = "签到返回非JSON";
        detail = "状态码 " + r.status + " · " + body.slice(0, 150);
    }
    mjNotify(title, detail);
}

if (typeof $response !== "undefined" && $response) {
    try { mjCaptureResponse($response, (typeof $request !== "undefined" && $request) || {}); }
    catch (e) { mjLog("响应抓包异常：" + mjError(e)); }
    $done({});
} else if (typeof $request !== "undefined" && $request) {
    try { mjCaptureRequest($request); }
    catch (e) { mjLog("请求抓包异常：" + mjError(e)); }
    $done({});
} else {
    mjExecute().catch(function (e) {
        mjLog("签到失败：" + mjError(e));
        mjNotify("签到失败", mjError(e));
    }).then(function () { $done(); }, function () { $done(); });
}
