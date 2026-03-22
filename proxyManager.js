var SocksClient = require('socks').SocksClient;

var HTTP_PORTS = [80, 443, 8080, 8443, 3128, 8888, 8118, 9090, 8000, 8008, 9080, 9443];

function ProxyTester() { }

ProxyTester.test = function (proxy, timeout) {
    timeout = timeout || 3500;

    if (HTTP_PORTS.indexOf(proxy.port) !== -1) return Promise.resolve({ alive: false, type: 5, ping: 9999 });
    if (!proxy.host || !proxy.port || proxy.port < 1 || proxy.port > 65535) return Promise.resolve({ alive: false, type: 5, ping: 9999 });

    return new Promise(function (resolve) {
        var resolved = false;
        var timer = setTimeout(function () {
            if (!resolved) { resolved = true; resolve({ alive: false, type: 5, ping: 9999 }); }
        }, timeout);

        function done(alive, type, ping) {
            if (resolved) return;
            resolved = true; clearTimeout(timer);
            resolve({ alive: alive, type: type || 5, ping: ping || 9999 });
        }

        var startTime = Date.now();

        try {
            SocksClient.createConnection({
                proxy: { host: proxy.host, port: proxy.port, type: 5 },
                command: 'connect',
                destination: { host: '8.8.8.8', port: 53 },
                timeout: timeout - 500
            }).then(function (info) {
                var ping = Date.now() - startTime;
                try { info.socket.destroy(); } catch (e) { }
                done(true, 5, ping);
            }).catch(function () {
                try {
                    var startTime2 = Date.now();
                    SocksClient.createConnection({
                        proxy: { host: proxy.host, port: proxy.port, type: 4 },
                        command: 'connect',
                        destination: { host: '8.8.8.8', port: 53 },
                        timeout: Math.max(timeout - 1500, 1500)
                    }).then(function (info) {
                        var ping = Date.now() - startTime2;
                        try { info.socket.destroy(); } catch (e) { }
                        done(true, 4, ping);
                    }).catch(function () { done(false, 5, 9999); });
                } catch (e) { done(false, 5, 9999); }
            });
        } catch (e) { done(false, 5, 9999); }
    });
};

ProxyTester.testBatch = async function (proxies, batchSize, timeout, onResult) {
    batchSize = batchSize || 80;
    timeout = timeout || 3500;

    var tested = 0;
    var alive = 0;
    var results = [];

    for (var i = 0; i < proxies.length; i += batchSize) {
        var batch = proxies.slice(i, i + batchSize);

        var promises = batch.map(function (proxy) {
            return ProxyTester.test(proxy, timeout).then(function (result) {
                tested++;
                if (result.alive) alive++;
                results.push({ proxy: proxy, alive: result.alive, type: result.type, ping: result.ping });
                if (onResult) {
                    try {
                        onResult({
                            tested: tested, total: proxies.length, working: alive,
                            current: proxy.host + ':' + proxy.port,
                            status: result.alive ? 'alive' : 'dead',
                            ping: result.ping
                        });
                    } catch (e) { }
                }
                return result;
            }).catch(function () {
                tested++;
                results.push({ proxy: proxy, alive: false, type: 5, ping: 9999 });
                if (onResult) {
                    try {
                        onResult({
                            tested: tested, total: proxies.length, working: alive,
                            current: proxy.host + ':' + proxy.port, status: 'dead', ping: 9999
                        });
                    } catch (e) { }
                }
            });
        });

        await Promise.all(promises);
    }

    return { results: results, total: proxies.length, alive: alive, dead: proxies.length - alive };
};

module.exports = ProxyTester;