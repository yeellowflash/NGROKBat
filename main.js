// main.js — ZeroForce Client with Auto Server URL + ngrok fix
const { app, BrowserWindow, Tray, Menu, shell, nativeImage, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) { app.quit(); return; }

let mainWindow = null;
let setupWindow = null;
let tray = null;
let isQuitting = false;

var userDataPath = app.getPath('userData');
var CONFIG_PATH = path.join(userDataPath, 'config.json');

// ═══════════════════════════════════════
// YOUR GIST RAW URL — Auto fetch server URL
// ═══════════════════════════════════════
var SERVER_URL_SOURCE = 'https://gist.githubusercontent.com/yeellowflash/b637df805fbcd0feb08022b1bed2c350/raw/server-url.txt';

// ═══════════════════════════════════════
// CONFIG — Save/Load
// ═══════════════════════════════════════
function getServerUrl() {
    try {
        if (fs.existsSync(CONFIG_PATH)) {
            var config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
            if (config.serverUrl) return config.serverUrl;
        }
    } catch (e) { }
    return '';
}

function saveServerUrl(url) {
    try {
        var dir = path.dirname(CONFIG_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(CONFIG_PATH, JSON.stringify({ serverUrl: url, savedAt: Date.now() }));
    } catch (e) { }
}

// ═══════════════════════════════════════
// FETCH LATEST SERVER URL FROM GIST
// ═══════════════════════════════════════
function fetchLatestServerUrl() {
    return new Promise(function (resolve) {
        var url = SERVER_URL_SOURCE + '?t=' + Date.now();
        var mod = url.startsWith('https') ? https : http;

        var req = mod.get(url, {
            timeout: 10000,
            headers: {
                'User-Agent': 'ZeroForce',
                'Cache-Control': 'no-cache',
                'ngrok-skip-browser-warning': 'true'
            }
        }, function (res) {
            // Follow redirects
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                var rMod = res.headers.location.startsWith('https') ? https : http;
                rMod.get(res.headers.location, {
                    timeout: 10000,
                    headers: { 'User-Agent': 'ZeroForce', 'ngrok-skip-browser-warning': 'true' }
                }, function (res2) {
                    var data = '';
                    res2.on('data', function (chunk) { data += chunk; });
                    res2.on('end', function () { resolve(data.trim()); });
                    res2.on('error', function () { resolve(''); });
                }).on('error', function () { resolve(''); });
                return;
            }

            var data = '';
            res.on('data', function (chunk) { data += chunk; });
            res.on('end', function () { resolve(data.trim()); });
            res.on('error', function () { resolve(''); });
        });

        req.on('error', function () { resolve(''); });
        req.on('timeout', function () { req.destroy(); resolve(''); });
    });
}

// ═══════════════════════════════════════
// TEST IF SERVER IS ALIVE
// ═══════════════════════════════════════
function testServer(serverUrl) {
    return new Promise(function (resolve) {
        var testUrl = serverUrl + '/api/app/info';
        var mod = testUrl.startsWith('https') ? https : http;

        var req = mod.get(testUrl, {
            timeout: 10000,
            headers: {
                'User-Agent': 'ZeroForce Desktop App',
                'ngrok-skip-browser-warning': 'true',
                'Accept': 'application/json'
            }
        }, function (res) {
            // Follow redirects
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                var rMod = res.headers.location.startsWith('https') ? https : http;
                rMod.get(res.headers.location, {
                    timeout: 10000,
                    headers: { 'User-Agent': 'ZeroForce Desktop App', 'ngrok-skip-browser-warning': 'true', 'Accept': 'application/json' }
                }, function (res2) {
                    var data = '';
                    res2.on('data', function (chunk) { data += chunk; });
                    res2.on('end', function () {
                        try { var info = JSON.parse(data); if (info.name) { resolve(true); return; } } catch (e) { }
                        resolve(false);
                    });
                    res2.on('error', function () { resolve(false); });
                }).on('error', function () { resolve(false); });
                return;
            }

            var data = '';
            res.on('data', function (chunk) { data += chunk; });
            res.on('end', function () {
                try { var info = JSON.parse(data); if (info.name) { resolve(true); return; } } catch (e) { }
                resolve(false);
            });
            res.on('error', function () { resolve(false); });
        });

        req.on('error', function () { resolve(false); });
        req.on('timeout', function () { req.destroy(); resolve(false); });
    });
}

