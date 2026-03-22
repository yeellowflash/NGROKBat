const path = require('path');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const initSqlJs = require('sql.js');

// ═══════════════════════════════════════
// DATA DIRECTORY
// ═══════════════════════════════════════
var dataDir;
if (process.env.DATA_DIR) {
    dataDir = process.env.DATA_DIR;
} else {
    dataDir = path.join(__dirname, 'data');
}
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

var dbPath = path.join(dataDir, 'users.db');
console.log('📁 Database path:', dbPath);

// ═══════════════════════════════════════
// GLOBALS
// ═══════════════════════════════════════
var rawDb = null;
var db = null;
var isDirty = false;

function saveDatabase() {
    if (!rawDb || !isDirty) return;
    try {
        var data = rawDb.export();
        fs.writeFileSync(dbPath, Buffer.from(data));
        isDirty = false;
    } catch (e) { console.error('Save error:', e.message); }
}

function markDirty() { isDirty = true; }

// ═══════════════════════════════════════
// DB HELPER FUNCTIONS
// ═══════════════════════════════════════
function dbRun(sql, params) {
    try {
        if (params && params.length > 0) rawDb.run(sql, params);
        else rawDb.run(sql);
        markDirty();
        return { changes: rawDb.getRowsModified() };
    } catch (e) {
        if (e.message && e.message.indexOf('UNIQUE constraint') !== -1) return { changes: 0 };
        throw e;
    }
}

function dbGet(sql, params) {
    try {
        var stmt = rawDb.prepare(sql);
        if (params && params.length > 0) stmt.bind(params);
        if (stmt.step()) { var row = stmt.getAsObject(); stmt.free(); return row; }
        stmt.free();
        return undefined;
    } catch (e) { throw e; }
}

function dbAll(sql, params) {
    try {
        var results = [];
        var stmt = rawDb.prepare(sql);
        if (params && params.length > 0) stmt.bind(params);
        while (stmt.step()) results.push(stmt.getAsObject());
        stmt.free();
        return results;
    } catch (e) { throw e; }
}

