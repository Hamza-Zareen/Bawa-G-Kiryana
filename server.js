const express = require('express');
const mysql = require('mysql2/promise');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// MySQL Connection Pool
const db = mysql.createPool({
    host: 'localhost',
    user: 'root',
    password: '!@#Hamza123', // <-- Put your MySQL password here
    database: 'kiryana_pos',
    waitForConnections: true,
    connectionLimit: 10
});

// 1. Get all products
app.get('/api/products', async (req, res) => {
    const [rows] = await db.query('SELECT * FROM products ORDER BY name ASC');
    res.json(rows);
});

// 2. Add or update product
app.post('/api/products', async (req, res) => {
    const { id, barcode, name, unit, cost_price, selling_price, stock_qty } = req.body;
    if (id) {
        await db.query(
            'UPDATE products SET barcode=?, name=?, unit=?, cost_price=?, selling_price=?, stock_qty=? WHERE id=?',
            [barcode || null, name, unit, cost_price, selling_price, stock_qty, id]
        );
        res.json({ success: true, id });
    } else {
        const [result] = await db.query(
            'INSERT INTO products (barcode, name, unit, cost_price, selling_price, stock_qty) VALUES (?, ?, ?, ?, ?, ?)',
            [barcode || null, name, unit, cost_price, selling_price, stock_qty]
        );
        res.json({ success: true, id: result.insertId });
    }
});

// 3. Delete product
app.delete('/api/products/:id', async (req, res) => {
    await db.query('DELETE FROM products WHERE id = ?', [req.params.id]);
    res.json({ success: true });
});

// 4. Get all customers (Udhaar Khata)
app.get('/api/customers', async (req, res) => {
    const [rows] = await db.query('SELECT * FROM customers ORDER BY name ASC');
    res.json(rows);
});

// 5. Add customer
app.post('/api/customers', async (req, res) => {
    const { name, phone, balance = 0 } = req.body;
    const [result] = await db.query(
        'INSERT INTO customers (name, phone, balance) VALUES (?, ?, ?)',
        [name, phone, balance]
    );
    res.json({ success: true, id: result.insertId });
});

// 6. Receive Udhaar Payment
app.post('/api/customers/:id/pay', async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const { amount } = req.body;
        const customerId = req.params.id;

        await conn.query('INSERT INTO udhaar_payments (customer_id, amount) VALUES (?, ?)', [customerId, amount]);
        await conn.query('UPDATE customers SET balance = balance - ? WHERE id = ?', [amount, customerId]);

        await conn.commit();
        res.json({ success: true });
    } catch (err) {
        await conn.rollback();
        res.status(500).json({ error: err.message });
    } finally {
        conn.release();
    }
});

// 7. Complete Sale (Atomic Transaction: saves sale, deducts stock, updates udhaar)
app.post('/api/sales', async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const { customer_id, total_amount, amount_paid, payment_type, items } = req.body;

        const [saleResult] = await conn.query(
            'INSERT INTO sales (customer_id, total_amount, amount_paid, payment_type) VALUES (?, ?, ?, ?)',
            [customer_id || null, total_amount, amount_paid, payment_type]
        );
        const saleId = saleResult.insertId;

        for (const item of items) {
            await conn.query(
                'INSERT INTO sale_items (sale_id, product_id, qty, price_at_sale) VALUES (?, ?, ?, ?)',
                [saleId, item.product_id, item.qty, item.price_at_sale]
            );
            await conn.query(
                'UPDATE products SET stock_qty = stock_qty - ? WHERE id = ?',
                [item.qty, item.product_id]
            );
        }

        // If underpaid & customer selected, add remaining amount to Udhaar
        const remaining = total_amount - amount_paid;
        if (customer_id && remaining > 0) {
            await conn.query(
                'UPDATE customers SET balance = balance + ? WHERE id = ?',
                [remaining, customer_id]
            );
        }

        await conn.commit();
        res.json({ success: true, sale_id: saleId });
    } catch (err) {
        await conn.rollback();
        res.status(500).json({ error: err.message });
    } finally {
        conn.release();
    }
});

// 8. Daily Report (pass ?date=YYYY-MM-DD)
app.get('/api/reports/daily', async (req, res) => {
    const date = req.query.date || new Date().toISOString().split('T')[0];

    const [[salesSummary]] = await db.query(
        `SELECT 
            COALESCE(SUM(total_amount), 0) AS total_sales,
            COALESCE(SUM(CASE WHEN payment_type='cash' THEN amount_paid ELSE 0 END), 0) AS cash_in_drawer,
            COALESCE(SUM(CASE WHEN payment_type='digital' THEN amount_paid ELSE 0 END), 0) AS digital_sales,
            COALESCE(SUM(total_amount - amount_paid), 0) AS udhaar_given
         FROM sales WHERE DATE(created_at) = ?`,
        [date]
    );

    const [[udhaarRecovered]] = await db.query(
        `SELECT COALESCE(SUM(amount), 0) AS total_recovered FROM udhaar_payments WHERE DATE(paid_at) = ?`,
        [date]
    );

    res.json({ date, ...salesSummary, udhaar_recovered: udhaarRecovered.total_recovered });
});

app.listen(3000, () => {
    console.log('Kiryana POS running at http://localhost:3000');
});