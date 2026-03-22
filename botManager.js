var mineflayer = require('mineflayer');
var SocksClient = require('socks').SocksClient;
var net = require('net');
var dns = require('dns');
var https = require('https');
var database = require('./database');
var sessionOps = database.sessionOps;
var logOps = database.logOps;
var proxyOps = database.proxyOps;
var userProxyOps = database.userProxyOps;

var BOTS_PER_PROXY = 2;
var HTTP_PORTS = [80, 443, 8080, 8443, 3128, 8888, 8118, 9090, 8000, 8008, 9080, 9443];
var MAX_PROXY_PING = 800;

var BLOCKED_IP_PREFIXES = [
    '43.128.','43.129.','43.130.','43.131.','43.132.','43.133.',
    '43.134.','43.135.','43.136.','43.137.','43.138.','43.139.',
    '43.140.','43.141.','43.142.','43.143.','43.144.','43.145.',
    '43.146.','43.147.','43.148.','43.149.','43.150.','43.151.',
    '43.152.','43.153.','43.154.','43.155.','43.156.','43.157.',
    '43.158.','43.159.','43.160.',
    '111.230.','111.231.','101.32.','101.33.','101.34.',
    '49.232.','49.233.','49.234.','49.235.',
    '106.52.','106.53.','106.54.','106.55.',
    '118.24.','118.25.','118.89.','118.126.',
    '119.28.','119.29.','120.48.','120.53.',
    '121.4.','121.5.','122.51.','122.152.','123.207.',
    '124.156.','124.220.','124.221.','124.222.','124.223.',
    '129.28.','129.204.','132.232.','134.175.','140.143.','148.70.',
    '150.109.','150.158.','152.136.','154.8.','154.9.','159.75.',
    '162.14.','170.106.','175.24.','175.27.','180.76.',
    '182.254.','183.47.','203.195.','210.73.','211.159.',
    '212.64.','212.129.'
];

function BotManager(io) {
    this.io = io;
    this.activeSessions = new Map();
    this.connectedBots = new Map();
    this.proxyScores = new Map();
    this.testedProxyCache = new Map();

    process.on('uncaughtException', function (err) { console.error('⚠️ Uncaught:', err.message); });
    process.on('unhandledRejection', function (err) { console.error('⚠️ Unhandled:', err && err.message ? err.message : err); });
}

BotManager.prototype.emitLog = function (sid, uid, bot, type, msg) {
    try { logOps.add(sid, bot, type, msg); } catch (e) { }
    try { this.io.to('user_' + uid).emit('bot_log', { sessionId: sid, botName: bot, logType: type, message: msg, timestamp: new Date().toISOString() }); } catch (e) { }
};
BotManager.prototype.emitStatus = function (sid, uid, status, extra) {
    extra = extra || {};
    try { this.io.to('user_' + uid).emit('session_status', { sessionId: sid, status: status, total: extra.total, completed: extra.completed, failed: extra.failed, current: extra.current }); } catch (e) { }
};
BotManager.prototype.emitBotList = function (uid) {
    try {
        var bots = []; var ub = this.connectedBots.get(uid);
        if (ub) { ub.forEach(function (d, n) { bots.push({ name: n, status: d.status, server: d.server }); }); }
        this.io.to('user_' + uid).emit('connected_bots', bots);
    } catch (e) { }
};
BotManager.prototype.sendChat = function (uid, botName, message) {
    try {
        var ub = this.connectedBots.get(uid);
        if (!ub || ub.size === 0) return false;
        function trySend(d) {
            if (!d || !d.bot || d.status !== 'online') return false;
            try { if (typeof d.bot.chat === 'function') { d.bot.chat(message); return true; } } catch (e) { }
            try { if (d.bot._client && typeof d.bot._client.write === 'function') { d.bot._client.write('chat', { message: message }); return true; } } catch (e) { }
            return false;
        }
        if (botName === '_all_') { var s = 0; ub.forEach(function (d) { if (trySend(d)) s++; }); return s > 0; }
        else { return trySend(ub.get(botName)); }
    } catch (e) { } return false;
};
BotManager.prototype.disconnectBot = function (uid, botName) {
    var self = this;
    try {
        var ub = this.connectedBots.get(uid); if (!ub) return false;
        if (botName === '_all_') { ub.forEach(function (d) { self.safeCleanup(d.bot); }); ub.clear(); this.emitBotList(uid); return true; }
        else { var d = ub.get(botName); if (d) { self.safeCleanup(d.bot); ub.delete(botName); this.emitBotList(uid); return true; } }
    } catch (e) { } return false;
};
BotManager.prototype.safeCleanup = function (bot) {
    try { if (!bot) return;
        try { bot.removeAllListeners(); } catch (e) { }
        try { if (bot._client) { bot._client.removeAllListeners(); if (bot._client.socket) { bot._client.socket.removeAllListeners(); try { bot._client.socket.destroy(); } catch (e) { } } } } catch (e) { }
        try { bot.quit(); } catch (e) { }
    } catch (e) { }
};
BotManager.prototype.isBlockedProxy = function (host) {
    for (var i = 0; i < BLOCKED_IP_PREFIXES.length; i++) { if (host.indexOf(BLOCKED_IP_PREFIXES[i]) === 0) return true; } return false;
};
BotManager.prototype.resolveHost = function (host) {
    return new Promise(function (resolve) {
        if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) { resolve(host); return; }
        dns.resolve4(host, function (err, addr) {
            if (err || !addr || !addr.length) { dns.lookup(host, { family: 4 }, function (e2, a) { resolve((!e2 && a) ? a : host); }); }
            else { resolve(addr[0]); }
        });
    });
};
BotManager.prototype.quickTcpTest = function (host, port, timeout) {
    return new Promise(function (resolve) {
        var timer = setTimeout(function () { resolve(false); }, timeout || 5000);
        var done = false;
        try {
            var sock = net.createConnection({ host: host, port: port, timeout: timeout || 5000 }, function () {
                if (!done) { done = true; clearTimeout(timer); try { sock.destroy(); } catch (e) { } resolve(true); }
            });
            sock.on('error', function () { if (!done) { done = true; clearTimeout(timer); try { sock.destroy(); } catch (e) { } resolve(false); } });
            sock.on('timeout', function () { if (!done) { done = true; clearTimeout(timer); try { sock.destroy(); } catch (e) { } resolve(false); } });
        } catch (e) { if (!done) { done = true; clearTimeout(timer); resolve(false); } }
    });
};

BotManager.prototype.testProxyForMC = function (proxy, mcHost, mcPort) {
    var self = this;
    return new Promise(function (resolve) {
        if (HTTP_PORTS.indexOf(proxy.port) !== -1) { resolve(false); return; }
        var done = false;
        var startTime = Date.now();
        var timer = setTimeout(function () { if (!done) { done = true; resolve(false); } }, 6000);
        try {
            SocksClient.createConnection({
                proxy: { host: proxy.host, port: proxy.port, type: proxy.type || 5 },
                command: 'connect',
                destination: { host: mcHost, port: parseInt(mcPort) },
                timeout: 5000
            }).then(function (info) {
                var ping = Date.now() - startTime;
                try { info.socket.destroy(); } catch (e) { }
                if (!done) {
                    done = true; clearTimeout(timer);
                    var key = proxy.host + ':' + proxy.port;
                    self.testedProxyCache.set(key, { alive: true, ping: ping, testedAt: Date.now() });
                    proxy._measuredPing = ping;
                    resolve(ping <= MAX_PROXY_PING);
                }
            }).catch(function () {
                if (!done) { done = true; clearTimeout(timer); resolve(false); }
            });
        } catch (e) { if (!done) { done = true; clearTimeout(timer); resolve(false); } }
    });
};

