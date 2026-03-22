const jwt = require('jsonwebtoken');
const { userOps } = require('./database');

function generateToken(user) {
    return jwt.sign(
        {
            id: user.id,
            username: user.username,
            is_admin: user.is_admin
        },
        process.env.JWT_SECRET,
        { expiresIn: process.env.SESSION_EXPIRY || '24h' }
    );
}

function verifyToken(token) {
    try {
        return jwt.verify(token, process.env.JWT_SECRET);
    } catch (err) {
        return null;
    }
}

function authMiddleware(req, res, next) {
    const token = req.cookies?.auth_token ||
                  req.headers.authorization?.replace('Bearer ', '');

    if (!token) {
        return res.status(401).json({ error: 'Authentication required' });
    }

    const decoded = verifyToken(token);
    if (!decoded) {
        return res.status(401).json({ error: 'Invalid or expired token' });
    }

    const user = userOps.findById(decoded.id);
    if (!user || !user.is_active) {
        return res.status(403).json({ error: 'Account disabled or not found' });
    }

    req.user = decoded;
    next();
}

function adminMiddleware(req, res, next) {
    if (!req.user || !req.user.is_admin) {
        return res.status(403).json({ error: 'Admin access required' });
    }
    next();
}

function socketAuthMiddleware(socket, next) {
    const token = socket.handshake.auth?.token ||
                  socket.handshake.headers?.cookie
                      ?.split('; ')
                      ?.find(c => c.startsWith('auth_token='))
                      ?.split('=')[1];

    if (!token) {
        return next(new Error('Authentication required'));
    }

    const decoded = verifyToken(token);
    if (!decoded) {
        return next(new Error('Invalid token'));
    }

    const user = userOps.findById(decoded.id);
    if (!user || !user.is_active) {
        return next(new Error('Account disabled'));
    }

    socket.user = decoded;
    next();
}

module.exports = {
    generateToken,
    verifyToken,
    authMiddleware,
    adminMiddleware,
    socketAuthMiddleware
};