// ═══════════════════════════════════════
// ASYNC INIT — Returns a Promise
// ═══════════════════════════════════════
function initDatabase() {
    return initSqlJs().then(function (SQL) {
        console.log('✅ sql.js engine loaded');

        if (fs.existsSync(dbPath)) {
            try {
                rawDb = new SQL.Database(fs.readFileSync(dbPath));
                console.log('✅ Loaded existing database');
            } catch (e) {
                rawDb = new SQL.Database();
                console.log('⚠️ Created fresh database');
            }
        } else {
            rawDb = new SQL.Database();
            console.log('✅ Created new database');
        }

        // Build db wrapper
        db = {
            prepare: function (sql) {
                return {
                    run: function () { var p = []; for (var i = 0; i < arguments.length; i++) p.push(arguments[i] === undefined ? null : arguments[i]); return dbRun(sql, p); },
                    get: function () { var p = []; for (var i = 0; i < arguments.length; i++) p.push(arguments[i] === undefined ? null : arguments[i]); return dbGet(sql, p); },
                    all: function () { var p = []; for (var i = 0; i < arguments.length; i++) p.push(arguments[i] === undefined ? null : arguments[i]); return dbAll(sql, p); }
                };
            },
            exec: function (sql) {
                try { rawDb.run(sql); markDirty(); } catch (e) {
                    if (e.message && (e.message.indexOf('already') !== -1 || e.message.indexOf('duplicate') !== -1)) return;
                    throw e;
                }
            },
            transaction: function (fn) {
                return function () {
                    var args = []; for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
                    rawDb.run('BEGIN TRANSACTION');
                    try { var result = fn.apply(null, args); rawDb.run('COMMIT'); markDirty(); return result; }
                    catch (e) { try { rawDb.run('ROLLBACK'); } catch (e2) { } throw e; }
                };
            }
        };

        // Create tables
        rawDb.run('CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL, license_key TEXT NOT NULL, is_active INTEGER DEFAULT 1, is_admin INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, last_login DATETIME)');
        rawDb.run('CREATE TABLE IF NOT EXISTS license_keys (id TEXT PRIMARY KEY, key_value TEXT UNIQUE NOT NULL, is_used INTEGER DEFAULT 0, used_by TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, used_at DATETIME)');
        rawDb.run('CREATE TABLE IF NOT EXISTS bot_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, server_ip TEXT NOT NULL, server_port INTEGER DEFAULT 25565, password TEXT NOT NULL, names_file TEXT, status TEXT DEFAULT \'pending\', total_bots INTEGER DEFAULT 0, completed_bots INTEGER DEFAULT 0, failed_bots INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, finished_at DATETIME)');
        rawDb.run('CREATE TABLE IF NOT EXISTS bot_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, bot_name TEXT, log_type TEXT DEFAULT \'info\', message TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
        rawDb.run('CREATE TABLE IF NOT EXISTS proxies (id TEXT PRIMARY KEY, host TEXT NOT NULL, port INTEGER NOT NULL, type INTEGER DEFAULT 5, status TEXT DEFAULT \'untested\', last_tested DATETIME, times_used INTEGER DEFAULT 0, times_failed INTEGER DEFAULT 0, added_by TEXT, ping_ms INTEGER DEFAULT 9999, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE(host, port))');
        rawDb.run('CREATE TABLE IF NOT EXISTS activity_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, username TEXT, action TEXT NOT NULL, details TEXT, ip_address TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
        rawDb.run('CREATE TABLE IF NOT EXISTS user_proxies (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL, type INTEGER DEFAULT 5, status TEXT DEFAULT \'untested\', ping_ms INTEGER DEFAULT 9999, times_used INTEGER DEFAULT 0, times_failed INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id, host, port))');
        rawDb.run('CREATE TABLE IF NOT EXISTS online_users (user_id TEXT PRIMARY KEY, username TEXT NOT NULL, connected_at DATETIME DEFAULT CURRENT_TIMESTAMP, last_seen DATETIME DEFAULT CURRENT_TIMESTAMP, active_bots INTEGER DEFAULT 0, socket_id TEXT)');

        try { rawDb.run('ALTER TABLE proxies ADD COLUMN ping_ms INTEGER DEFAULT 9999'); } catch (e) { }

        console.log('✅ All tables ready');
        markDirty();
        saveDatabase();

        // Auto-save
        setInterval(function () { saveDatabase(); }, 5000);
        process.on('exit', function () { saveDatabase(); });
        process.on('SIGINT', function () { saveDatabase(); process.exit(0); });
        process.on('SIGTERM', function () { saveDatabase(); process.exit(0); });

        console.log('✅ Database fully ready!');
        return true;
    });
}

// ═══════════════════════════════════════
// SEED LICENSE KEYS
// ═══════════════════════════════════════
function seedLicenseKeys() {
    var keys = ['ADMIN-MASTER-KEY-2024','MCBOT-A1B2-C3D4-E5F6','MCBOT-G7H8-I9J0-K1L2','MCBOT-M3N4-O5P6-Q7R8','MCBOT-S9T0-U1V2-W3X4','MCBOT-Y5Z6-A7B8-C9D0','MCBOT-E1F2-G3H4-I5J6','MCBOT-K7L8-M9N0-O1P2','MCBOT-Q3R4-S5T6-U7V8','MCBOT-W9X0-Y1Z2-A3B4','MCBOT-C5D6-E7F8-G9H0','MCBOT-I1J2-K3L4-M5N6','MCBOT-O7P8-Q9R0-S1T2','MCBOT-U3V4-W5X6-Y7Z8','MCBOT-A9B0-C1D2-E3F4','MCBOT-G5H6-I7J8-K9L0','MCBOT-M1N2-O3P4-Q5R6','MCBOT-S7T8-U9V0-W1X2','MCBOT-Y3Z4-A5B6-C7D8','MCBOT-E9F0-G1H2-I3J4','MCBOT-K5L6-M7N8-O9P0','MCBOT-Q1R2-S3T4-U5V6','MCBOT-W7X8-Y9Z0-A1B2','MCBOT-C3D4-E5F6-G7H8','MCBOT-I9J0-K1L2-M3N4','MCBOT-O5P6-Q7R8-S9T0','IRON-A1B2-C3D4-2024','IRON-E5F6-G7H8-2024','IRON-I9J0-K1L2-2024','IRON-M3N4-O5P6-2024','IRON-Q7R8-S9T0-2024','IRON-U1V2-W3X4-2024','IRON-Y5Z6-A7B8-2024','IRON-C9D0-E1F2-2024','IRON-G3H4-I5J6-2024','IRON-K7L8-M9N0-2024','WOLF-A1B2-C3D4-2024','WOLF-E5F6-G7H8-2024','WOLF-I9J0-K1L2-2024','WOLF-M3N4-O5P6-2024','WOLF-Q7R8-S9T0-2024','WOLF-U1V2-W3X4-2024','WOLF-Y5Z6-A7B8-2024','WOLF-C9D0-E1F2-2024','WOLF-G3H4-I5J6-2024','WOLF-K7L8-M9N0-2024','BLADE-A1B2-C3D4-2024','BLADE-E5F6-G7H8-2024','BLADE-I9J0-K1L2-2024','BLADE-M3N4-O5P6-2024','BLADE-Q7R8-S9T0-2024','BLADE-U1V2-W3X4-2024','BLADE-Y5Z6-A7B8-2024','BLADE-C9D0-E1F2-2024','BLADE-G3H4-I5J6-2024','BLADE-K7L8-M9N0-2024','STORM-A1B2-C3D4-2024','STORM-E5F6-G7H8-2024','STORM-I9J0-K1L2-2024','STORM-M3N4-O5P6-2024','STORM-Q7R8-S9T0-2024','NIGHT-A1B2-C3D4-2024','NIGHT-E5F6-G7H8-2024','NIGHT-I9J0-K1L2-2024','NIGHT-M3N4-O5P6-2024','NIGHT-Q7R8-S9T0-2024','CYBER-A1B2-C3D4-2024','CYBER-E5F6-G7H8-2024','CYBER-I9J0-K1L2-2024','CYBER-M3N4-O5P6-2024','CYBER-Q7R8-S9T0-2024','DARK-A1B2-C3D4-2024','DARK-E5F6-G7H8-2024','DARK-I9J0-K1L2-2024','DARK-M3N4-O5P6-2024','DARK-Q7R8-S9T0-2024'];
    rawDb.run('BEGIN TRANSACTION');
    for (var i = 0; i < keys.length; i++) { try { rawDb.run('INSERT OR IGNORE INTO license_keys (id, key_value) VALUES (?, ?)', [uuidv4(), keys[i]]); } catch (e) { } }
    rawDb.run('COMMIT');
    saveDatabase();
    console.log('🔑 Keys loaded: ' + keys.length);
}

// ═══════════════════════════════════════
// ALL OPERATIONS
// ═══════════════════════════════════════
var userOps = {
    create: function (username, password, licenseKey) {
        var id = uuidv4(); var hashed = bcrypt.hashSync(password, 12);
        var isAdmin = licenseKey === 'ADMIN-MASTER-KEY-2024' ? 1 : 0;
        var key = db.prepare('SELECT * FROM license_keys WHERE key_value = ? AND is_used = 0').get(licenseKey);
        if (!key) throw new Error('Invalid or already used license key');
        var existing = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(username);
        if (existing) throw new Error('Username already taken');
        db.prepare('INSERT INTO users (id, username, password, license_key, is_admin) VALUES (?, ?, ?, ?, ?)').run(id, username, hashed, licenseKey, isAdmin);
        db.prepare('UPDATE license_keys SET is_used = 1, used_by = ?, used_at = CURRENT_TIMESTAMP WHERE key_value = ?').run(id, licenseKey);
        saveDatabase(); return { id: id, username: username, is_admin: isAdmin };
    },
    findByUsername: function (u) { return db.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)').get(u); },
    findById: function (id) { return db.prepare('SELECT * FROM users WHERE id = ?').get(id); },
    updateLastLogin: function (id) { db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(id); },
    validatePassword: function (plain, hashed) { return bcrypt.compareSync(plain, hashed); }
};

var sessionOps = {
    create: function (userId, ip, port, pw, names, total) { var id = uuidv4(); db.prepare('INSERT INTO bot_sessions (id, user_id, server_ip, server_port, password, names_file, total_bots, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, userId, ip, port, pw, names, total, 'running'); saveDatabase(); return id; },
    incrementCompleted: function (id) { db.prepare('UPDATE bot_sessions SET completed_bots = completed_bots + 1 WHERE id = ?').run(id); },
    incrementFailed: function (id) { db.prepare('UPDATE bot_sessions SET failed_bots = failed_bots + 1 WHERE id = ?').run(id); },
    finish: function (id) { db.prepare("UPDATE bot_sessions SET status = 'finished', finished_at = CURRENT_TIMESTAMP WHERE id = ?").run(id); saveDatabase(); },
    updateStatus: function (id, s) { db.prepare('UPDATE bot_sessions SET status = ? WHERE id = ?').run(s, id); },
    getByUser: function (uid) { return db.prepare('SELECT * FROM bot_sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 50').all(uid); },
    getById: function (id) { return db.prepare('SELECT * FROM bot_sessions WHERE id = ?').get(id); }
};

var logOps = {
    add: function (sid, bot, type, msg) { try { db.prepare('INSERT INTO bot_logs (session_id, bot_name, log_type, message) VALUES (?, ?, ?, ?)').run(sid, bot, type, msg); } catch (e) { } },
    getBySession: function (sid, limit) { return db.prepare('SELECT * FROM bot_logs WHERE session_id = ? ORDER BY created_at ASC LIMIT ?').all(sid, limit || 500); }
};

var proxyOps = {
    add: function (host, port, type, addedBy) { var id = uuidv4(); try { db.prepare('INSERT OR IGNORE INTO proxies (id, host, port, type, added_by) VALUES (?, ?, ?, ?, ?)').run(id, host, parseInt(port), type || 5, addedBy); } catch (e) { } return id; },
    addMany: function (proxyList, addedBy) { var c = 0; rawDb.run('BEGIN TRANSACTION'); for (var i = 0; i < proxyList.length; i++) { var p = proxyList[i].trim().split(':'); if (p.length === 2 && !isNaN(p[1])) { try { rawDb.run('INSERT OR IGNORE INTO proxies (id, host, port, type, added_by) VALUES (?, ?, ?, ?, ?)', [uuidv4(), p[0].trim(), parseInt(p[1].trim()), 5, addedBy]); c++; } catch (e) { } } } rawDb.run('COMMIT'); saveDatabase(); return c; },
    getAll: function () { return db.prepare('SELECT * FROM proxies ORDER BY ping_ms ASC, status DESC, times_failed ASC, created_at DESC').all(); },
    getWorking: function () { return db.prepare("SELECT * FROM proxies WHERE status = 'alive' ORDER BY ping_ms ASC, times_failed ASC, times_used ASC").all(); },
    getCount: function () { var r = db.prepare('SELECT COUNT(*) as count FROM proxies').get(); return r ? (r.count || 0) : 0; },
    getWorkingCount: function () { var r = db.prepare("SELECT COUNT(*) as count FROM proxies WHERE status = 'alive'").get(); return r ? (r.count || 0) : 0; },
    updateStatus: function (id, s) { try { db.prepare("UPDATE proxies SET status = ?, last_tested = CURRENT_TIMESTAMP WHERE id = ?").run(s, id); } catch (e) { } },
    updatePing: function (id, p) { try { db.prepare("UPDATE proxies SET ping_ms = ? WHERE id = ?").run(p, id); } catch (e) { } },
    incrementUsed: function (id) { try { db.prepare('UPDATE proxies SET times_used = times_used + 1 WHERE id = ?').run(id); } catch (e) { } },
    incrementFailed: function (id) { try { db.prepare('UPDATE proxies SET times_failed = times_failed + 1 WHERE id = ?').run(id); } catch (e) { } },
    remove: function (id) { db.prepare('DELETE FROM proxies WHERE id = ?').run(id); saveDatabase(); },
    removeAll: function () { rawDb.run('DELETE FROM proxies'); saveDatabase(); },
    removeDead: function () { rawDb.run("DELETE FROM proxies WHERE status = 'dead'"); saveDatabase(); }
};

var userProxyOps = {
    add: function (userId, host, port, type) { var id = uuidv4(); try { db.prepare('INSERT OR IGNORE INTO user_proxies (id, user_id, host, port, type) VALUES (?, ?, ?, ?, ?)').run(id, userId, host, parseInt(port), type || 5); } catch (e) { } return id; },
    addMany: function (userId, proxyList) { var c = 0; rawDb.run('BEGIN TRANSACTION'); for (var i = 0; i < proxyList.length; i++) { var p = proxyList[i].trim().split(':'); if (p.length === 2 && !isNaN(p[1])) { try { rawDb.run('INSERT OR IGNORE INTO user_proxies (id, user_id, host, port, type) VALUES (?, ?, ?, ?, ?)', [uuidv4(), userId, p[0].trim(), parseInt(p[1].trim()), 5]); c++; } catch (e) { } } } rawDb.run('COMMIT'); saveDatabase(); return c; },
    getByUser: function (userId) { return db.prepare('SELECT * FROM user_proxies WHERE user_id = ? ORDER BY ping_ms ASC, times_failed ASC').all(userId); },
    getWorkingByUser: function (userId) { return db.prepare("SELECT * FROM user_proxies WHERE user_id = ? AND status = 'alive' ORDER BY ping_ms ASC, times_failed ASC").all(userId); },
    getCount: function (userId) { var r = db.prepare('SELECT COUNT(*) as count FROM user_proxies WHERE user_id = ?').get(userId); return r ? (r.count || 0) : 0; },
    getWorkingCount: function (userId) { var r = db.prepare("SELECT COUNT(*) as count FROM user_proxies WHERE user_id = ? AND status = 'alive'").get(userId); return r ? (r.count || 0) : 0; },
    updateStatus: function (id, s) { try { db.prepare("UPDATE user_proxies SET status = ? WHERE id = ?").run(s, id); if (s === 'dead') db.prepare("UPDATE user_proxies SET ping_ms = 9999 WHERE id = ?").run(id); } catch (e) { } },
    updatePing: function (id, p) { try { db.prepare("UPDATE user_proxies SET ping_ms = ? WHERE id = ?").run(p, id); } catch (e) { } },
    incrementUsed: function (id) { try { db.prepare('UPDATE user_proxies SET times_used = times_used + 1 WHERE id = ?').run(id); } catch (e) { } },
    incrementFailed: function (id) { try { db.prepare('UPDATE user_proxies SET times_failed = times_failed + 1 WHERE id = ?').run(id); } catch (e) { } },
    remove: function (id, userId) { db.prepare('DELETE FROM user_proxies WHERE id = ? AND user_id = ?').run(id, userId); saveDatabase(); },
    removeAll: function (userId) { db.prepare('DELETE FROM user_proxies WHERE user_id = ?').run(userId); saveDatabase(); },
    removeDead: function (userId) { db.prepare("DELETE FROM user_proxies WHERE user_id = ? AND status = 'dead'").run(userId); saveDatabase(); },
    assignToUser: function (userId, proxyList) { var c = 0; rawDb.run('BEGIN TRANSACTION'); for (var i = 0; i < proxyList.length; i++) { var p = proxyList[i].trim().split(':'); if (p.length === 2 && !isNaN(p[1])) { try { rawDb.run("INSERT OR IGNORE INTO user_proxies (id, user_id, host, port, type, status) VALUES (?, ?, ?, ?, ?, ?)", [uuidv4(), userId, p[0].trim(), parseInt(p[1].trim()), 5, 'alive']); c++; } catch (e) { } } } rawDb.run('COMMIT'); saveDatabase(); return c; },
    clearUser: function (userId) { db.prepare('DELETE FROM user_proxies WHERE user_id = ?').run(userId); saveDatabase(); },
    getAllAssignments: function () { return db.prepare('SELECT up.*, u.username FROM user_proxies up LEFT JOIN users u ON up.user_id = u.id ORDER BY u.username, up.ping_ms ASC').all(); },
    getUsersWithProxies: function () { return db.prepare("SELECT u.id, u.username, COUNT(up.id) as total_proxies, SUM(CASE WHEN up.status = 'alive' THEN 1 ELSE 0 END) as working_proxies FROM users u LEFT JOIN user_proxies up ON u.id = up.user_id GROUP BY u.id HAVING COUNT(up.id) > 0 ORDER BY u.username").all(); }
};

var onlineOps = {
    userConnected: function (userId, username, socketId) { try { rawDb.run('DELETE FROM online_users WHERE user_id = ?', [userId]); } catch (e) { } try { db.prepare('INSERT INTO online_users (user_id, username, connected_at, last_seen, socket_id) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)').run(userId, username, socketId); } catch (e) { } },
    userDisconnected: function (userId) { try { db.prepare('DELETE FROM online_users WHERE user_id = ?').run(userId); } catch (e) { } },
    updateLastSeen: function (userId, activeBots) { try { db.prepare('UPDATE online_users SET last_seen = CURRENT_TIMESTAMP, active_bots = ? WHERE user_id = ?').run(activeBots || 0, userId); } catch (e) { } },
    getOnlineUsers: function () { try { return db.prepare('SELECT * FROM online_users ORDER BY connected_at DESC').all(); } catch (e) { return []; } },
    getOnlineCount: function () { try { var r = db.prepare('SELECT COUNT(*) as count FROM online_users').get(); return r ? (r.count || 0) : 0; } catch (e) { return 0; } },
    clearAll: function () { try { rawDb.run('DELETE FROM online_users'); } catch (e) { } }
};

var activityOps = {
    log: function (userId, username, action, details, ipAddress) { try { db.prepare('INSERT INTO activity_log (user_id, username, action, details, ip_address) VALUES (?, ?, ?, ?, ?)').run(userId || null, username || 'system', action, details || '', ipAddress || ''); } catch (e) { } },
    getAll: function (limit) { try { return db.prepare('SELECT * FROM activity_log ORDER BY created_at DESC LIMIT ?').all(limit || 100); } catch (e) { return []; } },
    getByUser: function (userId, limit) { try { return db.prepare('SELECT * FROM activity_log WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(userId, limit || 50); } catch (e) { return []; } },
    getByAction: function (action, limit) { try { return db.prepare('SELECT * FROM activity_log WHERE action = ? ORDER BY created_at DESC LIMIT ?').all(action, limit || 50); } catch (e) { return []; } },
    getRecent: function (minutes) { try { return db.prepare("SELECT * FROM activity_log WHERE created_at >= datetime('now', '-' || ? || ' minutes') ORDER BY created_at DESC").all(minutes || 60); } catch (e) { return []; } },
    getStats: function () { try { var t = db.prepare("SELECT COUNT(*) as count FROM activity_log WHERE created_at >= date('now')").get(); var l = db.prepare("SELECT COUNT(*) as count FROM activity_log WHERE action = 'login' AND created_at >= date('now')").get(); var s = db.prepare("SELECT COUNT(*) as count FROM activity_log WHERE action = 'bot_start' AND created_at >= date('now')").get(); var f = db.prepare("SELECT COUNT(*) as count FROM activity_log WHERE action = 'login_failed' AND created_at >= date('now')").get(); var r = db.prepare("SELECT COUNT(*) as count FROM activity_log WHERE action = 'register' AND created_at >= date('now')").get(); return { today: t?(t.count||0):0, logins: l?(l.count||0):0, sessions: s?(s.count||0):0, failedLogins: f?(f.count||0):0, registers: r?(r.count||0):0 }; } catch (e) { return { today:0, logins:0, sessions:0, failedLogins:0, registers:0 }; } },
    clear: function (daysOld) { try { db.prepare("DELETE FROM activity_log WHERE created_at <= datetime('now', '-' || ? || ' days')").run(daysOld || 30); saveDatabase(); } catch (e) { } }
};

var adminOps = {
    addLicenseKey: function (k) { var id = uuidv4(); db.prepare('INSERT INTO license_keys (id, key_value) VALUES (?, ?)').run(id, k); saveDatabase(); return { id: id, key_value: k }; },
    getAllKeys: function () { return db.prepare('SELECT * FROM license_keys ORDER BY is_used ASC, created_at DESC').all(); },
    getAvailableKeysCount: function () { var r = db.prepare('SELECT COUNT(*) as count FROM license_keys WHERE is_used = 0').get(); return r ? (r.count||0) : 0; },
    getAllUsers: function () { return db.prepare('SELECT id, username, is_active, is_admin, created_at, last_login FROM users ORDER BY created_at DESC').all(); },
    toggleUser: function (uid, active) { db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(active, uid); saveDatabase(); },
    addMultipleKeys: function (keys) { var c = 0; rawDb.run('BEGIN TRANSACTION'); for (var i = 0; i < keys.length; i++) { if (keys[i].trim().length >= 5) { try { rawDb.run('INSERT OR IGNORE INTO license_keys (id, key_value) VALUES (?, ?)', [uuidv4(), keys[i].trim()]); c++; } catch (e) { } } } rawDb.run('COMMIT'); saveDatabase(); return c; }
};

var dbInfo = {
    getPath: function () { return dbPath; },
    getDataDir: function () { return dataDir; },
    getSize: function () { try { return Math.round(fs.statSync(dbPath).size / 1024) + ' KB'; } catch (e) { return 'unknown'; } }
};

module.exports = { initDatabase: initDatabase, db: db, seedLicenseKeys: seedLicenseKeys, userOps: userOps, sessionOps: sessionOps, logOps: logOps, proxyOps: proxyOps, userProxyOps: userProxyOps, onlineOps: onlineOps, activityOps: activityOps, adminOps: adminOps, dbInfo: dbInfo };