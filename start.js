var database = require('./database');

console.log('⚡ Initializing ZeroForce...');

database.initDatabase().then(function () {
    console.log('✅ Database initialized, starting server...');
    require('./server');
}).catch(function (err) {
    console.error('❌ Failed to initialize:', err.message);
    process.exit(1);
});