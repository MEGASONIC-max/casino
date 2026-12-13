// language: JavaScript, file: server.js
const express = require('express');
const session = require('express-session');
const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const app = express();
const DB_FILE = './casino.db';
let db;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: 'super_secret_casino_key_change_me',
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
      id INTEGER PRIMARY KEY,
      balance INTEGER DEFAULT 0,
      withdrawn INTEGER DEFAULT 0,
      vip INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS tokens (
      token TEXT PRIMARY KEY,
      user_id INTEGER,
      expires_at INTEGER
    );
  `);

  const dbGet = (sql, params = []) => { const s = db.prepare(sql); s.bind(params); let r = s.step() ? s.getAsObject() : null; s.free(); return r; };
  const dbRun = (sql, params = []) => { db.run(sql, params); fs.writeFileSync(DB_FILE, Buffer.from(db.export())); };

  // 1. LOGIN ENDPOINT
  // The Telegram bot generates a token and sends the user here.
  // Format: https://your-site.com/login?token=abc123
  app.get('/login', (req, res) => {
    const { token } = req.query;
    if (!token) return res.send('No token provided.');

    const now = Math.floor(Date.now() / 1000);
    const valid = dbGet('SELECT * FROM tokens WHERE token = ? AND expires_at > ?', [token, now]);

    if (!valid) {
      return res.send('Invalid or expired token. Please generate a new link from the Telegram bot.');
    }

    // Burn the token after use
    dbRun('DELETE FROM tokens WHERE token = ?', [token]);

    // Set web session
    req.session.userId = valid.user_id;
    res.redirect('/');
  });

  // 2. USER DATA API
  const requireAuth = (req, res, next) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    next();
  };

  app.get('/api/user', requireAuth, (req, res) => {
    const user = dbGet('SELECT id, balance, withdrawn, vip FROM users WHERE id = ?', [req.session.userId]);
    res.json(user);
  });

  // 3. DEPOSIT API (Min 10)
  // Since we are playing with Stars inside the bot, a "Deposit" here means converting Stars to Web Credits.
  app.post('/api/deposit', requireAuth, (req, res) => {
    const amount = parseInt(req.body.amount, 10);
    if (isNaN(amount) || amount < 10) return res.json({ success: false, message: 'Minimum deposit is 10 Stars.' });
    
    // In a real system, you'd deduct from the Telegram bot DB here. 
    // For this web app, we assume the balance is already synced.
    const user = dbGet('SELECT * FROM users WHERE id = ?', [req.session.userId]);
    
    dbRun('UPDATE users SET balance = balance + ? WHERE id = ?', [amount, user.id]);
    res.json({ success: true, message: 'Deposit successful', balance: user.balance + amount });
  });

  // 4. WITHDRAW API (Min 100)
  app.post('/api/withdraw', requireAuth, (req, res) => {
    const amount = parseInt(req.body.amount, 10);
    if (isNaN(amount) || amount < 100) return res.json({ success: false, message: 'Minimum withdrawal is 100 Stars.' });

    const user = dbGet('SELECT * FROM users WHERE id = ?', [req.session.userId]);
    if (user.balance < amount) return res.json({ success: false, message: 'Insufficient balance.' });

    dbRun('UPDATE users SET balance = balance - ?, withdrawn = withdrawn + ? WHERE id = ?', [amount, amount, user.id]);
    res.json({ success: true, message: 'Withdrawal request submitted.' });
  });

  // 5. GAME: COINFLIP
  app.post('/api/play', requireAuth, (req, res) => {
    const { choice, amount } = req.body;
    const bet = parseInt(amount, 10);

    if (isNaN(bet) || bet < 10) return res.json({ success: false, message: 'Minimum bet is 10 Stars.' });

    const user = dbGet('SELECT * FROM users WHERE id = ?', [req.session.userId]);
    if (user.balance < bet) return res.json({ success: false, message: 'Insufficient balance.' });

    // Deduct bet
    dbRun('UPDATE users SET balance = balance - ? WHERE id = ?', [bet, user.id]);

    // Flip
    const result = Math.random() > 0.5 ? 'heads' : 'tails';
    const win = (result === choice);
    let winnings = 0;

    if (win) {
      winnings = bet * 2;
      dbRun('UPDATE users SET balance = balance + ? WHERE id = ?', [winnings, user.id]);
    }

    const updatedUser = dbGet('SELECT balance FROM users WHERE id = ?', [user.id]);

    res.json({
      success: true,
      result,
      win,
      winnings,
      newBalance: updatedUser.balance
    });
  });

  app.listen(3000, () => console.log('Server running on port 3000'));
}

startServer().catch(console.error);