// ═══════════════════════════════════════
// SPLASH SCREEN
// ═══════════════════════════════════════
function createSplash(statusText) {
    var splash = new BrowserWindow({
        width: 400, height: 320, frame: false, transparent: true,
        alwaysOnTop: true, resizable: false, skipTaskbar: true,
        icon: path.join(__dirname, 'assets', 'icon.png'),
        webPreferences: { nodeIntegration: false, contextIsolation: true }
    });

    splash.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent([
        '<!DOCTYPE html><html><head><style>',
        '*{margin:0;padding:0;box-sizing:border-box}',
        'body{font-family:"Segoe UI",sans-serif;background:linear-gradient(135deg,#0a0a0f,#16162a,#1a1a2e);',
        'color:white;display:flex;flex-direction:column;align-items:center;justify-content:center;',
        'height:100vh;border-radius:16px;border:1px solid rgba(108,92,231,0.3);-webkit-app-region:drag}',
        '.logo{font-size:3rem;margin-bottom:0.5rem;animation:f 2s ease-in-out infinite}',
        '@keyframes f{0%,100%{transform:translateY(0)}50%{transform:translateY(-8px)}}',
        '.title{font-size:1.8rem;font-weight:800;background:linear-gradient(135deg,#6c5ce7,#a855f7);',
        '-webkit-background-clip:text;-webkit-text-fill-color:transparent;margin-bottom:0.5rem}',
        '.sub{color:#8888aa;font-size:0.9rem;margin-bottom:2rem}',
        '.loader{width:200px;height:4px;background:#2a2a4a;border-radius:2px;overflow:hidden;position:relative}',
        '.loader::after{content:"";position:absolute;top:0;left:-100%;width:60%;height:100%;',
        'background:linear-gradient(90deg,transparent,#6c5ce7,#a855f7,transparent);animation:l 1.5s infinite}',
        '@keyframes l{to{left:100%}}',
        '.st{color:#555577;font-size:0.8rem;margin-top:1rem}',
        '.ver{position:absolute;bottom:12px;right:16px;color:#555577;font-size:0.7rem}',
        '</style></head><body>',
        '<div class="logo">⚡</div><div class="title">ZeroForce</div>',
        '<div class="sub">Minecraft Bot System</div><div class="loader"></div>',
        '<div class="st">' + (statusText || 'Connecting to server...') + '</div>',
        '<div class="ver">v3.1.0</div>',
        '</body></html>'
    ].join('')));

    return splash;
}

