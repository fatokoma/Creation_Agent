/**
 * auth.js - Authentification JWT (implémentation pure Node.js, sans dépendances externes)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const USERS_PATH = path.join(__dirname, '..', 'data', 'users.json');
const JWT_SECRET = process.env.JWT_SECRET || 'gprojets-mali-secret-change-me-in-production-2026';
const JWT_EXPIRES_SEC = 7 * 24 * 60 * 60; // 7 jours

function uuidv4() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function ensureUsersFile() {
  const dir = path.dirname(USERS_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(USERS_PATH)) {
    fs.writeFileSync(USERS_PATH, JSON.stringify({ users: [] }, null, 2));
  }
}

function loadUsers() {
  ensureUsersFile();
  try {
    return JSON.parse(fs.readFileSync(USERS_PATH, 'utf8'));
  } catch (e) {
    return { users: [] };
  }
}

function saveUsers(data) {
  ensureUsersFile();
  fs.writeFileSync(USERS_PATH, JSON.stringify(data, null, 2));
}

function findUserByEmail(email) {
  const data = loadUsers();
  return data.users.find(u => u.email.toLowerCase() === String(email).toLowerCase());
}

function findUserById(id) {
  const data = loadUsers();
  return data.users.find(u => u.id === id);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return salt + ':' + hash;
}

function verifyPassword(password, stored) {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const salt = parts[0];
  const hash = parts[1];
  const hashVerify = crypto.scryptSync(password, salt, 64).toString('hex');
  return hash === hashVerify;
}

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

function signToken(payload) {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64url(JSON.stringify({
    ...payload,
    exp: Math.floor(Date.now() / 1000) + JWT_EXPIRES_SEC,
    iat: Math.floor(Date.now() / 1000)
  }));
  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(header + '.' + body)
    .digest('base64url');
  return header + '.' + body + '.' + signature;
}

function verifyToken(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const header = parts[0];
    const body = parts[1];
    const signature = parts[2];
    const expected = crypto
      .createHmac('sha256', JWT_SECRET)
      .update(header + '.' + body)
      .digest('base64url');
    if (signature !== expected) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

async function registerUser({ email, password, name }) {
  if (!email || !password) throw new Error('Email et mot de passe requis');
  if (password.length < 6) throw new Error('Le mot de passe doit contenir au moins 6 caractères');
  if (findUserByEmail(email)) throw new Error('Cet email est déjà utilisé');

  const user = {
    id: uuidv4(),
    email: email.toLowerCase().trim(),
    name: name || email.split('@')[0],
    password_hash: hashPassword(password),
    plan: 'free',
    subscription_status: 'active',
    stripe_customer_id: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  const data = loadUsers();
  data.users.push(user);
  saveUsers(data);

  const { password_hash, ...safeUser } = user;
  return safeUser;
}

async function loginUser(email, password) {
  const user = findUserByEmail(email);
  if (!user) throw new Error('Email ou mot de passe incorrect');
  if (!verifyPassword(password, user.password_hash)) {
    throw new Error('Email ou mot de passe incorrect');
  }

  const token = signToken({ userId: user.id, email: user.email, plan: user.plan });
  const { password_hash, ...safeUser } = user;
  return { user: safeUser, token };
}

function authMiddleware(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token manquant' });
  }
  const payload = verifyToken(header.split(' ')[1]);
  if (!payload) return res.status(401).json({ error: 'Token invalide ou expiré' });

  const user = findUserById(payload.userId);
  if (!user) return res.status(401).json({ error: 'Utilisateur introuvable' });

  req.user = {
    id: user.id,
    email: user.email,
    name: user.name,
    plan: user.plan,
    subscription_status: user.subscription_status,
    stripe_customer_id: user.stripe_customer_id
  };
  next();
}

function optionalAuth(req, res, next) {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const payload = verifyToken(header.split(' ')[1]);
    if (payload) {
      const user = findUserById(payload.userId);
      if (user) {
        req.user = {
          id: user.id,
          email: user.email,
          name: user.name,
          plan: user.plan,
          subscription_status: user.subscription_status,
          stripe_customer_id: user.stripe_customer_id
        };
      }
    }
  }
  next();
}

function updateUserPlan(userId, plan, status, stripeCustomerId) {
  status = status || 'active';
  const data = loadUsers();
  const idx = data.users.findIndex(u => u.id === userId);
  if (idx === -1) return null;
  data.users[idx].plan = plan;
  data.users[idx].subscription_status = status;
  if (stripeCustomerId) data.users[idx].stripe_customer_id = stripeCustomerId;
  data.users[idx].updated_at = new Date().toISOString();
  saveUsers(data);
  const { password_hash, ...safe } = data.users[idx];
  return safe;
}

module.exports = {
  registerUser,
  loginUser,
  findUserById,
  findUserByEmail,
  authMiddleware,
  optionalAuth,
  updateUserPlan,
  JWT_SECRET
};
