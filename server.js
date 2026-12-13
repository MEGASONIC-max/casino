// language: JavaScript, file: server.js
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const app = express();
const DB_FILE = './casinomiami.db';
let db;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: 'super_secure_vault_key_miami_2024',
  resave: false,
  saveUninitialized: true,
  cookie: { secure: false, maxAge: 86400000 } // 24 hours
}));

app.use(express.static(path.join(__dirname, 'public')));

async function startServer() {
  const SQL = await initSqlJs();
  let fileBuffer;
  try { fileBuffer = fs.readFileSync(DB_FILE); } catch (e) { fileBuffer = null; }
  db = new SQL.Database(fileBuffer);

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE,
      password TEXT,
      stars INTEGER DEFAULT 0,
      withdrawn INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS withdrawals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      amount INTEGER,
      status TEXT DEFAULT 'pending',
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS live_feed (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const dbGet = (sql, params = []) => { const s = db.prepare(sql); s.bind(params); let r = s.step() ? s.getAsObject() : null; s.free(); return r; };
  const dbAll = (sql, params = []) => { const s = db.prepare(sql); s.bind(params); let r = []; while(s.step()) r.push(s.getAsObject()); s.free(); return r; };
  const dbRun = (sql, params = []) => { db.run(sql, params); fs.writeFileSync(DB_FILE, Buffer.from(db.export())); };

  const requireAuth = (req, res, next) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    next();
  };

  // --- AUTHENTICATION ---
  app.post('/api/signup', async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) return res.json({ success: false, message: 'All fields required.' });
    
    const existing = dbGet('SELECT * FROM users WHERE username = ?', [username]);
    if (existing) return res.json({ success: false, message: 'Username taken.' });

    const hash = await bcrypt.hash(password, 10);
    dbRun('INSERT INTO users (username, password, stars) VALUES (?, ?, 100)', [username, hash]); // Starts with 100 free stars
    res.json({ success: true, message: 'Account created. You can now login.' });
  });

  app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;
    const user = dbGet('SELECT * FROM users WHERE username = ?', [username]);
    if (!user) return res.json({ success: false, message: 'User not found.' });

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) return res.json({ success: false, message: 'Invalid password.' });

    req.session.userId = user.id;
    res.json({ success: true });
  });

  app.get('/api/logout', (req, res) => {
    req.session.destroy();
    res.json({ success: true });
  });

  // --- USER DATA ---
  app.get('/api/user', requireAuth, (req, res) => {
    const user = dbGet('SELECT id, username, stars, withdrawn FROM users WHERE id = ?', [req.session.userId]);
    res.json(user);
  });

  // --- LIVE FEED ---
  app.get('/api/feed', (req, res) => {
    const feed = dbAll('SELECT message, timestamp FROM live_feed ORDER BY id DESC LIMIT 10');
    res.json(feed);
  });

  app.post('/api/feed/add', requireAuth, (req, res) => {
    const { message } = req.body;
    dbRun('INSERT INTO live_feed (message) VALUES (?)', [message]);
    res.json({ success: true });
  });

  // --- DEPOSIT (Simulated with Stars) ---
  app.post('/api/deposit', requireAuth, (req, res) => {
    const amount = parseInt(req.body.amount, 10);
    if (isNaN(amount) || amount < 10) return res.json({ success: false, message: 'Min deposit is 10 Stars.' });
    
    dbRun('UPDATE users SET stars = stars + ? WHERE id = ?', [amount, req.session.userId]);
    dbRun('INSERT INTO live_feed (message) VALUES (?)', [`User deposited ${amount} Stars.`]);
    res.json({ success: true, message: 'Deposit successful.', newBalance: dbGet('SELECT stars FROM users WHERE id = ?', [req.session.userId]).stars });
  });

  // --- WITHDRAWAL ---
  app.post('/api/withdraw', requireAuth, (req, res) => {
    const amount = parseInt(req.body.amount, 10);
    if (isNaN(amount) || amount < 100) return res.json({ success: false, message: 'Min withdrawal is 100 Stars.' });

    const user = dbGet('SELECT stars FROM users WHERE id = ?', [req.session.userId]);
    if (user.stars < amount) return res.json({ success: false, message: 'Insufficient funds.' });

    dbRun('UPDATE users SET stars = stars - ? WHERE id = ?', [amount, req.session.userId]);
    dbRun('INSERT INTO withdrawals (user_id, amount) VALUES (?, ?)', [req.session.userId, amount]);
    
    const userData = dbGet('SELECT username FROM users WHERE id = ?', [req.session.userId]);
    dbRun('INSERT INTO live_feed (message) VALUES (?)', [`User ${userData.username} requested a withdrawal of ${amount} Stars.`]);

    res.json({ success: true, message: 'Withdrawal requested.' });
  });

  // --- GAMES ---
  app.post('/api/play/coinflip', requireAuth, (req, res) => {
    const { choice, amount } = req.body;
    const bet = parseInt(amount, 10);
    if (isNaN(bet) || bet < 10) return res.json({ success: false, message: 'Min bet is 10.' });

    const user = dbGet('SELECT stars, username FROM users WHERE id = ?', [req.session.userId]);
    if (user.stars < bet) return res.json({ success: false, message: 'Insufficient funds.' });

    dbRun('UPDATE users SET stars = stars - ? WHERE id = ?', [bet, req.session.userId]);
    
    const result = Math.random() > 0.5 ? 'heads' : 'tails';
    const win = (result === choice);
    let winnings = 0;

    if (win) {
      winnings = bet * 2;
      dbRun('UPDATE users SET stars = stars + ? WHERE id = ?', [winnings, req.session.userId]);
      dbRun('INSERT INTO live_feed (message) VALUES (?)', [`${user.username} won ${winnings} Stars on Coinflip.`]);
    } else {
      dbRun('INSERT INTO live_feed (message) VALUES (?)', [`${user.username} lost ${bet} Stars on Coinflip.`]);
    }

    res.json({ success: true, result, win, winnings, newBalance: dbGet('SELECT stars FROM users WHERE id = ?', [req.session.userId]).stars });
  });

  app.listen(3000, () => console.log('CasinoMiami running on http://localhost:3000'));
}

startServer().catch(console.error);
