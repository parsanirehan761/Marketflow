import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

const seedProducts = [
  {
    name: "Alphonso Mangoes",
    category: "Fresh Produce",
    description: "Sweet, sun-ripened Ratnagiri Alphonso mangoes.",
    price: 24900,
    compareAt: 32900,
    stock: 28,
    emoji: "🥭",
    tone: "mango",
    badge: "Seasonal"
  },
  {
    name: "Farm Fresh Avocados",
    category: "Fresh Produce",
    description: "Creamy, perfectly ripe avocados from local farms.",
    price: 16900,
    compareAt: 19900,
    stock: 16,
    emoji: "🥑",
    tone: "avocado",
    badge: "Farm pick"
  },
  {
    name: "Organic Strawberries",
    category: "Fresh Produce",
    description: "A sweet little box of pesticide-free strawberries.",
    price: 12900,
    compareAt: 15900,
    stock: 21,
    emoji: "🍓",
    tone: "berry",
    badge: "Organic"
  },
  {
    name: "Country Sourdough",
    category: "Bakery",
    description: "Slow-fermented, crusty sourdough baked this morning.",
    price: 18900,
    compareAt: null,
    stock: 12,
    emoji: "🍞",
    tone: "bread",
    badge: "Baked today"
  },
  {
    name: "Creamy Oat Milk",
    category: "Dairy & Alternatives",
    description: "Barista-style oat milk with a naturally smooth finish.",
    price: 9900,
    compareAt: 11900,
    stock: 34,
    emoji: "🥛",
    tone: "oat",
    badge: "Plant based"
  },
  {
    name: "Wildflower Honey",
    category: "Pantry",
    description: "Raw, unfiltered honey gathered from wildflower blooms.",
    price: 21500,
    compareAt: null,
    stock: 19,
    emoji: "🍯",
    tone: "honey",
    badge: "Small batch"
  },
  {
    name: "Heirloom Tomatoes",
    category: "Fresh Produce",
    description: "Colorful, juicy heirloom tomatoes picked at their best.",
    price: 8900,
    compareAt: null,
    stock: 26,
    emoji: "🍅",
    tone: "tomato",
    badge: "Local"
  },
  {
    name: "Garden Green Mix",
    category: "Fresh Produce",
    description: "A crisp mix of baby spinach, arugula and tender greens.",
    price: 7900,
    compareAt: 9900,
    stock: 31,
    emoji: "🥬",
    tone: "greens",
    badge: "Ready to eat"
  },
  {
    name: "Stone-ground Almond Butter",
    category: "Pantry",
    description: "Just roasted almonds. No added sugar, salt or oils.",
    price: 27900,
    compareAt: null,
    stock: 14,
    emoji: "🥜",
    tone: "almond",
    badge: "No additives"
  },
  {
    name: "Free-range Brown Eggs",
    category: "Dairy & Alternatives",
    description: "A dozen wholesome eggs from free-range hens.",
    price: 13900,
    compareAt: 15900,
    stock: 18,
    emoji: "🥚",
    tone: "eggs",
    badge: "Free range"
  },
  {
    name: "Dark Chocolate Bites",
    category: "Pantry",
    description: "Rich 70% dark chocolate for your well-earned pause.",
    price: 11900,
    compareAt: null,
    stock: 25,
    emoji: "🍫",
    tone: "chocolate",
    badge: null
  },
  {
    name: "Pink Lady Apples",
    category: "Fresh Produce",
    description: "Crisp, sweet-tart apples with an irresistible crunch.",
    price: 15900,
    compareAt: 18900,
    stock: 23,
    emoji: "🍎",
    tone: "apple",
    badge: "Customer fave"
  }
];

export function createDatabase(databasePath = process.env.DATABASE_PATH ?? "./data/marketflow.sqlite") {
  if (databasePath !== ":memory:") {
    mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
  }

  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL COLLATE NOCASE UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      audience TEXT NOT NULL CHECK (audience IN ('customer', 'admin', 'seller', 'delivery')),
      status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'PENDING', 'DISABLED')),
      mfa_secret TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_login_at TEXT,
      CHECK (audience = 'admin' OR mfa_secret IS NULL)
    );
    CREATE INDEX IF NOT EXISTS idx_users_audience_status ON users(audience, status);
    CREATE TABLE IF NOT EXISTS seller_profiles (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      business_name TEXT NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (verification_status IN ('PENDING', 'APPROVED', 'REJECTED'))
    );
    CREATE TABLE IF NOT EXISTS delivery_profiles (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      phone TEXT NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (verification_status IN ('PENDING', 'APPROVED', 'REJECTED'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      audience TEXT NOT NULL CHECK (audience IN ('customer', 'admin', 'seller', 'delivery')),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, audience);
    CREATE TABLE IF NOT EXISTS login_failures (
      identifier_hash TEXT PRIMARY KEY,
      failures INTEGER NOT NULL CHECK (failures > 0),
      window_started_at TEXT NOT NULL,
      locked_until TEXT
    );
    CREATE TABLE IF NOT EXISTS auth_audit_events (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      audience TEXT NOT NULL,
      event_type TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      price_in_paise INTEGER NOT NULL CHECK (price_in_paise >= 0),
      compare_at_price_in_paise INTEGER CHECK (compare_at_price_in_paise IS NULL OR compare_at_price_in_paise >= 0),
      emoji TEXT NOT NULL,
      tone TEXT NOT NULL,
      badge TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
    CREATE TABLE IF NOT EXISTS inventory (
      product_id TEXT PRIMARY KEY REFERENCES products(id),
      available_quantity INTEGER NOT NULL CHECK (available_quantity >= 0),
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS carts (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS cart_items (
      cart_id TEXT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 10),
      PRIMARY KEY (cart_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      order_number TEXT NOT NULL UNIQUE,
      request_key TEXT NOT NULL UNIQUE,
      request_fingerprint TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      address_json TEXT NOT NULL,
      subtotal_in_paise INTEGER NOT NULL CHECK (subtotal_in_paise >= 0),
      shipping_in_paise INTEGER NOT NULL CHECK (shipping_in_paise >= 0),
      discount_in_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_in_paise >= 0),
      total_in_paise INTEGER NOT NULL CHECK (total_in_paise >= 0),
      status TEXT NOT NULL,
      payment_method TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      product_name TEXT NOT NULL,
      sku TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_in_paise INTEGER NOT NULL CHECK (unit_price_in_paise >= 0)
    );
    CREATE TABLE IF NOT EXISTS stock_movements (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id),
      order_id TEXT REFERENCES orders(id),
      movement_type TEXT NOT NULL,
      quantity_delta INTEGER NOT NULL CHECK (quantity_delta <> 0),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id, created_at DESC);
  `);

  const count = db.prepare("SELECT COUNT(*) AS count FROM products").get().count;
  if (count === 0) {
    const insertProduct = db.prepare(`
      INSERT INTO products (id, sku, name, category, description, price_in_paise, compare_at_price_in_paise, emoji, tone, badge)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertInventory = db.prepare("INSERT INTO inventory (product_id, available_quantity) VALUES (?, ?)");
    db.exec("BEGIN");
    try {
      for (const product of seedProducts) {
        const id = randomUUID();
        insertProduct.run(
          id,
          `MF-${String(seedProducts.indexOf(product) + 1).padStart(4, "0")}`,
          product.name,
          product.category,
          product.description,
          product.price,
          product.compareAt,
          product.emoji,
          product.tone,
          product.badge
        );
        insertInventory.run(id, product.stock);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
  }

  return db;
}