BotManager.prototype.preTestProxies = function (proxies, mcHost, mcPort, maxResults, sid, userId) {
    var self = this;
    maxResults = maxResults || 15;

    return new Promise(function (resolve) {
        var results = [];
        var tested = 0;
        var total = Math.min(proxies.length, 60);
        var testProxies = proxies.slice(0, total);

        if (testProxies.length === 0) { resolve([]); return; }

        var completed = false;
        var timer = setTimeout(function () {
            if (!completed) { completed = true; resolve(results.sort(function (a, b) { return a.ping - b.ping; }).slice(0, maxResults)); }
        }, 12000);

        var promises = testProxies.map(function (proxy) {
            return new Promise(function (innerResolve) {
                if (completed) { innerResolve(); return; }
                var startTime = Date.now();
                var proxyKey = proxy.host + ':' + proxy.port;

                var cached = self.testedProxyCache.get(proxyKey);
                if (cached && (Date.now() - cached.testedAt) < 300000) {
                    if (cached.alive && cached.ping <= MAX_PROXY_PING) {
                        proxy._measuredPing = cached.ping;
                        results.push({ proxy: proxy, ping: cached.ping });
                        if (results.length >= maxResults && !completed) {
                            completed = true; clearTimeout(timer);
                            resolve(results.sort(function (a, b) { return a.ping - b.ping; }).slice(0, maxResults));
                        }
                    }
                    tested++;
                    innerResolve();
                    return;
                }

                var innerDone = false;
                var innerTimer = setTimeout(function () {
                    if (!innerDone) { innerDone = true; tested++; innerResolve(); }
                }, 5000);

                try {
                    SocksClient.createConnection({
                        proxy: { host: proxy.host, port: proxy.port, type: proxy.type || 5 },
                        command: 'connect',
                        destination: { host: mcHost, port: parseInt(mcPort) },
                        timeout: 4500
                    }).then(function (info) {
                        var ping = Date.now() - startTime;
                        try { info.socket.destroy(); } catch (e) { }
                        if (!innerDone) {
                            innerDone = true; clearTimeout(innerTimer); tested++;
                            self.testedProxyCache.set(proxyKey, { alive: true, ping: ping, testedAt: Date.now() });
                            proxy._measuredPing = ping;

                            if (ping <= MAX_PROXY_PING) {
                                results.push({ proxy: proxy, ping: ping });
                                try {
                                    self.emitLog(sid, userId, 'SYSTEM', 'info', '  ✅ ' + proxyKey + ' — ' + ping + 'ms');
                                } catch (e) { }

                                if (results.length >= maxResults && !completed) {
                                    completed = true; clearTimeout(timer);
                                    resolve(results.sort(function (a, b) { return a.ping - b.ping; }).slice(0, maxResults));
                                }
                            } else {
                                try { self.emitLog(sid, userId, 'SYSTEM', 'warn', '  🐌 ' + proxyKey + ' — ' + ping + 'ms (too slow)'); } catch (e) { }
                            }
                            innerResolve();
                        }
                    }).catch(function () {
                        if (!innerDone) {
                            innerDone = true; clearTimeout(innerTimer); tested++;
                            self.testedProxyCache.set(proxyKey, { alive: false, ping: 9999, testedAt: Date.now() });
                            innerResolve();
                        }
                    });
                } catch (e) {
                    if (!innerDone) { innerDone = true; clearTimeout(innerTimer); tested++; innerResolve(); }
                }
            });
        });

        Promise.all(promises).then(function () {
            if (!completed) {
                completed = true; clearTimeout(timer);
                resolve(results.sort(function (a, b) { return a.ping - b.ping; }).slice(0, maxResults));
            }
        });
    });
};

BotManager.prototype.isPacketError = function (msg) {
    if (!msg) return false;
    return msg.indexOf('sourceStart') !== -1 || msg.indexOf('out of range') !== -1 ||
           msg.indexOf('RangeError') !== -1 || msg.indexOf('offset is out') !== -1 ||
           msg.indexOf('Cannot read propert') !== -1 || msg.indexOf('Buffer') !== -1 ||
           msg.indexOf('Received 8192') !== -1 || msg.indexOf('must be >=') !== -1;
};
BotManager.prototype.isRetryableError = function (msg) {
    if (!msg) return false;
    if (this.isPacketError(msg)) return false;
    var r = ['socketClosed','Socket closed','socket closed','proxy','Proxy','SOCKS','Timed out','timed out','ETIMEDOUT','ECONNREFUSED','ECONNRESET','EHOSTUNREACH','EPIPE','ENOTFOUND','Proxy socket','Proxy connection','proxy or VPN','VPN','Disable proxy','Connection reset','connection reset','Socket timeout'];
    for (var i = 0; i < r.length; i++) { if (msg.indexOf(r[i]) !== -1) return true; } return false;
};
BotManager.prototype.getProxyScore = function (k) { return this.proxyScores.get(k) || 0; };
BotManager.prototype.markProxySuccess = function (k) { this.proxyScores.set(k, (this.proxyScores.get(k) || 0) + 10); };
BotManager.prototype.markProxyFail = function (k) { this.proxyScores.set(k, (this.proxyScores.get(k) || 0) - 5); };

BotManager.prototype.autoFetchProxies = async function (sid, userId) {
    var self = this;
    self.emitLog(sid, userId, 'SYSTEM', 'info', '🔄 Auto-fetching fresh proxies...');
    try {
        var quickSources = [
            'https://api.proxyscrape.com/v2/?request=displayproxies&protocol=socks5&timeout=5000&country=all',
            'https://api.proxyscrape.com/v2/?request=displayproxies&protocol=socks4&timeout=5000&country=all',
            'https://raw.githubusercontent.com/TheSpeedX/SOCKS-List/master/socks5.txt',
            'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt',
            'https://raw.githubusercontent.com/TheSpeedX/SOCKS-List/master/socks4.txt',
            'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks4.txt'
        ];
        function quickFetch(url) {
            return new Promise(function (resolve) {
                var timer = setTimeout(function () { resolve(''); }, 8000);
                try {
                    https.get(url, { timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } }, function (resp) {
                        if (resp.statusCode !== 200) { clearTimeout(timer); resolve(''); return; }
                        var d = ''; resp.on('data', function (c) { d += c; }); resp.on('end', function () { clearTimeout(timer); resolve(d); }); resp.on('error', function () { clearTimeout(timer); resolve(''); });
                    }).on('error', function () { clearTimeout(timer); resolve(''); });
                } catch (e) { clearTimeout(timer); resolve(''); }
            });
        }
        var allText = '';
        var fp = quickSources.map(function (u) { return quickFetch(u).then(function (d) { if (d && d.length > 10) allText += d + '\n'; }).catch(function () { }); });
        await Promise.all(fp);

        var lines = allText.split(/\r?\n/).filter(function (l) {
            var t = l.trim().split(/[\s\t]+/)[0]; if (!t) return false;
            var p = t.split(':'); if (p.length !== 2) return false;
            var ip = p[0]; var port = parseInt(p[1]);
            if (isNaN(port) || port < 1 || port > 65535) return false;
            if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) return false;
            if (HTTP_PORTS.indexOf(port) !== -1) return false;
            return true;
        }).map(function (l) { return l.trim().split(/[\s\t]+/)[0]; });

        var unique = []; var seen = {};
        for (var i = 0; i < lines.length; i++) { if (!seen[lines[i]]) { seen[lines[i]] = true; unique.push(lines[i]); } }

        if (unique.length > 0) {
            var added = proxyOps.addMany(unique, 'auto-fetch');
            self.emitLog(sid, userId, 'SYSTEM', 'success', '✅ Auto-fetched ' + unique.length + ' (' + added + ' new)');
            var fresh = proxyOps.getWorking();
            return fresh.filter(function (p) { return HTTP_PORTS.indexOf(p.port) === -1 && !self.isBlockedProxy(p.host); });
        }
    } catch (e) { self.emitLog(sid, userId, 'SYSTEM', 'error', '❌ Auto-fetch failed'); }
    return [];
};

