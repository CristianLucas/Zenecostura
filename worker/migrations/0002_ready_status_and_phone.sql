-- O SQLite não altera um CHECK existente, então a tabela é recriada com os mesmos pedidos.
CREATE TABLE orders_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE,
  customer TEXT NOT NULL CHECK (length(customer) BETWEEN 1 AND 100),
  service TEXT NOT NULL CHECK (length(service) BETWEEN 1 AND 240),
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'recebido' CHECK (status IN ('recebido', 'em_andamento', 'pronto', 'entregue')),
  phone TEXT CHECK (phone IS NULL OR (length(phone) BETWEEN 8 AND 15 AND phone NOT GLOB '*[^0-9]*')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO orders_new (id, request_id, customer, service, due_date, status, created_at, updated_at)
SELECT id, request_id, customer, service, due_date, status, created_at, updated_at FROM orders;

DROP TABLE orders;

ALTER TABLE orders_new RENAME TO orders;

CREATE INDEX orders_due_date ON orders (due_date, id);