// ═══════════════════════════════════════
// SETUP WINDOW — Enter Server URL
// ═══════════════════════════════════════
function showSetupWindow(errorMsg) {
    if (setupWindow && !setupWindow.isDestroyed()) {
        setupWindow.focus();
        return;
    }

    setupWindow = new BrowserWindow({
        width: 500, height: 500, frame: false, resizable: false,
        transparent: true,
        icon: path.join(__dirname, 'assets', 'icon.png'),
        webPreferences: { nodeIntegration: true, contextIsolation: false }
    });

    var savedUrl = getServerUrl();
    var errorHtml = errorMsg
        ? '<div style="color:#ff4757;font-size:0.8rem;margin-bottom:1rem;text-align:center;padding:0 1rem">' + errorMsg + '</div>'
        : '';

    setupWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent([
        '<!DOCTYPE html><html><head><style>',
        '*{margin:0;padding:0;box-sizing:border-box}',
        'body{font-family:"Segoe UI",sans-serif;background:linear-gradient(135deg,#0a0a0f,#16162a,#1a1a2e);',
        'color:white;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;',
        'border-radius:16px;border:1px solid rgba(108,92,231,0.3);padding:2rem;-webkit-app-region:drag}',
        '.logo{font-size:2.5rem;margin-bottom:0.3rem}',
        '.title{font-size:1.5rem;font-weight:800;background:linear-gradient(135deg,#6c5ce7,#a855f7);',
        '-webkit-background-clip:text;-webkit-text-fill-color:transparent;margin-bottom:0.2rem}',
        '.sub{color:#8888aa;font-size:0.85rem;margin-bottom:1rem}',
        '.ig{width:100%;max-width:380px;margin-bottom:1rem;-webkit-app-region:no-drag}',
        '.il{color:#8888aa;font-size:0.8rem;margin-bottom:0.4rem;display:block}',
        '.inp{width:100%;padding:0.85rem 1rem;background:#12121a;border:1px solid #2a2a4a;border-radius:8px;',
        'color:white;font-size:0.95rem;outline:none;font-family:monospace}',
        '.inp:focus{border-color:#6c5ce7;box-shadow:0 0 0 3px rgba(108,92,231,0.15)}',
        '.inp::placeholder{color:#555577}',
        '.btn{width:100%;max-width:380px;padding:0.85rem;border:none;border-radius:8px;font-size:1rem;',
        'font-weight:600;cursor:pointer;-webkit-app-region:no-drag;margin-bottom:0.5rem;transition:all 0.2s}',
        '.bp{background:linear-gradient(135deg,#6c5ce7,#a855f7);color:white}',
        '.bp:hover{transform:translateY(-1px);box-shadow:0 4px 15px rgba(108,92,231,0.4)}',
        '.bp:disabled{opacity:0.5;cursor:not-allowed;transform:none}',
        '.bq{background:transparent;color:#ff4757;border:1px solid rgba(255,71,87,0.3)}',
        '.bq:hover{border-color:#ff4757}',
        '.status{font-size:0.8rem;margin-top:0.5rem;min-height:1.5rem;text-align:center;max-width:380px}',
        '.hint{color:#555577;font-size:0.75rem;margin-top:0.5rem;text-align:center}',
        '.spin{display:inline-block;width:14px;height:14px;border:2px solid rgba(255,255,255,0.3);',
        'border-top-color:white;border-radius:50%;animation:sp 0.6s linear infinite;vertical-align:middle;margin-right:0.3rem}',
        '@keyframes sp{to{transform:rotate(360deg)}}',
        '.ri{color:#00d26a;font-size:0.8rem;margin-bottom:0.5rem;text-align:center}',
        '</style></head><body>',
        '<div class="logo">⚡</div>',
        '<div class="title">ZeroForce</div>',
        '<div class="sub">Connect to Server</div>',
        errorHtml,
        '<div class="ri" id="retryInfo" style="display:none"></div>',
        '<div class="ig">',
        '<label class="il">🌐 Server Address</label>',
        '<input type="text" class="inp" id="serverUrl" placeholder="https://your-server.ngrok-free.dev" value="' + savedUrl + '" autofocus>',
        '</div>',
        '<button class="btn bp" id="connectBtn" onclick="tryConnect()">🚀 Connect</button>',
        '<button class="btn bq" onclick="require(\'electron\').ipcRenderer.send(\'quit-app\')">✕ Quit</button>',
        '<div class="status" id="status"></div>',
        '<div class="hint">Ask admin for server address</div>',
        '<script>',
        'const{ipcRenderer}=require("electron");',
        'function tryConnect(){',
        '  var url=document.getElementById("serverUrl").value.trim();',
        '  if(!url){setS("❌ Enter server address!","#ff4757");return;}',
        '  if(!url.startsWith("http://")&&!url.startsWith("https://"))url="http://"+url;',
        '  url=url.replace(/\\/+$/,"");',
        '  document.getElementById("connectBtn").disabled=true;',
        '  document.getElementById("connectBtn").innerHTML=\'<span class="spin"></span> Connecting...\';',
        '  setS("","");',
        '  var t=setTimeout(function(){setS("❌ Timed out!","#ff4757");resetB();},15000);',
        '  fetch(url+"/api/app/info",{headers:{"ngrok-skip-browser-warning":"true","User-Agent":"ZeroForce"}})',
        '  .then(function(r){if(!r.ok)throw new Error("err");return r.json()})',
        '  .then(function(d){clearTimeout(t);if(d.name){setS("✅ Connected to "+d.name+" v"+d.version,"#00d26a");',
        '    setTimeout(function(){ipcRenderer.send("server-url-confirmed",url)},800)}else throw new Error("bad")})',
        '  .catch(function(){clearTimeout(t);setS("❌ Cannot connect! Check address and make sure server is running.","#ff4757");resetB();})',
        '}',
        'function setS(m,c){var e=document.getElementById("status");e.textContent=m;e.style.color=c||"#8888aa"}',
        'function resetB(){var b=document.getElementById("connectBtn");b.disabled=false;b.innerHTML="🚀 Connect"}',
        'document.getElementById("serverUrl").addEventListener("keypress",function(e){if(e.key==="Enter")tryConnect()});',
        'ipcRenderer.on("auto-url-found",function(event,url){',
        '  document.getElementById("serverUrl").value=url;',
        '  document.getElementById("retryInfo").style.display="block";',
        '  document.getElementById("retryInfo").textContent="🔄 Found server: "+url;',
        '  tryConnect();',
        '});',
        '</script>',
        '</body></html>'
    ].join('')));

    setupWindow.on('closed', function () { setupWindow = null; });

    // Auto-check for server URL from gist every 15 seconds
    var autoCheckInterval = setInterval(function () {
        if (!setupWindow || setupWindow.isDestroyed()) {
            clearInterval(autoCheckInterval);
            return;
        }

        fetchLatestServerUrl().then(function (url) {
            if (url && url.startsWith('http')) {
                testServer(url).then(function (alive) {
                    if (alive && setupWindow && !setupWindow.isDestroyed()) {
                        try {
                            setupWindow.webContents.send('auto-url-found', url);
                        } catch (e) { }
                        clearInterval(autoCheckInterval);
                    }
                });
            }
        });
    }, 15000);
}

