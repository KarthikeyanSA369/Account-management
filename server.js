/* 
    BACKEND SERVER (Node.js + MySQL)
    Run: node server.js
*/

const express = require('express');
const path = require('path');
const cors = require('cors');
const bodyParser = require('body-parser');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');

// --- CONFIGURATION ---
const app = express();
const PORT = 3001; 
const JWT_SECRET = 'your_super_secret_production_key';

// MySQL Connection Pool
const pool = mysql.createPool({
    host: 'localhost',
    user: 'root',      
    password: 'karthi1', 
    database: 'account_app_db',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

// --- MIDDLEWARE ---
app.use(cors());
app.use(bodyParser.json());

// Helper to execute SQL queries
const query = async (sql, params) => {
    const [results] = await pool.execute(sql, params);
    return results;
};

// Helper for ID generation
const generateId = () => require('crypto').randomBytes(16).toString('hex');

// Auth Middleware
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.sendStatus(401);

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) return res.sendStatus(403);
        req.userId = user.id;
        next();
    });
};

// --- ROUTES ---

// Serve Static HTML
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// 1. Auth Routes
app.post('/api/signup', async (req, res) => {
    try {
        const { email, password, openingBalance } = req.body; // NEW: Accept openingBalance
        const passwordHash = await bcrypt.hash(password, 10);
        const userId = generateId();

        // Insert User with Opening Balance (Default to 0 if not provided)
        await query(
            'INSERT INTO users (id, email, password_hash, opening_balance) VALUES (?, ?, ?, ?)', 
            [userId, email, passwordHash, openingBalance || 0]
        );

        // Seed Default Categories
        const defaults = [
            { name: 'Salary', type: 'income' },
            { name: 'Borrowed Amount', type: 'income' },
            { name: 'Lottery', type: 'income' },
            { name: 'Personal', type: 'expense' },
            { name: 'Home', type: 'expense' },
            { name: 'Health', type: 'expense' },
            { name: 'Investment', type: 'expense' },
            { name: 'Loan Given', type: 'expense' }
        ];

        for (const cat of defaults) {
            await query(
                'INSERT INTO categories (id, user_id, name, type) VALUES (?, ?, ?, ?)', 
                [generateId(), userId, cat.name, cat.type]
            );
        }

        res.json({ message: 'User created' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        const users = await query('SELECT * FROM users WHERE email = ?', [email]);
        const user = users[0];

        if (!user) return res.status(400).json({ error: 'User not found' });

        const validPass = await bcrypt.compare(password, user.password_hash);
        if (!validPass) return res.status(403).json({ error: 'Invalid password' });

        const token = jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: '24h' });
        res.json({
            token,
            user: {
                id: user.id,
                email: user.email,
                openingBalance: user.opening_balance,
                hasSeenOpeningModal: true // Removed modal logic, always true effectively
            }
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.put('/api/user/opening-balance', authenticateToken, async (req, res) => {
    try {
        const { amount } = req.body;
        await query(
            'UPDATE users SET opening_balance = ?, has_seen_opening_modal = TRUE WHERE id = ?',
            [amount, req.userId]
        );
        res.json({ message: 'Updated' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// 2. Category Routes
app.get('/api/categories', authenticateToken, async (req, res) => {
    try { res.json(await query('SELECT * FROM categories WHERE user_id = ?', [req.userId])); } 
    catch (error) { res.status(500).json({ error: error.message }); }
});

app.post('/api/categories', authenticateToken, async (req, res) => {
    try { const { name, type } = req.body; const id = generateId(); await query('INSERT INTO categories (id, user_id, name, type) VALUES (?, ?, ?, ?)', [id, req.userId, name, type]); res.json({ id, name, type }); } 
    catch (error) { res.status(400).json({ error: error.message }); }
});

// 3. Transaction Routes
app.get('/api/transactions', authenticateToken, async (req, res) => {
    try {
        const { search, type, startDate, endDate } = req.query;
        let sql = 'SELECT * FROM transactions WHERE user_id = ?';
        const params = [req.userId];
        if (type && type !== 'all') { sql += ' AND type = ?'; params.push(type); }
        if (startDate) { sql += ' AND date >= ?'; params.push(startDate); }
        if (endDate) { sql += ' AND date <= ?'; params.push(endDate); }
        if (search) { sql += ` AND (description LIKE ? OR category_name LIKE ? OR CAST(amount AS CHAR) LIKE ? OR date LIKE ?)`; const searchPattern = `%${search}%`; params.push(searchPattern, searchPattern, searchPattern, searchPattern); }
        sql += ' ORDER BY date DESC';
        res.json(await query(sql, params));
    } catch (error) { res.status(500).json({ error: error.message }); }
});

app.post('/api/transactions', authenticateToken, async (req, res) => {
    try {
        const { date, type, amount, description, categoryId, categoryName, isCollected, isPaid } = req.body;
        const id = generateId();
        await query(`INSERT INTO transactions (id, user_id, type, amount, description, date, category_id, category_name, is_collected, is_paid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id, req.userId, type, amount, description, date, categoryId, categoryName, isCollected, isPaid]);
        res.json({ id });
    } catch (error) { res.status(400).json({ error: error.message }); }
});

app.put('/api/transactions/:id', authenticateToken, async (req, res) => {
    try {
        const { id } = req.params;
        const { categoryId, categoryName, amount, description, date } = req.body;
        if ((await query('SELECT id FROM transactions WHERE id = ? AND user_id = ?', [id, req.userId])).length === 0) return res.status(404).json({ error: 'Not found' });
        await query(`UPDATE transactions SET category_id = ?, category_name = ?, amount = ?, description = ?, date = ? WHERE id = ? AND user_id = ?`, [categoryId, categoryName, amount, description, date, id, req.userId]);
        res.json({ message: 'Updated' });
    } catch (error) { res.status(400).json({ error: error.message }); }
});

app.delete('/api/transactions/:id', authenticateToken, async (req, res) => {
    try {
        const { id } = req.params;
        await query('DELETE FROM transactions WHERE id = ? AND user_id = ?', [id, req.userId]);
        res.json({ message: 'Deleted' });
    } catch (error) { res.status(500).json({ error: error.message }); }
});

app.get('/api/dashboard/summary', authenticateToken, async (req, res) => {
    try {
        const users = await query('SELECT opening_balance FROM users WHERE id = ?', [req.userId]);
        const user = users[0];
        const transactions = await query('SELECT * FROM transactions WHERE user_id = ?', [req.userId]);
        let totalIncome = 0, totalExpense = 0;
        transactions.forEach(t => { if (t.type === 'income') totalIncome += parseFloat(t.amount); else totalExpense += parseFloat(t.amount); });
        res.json({ totalIncome, totalExpense, balance: parseFloat(user.opening_balance) + totalIncome - totalExpense, transactions });
    } catch (error) { res.status(500).json({ error: error.message }); }
});

app.put('/api/transactions/:id/settle', authenticateToken, async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const { id } = req.params;
        const { action } = req.body;
        const [originalRows] = await conn.query('SELECT * FROM transactions WHERE id = ? AND user_id = ? FOR UPDATE', [id, req.userId]);
        const originalTrx = originalRows[0];
        if (!originalTrx) throw new Error("Transaction not found");
        let newTrxData = {};
        if (action === 'collect') {
            if (originalTrx.category_name !== 'Loan Given') throw new Error("Invalid action");
            await conn.query('UPDATE transactions SET is_collected = TRUE WHERE id = ?', [id]);
            newTrxData = { id: generateId(), userId: req.userId, date: new Date().toISOString().split('T')[0], type: 'income', amount: originalTrx.amount, description: 'Loan Collected', categoryName: 'Loan Collected', isCollected: false, isPaid: false };
        } else if (action === 'pay') {
            if (originalTrx.category_name !== 'Borrowed Amount') throw new Error("Invalid action");
            await conn.query('UPDATE transactions SET is_paid = TRUE WHERE id = ?', [id]);
            newTrxData = { id: generateId(), userId: req.userId, date: new Date().toISOString().split('T')[0], type: 'expense', amount: originalTrx.amount, description: 'Repaid Amount – This amount was paid in return', categoryName: 'Repaid Amount', isCollected: false, isPaid: false };
        }
        await conn.query(`INSERT INTO transactions (id, user_id, type, amount, description, date, category_name, is_collected, is_paid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [newTrxData.id, newTrxData.userId, newTrxData.type, newTrxData.amount, newTrxData.description, newTrxData.date, newTrxData.categoryName, newTrxData.isCollected, newTrxData.isPaid]);
        await conn.commit();
        res.json({ message: 'Settled successfully' });
    } catch (error) {
        await conn.rollback();
        res.status(400).json({ error: error.message });
    } finally {
        conn.release();
    }
});

app.listen(PORT, () => { console.log(`Server running on http://localhost:${PORT}`); });