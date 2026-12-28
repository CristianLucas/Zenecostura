CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE,
  customer TEXT NOT NULL CHECK (length(customer) BETWEEN 1 AND 100),
  service TEXT NOT NULL CHECK (length(service) BETWEEN 1 AND 240),
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'recebido' CHECK (status IN ('recebido', 'em_andamento', 'entregue')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX orders_due_date ON orders (due_date, id);
