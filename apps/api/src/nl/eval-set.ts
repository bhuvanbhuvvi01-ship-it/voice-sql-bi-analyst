/**
 * NL→SQL evaluation set for the seeded retail database. Each question has a hand-written
 * reference query; a case passes when the generated SQL (after the guard) returns the same rows.
 * `ordered` cases compare row order too (rankings, time series, LIMITs).
 */
export interface EvalCase {
  question: string;
  expected: string;
  ordered?: boolean;
  tags: string[];
}

const ITEM_REVENUE = 'oi.quantity * oi.unit_price * (1 - oi.discount)';

export const EVAL_SET: EvalCase[] = [
  // ---- single values ----
  { question: 'total revenue in 2025', tags: ['kpi', 'time'], expected: `SELECT SUM(total_amount) FROM retail.orders WHERE order_date >= '2025-01-01' AND order_date < '2026-01-01'` },
  { question: 'How many customers are in India?', tags: ['count', 'value-filter'], expected: `SELECT COUNT(*) FROM retail.customers WHERE country = 'India'` },
  { question: 'how many orders did we get last month', tags: ['count', 'relative-time'], expected: `SELECT COUNT(*) FROM retail.orders WHERE order_date >= date_trunc('month', CURRENT_DATE) - INTERVAL '1 month' AND order_date < date_trunc('month', CURRENT_DATE)` },
  { question: 'what is the average order value', tags: ['avg', 'measure'], expected: `SELECT AVG(total_amount) FROM retail.orders` },
  { question: 'how many orders were cancelled in 2025', tags: ['count', 'value-filter', 'time'], expected: `SELECT COUNT(*) FROM retail.orders WHERE status = 'cancelled' AND order_date BETWEEN '2025-01-01' AND '2025-12-31'` },
  { question: 'revenue from Europe this year', tags: ['join', 'value-filter', 'relative-time'], expected: `SELECT SUM(o.total_amount) FROM retail.orders o JOIN retail.customers c ON c.customer_id = o.customer_id JOIN retail.regions r ON r.region_id = c.region_id WHERE r.name = 'Europe' AND o.order_date >= date_trunc('year', CURRENT_DATE)` },
  { question: 'how many customers signed up in 2025', tags: ['count', 'date-column'], expected: `SELECT COUNT(*) FROM retail.customers WHERE EXTRACT(YEAR FROM signup_date) = 2025` },
  { question: 'what is the highest order value', tags: ['max'], expected: `SELECT MAX(total_amount) FROM retail.orders` },
  { question: 'total units sold for electronics in q1 2025', tags: ['join', 'quarter', 'measure'], expected: `SELECT SUM(oi.quantity) FROM retail.order_items oi JOIN retail.orders o ON o.order_id = oi.order_id JOIN retail.products p ON p.product_id = oi.product_id JOIN retail.categories c ON c.category_id = p.category_id WHERE c.name = 'Electronics' AND o.order_date >= '2025-01-01' AND o.order_date < '2025-04-01'` },
  { question: 'how many unique customers placed orders in the last 90 days', tags: ['count-distinct', 'relative-time'], expected: `SELECT COUNT(DISTINCT customer_id) FROM retail.orders WHERE order_date >= CURRENT_DATE - 90` },
  { question: 'average number of orders per customer', tags: ['nested'], expected: `SELECT AVG(n) FROM (SELECT customer_id, COUNT(*) AS n FROM retail.orders GROUP BY customer_id) t` },
  { question: 'revenue in march 2025', tags: ['month'], expected: `SELECT SUM(total_amount) FROM retail.orders WHERE to_char(order_date, 'YYYY-MM') = '2025-03'` },
  { question: 'what percentage of orders were cancelled', tags: ['share'], expected: `SELECT 100.0 * SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) / COUNT(*) FROM retail.orders` },
  { question: 'How many customers do we have?', tags: ['count'], expected: `SELECT COUNT(*) FROM retail.customers` },

  // ---- grouped by category ----
  { question: 'orders by channel', tags: ['group'], expected: `SELECT channel, COUNT(*) FROM retail.orders GROUP BY channel` },
  { question: 'average order value by country', tags: ['group', 'join'], expected: `SELECT c.country, AVG(o.total_amount) FROM retail.orders o JOIN retail.customers c USING (customer_id) GROUP BY c.country` },
  { question: 'revenue by category last 90 days', tags: ['group', 'fan-out-safe', 'relative-time'], expected: `SELECT cat.name, SUM(${ITEM_REVENUE}) FROM retail.order_items oi JOIN retail.orders o ON o.order_id = oi.order_id JOIN retail.products p ON p.product_id = oi.product_id JOIN retail.categories cat ON cat.category_id = p.category_id WHERE o.order_date >= CURRENT_DATE - 90 GROUP BY cat.name` },
  { question: 'revenue by region and channel', tags: ['group', 'multi-dim'], expected: `SELECT r.name, o.channel, SUM(o.total_amount) FROM retail.orders o JOIN retail.customers c ON c.customer_id = o.customer_id JOIN retail.regions r ON r.region_id = c.region_id GROUP BY r.name, o.channel` },
  { question: 'number of customers by segment', tags: ['group', 'count'], expected: `SELECT segment, COUNT(*) FROM retail.customers GROUP BY segment` },
  { question: 'profit by category in 2025', tags: ['group', 'measure', 'time'], expected: `SELECT cat.name, SUM(oi.quantity * (oi.unit_price * (1 - oi.discount) - p.cost)) FROM retail.order_items oi JOIN retail.orders o ON o.order_id = oi.order_id JOIN retail.products p ON p.product_id = oi.product_id JOIN retail.categories cat ON cat.category_id = p.category_id WHERE o.order_date >= '2025-01-01' AND o.order_date < '2026-01-01' GROUP BY cat.name` },
  { question: 'revenue by country where country is United States or Canada', tags: ['group', 'in-filter'], expected: `SELECT c.country, SUM(o.total_amount) FROM retail.orders o JOIN retail.customers c USING (customer_id) WHERE c.country IN ('United States', 'Canada') GROUP BY c.country` },
  { question: 'sales target by region in 2025', tags: ['group', 'measure'], expected: `SELECT r.name, SUM(t.target_amount) FROM retail.sales_targets t JOIN retail.regions r USING (region_id) WHERE t.month >= '2025-01-01' AND t.month < '2026-01-01' GROUP BY r.name` },
  { question: 'how many products are in each category', tags: ['group', 'count'], expected: `SELECT c.name, COUNT(*) FROM retail.products p JOIN retail.categories c USING (category_id) GROUP BY c.name` },
  { question: 'count of orders by status', tags: ['group', 'count'], expected: `SELECT status, COUNT(*) FROM retail.orders GROUP BY status` },
  { question: 'average order value by channel in 2025', tags: ['group', 'avg', 'time'], expected: `SELECT channel, AVG(total_amount) FROM retail.orders WHERE order_date >= '2025-01-01' AND order_date < '2026-01-01' GROUP BY channel` },
  { question: 'reveneu by catagory', tags: ['speech-typo', 'fuzzy'], expected: `SELECT cat.name, SUM(${ITEM_REVENUE}) FROM retail.order_items oi JOIN retail.products p ON p.product_id = oi.product_id JOIN retail.categories cat ON cat.category_id = p.category_id GROUP BY cat.name` },
  { question: 'customers who spent more than 5000', tags: ['having', 'measure'], expected: `SELECT c.full_name, SUM(o.total_amount) FROM retail.orders o JOIN retail.customers c USING (customer_id) GROUP BY c.customer_id, c.full_name HAVING SUM(o.total_amount) > 5000` },
  { question: 'which customers have more than 20 orders', tags: ['having', 'count'], expected: `SELECT c.full_name, COUNT(*) FROM retail.orders o JOIN retail.customers c USING (customer_id) GROUP BY c.customer_id, c.full_name HAVING COUNT(*) > 20` },

  // ---- rankings ----
  { question: 'top 5 products by revenue', ordered: true, tags: ['top-n', 'fan-out-safe'], expected: `SELECT p.name, SUM(${ITEM_REVENUE}) AS rev FROM retail.order_items oi JOIN retail.products p ON p.product_id = oi.product_id GROUP BY p.name ORDER BY rev DESC LIMIT 5` },
  { question: 'Which region has the highest revenue?', ordered: true, tags: ['superlative', 'join'], expected: `SELECT r.name, SUM(o.total_amount) AS rev FROM retail.orders o JOIN retail.customers c ON c.customer_id = o.customer_id JOIN retail.regions r ON r.region_id = c.region_id GROUP BY r.name ORDER BY rev DESC LIMIT 1` },
  { question: 'top 3 categories by units sold', ordered: true, tags: ['top-n', 'measure'], expected: `SELECT c.name, SUM(oi.quantity) AS u FROM retail.order_items oi JOIN retail.products p USING (product_id) JOIN retail.categories c USING (category_id) GROUP BY c.name ORDER BY u DESC, c.name LIMIT 3` },
  { question: 'which product sold the most units', ordered: true, tags: ['superlative', 'measure'], expected: `SELECT p.name, SUM(oi.quantity) AS u FROM retail.order_items oi JOIN retail.products p USING (product_id) GROUP BY p.name ORDER BY u DESC, p.name LIMIT 1` },
  { question: 'which category has the lowest revenue', ordered: true, tags: ['superlative', 'asc'], expected: `SELECT c.name, SUM(${ITEM_REVENUE}) AS rev FROM retail.order_items oi JOIN retail.products p ON p.product_id = oi.product_id JOIN retail.categories c ON c.category_id = p.category_id GROUP BY c.name ORDER BY rev ASC LIMIT 1` },
  { question: 'top 10 customers by revenue', ordered: true, tags: ['top-n'], expected: `SELECT c.full_name, SUM(o.total_amount) AS rev FROM retail.orders o JOIN retail.customers c USING (customer_id) GROUP BY c.customer_id, c.full_name ORDER BY rev DESC, c.full_name LIMIT 10` },
  { question: 'what are the 5 cheapest products', ordered: true, tags: ['adjective', 'list'], expected: `SELECT product_id, sku, name, unit_price, cost FROM retail.products ORDER BY unit_price, product_id LIMIT 5` },
  { question: 'which city has the most customers', ordered: true, tags: ['superlative', 'count'], expected: `SELECT city, COUNT(*) AS n FROM retail.customers GROUP BY city ORDER BY n DESC, city LIMIT 1` },
  { question: 'top selling products this month', ordered: true, tags: ['superlative', 'measure-phrase'], expected: `SELECT p.name, SUM(oi.quantity) AS u FROM retail.order_items oi JOIN retail.orders o USING (order_id) JOIN retail.products p USING (product_id) WHERE o.order_date >= date_trunc('month', CURRENT_DATE) GROUP BY p.name ORDER BY u DESC, p.name LIMIT 10` },
  { question: 'best performing region last quarter', ordered: true, tags: ['superlative', 'relative-time'], expected: `SELECT r.name, SUM(o.total_amount) AS rev FROM retail.orders o JOIN retail.customers c USING (customer_id) JOIN retail.regions r USING (region_id) WHERE o.order_date >= date_trunc('quarter', CURRENT_DATE) - INTERVAL '3 months' AND o.order_date < date_trunc('quarter', CURRENT_DATE) GROUP BY r.name ORDER BY rev DESC LIMIT 1` },
  { question: 'which month had the highest revenue in 2025', ordered: true, tags: ['superlative', 'time-grain'], expected: `SELECT date_trunc('month', order_date)::date AS m, SUM(total_amount) AS rev FROM retail.orders WHERE order_date >= '2025-01-01' AND order_date < '2026-01-01' GROUP BY m ORDER BY rev DESC LIMIT 1` },

  // ---- time series ----
  { question: 'revenue by month in 2025', ordered: true, tags: ['time-grain', 'time'], expected: `SELECT date_trunc('month', order_date)::date AS m, SUM(total_amount) FROM retail.orders WHERE order_date >= '2025-01-01' AND order_date < '2026-01-01' GROUP BY m ORDER BY m` },
  { question: 'monthly revenue trend', ordered: true, tags: ['time-grain'], expected: `SELECT date_trunc('month', order_date)::date AS m, SUM(total_amount) FROM retail.orders GROUP BY m ORDER BY m` },
  { question: 'weekly orders in the last 8 weeks', ordered: true, tags: ['time-grain', 'relative-time'], expected: `SELECT date_trunc('week', order_date)::date AS w, COUNT(*) FROM retail.orders WHERE order_date >= CURRENT_DATE - 56 GROUP BY w ORDER BY w` },
  { question: 'new customers per month', ordered: true, tags: ['time-grain', 'date-column'], expected: `SELECT date_trunc('month', signup_date)::date AS m, COUNT(*) FROM retail.customers GROUP BY m ORDER BY m` },
  { question: 'revenue excluding cancelled orders by month this year', ordered: true, tags: ['negation', 'time-grain'], expected: `SELECT date_trunc('month', order_date)::date AS m, SUM(total_amount) FROM retail.orders WHERE status <> 'cancelled' AND order_date >= date_trunc('year', CURRENT_DATE) GROUP BY m ORDER BY m` },
  { question: 'revenue for the store channel by quarter', ordered: true, tags: ['time-grain', 'value-filter'], expected: `SELECT date_trunc('quarter', order_date)::date AS q, SUM(total_amount) FROM retail.orders WHERE channel = 'store' GROUP BY q ORDER BY q` },
  { question: 'daily revenue last 2 weeks', ordered: true, tags: ['time-grain', 'relative-time'], expected: `SELECT order_date, SUM(total_amount) FROM retail.orders WHERE order_date >= CURRENT_DATE - 14 GROUP BY order_date ORDER BY order_date` },
  { question: 'revenue buy month', ordered: true, tags: ['speech-slip'], expected: `SELECT date_trunc('month', order_date)::date AS m, SUM(total_amount) FROM retail.orders GROUP BY m ORDER BY m` },
  { question: 'revenue on mobile vs online by month', ordered: true, tags: ['versus', 'series'], expected: `SELECT channel, date_trunc('month', order_date)::date AS m, SUM(total_amount) FROM retail.orders WHERE channel IN ('mobile', 'online') GROUP BY channel, m ORDER BY m, channel` },
  { question: 'gross profit by month last year', ordered: true, tags: ['measure', 'relative-time'], expected: `SELECT date_trunc('month', o.order_date)::date AS m, SUM(oi.quantity * (oi.unit_price * (1 - oi.discount) - p.cost)) FROM retail.order_items oi JOIN retail.orders o USING (order_id) JOIN retail.products p USING (product_id) WHERE EXTRACT(YEAR FROM o.order_date) = EXTRACT(YEAR FROM CURRENT_DATE) - 1 GROUP BY m ORDER BY m` },
  { question: 'Show me sales by product category for Germany', tags: ['join', 'value-filter', 'fan-out-safe'], expected: `SELECT cat.name, SUM(${ITEM_REVENUE}) FROM retail.order_items oi JOIN retail.orders o ON o.order_id = oi.order_id JOIN retail.customers c ON c.customer_id = o.customer_id JOIN retail.products p ON p.product_id = oi.product_id JOIN retail.categories cat ON cat.category_id = p.category_id WHERE c.country = 'Germany' GROUP BY cat.name` },

  // ---- listings ----
  { question: 'list the 10 most recent orders', ordered: true, tags: ['list', 'adjective'], expected: `SELECT order_id, order_date, customer_id, status, channel, total_amount FROM retail.orders ORDER BY order_date DESC, order_id LIMIT 10` },
  { question: 'show customers in India', ordered: true, tags: ['list', 'value-filter'], expected: `SELECT customer_id, full_name, email, city, country, segment, signup_date FROM retail.customers WHERE country = 'India' ORDER BY customer_id LIMIT 100` },
  { question: 'orders over $500 last 30 days', ordered: true, tags: ['list', 'comparison'], expected: `SELECT order_id, order_date, customer_id, status, channel, total_amount FROM retail.orders WHERE total_amount > 500 AND order_date >= CURRENT_DATE - 30 ORDER BY order_id LIMIT 100` },
  { question: 'orders between 100 and 200', ordered: true, tags: ['list', 'between'], expected: `SELECT order_id, order_date, customer_id, status, channel, total_amount FROM retail.orders WHERE total_amount >= 100 AND total_amount <= 200 ORDER BY order_id LIMIT 100` },
  { question: 'what countries do we have customers in', ordered: true, tags: ['distinct'], expected: `SELECT DISTINCT country FROM retail.customers ORDER BY country` },
  { question: 'list products in the books category', ordered: true, tags: ['list', 'join-filter'], expected: `SELECT p.product_id, p.sku, p.name, p.unit_price, p.cost FROM retail.products p JOIN retail.categories c USING (category_id) WHERE c.name = 'Books' ORDER BY p.product_id` },
  { question: 'show orders from customers in Japan', ordered: true, tags: ['list', 'join-filter'], expected: `SELECT o.order_id, o.order_date, o.customer_id, o.status, o.channel, o.total_amount FROM retail.orders o JOIN retail.customers c USING (customer_id) WHERE c.country = 'Japan' ORDER BY o.order_id LIMIT 100` },
  { question: 'customers named "Smith"', ordered: true, tags: ['list', 'quoted-text'], expected: `SELECT customer_id, full_name, email, city, country, segment, signup_date FROM retail.customers WHERE full_name LIKE '%Smith%' ORDER BY customer_id LIMIT 100` },
  { question: 'which products have a price above 200', ordered: true, tags: ['list', 'comparison'], expected: `SELECT product_id, sku, name, unit_price, cost FROM retail.products WHERE unit_price > 200 ORDER BY product_id` },
  { question: 'list customers who signed up last month', ordered: true, tags: ['list', 'date-column'], expected: `SELECT customer_id, full_name, email, city, country, segment, signup_date FROM retail.customers WHERE signup_date >= date_trunc('month', CURRENT_DATE) - INTERVAL '1 month' AND signup_date < date_trunc('month', CURRENT_DATE) ORDER BY customer_id LIMIT 100` },
];