// ═══════════════════════════════════════
// MAIN WINDOW — Your website inside app
// ═══════════════════════════════════════
function createMainWindow(serverUrl) {
    mainWindow = new BrowserWindow({
        width: 1400, height: 900, minWidth: 1000, minHeight: 700,
        title: 'ZeroForce',
        icon: path.join(__dirname, 'assets', 'icon.png'),
        backgroundColor: '#0a0a0f', show: false, autoHideMenuBar: true,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            devTools: false
        }
    });

    // ═══ KEY FIX: Skip ngrok warning page on ALL requests! ═══
    mainWindow.webContents.session.webRequest.onBeforeSendHeaders(function (details, callback) {
        details.requestHeaders['ngrok-skip-browser-warning'] = 'true';
        details.requestHeaders['User-Agent'] = 'ZeroForce Desktop App';
        callback({ requestHeaders: details.requestHeaders });
    });

    // Load your website
    mainWindow.loadURL(serverUrl);

    mainWindow.once('ready-to-show', function () {
        mainWindow.show();
        mainWindow.focus();
    });

    // If page fails to load
    mainWindow.webContents.on('did-fail-load', function (event, errorCode, errorDesc, validatedURL) {
        console.log('Load failed:', errorCode, errorDesc);
        // Don't show error for sub-resource failures
        if (errorCode === -3 || errorCode === -1) return;
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.close();
            mainWindow = null;
            showSetupWindow('❌ Lost connection to server! Make sure server is running.');
        }
    });

    // Handle certificate errors (for self-signed certs)
    mainWindow.webContents.on('certificate-error', function (event, url, error, certificate, callback) {
        event.preventDefault();
        callback(true);
    });

    // Close to tray
    mainWindow.on('close', function (event) {
        if (!isQuitting) {
            event.preventDefault();
            mainWindow.hide();
            if (tray) {
                tray.displayBalloon({
                    title: 'ZeroForce',
                    content: 'Running in background. Double-click tray icon to open.',
                    iconType: 'info'
                });
            }
        }
    });

    mainWindow.on('closed', function () { mainWindow = null; });

    // Open external links in browser
    mainWindow.webContents.setWindowOpenHandler(function (details) {
        shell.openExternal(details.url);
        return { action: 'deny' };
    });

    // Periodically check if server URL changed (from gist)
    setInterval(function () {
        if (!mainWindow || mainWindow.isDestroyed()) return;

        fetchLatestServerUrl().then(function (newUrl) {
            if (newUrl && newUrl.startsWith('http')) {
                var currentSaved = getServerUrl();
                if (newUrl !== currentSaved) {
                    console.log('Server URL changed! Old:', currentSaved, 'New:', newUrl);
                    saveServerUrl(newUrl);
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.loadURL(newUrl);
                    }
                }
            }
        });
    }, 60000); // Check every 60 seconds
}

