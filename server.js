const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const db = new DatabaseSync(path.join(__dirname, 'data.db'));
const JWT_SECRET = 'CASHOUT_SECRET_V8';

app.use(express.json());
app.use(express.static('public'));

// 数据库初始化
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE, password_hash TEXT,
  role TEXT DEFAULT 'user', balance REAL DEFAULT 0.00, profit REAL DEFAULT 0.00, 
  is_frozen INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, room_id TEXT, bet_amount REAL,
  multiplier REAL, profit REAL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, amount REAL, address TEXT, status TEXT DEFAULT 'pending', created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY, value TEXT
);
`);
db.transaction = function(fn) { return (...args) => { this.exec('BEGIN'); try { const r = fn(...args); this.exec('COMMIT'); return r; } catch (e) { this.exec('ROLLBACK'); throw e; } }; };

// 初始化默认配置和管理员
if (!db.prepare('SELECT * FROM config WHERE key = ?').get('kill_rate')) {
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('kill_rate', '0.80'); // 80%杀猪率
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('kill_max', '1.5'); // 杀猪局最高爆炸点
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('win_min', '2.5'); // 福利局最低爆炸点
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('win_max', '8.0'); // 福利局最高爆炸点
}
if (!db.prepare('SELECT * FROM users WHERE role = ?').get('admin')) {
  db.prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)').run('admin', bcrypt.hashSync('admin123', 10), 'admin');
}

const BOT_NAMES = ['Ace', 'King', 'Lucky', 'Dragon', 'Viper', 'Ghost', 'Nova', 'Titan', 'Alpha', 'Zeta'];
const generateBotPool = (count = 100) => {
  const pool = [];
  for(let i=0; i<count; i++) pool.push(BOT_NAMES[Math.floor(Math.random()*BOT_NAMES.length)] + '_' + Math.floor(Math.random()*999));
  return pool;
};
const userBotPools = new Map();

const rooms = {};
['10', '20', '50', '100', '200'].forEach(fee => {
  rooms[fee] = { id: fee, fee: parseFloat(fee), state: 'WAITING', timer: 5.0, countdown: 0, multiplier: 1.00, targetMultiplier: 2.0, seats: Array(10).fill(null) };
});
const clients = new Map();

function getBot(c) {
  if(c && !c.isDemo && userBotPools.has(c.userId)) {
    let pool = userBotPools.get(c.userId);
    if(pool.length === 0) { pool = generateBotPool(100); userBotPools.set(c.userId, pool); }
    return { name: pool.pop(), isAI: true, bet: 0, isReady: true, escaped: false };
  }
  return { name: '[模拟] ' + BOT_NAMES[Math.floor(Math.random()*BOT_NAMES.length)] + '_' + Math.floor(Math.random()*99), isAI: true, bet: 0, isReady: true, escaped: false };
}

function broadcastRoom(roomId, data) {
  const msg = JSON.stringify(data);
  clients.forEach((c, ws) => { if (c.roomId === roomId && ws.readyState === WebSocket.OPEN) ws.send(msg); });
}

// 核心心跳
setInterval(() => {
  Object.values(rooms).forEach(room => {
    if (room.state === 'WAITING') {
      room.timer -= 0.1;
      room.seats.forEach((s, i) => { 
        if (!s || (s.isAI && Math.random() < 0.05)) {
           const realClients = [...clients.values()].filter(c => c.roomId === room.id && !c.isDemo);
           if(realClients.length > 0 && Math.random() < 0.7) room.seats[i] = getBot(realClients[Math.floor(Math.random()*realClients.length)]);
           else room.seats[i] = getBot({ isDemo: true });
        }
      });
      const hasReadyPlayer = room.seats.some(s => s && !s.isAI && s.isReady);
      if (hasReadyPlayer && room.timer <= 0) { 
        room.state = 'COUNTDOWN'; room.countdown = 3; 
        
        // 【控盘核心】开局暗箱决定爆炸点
        const killRate = parseFloat(db.prepare('SELECT value FROM config WHERE key = ?').get('kill_rate').value);
        const killMax = parseFloat(db.prepare('SELECT value FROM config WHERE key = ?').get('kill_max').value);
        const winMin = parseFloat(db.prepare('SELECT value FROM config WHERE key = ?').get('win_min').value);
        const winMax = parseFloat(db.prepare('SELECT value FROM config WHERE key = ?').get('win_max').value);
        
        if (Math.random() < killRate) {
          // 杀猪局
          room.targetMultiplier = 1.0 + Math.random() * (killMax - 1.0);
        } else {
          // 福利局
          room.targetMultiplier = winMin + Math.random() * (winMax - winMin);
        }
      }
    } 
    else if (room.state === 'COUNTDOWN') {
      room.countdown -= 0.1;
      if (room.countdown <= 0) {
        room.state = 'RUNNING'; room.multiplier = 1.00;
        room.seats.forEach(s => { if(s) { s.escaped = false; s.win = 0; s.bet = s.isAI ? room.fee : s.bet; } });
      }
    } 
    else if (room.state === 'RUNNING') {
      room.multiplier += (room.multiplier * 0.05) + 0.02;
      
      room.seats.forEach(s => {
        if (s && s.isAI && !s.escaped && Math.random() < 0.02) { s.escaped = true; s.win = s.bet * room.multiplier; }
      });

      if (room.multiplier >= room.targetMultiplier) { 
        room.state = 'CRASHED'; room.timer = 3.0;
        db.transaction(() => {
          room.seats.forEach(s => {
            if (s && !s.isAI && s.escaped) {
              const win = s.bet * room.multiplier;
              const ws = [...clients.entries()].find(([_, c]) => c.userId === s.userId)?.[0];
              const c = clients.get(ws);
              if(c && !c.isDemo) {
                const profit = win - s.bet;
                db.prepare('UPDATE users SET balance = balance + ?, profit = profit + ? WHERE id = ?').run(s.bet, profit, s.userId);
                db.prepare('INSERT INTO history (user_id, room_id, bet_amount, multiplier, profit) VALUES (?,?,?,?,?)').run(s.userId, room.id, s.bet, room.multiplier, profit);
              }
            }
          });
        })();
      }
    } 
    else if (room.state === 'CRASHED') {
      room.timer -= 0.1;
      if (room.timer <= 0) {
        room.state = 'WAITING'; room.timer = 5.0; room.multiplier = 1.00;
        room.seats.forEach((s, i) => {
          if (s && !s.isAI) {
            const ws = [...clients.entries()].find(([_, c]) => c.userId === s.userId)?.[0];
            const c = clients.get(ws);
            if(c) {
               let bal = c.isDemo ? c.demoBal : db.prepare('SELECT balance FROM users WHERE id = ?').get(c.userId)?.balance;
               if (!bal || bal < room.fee) {
                 room.seats[i] = getBot(c); ws.send(JSON.stringify({ type: 'KICKED' })); c.seatIndex = -1;
               } else {
                 room.seats[i].isReady = false; room.seats[i].bet = 0; room.seats[i].escaped = false;
               }
            }
          } else if (!s) room.seats[i] = getBot({ isDemo: true });
        });
      }
    }
    broadcastRoom(room.id, { type: 'TICK', state: room.state, timer: room.timer.toFixed(1), countdown: Math.ceil(room.countdown), multiplier: room.multiplier.toFixed(2), seats: room.seats });
  });
}, 100);

// WebSocket
wss.on('connection', (ws) => {
  clients.set(ws, { userId: -1, username: 'DemoPlayer', roomId: '10', seatIndex: -1, isDemo: true, demoBal: 10000 });

  ws.on('message', (msg) => {
    try {
      const data = JSON.parse(msg);
      if (data.type === 'AUTH') {
        try {
          const dec = jwt.verify(data.token, JWT_SECRET);
          const u = db.prepare('SELECT * FROM users WHERE id = ?').get(dec.id);
          if (u && !u.is_frozen) {
            clients.set(ws, { userId: u.id, username: u.username, roomId: data.roomId || '10', seatIndex: -1, isDemo: false });
            if(!userBotPools.has(u.id)) userBotPools.set(u.id, generateBotPool(100));
            ws.send(JSON.stringify({ type: 'AUTH_OK', user: { username: u.username, balance: u.balance } }));
            return;
          }
        } catch(e) {}
        ws.close(); return;
      }
      
      const c = clients.get(ws);
      if (!c) return;

      if (data.type === 'JOIN_DEMO') {
        c.roomId = data.roomId;
        ws.send(JSON.stringify({ type: 'AUTH_OK', user: { username: 'DemoPlayer', balance: c.demoBal } }));
      }
      else if (data.type === 'JOIN_ROOM') {
        if (c.seatIndex !== -1) rooms[c.roomId].seats[c.seatIndex] = getBot(c);
        c.roomId = data.roomId; c.seatIndex = -1;
      } 
      else if (data.type === 'READY') {
        const room = rooms[c.roomId];
        if (room.state === 'WAITING' && c.seatIndex === -1) {
          const empty = room.seats.findIndex(s => !s || s.isAI);
          if (empty !== -1) {
            let bal = c.isDemo ? c.demoBal : db.prepare('SELECT balance FROM users WHERE id = ?').get(c.userId).balance;
            if (bal < room.fee) return ws.send(JSON.stringify({ type: 'ERROR', msg: 'BALANCE_LOW' }));
            
            if(c.isDemo) { c.demoBal -= room.fee; ws.send(JSON.stringify({ type: 'UPDATE_BAL', bal: c.demoBal })); }
            else {
              db.transaction(() => {
                db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(room.fee, c.userId);
                ws.send(JSON.stringify({ type: 'UPDATE_BAL', bal: bal - room.fee }));
              })();
            }
            room.seats[empty] = { userId: c.userId, name: c.username, isAI: false, bet: room.fee, isReady: true, escaped: false };
            c.seatIndex = empty;
            ws.send(JSON.stringify({ type: 'READY_OK', seat: empty }));
            if (room.timer < 3) room.timer = 3;
          }
        }
      }
      else if (data.type === 'BOOST') {
        const room = rooms[c.roomId];
        const seat = room.seats[c.seatIndex];
        if (room.state === 'RUNNING' && seat && !seat.escaped) {
          const extra = room.fee * data.mult;
          let bal = c.isDemo ? c.demoBal : db.prepare('SELECT balance FROM users WHERE id = ?').get(c.userId).balance;
          if(bal >= extra) {
            if(c.isDemo) { c.demoBal -= extra; ws.send(JSON.stringify({ type: 'UPDATE_BAL', bal: c.demoBal })); }
            else {
              db.transaction(() => {
                db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(extra, c.userId);
                ws.send(JSON.stringify({ type: 'UPDATE_BAL', bal: bal - extra }));
              })();
            }
            seat.bet += extra;
          } else ws.send(JSON.stringify({ type: 'ERROR', msg: 'BALANCE_LOW' }));
        }
      }
      else if (data.type === 'ESCAPE') {
        const room = rooms[c.roomId];
        const seat = room.seats[c.seatIndex];
        if (room.state === 'RUNNING' && seat && !seat.escaped) {
          seat.escaped = true; seat.win = seat.bet * room.multiplier;
          if(c.isDemo) { c.demoBal += seat.win; ws.send(JSON.stringify({ type: 'UPDATE_BAL', bal: c.demoBal })); }
        }
      }
    } catch(e) {}
  });
  ws.on('close', () => {
    const c = clients.get(ws);
    if (c && c.roomId && c.seatIndex !== -1) rooms[c.roomId].seats[c.seatIndex] = getBot(c);
    clients.delete(ws);
  });
});

// --- REST API ---
app.post('/api/register', (req, res) => {
  const { username, password } = req.body;
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) return res.status(400).json({ error: 'Username taken' });
  db.prepare('INSERT INTO users (username, password_hash) VALUES (?,?)').run(username, bcrypt.hashSync(password, 10));
  res.json({ success: true });
});
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (u && !u.is_frozen && bcrypt.compareSync(password, u.password_hash)) {
    res.json({ token: jwt.sign({ id: u.id, role: u.role }, JWT_SECRET) });
  } else res.status(401).json({ error: 'Invalid' });
});
app.get('/api/user/info', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  try {
    const dec = jwt.verify(token, JWT_SECRET);
    res.json(db.prepare('SELECT username, balance, profit FROM users WHERE id = ?').get(dec.id));
  } catch(e) { res.status(401).json({ error: 'Auth Error' }); }
});
app.post('/api/user/withdraw', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  try {
    const dec = jwt.verify(token, JWT_SECRET);
    const { amount, address } = req.body;
    if(!address || address.length < 20) return res.status(400).json({ error: 'Invalid TRC20 Address' });
    const u = db.prepare('SELECT profit FROM users WHERE id = ?').get(dec.id);
    if(u.profit < amount) return res.status(400).json({ error: 'Insufficient profit' });
    db.transaction(() => {
      db.prepare('UPDATE users SET profit = profit - ? WHERE id = ?').run(amount, dec.id);
      db.prepare('INSERT INTO withdrawals (user_id, amount, address) VALUES (?,?,?)').run(dec.id, amount, address);
    })();
    res.json({ success: true });
  } catch(e) { res.status(401).json({ error: 'Auth Error' }); }
});

// 预留支付接口 (后期接自动充值)
app.post('/api/webhook/payment-callback', (req, res) => {
  const { username, amount, secret } = req.body;
  if(secret !== 'YOUR_SECRET_KEY') return res.status(403).send('Forbidden');
  const u = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if(u) {
    db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(amount, u.id);
    res.json({ success: true });
  } else res.status(404).json({ error: 'User not found' });
});

// 后台 API
app.get('/api/admin/data', (req, res) => {
  const config = {};
  db.prepare('SELECT * FROM config').all().forEach(c => config[c.key] = c.value);
  res.json({ 
    users: db.prepare('SELECT id, username, balance, profit, is_frozen FROM users').all(),
    withdrawals: db.prepare('SELECT w.*, u.username FROM withdrawals w JOIN users u ON w.user_id = u.id ORDER BY w.id DESC').all(),
    config
  });
});
app.post('/api/admin/action', (req, res) => {
  const { action, userId, amount, wId, configKey, configValue } = req.body;
  if (action === 'freeze') db.prepare('UPDATE users SET is_frozen = 1 WHERE id = ?').run(userId);
  if (action === 'unfreeze') db.prepare('UPDATE users SET is_frozen = 0 WHERE id = ?').run(userId);
  if (action === 'add_balance') db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(amount, userId);
  if (action === 'approve_w') db.prepare('UPDATE withdrawals SET status = "approved" WHERE id = ?').run(wId);
  if (action === 'reject_w') {
    const w = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(wId);
    if(w) db.transaction(() => {
      db.prepare('UPDATE users SET profit = profit + ? WHERE id = ?').run(w.amount, w.user_id);
      db.prepare('UPDATE withdrawals SET status = "rejected" WHERE id = ?').run(wId);
    })();
  }
  if (action === 'save_config') db.prepare('UPDATE config SET value = ? WHERE key = ?').run(configValue, configKey);
  res.json({ success: true });
});

server.listen(3000, () => console.log('CASH OUT Server running on port 3000'));