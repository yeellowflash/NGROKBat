require('dotenv').config();
var express = require('express');
var http = require('http');
var socketIO = require('socket.io');
var cookieParser = require('cookie-parser');
var multer = require('multer');
var path = require('path');
var fs = require('fs');
var database = require('./database');
var seedLicenseKeys = database.seedLicenseKeys;
var userOps = database.userOps;
var sessionOps = database.sessionOps;
var logOps = database.logOps;
var proxyOps = database.proxyOps;
var userProxyOps = database.userProxyOps;
var onlineOps = database.onlineOps;
var activityOps = database.activityOps;
var adminOps = database.adminOps;
var auth = require('./auth');
var generateToken = auth.generateToken;
var authMiddleware = auth.authMiddleware;
var adminMiddleware = auth.adminMiddleware;
var socketAuthMiddleware = auth.socketAuthMiddleware;
var BotManager = require('./botManager');
var ProxyTester = require('./proxyManager');

var app = express();
var server = http.createServer(app);
var io = new socketIO.Server(server, {
    cors: { origin: '*' },
    pingTimeout: 60000,
    pingInterval: 25000,
    transports: ['websocket', 'polling']
});
var botManager = new BotManager(io);
try { seedLicenseKeys(); } catch (e) { console.log('Keys already loaded'); }

try { onlineOps.clearAll(); } catch (e) { }

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

var uploadsDir;
if (process.env.APP_DATA_PATH) {
    uploadsDir = path.join(process.env.APP_DATA_PATH, 'uploads');
} else {
    uploadsDir = path.join(__dirname, 'uploads');
}
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

var storage = multer.diskStorage({
    destination: function (req, file, cb) {
        if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
        cb(null, uploadsDir);
    },
    filename: function (req, file, cb) { cb(null, Date.now() + '_' + file.originalname); }
});

var upload = multer({
    storage: storage,
    fileFilter: function (req, file, cb) {
        if (file.originalname.endsWith('.txt')) cb(null, true);
        else cb(new Error('Only .txt files allowed'), false);
    },
    limits: { fileSize: 5 * 1024 * 1024 }
});

function getIP(req) {
    return req.headers['x-forwarded-for'] || req.connection.remoteAddress || req.ip || 'unknown';
}

app.post('/api/auth/register', function (req, res) {
    try {
        var username = req.body.username;
        var password = req.body.password;
        var repeatPassword = req.body.repeatPassword;
        var licenseKey = req.body.licenseKey;
        var ip = getIP(req);

        if (!username || !password || !repeatPassword || !licenseKey) return res.status(400).json({ error: 'All fields required' });

        var cleanUsername = username.trim();
        if (cleanUsername.length < 3) return res.status(400).json({ error: 'Username min 3 chars' });
        if (cleanUsername.length > 20) return res.status(400).json({ error: 'Username max 20 chars' });
        if (/[^a-zA-Z0-9_]/.test(cleanUsername)) return res.status(400).json({ error: 'Username: letters, numbers, underscore only' });
        if (password.length < 6) return res.status(400).json({ error: 'Password min 6 chars' });
        if (password !== repeatPassword) return res.status(400).json({ error: 'Passwords do not match' });

        var user = userOps.create(cleanUsername, password, licenseKey.trim());
        var token = generateToken(user);
        activityOps.log(user.id, user.username, 'register', 'New account with key: ' + licenseKey.trim(), ip);

        res.cookie('auth_token', token, { httpOnly: true, maxAge: 86400000, sameSite: 'strict' });
        res.json({ success: true, message: 'Account created!', token: token, user: { id: user.id, username: user.username, is_admin: user.is_admin } });
    } catch (e) {
        activityOps.log(null, req.body.username || 'unknown', 'register_failed', e.message, getIP(req));
        res.status(400).json({ error: e.message });
    }
});

app.post('/api/auth/login', function (req, res) {
    try {
        var username = req.body.username;
        var password = req.body.password;
        var ip = getIP(req);

        if (!username || !password) return res.status(400).json({ error: 'Username and password required' });

        var user = userOps.findByUsername(username.trim());
        if (!user) { activityOps.log(null, username.trim(), 'login_failed', 'User not found', ip); return res.status(401).json({ error: 'Invalid username or password' }); }
        if (!user.is_active) { activityOps.log(user.id, user.username, 'login_failed', 'Account disabled', ip); return res.status(403).json({ error: 'Account disabled' }); }
        if (!userOps.validatePassword(password, user.password)) { activityOps.log(user.id, user.username, 'login_failed', 'Wrong password', ip); return res.status(401).json({ error: 'Invalid username or password' }); }

        userOps.updateLastLogin(user.id);
        var token = generateToken(user);
        activityOps.log(user.id, user.username, 'login', 'Logged in successfully', ip);

        res.cookie('auth_token', token, { httpOnly: true, maxAge: 86400000, sameSite: 'strict' });
        res.json({ success: true, message: 'Login successful!', token: token, user: { id: user.id, username: user.username, is_admin: user.is_admin } });
    } catch (e) { res.status(500).json({ error: 'Server error' }); }
});