// ═══════════════════════════════════════
// SYSTEM TRAY
// ═══════════════════════════════════════
function createTray(serverUrl) {
    try {
        var iconPath = path.join(__dirname, 'assets', 'icon.png');
        var trayIcon = fs.existsSync(iconPath)
            ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
            : nativeImage.createEmpty();

        tray = new Tray(trayIcon);
        tray.setToolTip('ZeroForce');

        tray.setContextMenu(Menu.buildFromTemplate([
            {
                label: '⚡ Open ZeroForce',
                click: function () {
                    if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
                }
            },
            {
                label: '🌐 Open in Browser',
                click: function () { shell.openExternal(serverUrl); }
            },
            { type: 'separator' },
            {
                label: '🔧 Change Server',
                click: function () {
                    try { fs.unlinkSync(CONFIG_PATH); } catch (e) { }
                    if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.close(); }
                    mainWindow = null;
                    showSetupWindow('');
                }
            },
            { type: 'separator' },
            {
                label: '❌ Quit ZeroForce',
                click: function () { isQuitting = true; app.quit(); }
            }
        ]));

        tray.on('double-click', function () {
            if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
        });
    } catch (e) { console.error('Tray error:', e.message); }
}

// ═══════════════════════════════════════
// IPC HANDLERS
// ═══════════════════════════════════════
ipcMain.on('quit-app', function () {
    isQuitting = true;
    app.quit();
});

ipcMain.on('server-url-confirmed', function (event, url) {
    saveServerUrl(url);

    if (setupWindow && !setupWindow.isDestroyed()) {
        setupWindow.close();
        setupWindow = null;
    }

    var splash = createSplash('Loading dashboard...');

    setTimeout(function () {
        createMainWindow(url);
        createTray(url);

        if (mainWindow) {
            mainWindow.once('ready-to-show', function () {
                setTimeout(function () {
                    if (splash && !splash.isDestroyed()) splash.close();
                    mainWindow.show();
                    mainWindow.focus();
                }, 500);
            });

            // Fallback: close splash after 10 seconds anyway
            setTimeout(function () {
                if (splash && !splash.isDestroyed()) splash.close();
            }, 10000);
        } else {
            if (splash && !splash.isDestroyed()) splash.close();
        }
    }, 500);
});

// ═══════════════════════════════════════
// APP START
// ═══════════════════════════════════════
app.on('ready', async function () {
    var splash = createSplash('Finding server...');

    // Step 1: Fetch latest URL from Gist
    var gistUrl = '';
    try {
        gistUrl = await fetchLatestServerUrl();
        console.log('Gist URL:', gistUrl);
    } catch (e) {
        console.log('Gist fetch failed');
    }

    // Step 2: Get saved URL
    var savedUrl = getServerUrl();

    // Step 3: Decide which URL to use
    var urlToTry = '';

    if (gistUrl && gistUrl.startsWith('http')) {
        urlToTry = gistUrl;
        saveServerUrl(gistUrl);
    } else if (savedUrl) {
        urlToTry = savedUrl;
    }

    if (urlToTry) {
        // Test server
        if (splash && !splash.isDestroyed()) {
            try {
                splash.webContents.executeJavaScript(
                    'document.querySelector(".st").textContent = "Testing ' + urlToTry.substring(0, 40) + '..."'
                ).catch(function () { });
            } catch (e) { }
        }

        var alive = false;
        try {
            alive = await testServer(urlToTry);
        } catch (e) {
            console.log('Server test failed');
        }

        if (alive) {
            console.log('✅ Server alive:', urlToTry);

            // Close splash and open main window
            createMainWindow(urlToTry);
            createTray(urlToTry);

            if (mainWindow) {
                mainWindow.once('ready-to-show', function () {
                    setTimeout(function () {
                        if (splash && !splash.isDestroyed()) splash.close();
                        mainWindow.show();
                        mainWindow.focus();
                    }, 500);
                });

                // Fallback close splash
                setTimeout(function () {
                    if (splash && !splash.isDestroyed()) splash.close();
                }, 10000);
            } else {
                if (splash && !splash.isDestroyed()) splash.close();
                showSetupWindow('❌ Failed to create window');
            }
            return;
        }
    }

    // Server not reachable — show setup
    if (splash && !splash.isDestroyed()) splash.close();

    if (urlToTry) {
        showSetupWindow('⚠️ Server is offline! Ask admin to start the server.\n\nLast URL: ' + urlToTry);
    } else {
        showSetupWindow('');
    }
});

app.on('second-instance', function () {
    if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    }
});

app.on('window-all-closed', function () { });
app.on('before-quit', function () { isQuitting = true; });

app.on('activate', function () {
    var url = getServerUrl();
    if (mainWindow === null && url) {
        createMainWindow(url);
    }
});