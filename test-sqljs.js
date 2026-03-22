var path = require('path');
var fs = require('fs');

console.log('=== Testing sql.js ===');
console.log('');

// Check what files exist
var distDir = path.join(__dirname, 'node_modules', 'sql.js', 'dist');
console.log('Looking in:', distDir);
console.log('');

if (fs.existsSync(distDir)) {
    var files = fs.readdirSync(distDir);
    console.log('Files found:');
    for (var i = 0; i < files.length; i++) {
        var size = fs.statSync(path.join(distDir, files[i])).size;
        console.log('  ' + files[i] + ' (' + Math.round(size/1024) + ' KB)');
    }
} else {
    console.log('❌ dist folder not found!');
}

console.log('');

// Test 1: Try require sql.js main
console.log('Test 1: require("sql.js")...');
try {
    var sqljs = require('sql.js');
    console.log('  Type:', typeof sqljs);
    console.log('  Keys:', Object.keys(sqljs).join(', '));
    if (sqljs.Database) {
        console.log('  ✅ Has Database directly!');
    }
} catch(e) {
    console.log('  ❌ Failed:', e.message);
}

console.log('');

// Test 2: Try async init
console.log('Test 2: Async init...');
var initSqlJs = require('sql.js');
if (typeof initSqlJs === 'function') {
    console.log('  sql.js is a function (async init needed)');
    
    initSqlJs().then(function(SQL) {
        console.log('  ✅ Async init SUCCESS!');
        console.log('  Has Database:', !!SQL.Database);
        
        var testDb = new SQL.Database();
        testDb.run('CREATE TABLE test (id INTEGER, name TEXT)');
        testDb.run('INSERT INTO test VALUES (1, "hello")');
        var result = testDb.exec('SELECT * FROM test');
        console.log('  Query result:', JSON.stringify(result));
        console.log('  ✅ Database works perfectly!');
        
        process.exit(0);
    }).catch(function(e) {
        console.log('  ❌ Async init failed:', e.message);
        process.exit(1);
    });
} else {
    console.log('  Not a function, type:', typeof initSqlJs);
}