app.post('/api/auth/logout', authMiddleware, function (req, res) {
    activityOps.log(req.user.id, req.user.username, 'logout', 'Logged out', getIP(req));
    try { onlineOps.userDisconnected(req.user.id); } catch (e) { }
    res.clearCookie('auth_token');
    res.json({ success: true });
});

app.get('/api/auth/me', authMiddleware, function (req, res) {
    var u = userOps.findById(req.user.id);
    if (!u) return res.status(404).json({ error: 'Not found' });
    res.json({ id: u.id, username: u.username, is_admin: u.is_admin, created_at: u.created_at, last_login: u.last_login });
});

app.get('/api/app/info', function (req, res) {
    var pkg = { version: '3.1.0', name: 'ZeroForce' };
    try { var pkgPath = path.join(__dirname, 'package.json'); if (fs.existsSync(pkgPath)) pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')); } catch (e) { }
    res.json({ name: pkg.name || 'ZeroForce', version: pkg.version || '3.1.0', isElectron: !!process.env.APP_DATA_PATH, uptime: Math.floor(process.uptime()), platform: process.platform, memoryUsage: Math.round(process.memoryUsage().heapUsed / 1024 / 1024) + ' MB' });
});

app.post('/api/bot/start', authMiddleware, upload.single('namesFile'), async function (req, res) {
    try {
        var serverIp = req.body.serverIp; var serverPort = req.body.serverPort; var password = req.body.password; var delay = req.body.delay; var manualNames = req.body.manualNames; var ip = getIP(req);
        if (!serverIp) return res.status(400).json({ error: 'Server IP required' });
        if (!password) return res.status(400).json({ error: 'Password required' });
        if (botManager.getActiveSession(req.user.id)) return res.status(400).json({ error: 'Session already running. Stop it first.' });
        var names = [];
        if (req.file) { var fileContent = fs.readFileSync(req.file.path, 'utf-8'); names = fileContent.split(/\r?\n/).map(function (n) { return n.trim(); }).filter(function (n) { return n.length > 0 && n.length <= 16; }); try { fs.unlinkSync(req.file.path); } catch (e) { } }
        else if (manualNames) { names = manualNames.split(/\r?\n/).map(function (n) { return n.trim(); }).filter(function (n) { return n.length > 0 && n.length <= 16; }); }
        if (names.length === 0) return res.status(400).json({ error: 'No valid bot names found' });
        if (names.length > 200) return res.status(400).json({ error: 'Maximum 200 bots per session' });
        names = names.filter(function (name, index, self) { return self.indexOf(name) === index; });
        names = names.filter(function (name) { return /^[a-zA-Z0-9_]{1,16}$/.test(name); });
        if (names.length === 0) return res.status(400).json({ error: 'No valid bot names after filtering' });
        var port = parseInt(serverPort) || 25565;
        var botDelay = Math.max(3000, Math.min(60000, (parseInt(delay) || 5) * 1000));
        var originalHost = serverIp.trim();
        activityOps.log(req.user.id, req.user.username, 'bot_start', 'Started ' + names.length + ' bots on ' + originalHost + ':' + port + ' (direct)', ip);
        try { onlineOps.updateLastSeen(req.user.id, names.length); } catch (e) { }
        res.json({ success: true, message: 'Starting ' + names.length + ' bots (direct connection)', botCount: names.length });
        botManager.startSession(req.user.id, originalHost, port, password, names, botDelay, { useProxy: false, userProxies: [] }, originalHost).then(function () { activityOps.log(req.user.id, req.user.username, 'bot_complete', 'Session finished on ' + originalHost + ':' + port, ip); try { onlineOps.updateLastSeen(req.user.id, 0); } catch (e) { } }).catch(function (e) { console.error('Session error:', e.message); });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/bot/stop', authMiddleware, function (req, res) {
    var activeSession = botManager.getActiveSession(req.user.id);
    if (activeSession) { botManager.stopSession(activeSession); activityOps.log(req.user.id, req.user.username, 'bot_stop', 'Stopped bot session', getIP(req)); res.json({ success: true, message: 'Session stopping...' }); }
    else { res.status(404).json({ error: 'No active session found' }); }
});

app.get('/api/bot/sessions', authMiddleware, function (req, res) { try { res.json(sessionOps.getByUser(req.user.id)); } catch (e) { res.json([]); } });

app.get('/api/bot/logs/:sessionId', authMiddleware, function (req, res) {
    try { var session = sessionOps.getById(req.params.sessionId); if (!session || session.user_id !== req.user.id) return res.status(404).json({ error: 'Session not found' }); res.json(logOps.getBySession(req.params.sessionId)); } catch (e) { res.json([]); }
});

app.post('/api/bot/chat', authMiddleware, function (req, res) {
    var botName = req.body.botName; var message = req.body.message;
    if (!message) return res.status(400).json({ error: 'Message required' });
    var sent = botManager.sendChat(req.user.id, botName || '_all_', message);
    if (sent) res.json({ success: true, message: 'Sent' }); else res.status(400).json({ error: 'No connected bots found' });
});

app.get('/api/bot/connected', authMiddleware, function (req, res) {
    var bots = [];
    try { var userBots = botManager.connectedBots.get(req.user.id); if (userBots) { userBots.forEach(function (data, name) { bots.push({ name: name, status: data.status, server: data.server }); }); } } catch (e) { }
    res.json(bots);
});

app.post('/api/bot/disconnect', authMiddleware, function (req, res) {
    var botName = req.body.botName || '_all_';
    var result = botManager.disconnectBot(req.user.id, botName);
    if (result) { activityOps.log(req.user.id, req.user.username, 'bot_disconnect', 'Disconnected: ' + (botName === '_all_' ? 'all bots' : botName), getIP(req)); res.json({ success: true }); }
    else { res.status(400).json({ error: 'Bot not found' }); }
});

app.get('/api/bot/session-details/:sessionId', authMiddleware, function (req, res) {
    try { var session = sessionOps.getById(req.params.sessionId); if (!session || session.user_id !== req.user.id) return res.status(404).json({ error: 'Not found' }); var logs = logOps.getBySession(req.params.sessionId, 1000); var registeredBots = []; for (var i = 0; i < logs.length; i++) { if (logs[i].log_type === 'registered_bots') { try { registeredBots = JSON.parse(logs[i].message); } catch (e) { } } } res.json({ session: session, registeredBots: registeredBots }); } catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/reglog/register', authMiddleware, upload.single('namesFile'), async function (req, res) {
    try {
        var serverIp = req.body.serverIp; var serverPort = req.body.serverPort; var password = req.body.password; var delay = req.body.delay; var manualNames = req.body.manualNames; var ip = getIP(req);
        if (!serverIp) return res.status(400).json({ error: 'Server IP required' });
        if (!password) return res.status(400).json({ error: 'Password required' });
        if (botManager.getActiveSession(req.user.id)) return res.status(400).json({ error: 'Session already running' });
        var names = [];
        if (req.file) { var fileContent = fs.readFileSync(req.file.path, 'utf-8'); names = fileContent.split(/\r?\n/).map(function (n) { return n.trim(); }).filter(function (n) { return n.length > 0 && n.length <= 16; }); try { fs.unlinkSync(req.file.path); } catch (e) { } }
        else if (manualNames) { names = manualNames.split(/\r?\n/).map(function (n) { return n.trim(); }).filter(function (n) { return n.length > 0 && n.length <= 16; }); }
        if (names.length === 0) return res.status(400).json({ error: 'No valid bot names' });
        if (names.length > 200) return res.status(400).json({ error: 'Max 200 bots' });
        names = names.filter(function (n, i, s) { return s.indexOf(n) === i; });
        names = names.filter(function (n) { return /^[a-zA-Z0-9_]{1,16}$/.test(n); });
        if (names.length === 0) return res.status(400).json({ error: 'No valid names after filtering' });
        var port = parseInt(serverPort) || 25565; var botDelay = Math.max(3000, Math.min(60000, (parseInt(delay) || 5) * 1000)); var originalHost = serverIp.trim();
        var userProxies = []; try { userProxies = userProxyOps.getWorkingByUser(req.user.id); } catch (e) { }
        var globalProxies = []; try { globalProxies = proxyOps.getWorking(); } catch (e) { }
        var proxyCount = userProxies.length > 0 ? userProxies.length : globalProxies.length;
        if (proxyCount === 0) return res.status(400).json({ error: 'No proxies available! Add proxies first for registration mode.' });
        activityOps.log(req.user.id, req.user.username, 'reglog_register', 'Register ' + names.length + ' bots on ' + originalHost + ':' + port, ip);
        res.json({ success: true, message: 'Starting REGISTER for ' + names.length + ' bots with ' + proxyCount + ' proxies', botCount: names.length, mode: 'register' });
        botManager.startRegLogSession(req.user.id, originalHost, port, password, names, botDelay, { mode: 'register', useProxy: true, userProxies: userProxies }, originalHost).catch(function (e) { console.error('RegLog error:', e.message); });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/reglog/login', authMiddleware, upload.single('namesFile'), async function (req, res) {
    try {
        var serverIp = req.body.serverIp; var serverPort = req.body.serverPort; var password = req.body.password; var delay = req.body.delay; var manualNames = req.body.manualNames; var loginProxies = req.body.loginProxies; var ip = getIP(req);
        if (!serverIp) return res.status(400).json({ error: 'Server IP required' });
        if (!password) return res.status(400).json({ error: 'Password required' });
        if (botManager.getActiveSession(req.user.id)) return res.status(400).json({ error: 'Session already running' });
        var names = [];
        if (req.file) { var fileContent = fs.readFileSync(req.file.path, 'utf-8'); names = fileContent.split(/\r?\n/).map(function (n) { return n.trim(); }).filter(function (n) { return n.length > 0 && n.length <= 16; }); try { fs.unlinkSync(req.file.path); } catch (e) { } }
        else if (manualNames) { names = manualNames.split(/\r?\n/).map(function (n) { return n.trim(); }).filter(function (n) { return n.length > 0 && n.length <= 16; }); }
        if (names.length === 0) return res.status(400).json({ error: 'No valid bot names' });
        if (names.length > 200) return res.status(400).json({ error: 'Max 200 bots' });
        names = names.filter(function (n, i, s) { return s.indexOf(n) === i; });
        names = names.filter(function (n) { return /^[a-zA-Z0-9_]{1,16}$/.test(n); });
        if (names.length === 0) return res.status(400).json({ error: 'No valid names after filtering' });
        var userLoginProxies = [];
        if (loginProxies && loginProxies.trim()) { var proxyLines = loginProxies.split(/\r?\n/).filter(function (l) { return l.trim(); }); for (var pi = 0; pi < proxyLines.length; pi++) { var parts = proxyLines[pi].trim().split(':'); if (parts.length === 2 && !isNaN(parseInt(parts[1]))) { userLoginProxies.push({ id: 'login_' + pi, host: parts[0].trim(), port: parseInt(parts[1].trim()), type: 5, status: 'alive', ping_ms: 0, times_used: 0, times_failed: 0 }); } } }
        if (userLoginProxies.length === 0) return res.status(400).json({ error: 'Login mode requires your home SOCKS5 proxy.' });
        var port = parseInt(serverPort) || 25565; var botDelay = Math.max(3000, Math.min(60000, (parseInt(delay) || 5) * 1000)); var originalHost = serverIp.trim();
        activityOps.log(req.user.id, req.user.username, 'reglog_login', 'Login ' + names.length + ' bots on ' + originalHost + ':' + port + ' via user proxy', ip);
        res.json({ success: true, message: 'Starting LOGIN for ' + names.length + ' bots via your home proxy', botCount: names.length, mode: 'login' });
        botManager.startRegLogSession(req.user.id, originalHost, port, password, names, botDelay, { mode: 'login', useProxy: true, userProxies: userLoginProxies }, originalHost).catch(function (e) { console.error('RegLog error:', e.message); });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/proxy/count', authMiddleware, function (req, res) {
    try { var userWorking = userProxyOps.getWorkingCount(req.user.id); var userTotal = userProxyOps.getCount(req.user.id); var globalWorking = proxyOps.getWorkingCount(); var globalTotal = proxyOps.getCount(); res.json({ total: globalTotal, working: globalWorking, userTotal: userTotal, userWorking: userWorking, hasAssigned: userTotal > 0 }); }
    catch (e) { res.json({ total: 0, working: 0, userTotal: 0, userWorking: 0, hasAssigned: false }); }
});

app.post('/api/admin/proxy/add', authMiddleware, adminMiddleware, function (req, res) {
    try { var proxies = req.body.proxies; if (!proxies) return res.status(400).json({ error: 'No proxies' }); var lines = proxies.split(/\r?\n/).filter(function (l) { return l.trim(); }); var added = proxyOps.addMany(lines, req.user.id); activityOps.log(req.user.id, req.user.username, 'proxy_add', 'Added ' + added, getIP(req)); res.json({ success: true, added: added, total: proxyOps.getCount() }); }
    catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/admin/proxy/fetch', authMiddleware, adminMiddleware, async function (req, res) {
    try {
        var https = require('https'); var httpModule = require('http');
        var sources = ['https://raw.githubusercontent.com/TheSpeedX/SOCKS-List/master/socks5.txt','https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt','https://raw.githubusercontent.com/hookzof/socks5_list/master/proxy.txt','https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/socks5.txt','https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-socks5.txt','https://raw.githubusercontent.com/roosterkid/openproxylist/main/SOCKS5_RAW.txt','https://raw.githubusercontent.com/MuRongPIG/Proxy-Master/main/socks5.txt','https://raw.githubusercontent.com/zloi-user/hideip.me/main/socks5.txt','https://raw.githubusercontent.com/officialputuid/KangProxy/KangProxy/socks5/socks5.txt','https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/socks5/data.txt','https://raw.githubusercontent.com/im-razvan/proxy_list/main/socks5.txt','https://raw.githubusercontent.com/casals-ar/proxy-list/main/socks5','https://raw.githubusercontent.com/sunny9577/proxy-scraper/master/generated/socks5_proxies.txt','https://raw.githubusercontent.com/rdavydov/proxy-list/main/proxies/socks5.txt','https://raw.githubusercontent.com/zevtyardt/proxy-list/main/socks5.txt','https://raw.githubusercontent.com/mmpx12/proxy-list/master/socks5.txt','https://raw.githubusercontent.com/saschazesiger/Free-Proxies/master/proxies/socks5.txt','https://raw.githubusercontent.com/HyperBeats/proxy-list/main/socks5.txt','https://raw.githubusercontent.com/TheSpeedX/SOCKS-List/master/socks4.txt','https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks4.txt','https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/socks4.txt','https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-socks4.txt','https://raw.githubusercontent.com/MuRongPIG/Proxy-Master/main/socks4.txt','https://raw.githubusercontent.com/zloi-user/hideip.me/main/socks4.txt','https://raw.githubusercontent.com/officialputuid/KangProxy/KangProxy/socks4/socks4.txt','https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/socks4/data.txt','https://raw.githubusercontent.com/im-razvan/proxy_list/main/socks4.txt','https://raw.githubusercontent.com/casals-ar/proxy-list/main/socks4','https://raw.githubusercontent.com/sunny9577/proxy-scraper/master/generated/socks4_proxies.txt','https://raw.githubusercontent.com/rdavydov/proxy-list/main/proxies/socks4.txt','https://raw.githubusercontent.com/zevtyardt/proxy-list/main/socks4.txt','https://raw.githubusercontent.com/mmpx12/proxy-list/master/socks4.txt','https://raw.githubusercontent.com/saschazesiger/Free-Proxies/master/proxies/socks4.txt','https://raw.githubusercontent.com/HyperBeats/proxy-list/main/socks4.txt','https://api.proxyscrape.com/v2/?request=displayproxies&protocol=socks5&timeout=5000&country=all','https://api.proxyscrape.com/v2/?request=displayproxies&protocol=socks4&timeout=5000&country=all','https://www.proxy-list.download/api/v1/get?type=socks5','https://www.proxy-list.download/api/v1/get?type=socks4','https://spys.me/socks.txt','https://raw.githubusercontent.com/prxchk/proxy-list/main/all.txt','https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/all.txt'];
        function fetchUrl(url) { return new Promise(function (resolve) { var mod = url.startsWith('https') ? https : httpModule; var timer = setTimeout(function () { resolve(''); }, 12000); try { mod.get(url, { timeout: 12000, headers: { 'User-Agent': 'Mozilla/5.0' } }, function (resp) { if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) { clearTimeout(timer); fetchUrl(resp.headers.location).then(resolve); return; } if (resp.statusCode !== 200) { clearTimeout(timer); resolve(''); return; } var d = ''; resp.on('data', function (chunk) { d += chunk; if (d.length > 2000000) { resp.destroy(); clearTimeout(timer); resolve(d); } }); resp.on('end', function () { clearTimeout(timer); resolve(d); }); resp.on('error', function () { clearTimeout(timer); resolve(''); }); }).on('error', function () { clearTimeout(timer); resolve(''); }); } catch (e) { clearTimeout(timer); resolve(''); } }); }
        var allText = ''; var fetchedSources = 0;
        for (var batch = 0; batch < sources.length; batch += 10) { var batchSources = sources.slice(batch, batch + 10); var fetchPromises = batchSources.map(function (url) { return fetchUrl(url).then(function (data) { if (data && data.length > 10) { allText += data + '\n'; fetchedSources++; } }).catch(function () { }); }); await Promise.all(fetchPromises); }
        var lines = allText.split(/\r?\n/).filter(function (l) { var trimmed = l.trim().split(/[\s\t]+/)[0]; if (!trimmed) return false; var parts = trimmed.split(':'); if (parts.length !== 2) return false; var ipAddr = parts[0].trim(); var portNum = parseInt(parts[1].trim()); if (isNaN(portNum) || portNum < 1 || portNum > 65535) return false; if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ipAddr)) return false; if ([80, 443, 8080, 8443, 3128, 8888, 8118, 9090].indexOf(portNum) !== -1) return false; return true; }).map(function (l) { return l.trim().split(/[\s\t]+/)[0].trim(); });
        var uniqueLines = []; var seen = {}; for (var k = 0; k < lines.length; k++) { var key = lines[k].trim(); if (!seen[key]) { seen[key] = true; uniqueLines.push(key); } }
        var added = proxyOps.addMany(uniqueLines, req.user.id);
        activityOps.log(req.user.id, req.user.username, 'proxy_fetch', fetchedSources + '/' + sources.length + ' sources | ' + uniqueLines.length + ' unique | ' + added + ' new', getIP(req));
        res.json({ success: true, fetched: uniqueLines.length, added: added, sources: fetchedSources + '/' + sources.length, total: proxyOps.getCount() });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/proxy/test', authMiddleware, adminMiddleware, async function (req, res) {
    var allProxies = []; try { allProxies = proxyOps.getAll(); } catch (e) { return res.status(400).json({ error: 'Failed to load' }); }
    if (allProxies.length === 0) return res.status(400).json({ error: 'No proxies' });
    activityOps.log(req.user.id, req.user.username, 'proxy_test', 'Testing ' + allProxies.length, getIP(req));
    res.json({ success: true, message: 'Testing ' + allProxies.length + ' proxies...', total: allProxies.length });
    var userId = req.user.id;
    try { var finalResult = await ProxyTester.testBatch(allProxies, 80, 3500, function (progress) { var proxy = null; for (var i = 0; i < allProxies.length; i++) { if (allProxies[i].host + ':' + allProxies[i].port === progress.current) { proxy = allProxies[i]; break; } } if (proxy) { try { if (progress.status === 'alive') { proxyOps.updateStatus(proxy.id, 'alive'); proxyOps.updatePing(proxy.id, progress.ping || 9999); } else { proxyOps.updateStatus(proxy.id, 'dead'); } } catch (e) { } } try { io.to('user_' + userId).emit('proxy_test', { tested: progress.tested, total: progress.total, working: progress.working, current: progress.current, status: progress.status, ping: progress.ping }); } catch (e) { } }); activityOps.log(userId, req.user.username, 'proxy_test_done', finalResult.alive + '/' + finalResult.total + ' alive', ''); try { io.to('user_' + userId).emit('proxy_test_done', { total: finalResult.total, working: finalResult.alive }); } catch (e) { } }
    catch (e) { try { io.to('user_' + userId).emit('proxy_test_done', { total: 0, working: 0 }); } catch (e2) { } }
});

app.get('/api/admin/proxy/list', authMiddleware, adminMiddleware, function (req, res) { try { res.json({ proxies: proxyOps.getAll(), total: proxyOps.getCount(), working: proxyOps.getWorkingCount() }); } catch (e) { res.json({ proxies: [], total: 0, working: 0 }); } });
app.delete('/api/admin/proxy/:id', authMiddleware, adminMiddleware, function (req, res) { try { proxyOps.remove(req.params.id); } catch (e) { } res.json({ success: true }); });
app.post('/api/admin/proxy/remove-dead', authMiddleware, adminMiddleware, function (req, res) { try { var before = proxyOps.getCount(); proxyOps.removeDead(); var after = proxyOps.getCount(); activityOps.log(req.user.id, req.user.username, 'proxy_remove_dead', 'Removed ' + (before - after), getIP(req)); res.json({ success: true, remaining: after }); } catch (e) { res.json({ success: true, remaining: 0 }); } });
app.post('/api/admin/proxy/clear', authMiddleware, adminMiddleware, function (req, res) { try { var c = proxyOps.getCount(); proxyOps.removeAll(); activityOps.log(req.user.id, req.user.username, 'proxy_clear', 'Cleared ' + c, getIP(req)); } catch (e) { } res.json({ success: true }); });

app.post('/api/admin/user-proxy/assign', authMiddleware, adminMiddleware, function (req, res) { try { var userId = req.body.userId; var proxies = req.body.proxies; if (!userId || !proxies) return res.status(400).json({ error: 'User ID and proxies required' }); var user = userOps.findById(userId); if (!user) return res.status(404).json({ error: 'User not found' }); var lines = proxies.split(/\r?\n/).filter(function (l) { return l.trim(); }); var added = userProxyOps.assignToUser(userId, lines); activityOps.log(req.user.id, req.user.username, 'proxy_assign', 'Assigned ' + added + ' proxies to ' + user.username, getIP(req)); res.json({ success: true, added: added, username: user.username }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/admin/user-proxy/clear', authMiddleware, adminMiddleware, function (req, res) { try { var userId = req.body.userId; if (!userId) return res.status(400).json({ error: 'User ID required' }); userProxyOps.clearUser(userId); var user = userOps.findById(userId); activityOps.log(req.user.id, req.user.username, 'proxy_clear_user', 'Cleared proxies for ' + (user ? user.username : userId), getIP(req)); res.json({ success: true }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.get('/api/admin/user-proxy/list', authMiddleware, adminMiddleware, function (req, res) { try { res.json({ assignments: userProxyOps.getUsersWithProxies(), all: userProxyOps.getAllAssignments() }); } catch (e) { res.json({ assignments: [], all: [] }); } });
app.get('/api/admin/user-proxy/:userId', authMiddleware, adminMiddleware, function (req, res) { try { var user = userOps.findById(req.params.userId); res.json({ proxies: userProxyOps.getByUser(req.params.userId), total: userProxyOps.getCount(req.params.userId), working: userProxyOps.getWorkingCount(req.params.userId), username: user ? user.username : 'Unknown' }); } catch (e) { res.json({ proxies: [], total: 0, working: 0, username: 'Unknown' }); } });
app.post('/api/admin/user-proxy/test/:userId', authMiddleware, adminMiddleware, async function (req, res) { var userProxies = []; try { userProxies = userProxyOps.getByUser(req.params.userId); } catch (e) { } if (userProxies.length === 0) return res.status(400).json({ error: 'No proxies assigned' }); var user = userOps.findById(req.params.userId); activityOps.log(req.user.id, req.user.username, 'user_proxy_test', 'Testing ' + userProxies.length + ' for ' + (user ? user.username : req.params.userId), getIP(req)); res.json({ success: true, message: 'Testing ' + userProxies.length + ' proxies...', total: userProxies.length }); var adminId = req.user.id; try { await ProxyTester.testBatch(userProxies, 50, 3500, function (progress) { var proxy = null; for (var i = 0; i < userProxies.length; i++) { if (userProxies[i].host + ':' + userProxies[i].port === progress.current) { proxy = userProxies[i]; break; } } if (proxy) { try { if (progress.status === 'alive') { userProxyOps.updateStatus(proxy.id, 'alive'); userProxyOps.updatePing(proxy.id, progress.ping || 9999); } else { userProxyOps.updateStatus(proxy.id, 'dead'); } } catch (e) { } } try { io.to('user_' + adminId).emit('user_proxy_test', { tested: progress.tested, total: progress.total, working: progress.working, current: progress.current, status: progress.status, ping: progress.ping, userId: req.params.userId }); } catch (e) { } }); try { io.to('user_' + adminId).emit('user_proxy_test_done', { total: userProxies.length, userId: req.params.userId }); } catch (e) { } } catch (e) { try { io.to('user_' + adminId).emit('user_proxy_test_done', { total: 0, userId: req.params.userId }); } catch (e2) { } } });

app.get('/api/admin/online', authMiddleware, adminMiddleware, function (req, res) { try { var onlineUsers = onlineOps.getOnlineUsers(); for (var i = 0; i < onlineUsers.length; i++) { var userBots = botManager.connectedBots.get(onlineUsers[i].user_id); onlineUsers[i].active_bots = userBots ? userBots.size : 0; onlineUsers[i].has_session = !!botManager.getActiveSession(onlineUsers[i].user_id); } res.json({ users: onlineUsers, count: onlineUsers.length }); } catch (e) { res.json({ users: [], count: 0 }); } });

app.get('/api/admin/stats', authMiddleware, adminMiddleware, function (req, res) { try { var users = adminOps.getAllUsers(); var keys = adminOps.getAllKeys(); var availableKeys = adminOps.getAvailableKeysCount(); var actStats = activityOps.getStats(); var onlineCount = 0; try { onlineCount = onlineOps.getOnlineCount(); } catch (e) { } res.json({ totalUsers: users.length, totalKeys: keys.length, availableKeys: availableKeys, usedKeys: keys.length - availableKeys, totalProxies: proxyOps.getCount(), workingProxies: proxyOps.getWorkingCount(), onlineUsers: onlineCount, activity: actStats }); } catch (e) { res.json({ totalUsers: 0, totalKeys: 0, availableKeys: 0, usedKeys: 0, totalProxies: 0, workingProxies: 0, onlineUsers: 0, activity: { today: 0, logins: 0, sessions: 0, failedLogins: 0, registers: 0 } }); } });

app.get('/api/admin/users', authMiddleware, adminMiddleware, function (req, res) { try { var users = adminOps.getAllUsers(); var onlineUsers = []; try { onlineUsers = onlineOps.getOnlineUsers(); } catch (e) { } for (var i = 0; i < users.length; i++) { try { users[i].personalProxies = userProxyOps.getCount(users[i].id); users[i].workingProxies = userProxyOps.getWorkingCount(users[i].id); } catch (e) { users[i].personalProxies = 0; users[i].workingProxies = 0; } users[i].is_online = false; for (var j = 0; j < onlineUsers.length; j++) { if (onlineUsers[j].user_id === users[i].id) { users[i].is_online = true; break; } } } res.json(users); } catch (e) { res.json([]); } });

app.get('/api/admin/keys', authMiddleware, adminMiddleware, function (req, res) { try { res.json(adminOps.getAllKeys()); } catch (e) { res.json([]); } });
app.post('/api/admin/keys', authMiddleware, adminMiddleware, function (req, res) { try { var key = req.body.key; if (!key || key.trim().length < 5) return res.status(400).json({ error: 'Key min 5 chars' }); var newKey = adminOps.addLicenseKey(key.trim()); activityOps.log(req.user.id, req.user.username, 'key_add', key.trim(), getIP(req)); res.json({ success: true, key: newKey }); } catch (e) { res.status(400).json({ error: 'Key exists' }); } });
app.post('/api/admin/users/:id/toggle', authMiddleware, adminMiddleware, function (req, res) { try { var isActive = req.body.isActive ? 1 : 0; adminOps.toggleUser(req.params.id, isActive); var targetUser = userOps.findById(req.params.id); activityOps.log(req.user.id, req.user.username, 'user_toggle', (isActive ? 'Enabled' : 'Disabled') + ': ' + (targetUser ? targetUser.username : req.params.id), getIP(req)); } catch (e) { } res.json({ success: true }); });

app.get('/api/admin/activity', authMiddleware, adminMiddleware, function (req, res) { try { var limit = parseInt(req.query.limit) || 100; var action = req.query.action; if (action) res.json(activityOps.getByAction(action, limit)); else res.json(activityOps.getAll(limit)); } catch (e) { res.json([]); } });
app.get('/api/admin/activity/stats', authMiddleware, adminMiddleware, function (req, res) { try { res.json(activityOps.getStats()); } catch (e) { res.json({ today: 0, logins: 0, sessions: 0, failedLogins: 0, registers: 0 }); } });
app.post('/api/admin/activity/clear', authMiddleware, adminMiddleware, function (req, res) { try { var days = parseInt(req.body.days) || 30; activityOps.clear(days); } catch (e) { } res.json({ success: true }); });

app.get('/', function (req, res) { res.sendFile(path.join(__dirname, 'public', 'index.html')); });
app.get('/login', function (req, res) { res.sendFile(path.join(__dirname, 'public', 'login.html')); });
app.get('/register', function (req, res) { res.sendFile(path.join(__dirname, 'public', 'register.html')); });
app.get('/dashboard', function (req, res) { res.sendFile(path.join(__dirname, 'public', 'dashboard.html')); });

io.use(socketAuthMiddleware);

io.on('connection', function (socket) {
    console.log('🔌 Connected: ' + socket.user.username);
    socket.join('user_' + socket.user.id);
    try { onlineOps.userConnected(socket.user.id, socket.user.username, socket.id); } catch (e) { }
    try { var onlineCount = onlineOps.getOnlineCount(); io.emit('online_count', { count: onlineCount }); } catch (e) { }
    try { var userBots = botManager.connectedBots.get(socket.user.id); if (userBots) { var bots = []; userBots.forEach(function (data, name) { bots.push({ name: name, status: data.status, server: data.server }); }); socket.emit('connected_bots', bots); } } catch (e) { }
    socket.on('disconnect', function () { console.log('🔴 Disconnected: ' + socket.user.username); try { onlineOps.userDisconnected(socket.user.id); } catch (e) { } try { var onlineCount = onlineOps.getOnlineCount(); io.emit('online_count', { count: onlineCount }); } catch (e) { } });
});

app.use(function (err, req, res, next) { console.error('Express error:', err.message); res.status(500).json({ error: 'Internal server error' }); });

var PORT = process.env.PORT || 3000;

if (!server.listening) {
    server.listen(PORT, '0.0.0.0', function () {
        var wp = 0, tp = 0;
        try { wp = proxyOps.getWorkingCount(); tp = proxyOps.getCount(); } catch (e) { }
        console.log('');
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        console.log('  ⚡ ZEROFORCE BOT SYSTEM v3.1');
        console.log('  🌐 http://0.0.0.0:' + PORT);
        console.log('  🔑 Admin Key: ADMIN-MASTER-KEY-2024');
        console.log('  📡 Proxies: ' + wp + '/' + tp);
        console.log('  📦 Mode: ' + (process.env.APP_DATA_PATH ? 'Electron Desktop' : 'Standalone'));
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        console.log('');
    });
}

module.exports = server;