// ═══════════════════════════════════════
// MAIN SESSION — Bots stay connected
// ═══════════════════════════════════════
BotManager.prototype.startSession = async function (userId, ip, port, pw, names, delay, options, originalHost) {
    options = options || {};
    var self = this;
    var displayHost = originalHost || ip;

    var resolvedIp = ip;
    try { resolvedIp = await self.resolveHost(ip); if (resolvedIp !== ip) console.log('🔍 Resolved ' + ip + ' → ' + resolvedIp); } catch (e) { resolvedIp = ip; }

    var sid;
    try { sid = sessionOps.create(userId, displayHost, parseInt(port), pw, names.join(','), names.length); }
    catch (e) { console.error('Session create failed:', e.message); return null; }

    self.activeSessions.set(sid, { userId: userId, running: true, sessionId: sid });
    if (!self.connectedBots.has(userId)) self.connectedBots.set(userId, new Map());

    self.emitLog(sid, userId, 'SYSTEM', 'info', '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    self.emitLog(sid, userId, 'SYSTEM', 'info', '⚡ ZEROFORCE SESSION STARTED');
    self.emitLog(sid, userId, 'SYSTEM', 'info', '📡 Server: ' + displayHost + ':' + port);
    if (resolvedIp !== ip) self.emitLog(sid, userId, 'SYSTEM', 'info', '🔍 Resolved: ' + resolvedIp);

    self.emitLog(sid, userId, 'SYSTEM', 'info', '🔍 Testing server...');
    var reachable = false;
    try { reachable = await self.quickTcpTest(resolvedIp, parseInt(port), 8000); } catch (e) { }
    if (!reachable) { try { reachable = await self.quickTcpTest(ip, parseInt(port), 8000); } catch (e) { } }

    if (!reachable) {
        self.emitLog(sid, userId, 'SYSTEM', 'error', '❌ Cannot reach ' + displayHost + ':' + port);
        self.emitLog(sid, userId, 'SYSTEM', 'info', '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        try { sessionOps.finish(sid); } catch (e) { }
        self.activeSessions.delete(sid);
        self.emitStatus(sid, userId, 'finished', { total: names.length, completed: 0, failed: names.length });
        return sid;
    }
    self.emitLog(sid, userId, 'SYSTEM', 'success', '✅ Server reachable!');

    var proxies = [];
    var proxySource = 'none';
    var isUserProxy = false;

    if (options.userProxies && options.userProxies.length > 0) {
        proxies = options.userProxies.filter(function (p) { return HTTP_PORTS.indexOf(p.port) === -1; });
        if (proxies.length > 0) { proxySource = 'assigned'; isUserProxy = true;
            self.emitLog(sid, userId, 'SYSTEM', 'success', '🎯 Using ' + proxies.length + ' ASSIGNED proxies');
        }
    }

    if (proxies.length === 0 && options.useProxy) {
        try {
            var allW = proxyOps.getWorking();
            proxies = allW.filter(function (p) { return HTTP_PORTS.indexOf(p.port) === -1 && !self.isBlockedProxy(p.host); });
            var blocked = allW.length - proxies.length;
            if (blocked > 0) self.emitLog(sid, userId, 'SYSTEM', 'info', '🚫 Filtered ' + blocked + ' blocked proxies');
            proxySource = 'global';
        } catch (e) { }
    }

    var ss = self;
    proxies.sort(function (a, b) {
        var pa = a.ping_ms || 9999; var pb = b.ping_ms || 9999;
        if (pa !== pb) return pa - pb;
        var sa = ss.getProxyScore(a.host + ':' + a.port); var sb = ss.getProxyScore(b.host + ':' + b.port);
        if (sb !== sa) return sb - sa;
        return (a.times_failed || 0) - (b.times_failed || 0);
    });

    var fastProxies = [];
    if (proxies.length > 0) {
        self.emitLog(sid, userId, 'SYSTEM', 'info', '');
        self.emitLog(sid, userId, 'SYSTEM', 'info', '🏓 PRE-TESTING proxies for ' + displayHost + '...');
        self.emitLog(sid, userId, 'SYSTEM', 'info', '⏱️  Max ping: ' + MAX_PROXY_PING + 'ms | Testing ' + Math.min(proxies.length, 60) + ' proxies...');

        fastProxies = await self.preTestProxies(proxies, resolvedIp, port, 15, sid, userId);

        if (fastProxies.length > 0) {
            self.emitLog(sid, userId, 'SYSTEM', 'success', '🏓 Found ' + fastProxies.length + ' fast proxies!');
            var avgPing = 0;
            for (var fi = 0; fi < fastProxies.length; fi++) { avgPing += fastProxies[fi].ping; }
            avgPing = Math.round(avgPing / fastProxies.length);
            self.emitLog(sid, userId, 'SYSTEM', 'info', '📊 Avg ping: ' + avgPing + 'ms | Best: ' + fastProxies[0].ping + 'ms | Worst: ' + fastProxies[fastProxies.length - 1].ping + 'ms');
            proxies = fastProxies.map(function (fp) { return fp.proxy; });
        } else {
            self.emitLog(sid, userId, 'SYSTEM', 'warn', '⚠️ No fast proxies found under ' + MAX_PROXY_PING + 'ms');
            self.emitLog(sid, userId, 'SYSTEM', 'info', '🔌 Will try direct connection or slower proxies...');
        }
    }

    self.emitLog(sid, userId, 'SYSTEM', 'info', '');
    self.emitLog(sid, userId, 'SYSTEM', 'info', '🔑 Password: ' + pw);
    self.emitLog(sid, userId, 'SYSTEM', 'info', '👥 Total: ' + names.length);
    self.emitLog(sid, userId, 'SYSTEM', 'info', '⏱️  Delay: ' + (delay / 1000) + 's');

    if (proxies.length > 0) {
        var bestPing = proxies[0]._measuredPing || proxies[0].ping_ms || '?';
        self.emitLog(sid, userId, 'SYSTEM', 'info', '🌐 Proxies: ' + proxies.length + ' fast ' + proxySource + ' (best: ' + bestPing + 'ms)');
    } else { self.emitLog(sid, userId, 'SYSTEM', 'info', '🌐 Direct connection'); }
    self.emitLog(sid, userId, 'SYSTEM', 'info', '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

    self.emitStatus(sid, userId, 'running', { total: names.length, completed: 0, failed: 0 });

    var comp = 0, fail = 0, proxyIndex = 0, botsOnCurrentProxy = 0, currentProxy = null;
    var deadProxies = {}, registeredBots = [], goodProxies = [];
    var autoFetched = false;

    for (var i = 0; i < names.length; i++) {
        try {
            var session = self.activeSessions.get(sid);
            if (!session || !session.running) { self.emitLog(sid, userId, 'SYSTEM', 'warn', '⛔ Stopped'); break; }

            var name = names[i].trim(); if (!name) continue;

            self.emitLog(sid, userId, 'SYSTEM', 'info', '');
            self.emitLog(sid, userId, 'SYSTEM', 'info', '▶ [' + (i + 1) + '/' + names.length + '] ' + name);

            var proxyToUse = null;

            if (proxies.length > 0) {
                if (botsOnCurrentProxy >= BOTS_PER_PROXY || currentProxy === null) {
                    botsOnCurrentProxy = 0; currentProxy = null;

                    for (var g = 0; g < goodProxies.length; g++) {
                        var gp = goodProxies[g]; var gpk = gp.host + ':' + gp.port;
                        if (deadProxies[gpk]) continue;
                        var cached = self.testedProxyCache.get(gpk);
                        if (cached && cached.alive && (Date.now() - cached.testedAt) < 120000) {
                            currentProxy = gp;
                            self.emitLog(sid, userId, 'SYSTEM', 'success', '⭐ Proven: ' + gpk + ' (' + cached.ping + 'ms cached)');
                            break;
                        }
                        self.emitLog(sid, userId, 'SYSTEM', 'info', '⭐ Testing proven ' + gpk + '...');
                        var gA = false; try { gA = await self.testProxyForMC(gp, resolvedIp, port); } catch (e) { }
                        if (gA) {
                            currentProxy = gp;
                            self.emitLog(sid, userId, 'SYSTEM', 'success', '✅ Proven: ' + gpk + ' (' + (gp._measuredPing || '?') + 'ms)');
                            break;
                        } else { deadProxies[gpk] = true; }
                    }

                    if (!currentProxy) {
                        var att = 0;
                        while (att < proxies.length) {
                            var cp = proxies[proxyIndex % proxies.length]; proxyIndex++; att++;
                            var pk = cp.host + ':' + cp.port;
                            if (deadProxies[pk]) continue;

                            var cachedP = self.testedProxyCache.get(pk);
                            if (cachedP && (Date.now() - cachedP.testedAt) < 120000) {
                                if (cachedP.alive && cachedP.ping <= MAX_PROXY_PING) {
                                    currentProxy = cp;
                                    self.emitLog(sid, userId, 'SYSTEM', 'success', '✅ ' + pk + ' (' + cachedP.ping + 'ms cached)');
                                    break;
                                } else { deadProxies[pk] = true; continue; }
                            }

                            self.emitLog(sid, userId, 'SYSTEM', 'info', '🔍 Testing ' + pk + '...');
                            var alive = false; try { alive = await self.testProxyForMC(cp, resolvedIp, port); } catch (e) { }
                            if (alive) {
                                currentProxy = cp;
                                self.emitLog(sid, userId, 'SYSTEM', 'success', '✅ ' + pk + ' (' + (cp._measuredPing || '?') + 'ms)');
                                break;
                            } else {
                                deadProxies[pk] = true;
                                if (!isUserProxy) { try { proxyOps.updateStatus(cp.id, 'dead'); proxyOps.incrementFailed(cp.id); } catch (e) { } }
                                else { try { userProxyOps.updateStatus(cp.id, 'dead'); userProxyOps.incrementFailed(cp.id); } catch (e) { } }
                                self.emitLog(sid, userId, 'SYSTEM', 'warn', '💀 Dead: ' + pk);
                            }
                        }
                    }

                    if (!currentProxy && !isUserProxy && !autoFetched) {
                        autoFetched = true;
                        var freshProxies = await self.autoFetchProxies(sid, userId);
                        if (freshProxies.length > 0) {
                            self.emitLog(sid, userId, 'SYSTEM', 'info', '🏓 Pre-testing fresh proxies...');
                            var freshFast = await self.preTestProxies(freshProxies, resolvedIp, port, 10, sid, userId);
                            if (freshFast.length > 0) {
                                for (var ffp = 0; ffp < freshFast.length; ffp++) {
                                    proxies.push(freshFast[ffp].proxy);
                                }
                                currentProxy = freshFast[0].proxy;
                                self.emitLog(sid, userId, 'SYSTEM', 'success', '✅ Fresh fast proxy: ' + currentProxy.host + ':' + currentProxy.port + ' (' + freshFast[0].ping + 'ms)');
                            }
                        }
                    }

                    if (!currentProxy) self.emitLog(sid, userId, 'SYSTEM', 'warn', '⚠️ No fast proxies! Trying direct...');
                }
                proxyToUse = currentProxy;
                if (proxyToUse) botsOnCurrentProxy++;
            }

            if (proxyToUse) {
                var pingDisplay = proxyToUse._measuredPing || '?';
                self.emitLog(sid, userId, 'SYSTEM', 'info', '🌐 Via: ' + proxyToUse.host + ':' + proxyToUse.port + ' [' + botsOnCurrentProxy + '/' + BOTS_PER_PROXY + '] (' + pingDisplay + 'ms)');
            } else {
                self.emitLog(sid, userId, 'SYSTEM', 'info', '🔌 Direct');
            }

            var maxRetries = 5;
            for (var attempt = 0; attempt < maxRetries; attempt++) {
                try {
                    var proxyForAttempt = proxyToUse;
                    if (attempt > 0) {
                        if (proxies.length > 0) {
                            self.emitLog(sid, userId, name, 'warn', '🔄 Retry #' + attempt + '...');
                            await self.sleep(2000);
                            var retryProxy = null;
                            for (var rg = 0; rg < goodProxies.length; rg++) {
                                var rgp = goodProxies[rg]; var rgpk = rgp.host + ':' + rgp.port;
                                if (deadProxies[rgpk]) continue;
                                var rgA = false; try { rgA = await self.testProxyForMC(rgp, resolvedIp, port); } catch (e) { }
                                if (rgA) { retryProxy = rgp; break; }
                            }
                            if (!retryProxy) {
                                var ra = 0;
                                while (ra < proxies.length) {
                                    var rp = proxies[proxyIndex % proxies.length]; proxyIndex++; ra++;
                                    var rpk = rp.host + ':' + rp.port;
                                    if (deadProxies[rpk]) continue;
                                    var rpA = false; try { rpA = await self.testProxyForMC(rp, resolvedIp, port); } catch (e) { }
                                    if (rpA) { retryProxy = rp; break; } else { deadProxies[rpk] = true; }
                                }
                            }
                            if (retryProxy) { proxyForAttempt = retryProxy; currentProxy = retryProxy; botsOnCurrentProxy = 1; }
                            else { proxyForAttempt = null; }
                        } else { await self.sleep(2000); }
                    }

                    var result = await self.runBot(sid, userId, resolvedIp, parseInt(port), name, pw, proxyForAttempt, displayHost);
                    try { sessionOps.incrementCompleted(sid); } catch (e) { }
                    comp++;

                    if (proxyForAttempt) {
                        var gk = proxyForAttempt.host + ':' + proxyForAttempt.port;
                        self.markProxySuccess(gk);
                        var ag = false;
                        for (var gi = 0; gi < goodProxies.length; gi++) { if (goodProxies[gi].host === proxyForAttempt.host && goodProxies[gi].port === proxyForAttempt.port) { ag = true; break; } }
                        if (!ag) goodProxies.push(proxyForAttempt);
                        if (!isUserProxy) { try { proxyOps.incrementUsed(proxyForAttempt.id); } catch (e) { } }
                        else { try { userProxyOps.incrementUsed(proxyForAttempt.id); } catch (e) { } }
                    }

                    registeredBots.push({ name: name, action: result.action || 'auth', password: pw, proxy: proxyForAttempt ? (proxyForAttempt.host + ':' + proxyForAttempt.port) : 'direct' });
                    self.emitLog(sid, userId, name, 'success', '✅ ' + name + ' — ' + (result.action || 'DONE') + ' (ONLINE)');
                    break;
                } catch (err) {
                    var errMsg = (err && err.message) ? err.message : 'Unknown';
                    if (self.isPacketError(errMsg)) {
                        self.emitLog(sid, userId, name, 'warn', '⚠️ Packet error — counting as success');
                        try { sessionOps.incrementCompleted(sid); } catch (e) { } comp++;
                        registeredBots.push({ name: name, action: 'CONNECTED_PKT_ERR', password: pw, proxy: proxyToUse ? (proxyToUse.host + ':' + proxyToUse.port) : 'direct' });
                        self.emitLog(sid, userId, name, 'success', '✅ ' + name + ' — CONNECTED');
                        break;
                    }
                    if (self.isRetryableError(errMsg)) {
                        self.emitLog(sid, userId, name, 'warn', '⚠️ ' + errMsg + ' — retrying...');
                        if (proxyToUse) { deadProxies[proxyToUse.host + ':' + proxyToUse.port] = true; self.markProxyFail(proxyToUse.host + ':' + proxyToUse.port); currentProxy = null; botsOnCurrentProxy = 0; }
                        if (attempt >= maxRetries - 1) { try { sessionOps.incrementFailed(sid); } catch (e) { } fail++; self.emitLog(sid, userId, name, 'error', '❌ ' + name + ' — Failed after ' + maxRetries + ' retries'); }
                        continue;
                    }
                    try { sessionOps.incrementFailed(sid); } catch (e) { } fail++;
                    self.emitLog(sid, userId, name, 'error', '❌ ' + name + ' — ' + errMsg);
                    break;
                }
            }

            self.emitStatus(sid, userId, 'running', { total: names.length, completed: comp, failed: fail, current: i + 1 });
            if (i < names.length - 1) { var s2 = self.activeSessions.get(sid); if (s2 && s2.running) { self.emitLog(sid, userId, 'SYSTEM', 'info', '⏳ ' + (delay / 1000) + 's...'); await self.sleep(delay); } }
        } catch (loopError) { fail++; self.emitLog(sid, userId, names[i] || 'unknown', 'error', '❌ Error: ' + ((loopError && loopError.message) || 'unknown')); }
    }

    try { sessionOps.finish(sid); } catch (e) { }
    self.activeSessions.delete(sid);

    var rate = names.length > 0 ? Math.round((comp / names.length) * 100) : 0;
    if (registeredBots.length > 0) { try { logOps.add(sid, 'SYSTEM', 'registered_bots', JSON.stringify(registeredBots)); } catch (e) { } }

    self.emitLog(sid, userId, 'SYSTEM', 'info', '');
    self.emitLog(sid, userId, 'SYSTEM', 'info', '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    self.emitLog(sid, userId, 'SYSTEM', 'success', '🏁 SESSION COMPLETE!');
    self.emitLog(sid, userId, 'SYSTEM', 'info', '✅ Completed: ' + comp);
    self.emitLog(sid, userId, 'SYSTEM', 'info', '❌ Failed: ' + fail);
    self.emitLog(sid, userId, 'SYSTEM', 'info', '📊 Success: ' + rate + '%');
    if (registeredBots.length > 0) {
        self.emitLog(sid, userId, 'SYSTEM', 'info', '📋 ACCOUNTS:');
        for (var r = 0; r < registeredBots.length; r++) { var rb = registeredBots[r]; self.emitLog(sid, userId, 'SYSTEM', 'success', '  👤 ' + rb.name + ' | 🔑 ' + rb.password + ' | ' + rb.action); }
    }
    var onlineCount = 0;
    try { var ub = self.connectedBots.get(userId); if (ub) { ub.forEach(function (d) { if (d.status === 'online') onlineCount++; }); } } catch (e) { }
    self.emitLog(sid, userId, 'SYSTEM', 'info', '🟢 Online: ' + onlineCount);
    self.emitLog(sid, userId, 'SYSTEM', 'info', '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    self.emitStatus(sid, userId, 'finished', { total: names.length, completed: comp, failed: fail });
    self.emitBotList(userId);
    return sid;
};

// ═══════════════════════════════════════
// runBot — Bots stay connected
// ═══════════════════════════════════════
BotManager.prototype.runBot = function (sid, uid, host, port, name, pw, proxy, originalHost) {
    var self = this;
    return new Promise(function (resolve, reject) {
        var done = false, regSent = false, logSent = false, spawned = false, connected = false;
        var authAction = 'unknown', bot = null, allTimers = [];
        var fakeHost = originalHost || host;

        function safeTimeout(fn, ms) { var t = setTimeout(function () { try { fn(); } catch (e) { } }, ms); allTimers.push(t); return t; }
        function clearAllTimers() { for (var i = 0; i < allTimers.length; i++) { try { clearTimeout(allTimers[i]); } catch (e) { } } allTimers = []; }
        function removeFromConnected() { try { var ub = self.connectedBots.get(uid); if (ub) { ub.delete(name); self.emitBotList(uid); } } catch (e) { } }

        var connectionTimeout = proxy ? 25000 : 20000;

        safeTimeout(function () {
            if (!done) { done = true; clearAllTimers();
                if (regSent || logSent || connected) resolve({ action: authAction !== 'unknown' ? authAction : 'CONNECTED' });
                else { self.safeCleanup(bot); removeFromConnected(); reject(new Error('Connection timed out')); }
            }
        }, connectionTimeout);

        var finish = function (ok, msg, action) {
            if (done) return; done = true; clearAllTimers();
            if (ok) { authAction = action || msg; resolve({ action: authAction }); }
            else { self.safeCleanup(bot); removeFromConnected(); setTimeout(function () { reject(new Error(msg || 'Error')); }, 100); }
        };

        self.emitLog(sid, uid, name, 'info', '🔌 Connecting ' + name + '...');

        try {
            var botOptions = {
                host: host, port: parseInt(port), username: name,
                version: '1.8.9', auth: 'offline', hideErrors: true,
                checkTimeoutInterval: 120000,
                connectTimeout: proxy ? 15000 : 12000,
                keepAlive: true, fakeHost: fakeHost
            };

            if (proxy) {
                botOptions.connect = function (client) {
                    var proxyDone = false;
                    var proxyTimer = setTimeout(function () {
                        if (!proxyDone) { proxyDone = true; if (!done) finish(false, 'Proxy connection timeout'); }
                    }, 12000);

                    try {
                        SocksClient.createConnection({
                            proxy: { host: proxy.host, port: proxy.port, type: proxy.type || 5 },
                            command: 'connect',
                            destination: { host: host, port: parseInt(port) },
                            timeout: 10000
                        }).then(function (info) {
                            if (proxyDone) { try { info.socket.destroy(); } catch (e) { } return; }
                            proxyDone = true; clearTimeout(proxyTimer);
                            try {
                                info.socket.setKeepAlive(true, 30000);
                                info.socket.setTimeout(45000);
                                info.socket.on('error', function (e) { var m = (e && e.message) || ''; if (self.isPacketError(m)) return; if (!done) finish(false, 'Proxy socket error: ' + m); });
                                info.socket.on('close', function () { if (!done && !spawned && !regSent && !logSent && !connected) finish(false, 'socketClosed'); });
                                info.socket.on('timeout', function () { if (!done && !connected) finish(false, 'Socket timeout'); });
                                client.setSocket(info.socket); client.emit('connect');
                            } catch (e) { if (!done) finish(false, 'Socket setup failed'); }
                        }).catch(function (err) {
                            if (proxyDone) return; proxyDone = true; clearTimeout(proxyTimer);
                            if (!done) finish(false, 'Proxy failed: ' + ((err && err.message) || 'unknown'));
                        });
                    } catch (e) {
                        if (proxyDone) return; proxyDone = true; clearTimeout(proxyTimer);
                        if (!done) finish(false, 'Proxy error');
                    }
                };
            }

            bot = mineflayer.createBot(botOptions);

            bot.on('error', function (e) {
                if (done) return; var msg = (e && e.message) ? e.message : 'Bot error';
                if (self.isPacketError(msg)) {
                    if (connected || spawned || regSent || logSent) return;
                    safeTimeout(function () { if (!done && !connected && !spawned) finish(true, 'Connected with packet error', 'CONNECTED_PKT_ERR'); }, 3000);
                    return;
                }
                finish(false, msg);
            });

            try { if (bot._client) { bot._client.on('error', function (e) { if (done) return; var msg = (e && e.message) || ''; if (self.isPacketError(msg)) return; finish(false, 'Client error: ' + msg); }); } } catch (e) { }
        } catch (e) { clearAllTimers(); return reject(new Error('Failed to create bot: ' + e.message)); }

        try {
            var userBots = self.connectedBots.get(uid);
            if (!userBots) { userBots = new Map(); self.connectedBots.set(uid, userBots); }
            userBots.set(name, { bot: bot, status: 'connecting', server: (originalHost || host) + ':' + port });
            self.emitBotList(uid);
        } catch (e) { }

        bot.once('login', function () {
            try {
                connected = true;
                self.emitLog(sid, uid, name, 'success', '🟢 Connected!');
                try { if (bot._client && bot._client.socket) { bot._client.socket.setKeepAlive(true, 30000); bot._client.socket.on('error', function (e) { if (self.isPacketError((e && e.message) || '')) return; }); } } catch (e) { }
                var bd = self.connectedBots.get(uid);
                if (bd) { var botData = bd.get(name); if (botData) { botData.status = 'online'; botData.bot = bot; self.emitBotList(uid); } }
            } catch (e) { }
        });

        bot.once('spawn', function () {
            if (spawned || done) return; spawned = true; connected = true;
            try { self.emitLog(sid, uid, name, 'info', '📍 Spawned in world'); } catch (e) { }
            safeTimeout(function () {
                if (done) return; regSent = true;
                self.emitLog(sid, uid, name, 'info', '📝 /register ' + pw + ' ' + pw);
                try { bot.chat('/register ' + pw + ' ' + pw); } catch (e) { }
                safeTimeout(function () {
                    if (done) return; logSent = true;
                    self.emitLog(sid, uid, name, 'info', '🔑 /login ' + pw);
                    try { bot.chat('/login ' + pw); } catch (e) { }
                    safeTimeout(function () { if (!done) finish(true, 'Auth sent', 'AUTH_SENT'); }, 5000);
                }, 3000);
            }, 2000);
        });

        bot.on('message', function (j) {
            try {
                var m = ''; try { m = j.toString().trim(); } catch (e) { return; } if (!m) return;
                try { self.io.to('user_' + uid).emit('bot_chat', { botName: name, message: m, timestamp: new Date().toISOString() }); } catch (e) { }
                if (done) return; var l = m.toLowerCase();

                if (l.indexOf('successfully registered') !== -1 || l.indexOf('registered successfully') !== -1 || l.indexOf('you have been registered') !== -1 || l.indexOf('register successful') !== -1 || l.indexOf('registration successful') !== -1 || l.indexOf('has been registered') !== -1 || l.indexOf('account created') !== -1 || l.indexOf('registered!') !== -1 || (l.indexOf('register') !== -1 && l.indexOf('success') !== -1)) {
                    self.emitLog(sid, uid, name, 'success', '🎉 REGISTERED!');
                    safeTimeout(function () { finish(true, 'Registered', 'REGISTERED'); }, 1000); return;
                }
                if (l.indexOf('successfully logged in') !== -1 || l.indexOf('logged in successfully') !== -1 || l.indexOf('login success') !== -1 || l.indexOf('you are now logged in') !== -1 || l.indexOf('already logged in') !== -1 || l.indexOf('has been authenticated') !== -1 || l.indexOf('login successful') !== -1 || l.indexOf('logged in!') !== -1 || l.indexOf('welcome back') !== -1 || l.indexOf('you are logged in') !== -1 || (l.indexOf('login') !== -1 && l.indexOf('success') !== -1)) {
                    self.emitLog(sid, uid, name, 'success', '🎉 LOGGED IN!');
                    safeTimeout(function () { finish(true, 'Logged in', 'LOGGED_IN'); }, 1000); return;
                }
                if ((l.indexOf('already registered') !== -1 || l.indexOf('name is already') !== -1) && !logSent) {
                    logSent = true; self.emitLog(sid, uid, name, 'info', '🔄 Already registered → /login');
                    safeTimeout(function () { try { bot.chat('/login ' + pw); } catch (e) { } }, 500);
                }
                if ((l.indexOf('please register') !== -1 || l.indexOf('/register') !== -1 || l.indexOf('/reg ') !== -1) && l.indexOf('already') === -1 && l.indexOf('success') === -1 && !regSent) {
                    regSent = true; safeTimeout(function () { try { bot.chat('/register ' + pw + ' ' + pw); } catch (e) { } }, 500);
                }
                if ((l.indexOf('please login') !== -1 || l.indexOf('please log in') !== -1 || l.indexOf('/login') !== -1 || l.indexOf('/l ') !== -1) && l.indexOf('success') === -1 && l.indexOf('already') === -1 && !logSent) {
                    logSent = true; safeTimeout(function () { try { bot.chat('/login ' + pw); } catch (e) { } }, 500);
                }
            } catch (e) { }
        });

        bot.on('kicked', function (r) {
            try {
                var t = ''; try { if (typeof r === 'object') t = JSON.stringify(r); else { try { t = JSON.parse(r); t = JSON.stringify(t); } catch (e) { t = String(r); } } } catch (e) { t = 'Unknown'; }
                self.emitLog(sid, uid, name, 'warn', '👢 Kicked: ' + t); removeFromConnected();
                if (!done) { if (t.indexOf('VPN') !== -1 || t.indexOf('proxy') !== -1) { finish(false, 'Kicked: VPN/proxy'); return; } if (regSent || logSent) finish(true, 'Kicked after auth', 'KICKED'); else finish(false, 'Kicked: ' + t); }
            } catch (e) { if (!done) finish(false, 'Kicked'); }
        });

        bot.on('end', function (reason) {
            try {
                self.emitLog(sid, uid, name, 'info', '🔴 Disconnected: ' + (reason || 'unknown')); removeFromConnected();
                if (!done) { if (regSent || logSent) finish(true, 'DC after auth', 'DC_AFTER_AUTH'); else if (connected) finish(true, 'DC after connect', 'CONNECTED_DC'); else finish(false, 'Disconnected: ' + (reason || 'unknown')); }
            } catch (e) { if (!done) finish(false, 'Disconnected'); }
        });

        try { bot.on('windowOpen', function () { try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch (e) { } }); } catch (e) { }

        var keepAlive = setInterval(function () {
            try { if (!bot || !bot._client || !bot._client.socket || bot._client.socket.destroyed) { clearInterval(keepAlive); return; }
                if (bot.entity && bot.entity.position) { bot._client.write('position', { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z, onGround: true }); }
            } catch (e) { clearInterval(keepAlive); }
        }, 25000);
        allTimers.push(keepAlive);
    });
};

BotManager.prototype.stopSession = function (sid) {
    try { var s = this.activeSessions.get(sid); if (s) { s.running = false; try { sessionOps.updateStatus(sid, 'stopped'); } catch (e) { } this.emitStatus(sid, s.userId, 'stopped', {}); return true; } } catch (e) { } return false;
};
BotManager.prototype.getActiveSession = function (uid) {
    try { var e = this.activeSessions.entries(); var n = e.next(); while (!n.done) { var s = n.value[1]; if (s.userId === uid && s.running) return n.value[0]; n = e.next(); } } catch (e) { } return null;
};
BotManager.prototype.sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

// ═══════════════════════════════════════
// REG/LOG SESSION — Join → Command → Disconnect → Next
// ═══════════════════════════════════════
BotManager.prototype.startRegLogSession = async function (userId, ip, port, pw, names, delay, options, originalHost) {
    options = options || {};
    var self = this;
    var displayHost = originalHost || ip;
    var mode = options.mode || 'register';
    var useProxy = (options.useProxy === true) || (mode === 'register');

    var resolvedIp = ip;
    try { resolvedIp = await self.resolveHost(ip); } catch (e) { resolvedIp = ip; }

    var sid;
    try { sid = sessionOps.create(userId, displayHost, parseInt(port), pw, names.join(','), names.length); }
    catch (e) { console.error('Session create failed:', e.message); return null; }

    self.activeSessions.set(sid, { userId: userId, running: true, sessionId: sid });

    self.emitLog(sid, userId, 'SYSTEM', 'info', '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    self.emitLog(sid, userId, 'SYSTEM', 'info', '⚡ ZEROFORCE ' + mode.toUpperCase() + ' MODE');
    self.emitLog(sid, userId, 'SYSTEM', 'info', '📡 Server: ' + displayHost + ':' + port);
    if (resolvedIp !== ip) self.emitLog(sid, userId, 'SYSTEM', 'info', '🔍 Resolved: ' + resolvedIp);
    self.emitLog(sid, userId, 'SYSTEM', 'info', '🔑 Password: ' + pw);
    self.emitLog(sid, userId, 'SYSTEM', 'info', '👥 Total: ' + names.length);

    if (mode === 'register') {
        self.emitLog(sid, userId, 'SYSTEM', 'info', '🌐 Mode: REGISTER (with proxy → /register → disconnect)');
    } else {
        self.emitLog(sid, userId, 'SYSTEM', 'info', '🏠 Mode: LOGIN (via your home proxy → /login → disconnect)');
    }

    self.emitLog(sid, userId, 'SYSTEM', 'info', '🔍 Testing server...');
    var reachable = false;
    try { reachable = await self.quickTcpTest(resolvedIp, parseInt(port), 8000); } catch (e) { }
    if (!reachable) { try { reachable = await self.quickTcpTest(ip, parseInt(port), 8000); } catch (e) { } }

    if (!reachable) {
        self.emitLog(sid, userId, 'SYSTEM', 'error', '❌ Cannot reach server');
        try { sessionOps.finish(sid); } catch (e) { }
        self.activeSessions.delete(sid);
        self.emitStatus(sid, userId, 'finished', { total: names.length, completed: 0, failed: names.length });
        return sid;
    }
    self.emitLog(sid, userId, 'SYSTEM', 'success', '✅ Server reachable!');

    // ═══ PROXY SETUP ═══
    var proxies = [];
    var proxyIndex = 0;
    var deadProxies = {};
    var isUserProxy = false;

    if (useProxy) {
        if (options.userProxies && options.userProxies.length > 0) {
            proxies = options.userProxies.filter(function (p) { return HTTP_PORTS.indexOf(p.port) === -1; });
            isUserProxy = true;
            self.emitLog(sid, userId, 'SYSTEM', 'success', '🎯 Using ' + proxies.length + ' proxies');
        }
        if (proxies.length === 0 && mode === 'register') {
            try {
                var allW = proxyOps.getWorking();
                proxies = allW.filter(function (p) { return HTTP_PORTS.indexOf(p.port) === -1 && !self.isBlockedProxy(p.host); });
            } catch (e) { }
            self.emitLog(sid, userId, 'SYSTEM', 'info', '🌐 Using ' + proxies.length + ' global proxies');
        }

        proxies.sort(function (a, b) {
            var pa = a.ping_ms || 9999; var pb = b.ping_ms || 9999;
            return pa - pb;
        });

        // ═══ ONLY PRE-TEST FOR REGISTER MODE — SKIP FOR LOGIN ═══
        if (proxies.length > 0 && mode !== 'login') {
            self.emitLog(sid, userId, 'SYSTEM', 'info', '🏓 Pre-testing proxies...');
            var fastProxies = await self.preTestProxies(proxies, resolvedIp, port, 15, sid, userId);
            if (fastProxies.length > 0) {
                proxies = fastProxies.map(function (fp) { return fp.proxy; });
                self.emitLog(sid, userId, 'SYSTEM', 'success', '🏓 ' + proxies.length + ' fast proxies ready (best: ' + fastProxies[0].ping + 'ms)');
            }
        } else if (proxies.length > 0 && mode === 'login') {
            self.emitLog(sid, userId, 'SYSTEM', 'info', '🏠 Home proxy — skipping pre-test (trusted)');
        }
    }

    self.emitLog(sid, userId, 'SYSTEM', 'info', '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    self.emitStatus(sid, userId, 'running', { total: names.length, completed: 0, failed: 0 });

    var comp = 0, fail = 0, registeredBots = [];

    for (var i = 0; i < names.length; i++) {
        var session = self.activeSessions.get(sid);
        if (!session || !session.running) { self.emitLog(sid, userId, 'SYSTEM', 'warn', '⛔ Stopped'); break; }

        var name = names[i].trim();
        if (!name) continue;

        self.emitLog(sid, userId, 'SYSTEM', 'info', '');
        self.emitLog(sid, userId, 'SYSTEM', 'info', '▶ [' + (i + 1) + '/' + names.length + '] ' + name);

        // ═══ GET PROXY ═══
        var proxyToUse = null;
        if (useProxy && proxies.length > 0) {
            if (mode === 'login') {
                // ═══ LOGIN MODE: Use home proxy directly WITHOUT testing ═══
                var loginProxy = proxies[proxyIndex % proxies.length];
                proxyIndex++;
                proxyToUse = loginProxy;
                self.emitLog(sid, userId, 'SYSTEM', 'info', '🏠 Home proxy: ' + loginProxy.host + ':' + loginProxy.port + ' (no test — trusted)');
            } else {
                // ═══ REGISTER MODE: Test proxies before use ═══
                var found = false;
                var att = 0;
                while (att < proxies.length) {
                    var cp = proxies[proxyIndex % proxies.length];
                    proxyIndex++; att++;
                    var pk = cp.host + ':' + cp.port;
                    if (deadProxies[pk]) continue;

                    var cached = self.testedProxyCache.get(pk);
                    if (cached && cached.alive && (Date.now() - cached.testedAt) < 120000) {
                        proxyToUse = cp;
                        self.emitLog(sid, userId, 'SYSTEM', 'info', '🌐 Proxy: ' + pk + ' (' + cached.ping + 'ms)');
                        found = true;
                        break;
                    }

                    self.emitLog(sid, userId, 'SYSTEM', 'info', '🔍 Testing ' + pk + '...');
                    var alive = false;
                    try { alive = await self.testProxyForMC(cp, resolvedIp, port); } catch (e) { }
                    if (alive) {
                        proxyToUse = cp;
                        self.emitLog(sid, userId, 'SYSTEM', 'success', '✅ ' + pk + ' (' + (cp._measuredPing || '?') + 'ms)');
                        found = true;
                        break;
                    } else {
                        deadProxies[pk] = true;
                        self.emitLog(sid, userId, 'SYSTEM', 'warn', '💀 Dead: ' + pk);
                    }
                }

                if (!found) {
                    self.emitLog(sid, userId, 'SYSTEM', 'warn', '⚠️ No proxy available for ' + name);
                }
            }
        } else if (!useProxy) {
            self.emitLog(sid, userId, 'SYSTEM', 'info', '🔌 Direct connection');
        }

        // ═══ RUN BOT ═══
        try {
            var result = await self.runRegLogBot(sid, userId, resolvedIp, parseInt(port), name, pw, proxyToUse, displayHost, mode);

            comp++;
            try { sessionOps.incrementCompleted(sid); } catch (e) { }

            registeredBots.push({
                name: name,
                action: result.action || mode.toUpperCase(),
                password: pw,
                proxy: proxyToUse ? (proxyToUse.host + ':' + proxyToUse.port) : 'direct'
            });

            self.emitLog(sid, userId, name, 'success', '✅ ' + name + ' — ' + (result.action || mode.toUpperCase()) + ' ✓');
        } catch (err) {
            var errMsg = (err && err.message) ? err.message : 'Unknown';

            if (self.isPacketError(errMsg)) {
                comp++;
                try { sessionOps.incrementCompleted(sid); } catch (e) { }
                registeredBots.push({ name: name, action: mode.toUpperCase() + '_PKT', password: pw, proxy: proxyToUse ? (proxyToUse.host + ':' + proxyToUse.port) : 'direct' });
                self.emitLog(sid, userId, name, 'warn', '⚠️ ' + name + ' — packet error (likely worked)');
            } else {
                fail++;
                try { sessionOps.incrementFailed(sid); } catch (e) { }
                self.emitLog(sid, userId, name, 'error', '❌ ' + name + ' — ' + errMsg);

                if (proxyToUse && self.isRetryableError(errMsg) && mode !== 'login') {
                    deadProxies[proxyToUse.host + ':' + proxyToUse.port] = true;
                }
            }
        }

        self.emitStatus(sid, userId, 'running', { total: names.length, completed: comp, failed: fail, current: i + 1 });

        if (i < names.length - 1) {
            var s2 = self.activeSessions.get(sid);
            if (s2 && s2.running) {
                self.emitLog(sid, userId, 'SYSTEM', 'info', '⏳ ' + (delay / 1000) + 's...');
                await self.sleep(delay);
            }
        }
    }

    try { sessionOps.finish(sid); } catch (e) { }
    self.activeSessions.delete(sid);

    var rate = names.length > 0 ? Math.round((comp / names.length) * 100) : 0;
    if (registeredBots.length > 0) { try { logOps.add(sid, 'SYSTEM', 'registered_bots', JSON.stringify(registeredBots)); } catch (e) { } }

    self.emitLog(sid, userId, 'SYSTEM', 'info', '');
    self.emitLog(sid, userId, 'SYSTEM', 'info', '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    self.emitLog(sid, userId, 'SYSTEM', 'success', '🏁 ' + mode.toUpperCase() + ' COMPLETE!');
    self.emitLog(sid, userId, 'SYSTEM', 'info', '✅ Success: ' + comp + ' | ❌ Failed: ' + fail + ' | 📊 ' + rate + '%');

    if (registeredBots.length > 0) {
        self.emitLog(sid, userId, 'SYSTEM', 'info', '📋 ACCOUNTS:');
        for (var r = 0; r < registeredBots.length; r++) {
            var rb = registeredBots[r];
            self.emitLog(sid, userId, 'SYSTEM', 'success', '  👤 ' + rb.name + ' | 🔑 ' + rb.password + ' | ' + rb.action + ' | ' + rb.proxy);
        }
    }

    self.emitLog(sid, userId, 'SYSTEM', 'info', '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    self.emitStatus(sid, userId, 'finished', { total: names.length, completed: comp, failed: fail });

    return sid;
};

// ═══════════════════════════════════════
// REG/LOG BOT — Join → Send Command → Disconnect
// ═══════════════════════════════════════
BotManager.prototype.runRegLogBot = function (sid, uid, host, port, name, pw, proxy, originalHost, mode) {
    var self = this;

    return new Promise(function (resolve, reject) {
        var done = false;
        var commandSent = false;
        var connected = false;
        var spawned = false;
        var bot = null;
        var allTimers = [];
        var fakeHost = originalHost || host;

        function safeTimeout(fn, ms) { var t = setTimeout(function () { try { fn(); } catch (e) { } }, ms); allTimers.push(t); return t; }
        function clearAllTimers() { for (var i = 0; i < allTimers.length; i++) { try { clearTimeout(allTimers[i]); } catch (e) { } } allTimers = []; }

        var timeout = proxy ? 20000 : 15000;

        safeTimeout(function () {
            if (!done) {
                done = true; clearAllTimers();
                self.safeCleanup(bot);
                if (commandSent || connected) resolve({ action: mode === 'register' ? 'REG_SENT' : 'LOGIN_SENT' });
                else reject(new Error('Connection timed out'));
            }
        }, timeout);

        var finish = function (ok, msg, action) {
            if (done) return;
            done = true; clearAllTimers();
            setTimeout(function () { self.safeCleanup(bot); }, 500);
            if (ok) resolve({ action: action || msg });
            else reject(new Error(msg || 'Error'));
        };

        self.emitLog(sid, uid, name, 'info', '🔌 Connecting ' + name + '...');

        try {
            var botOptions = {
                host: host, port: parseInt(port), username: name,
                version: '1.8.9', auth: 'offline', hideErrors: true,
                checkTimeoutInterval: 60000,
                connectTimeout: proxy ? 12000 : 10000,
                keepAlive: false,
                fakeHost: fakeHost
            };

            if (proxy) {
                botOptions.connect = function (client) {
                    var proxyDone = false;
                    var proxyTimer = setTimeout(function () {
                        if (!proxyDone) { proxyDone = true; if (!done) finish(false, 'Proxy timeout'); }
                    }, 10000);

                    try {
                        SocksClient.createConnection({
                            proxy: { host: proxy.host, port: proxy.port, type: proxy.type || 5 },
                            command: 'connect',
                            destination: { host: host, port: parseInt(port) },
                            timeout: 8000
                        }).then(function (info) {
                            if (proxyDone) { try { info.socket.destroy(); } catch (e) { } return; }
                            proxyDone = true; clearTimeout(proxyTimer);
                            try {
                                info.socket.on('error', function (e) {
                                    var m = (e && e.message) || '';
                                    if (self.isPacketError(m)) return;
                                    if (!done) finish(false, 'Socket error: ' + m);
                                });
                                client.setSocket(info.socket);
                                client.emit('connect');
                            } catch (e) { if (!done) finish(false, 'Socket setup failed'); }
                        }).catch(function (err) {
                            if (proxyDone) return;
                            proxyDone = true; clearTimeout(proxyTimer);
                            if (!done) finish(false, 'Proxy failed: ' + ((err && err.message) || ''));
                        });
                    } catch (e) {
                        if (proxyDone) return;
                        proxyDone = true; clearTimeout(proxyTimer);
                        if (!done) finish(false, 'Proxy error');
                    }
                };
            }

            bot = mineflayer.createBot(botOptions);

            bot.on('error', function (e) {
                if (done) return;
                var msg = (e && e.message) ? e.message : 'Error';
                if (self.isPacketError(msg)) {
                    if (connected || commandSent) return;
                    safeTimeout(function () {
                        if (!done) finish(commandSent || connected, 'Packet error', 'PKT_ERR');
                    }, 2000);
                    return;
                }
                finish(false, msg);
            });

            try { if (bot._client) { bot._client.on('error', function (e) {
                if (done) return; var msg = (e && e.message) || '';
                if (self.isPacketError(msg)) return;
                finish(false, 'Client error: ' + msg);
            }); } } catch (e) { }

        } catch (e) { clearAllTimers(); return reject(new Error('Bot create failed: ' + e.message)); }

        bot.once('login', function () {
            connected = true;
            self.emitLog(sid, uid, name, 'success', '🟢 Connected!');
        });

        bot.once('spawn', function () {
            if (spawned || done) return;
            spawned = true; connected = true;
            self.emitLog(sid, uid, name, 'info', '📍 Spawned');

            safeTimeout(function () {
                if (done) return;
                commandSent = true;

                if (mode === 'register') {
                    self.emitLog(sid, uid, name, 'info', '📝 /register ' + pw + ' ' + pw);
                    try { bot.chat('/register ' + pw + ' ' + pw); } catch (e) { }
                } else {
                    self.emitLog(sid, uid, name, 'info', '🔑 /login ' + pw);
                    try { bot.chat('/login ' + pw); } catch (e) { }
                }

                safeTimeout(function () {
                    if (!done) {
                        self.emitLog(sid, uid, name, 'info', '🔌 Disconnecting...');
                        finish(true, 'Command sent', mode === 'register' ? 'REGISTERED' : 'LOGGED_IN');
                    }
                }, 4000);
            }, 1500);
        });

        bot.on('message', function (j) {
            try {
                var m = ''; try { m = j.toString().trim(); } catch (e) { return; }
                if (!m || done) return;
                var l = m.toLowerCase();

                if (l.indexOf('successfully registered') !== -1 || l.indexOf('registered successfully') !== -1 ||
                    l.indexOf('register successful') !== -1 || l.indexOf('has been registered') !== -1 ||
                    l.indexOf('account created') !== -1 || l.indexOf('registered!') !== -1) {
                    self.emitLog(sid, uid, name, 'success', '🎉 REGISTERED!');
                    safeTimeout(function () { finish(true, 'Registered', 'REGISTERED'); }, 500);
                    return;
                }

                if (l.indexOf('successfully logged in') !== -1 || l.indexOf('logged in successfully') !== -1 ||
                    l.indexOf('login success') !== -1 || l.indexOf('already logged in') !== -1 ||
                    l.indexOf('logged in!') !== -1 || l.indexOf('welcome back') !== -1) {
                    self.emitLog(sid, uid, name, 'success', '🎉 LOGGED IN!');
                    safeTimeout(function () { finish(true, 'Logged in', 'LOGGED_IN'); }, 500);
                    return;
                }

                if ((l.indexOf('already registered') !== -1 || l.indexOf('name is already') !== -1) && mode === 'register') {
                    self.emitLog(sid, uid, name, 'info', '🔄 Already registered');
                    safeTimeout(function () { finish(true, 'Already registered', 'ALREADY_REG'); }, 500);
                    return;
                }

                if (mode === 'register' && !commandSent && (l.indexOf('/register') !== -1 || l.indexOf('/reg ') !== -1)) {
                    commandSent = true;
                    safeTimeout(function () { try { bot.chat('/register ' + pw + ' ' + pw); } catch (e) { } }, 300);
                }
                if (mode === 'login' && !commandSent && (l.indexOf('/login') !== -1 || l.indexOf('/l ') !== -1)) {
                    commandSent = true;
                    safeTimeout(function () { try { bot.chat('/login ' + pw); } catch (e) { } }, 300);
                }
            } catch (e) { }
        });

        bot.on('kicked', function (r) {
            var t = ''; try { t = typeof r === 'object' ? JSON.stringify(r) : String(r); } catch (e) { t = 'Unknown'; }
            self.emitLog(sid, uid, name, 'warn', '👢 Kicked: ' + t);
            if (!done) {
                if (commandSent) finish(true, 'Kicked after command', mode === 'register' ? 'REG_KICKED' : 'LOGIN_KICKED');
                else finish(false, 'Kicked: ' + t);
            }
        });

        bot.on('end', function (reason) {
            self.emitLog(sid, uid, name, 'info', '🔴 Disconnected');
            if (!done) {
                if (commandSent) finish(true, 'DC after command', mode === 'register' ? 'REGISTERED' : 'LOGGED_IN');
                else if (connected) finish(true, 'DC after connect', 'CONNECTED');
                else finish(false, 'Disconnected: ' + (reason || 'unknown'));
            }
        });

        try { bot.on('windowOpen', function () { try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch (e) { } }); } catch (e) { }
    });
};

module.exports = BotManager;