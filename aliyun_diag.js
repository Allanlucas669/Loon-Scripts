/*
 * 阿里云 CK 续期诊断（只读，不改动 aliyunWeb_data）
 * 用途：确认 developer.aliyun.com 是否会通过响应头 Set-Cookie 下发滑动续期登录态
 * 安全：只记录 Cookie / Set-Cookie 的字段名与过期时长，绝不打印凭证值
 * 用法：诊断期间请先删除或关闭正式的 aliyun.plugin，避免 Loon 抢先命中
 */

var AD_LOG_KEY = "aliyun_diag_log";
var AD_LAST_KEY = "aliyun_diag_last";
var AD_NOTIFY_KEY = "aliyun_diag_notify_last";
var AD_MAX = 30;

function adRaw(key) {
    try { return $persistentStore.read(key); } catch (e) { return undefined; }
}
function adSave(key, val) {
    try { $persistentStore.write(val, key); } catch (e) {}
}
function adLoadLog() {
    try {
        var v = JSON.parse(adRaw(AD_LOG_KEY) || "[]");
        return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
}
function adNotify(title, body) {
    try { $notification.post("[阿里云诊断]", title, body); } catch (e) {}
}
function adLog(line) {
    console.log("[阿里云诊断] " + line);
}
function adPath(url) {
    try {
        var u = String(url || "");
        var i = u.indexOf("?");
        return (i > -1 ? u.slice(0, i) : u).replace(/^https?:\/\/[^/]+/, "").slice(0, 120) || "/";
    } catch (e) { return "/"; }
}
function adHeaders(obj) {
    var out = {};
    try {
        var keys = Object.keys(obj || {});
        for (var i = 0; i < keys.length; i++) {
            out[String(keys[i]).toLowerCase()] = obj[keys[i]];
        }
    } catch (e) {}
    return out;
}
function adHeaderValues(h, name) {
    var vals = [];
    try {
        var raw = h[name];
        if (raw == null) return vals;
        if (Array.isArray(raw)) {
            for (var i = 0; i < raw.length; i++) {
                Array.isArray(raw[i]) ? vals = vals.concat(raw[i]) : vals.push(raw[i]);
            }
        } else {
            vals.push(raw);
        }
    } catch (e) {}
    return vals;
}
function adCookieInfo(headerValues) {
    var names = [];
    for (var i = 0; i < headerValues.length; i++) {
        var parts = String(headerValues[i] || "").split(";");
        for (var j = 0; j < parts.length; j++) {
            var p = parts[j].trim();
            if (!p) continue;
            var eq = p.indexOf("=");
            var n = (eq > -1 ? p.slice(0, eq) : p).trim();
            if (n && /^[\w.\-]+$/.test(n)) names.push(n);
        }
    }
    return names;
}
function adSetCookieInfo(headerValues) {
    var names = [], ttls = [], count = 0;
    for (var i = 0; i < headerValues.length; i++) {
        var parts = String(headerValues[i] || "").split(";");
        if (!parts.length || !parts[0].trim()) continue;
        count++;
        var eq = parts[0].indexOf("=");
        var n = (eq > -1 ? parts[0].slice(0, eq) : parts[0]).trim();
        if (n) names.push(n);
        for (var j = 1; j < parts.length; j++) {
            var attr = parts[j].trim().toLowerCase();
            if (attr.indexOf("max-age=") === 0) {
                var sec = parseInt(attr.slice(8), 10);
                if (!isNaN(sec)) ttls.push("Max-Age=" + Math.round(sec / 3600) + "h");
            } else if (attr.indexOf("expires=") === 0) {
                var d = new Date(attr.slice(8));
                if (!isNaN(d.getTime())) {
                    var h = Math.round((d.getTime() - Date.now()) / 3600000);
                    ttls.push("Expires≈" + h + "h");
                }
            }
        }
    }
    return { count: count, names: names, ttls: ttls };
}
function adThrottled(key, ms) {
    var now = Date.now();
    var last = parseInt(adRaw(key) || "0", 10) || 0;
    if (now - last < ms) return false;
    adSave(key, String(now));
    return true;
}

function adRequest() {
    try {
        var h = adHeaders($request.headers);
        var names = adCookieInfo(adHeaderValues(h, "cookie"));
        if (!names.length) return;
        var path = adPath($request.url);
        var key = /getUser|sign|task|score|user|adc/i.test(path);
        if (key && adThrottled(AD_LAST_KEY + "_req", 5000)) {
            adLog("请求 " + String($request.method || "GET") + " " + path
                + " | 携带Cookie字段 " + names.length + " 个: " + names.join(","));
        }
    } catch (e) { adLog("请求阶段异常：" + e); }
}

function adResponse() {
    try {
        var h = adHeaders($response.headers);
        var sc = adSetCookieInfo(adHeaderValues(h, "set-cookie"));
        var path = adPath($request && $request.url);
        var status = $response.status != null ? $response.status : $response.statusCode;
        var hasSC = sc.count > 0;
        var entry = {
            t: new Date().toISOString().slice(5, 16),
            p: path,
            s: status,
            sc: hasSC,
            n: sc.names,
            ttl: sc.ttls
        };
        var log = adLoadLog();
        log.unshift(entry);
        if (log.length > AD_MAX) log = log.slice(0, AD_MAX);
        adSave(AD_LOG_KEY, JSON.stringify(log));

        if (hasSC) {
            if (adThrottled(AD_LAST_KEY + "_resp", 2000)) {
                adLog("★ Set-Cookie 下发 " + sc.count + " 条 | " + status + " " + path
                    + " | 字段: " + sc.names.join(",")
                    + (sc.ttls.length ? " | 有效期: " + sc.ttls.join(",") : ""));
            }
            if (adThrottled(AD_NOTIFY_KEY, 300000)) {
                adNotify("检测到 Set-Cookie 续期",
                    "状态码 " + status + " · " + path
                    + "\n字段: " + sc.names.join(",")
                    + (sc.ttls.length ? "\n有效期: " + sc.ttls.join(",") : ""));
            }
        } else if (/getUser/i.test(path) && adThrottled(AD_LAST_KEY + "_resp", 10000)) {
            adLog("getUser 响应无 Set-Cookie | " + status + " " + path);
        }
    } catch (e) { adLog("响应阶段异常：" + e); }
}

function adSummary() {
    var log = adLoadLog();
    if (!log.length) {
        adLog("暂无抓包记录，请先打开阿里云 APP 首页 → 积分商城");
        return;
    }
    var withSC = log.filter(function (x) { return x.sc; });
    var names = {};
    var paths = {};
    for (var i = 0; i < withSC.length; i++) {
        for (var j = 0; j < withSC[i].n.length; j++) names[withSC[i].n[j]] = 1;
        paths[withSC[i].p] = 1;
    }
    var nameList = Object.keys(names);
    var pathList = Object.keys(paths);
    var conclusion = withSC.length
        ? "发现服务端下发 Set-Cookie，具备全站自动续期可能性，可做增强版插件。"
        : "未发现 Set-Cookie 滑动续期；服务端大概率是绝对 24 小时会话，需每天打开一次 APP 重新获取登录态。";
    var text = "抓包 " + log.length + " 条，其中 " + withSC.length + " 条带 Set-Cookie"
        + "\n下发字段：" + (nameList.length ? nameList.join(",") : "无")
        + "\n出现接口：" + (pathList.length ? pathList.slice(0, 8).join(" ; ") : "无")
        + "\n结论：" + conclusion;
    adLog(text);
    adNotify("诊断汇总", text);
}

if (typeof $request !== "undefined" && $request && typeof $response !== "undefined" && $response) {
    adResponse();
    $done({});
} else if (typeof $request !== "undefined" && $request) {
    adRequest();
    $done({});
} else {
    adSummary();
    $done();
}
