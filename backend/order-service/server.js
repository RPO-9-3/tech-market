const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");

const port = Number(process.env.ORDER_PORT || 8082);
const catalogUrl = (process.env.CATALOG_SERVICE_URL || "http://127.0.0.1:8081").replace(/\/$/, "");
const dataDirectory = path.join(__dirname, "data");
const ordersFile = path.join(dataDirectory, "orders.json");
const supportRequestsFile = path.join(dataDirectory, "support-requests.json");
const usersFile = path.join(dataDirectory, "users.json");
const adminKeyFile = path.join(dataDirectory, "admin-key.txt");
const maximumRequestBytes = 24 * 1024;
const sessionCookieName = "techmarket_session";
const adminCookieName = "techmarket_admin";
const sessionLifetimeSeconds = 7 * 24 * 60 * 60;
const sessionLifetimeMs = sessionLifetimeSeconds * 1000;
const maximumOrdersPerDay = 5;
const maximumActiveOrders = 3;
const activeOrderStatuses = new Set(["Ожидает подтверждения", "Подтверждён", "В обработке"]);
const orderStatusTransitions = {
  "Ожидает подтверждения": ["Подтверждён", "Отменён"],
  "Подтверждён": ["В обработке", "Отменён"],
  "В обработке": ["Выполнен", "Отменён"],
  "Выполнен": [],
  "Отменён": []
};
const sessions = new Map();
const rateLimitBuckets = new Map();
let adminSecret = "";

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function normalizeRussianPhone(value) {
  if (typeof value !== "string") {
    return "";
  }
  const input = value.trim();
  if (!input || !/^[+()\d\s-]+$/.test(input)) {
    return "";
  }
  const compact = input.replace(/[()\s-]/g, "");
  if (!/^(?:\+?7|8)?[3-9]\d{9}$/.test(compact)) {
    return "";
  }

  const digits = input.replace(/\D/g, "");
  const nationalNumber = digits.length === 11 && (digits.startsWith("7") || digits.startsWith("8"))
    ? digits.slice(1)
    : digits.length === 10
      ? digits
      : "";

  return /^[3-9]\d{9}$/.test(nationalNumber) ? `+7${nationalNumber}` : "";
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    createdAt: user.createdAt
  };
}

function publicOrder(order) {
  const { userId, ...visibleOrder } = order;
  if (Array.isArray(visibleOrder.items)) {
    visibleOrder.items = visibleOrder.items.map(({ stockLimit, ...item }) => item);
  }
  return visibleOrder;
}

function getClientAddress(request) {
  const remoteAddress = request.socket.remoteAddress || "unknown";
  const forwardedAddress = String(request.headers["x-forwarded-for"] || "")
    .split(",")[0]
    .trim();
  const proxyIsLocal = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remoteAddress);
  return proxyIsLocal && forwardedAddress ? forwardedAddress : remoteAddress;
}

function enforceRateLimit(request, action, limit, windowMs) {
  const now = Date.now();
  for (const [key, bucket] of rateLimitBuckets) {
    if (bucket.resetAt <= now) {
      rateLimitBuckets.delete(key);
    }
  }

  const key = `${action}:${getClientAddress(request)}`;
  const bucket = rateLimitBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  if (bucket.count >= limit) {
    throw new ApiError(429, "RATE_LIMITED", "Слишком много попыток. Подождите и повторите позже.");
  }
  bucket.count += 1;
}

function hashSessionToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function readCookie(request, name) {
  const cookies = String(request.headers.cookie || "").split(";");
  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator < 0 || cookie.slice(0, separator).trim() !== name) {
      continue;
    }
    return cookie.slice(separator + 1).trim();
  }
  return "";
}

function createSession(userId, role = "user") {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(hashSessionToken(token), {
    userId,
    role,
    expiresAt: Date.now() + sessionLifetimeMs
  });
  return token;
}

function sessionCookie(token, maxAge = sessionLifetimeSeconds, cookieName = sessionCookieName) {
  const secure = process.env.SESSION_COOKIE_SECURE === "true" ? "; Secure" : "";
  return `${cookieName}=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

async function getSession(request, cookieName) {
  const token = readCookie(request, cookieName);
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    return null;
  }

  const tokenHash = hashSessionToken(token);
  const session = sessions.get(tokenHash);
  if (!session || session.expiresAt <= Date.now()) {
    sessions.delete(tokenHash);
    return null;
  }
  return session;
}

async function getRequestUser(request) {
  const session = await getSession(request, sessionCookieName);
  if (!session || session.role !== "user") {
    return null;
  }
  const users = await loadUsers();
  const user = users.find((entry) => entry.id === session.userId);
  return user || null;
}

async function getRequestAdmin(request) {
  const session = await getSession(request, adminCookieName);
  return Boolean(session && session.role === "admin");
}

async function requireUser(request) {
  const user = await getRequestUser(request);
  if (!user) {
    throw new ApiError(401, "AUTH_REQUIRED", "Войдите в аккаунт, чтобы продолжить.");
  }
  return user;
}

async function requireAdmin(request) {
  if (!await getRequestAdmin(request)) {
    throw new ApiError(401, "ADMIN_AUTH_REQUIRED", "Войдите в режим оператора.");
  }
}
function sendJson(response, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders
  });
  response.end(body);
}

function sendEmpty(response, status) {
  response.writeHead(status, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  response.end();
}

async function readJsonBody(request) {
  const chunks = [];
  let bytesRead = 0;

  for await (const chunk of request) {
    bytesRead += chunk.length;
    if (bytesRead > maximumRequestBytes) {
      throw new ApiError(413, "REQUEST_TOO_LARGE", "Запрос слишком большой.");
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Не удалось прочитать данные заказа.");
  }
}

async function loadOrders() {
  try {
    const content = await fs.readFile(ordersFile, "utf8");
    const orders = JSON.parse(content);
    if (!Array.isArray(orders)) {
      return [];
    }
    return orders.map((order) => order && order.status === "Заявка получена"
      ? {
        ...order,
        country: order.country || "Россия",
        city: order.city || "Саратов",
        paymentMethod: order.paymentMethod || "cash_on_receipt",
        paymentStatus: order.paymentStatus || "Не оплачено",
        fulfillmentStatus: order.fulfillmentStatus || "Способ получения не согласован",
        status: "Ожидает подтверждения"
      }
      : order);
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function loadSupportRequests() {
  try {
    const content = await fs.readFile(supportRequestsFile, "utf8");
    const requests = JSON.parse(content);
    return Array.isArray(requests) ? requests : [];
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function loadUsers() {
  try {
    const content = await fs.readFile(usersFile, "utf8");
    const users = JSON.parse(content);
    return Array.isArray(users) ? users : [];
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function initializeAdminSecret() {
  if (process.env.TECHMARKET_ADMIN_KEY) {
    const configuredSecret = process.env.TECHMARKET_ADMIN_KEY;
    if (configuredSecret.length < 32) {
      throw new Error("TECHMARKET_ADMIN_KEY должен содержать не менее 32 символов.");
    }
    adminSecret = configuredSecret;
    console.log("Ключ оператора загружен из переменной окружения.");
    return;
  }

  try {
    adminSecret = (await fs.readFile(adminKeyFile, "utf8")).trim();
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  if (adminSecret.length < 32) {
    adminSecret = crypto.randomBytes(32).toString("hex");
    await fs.mkdir(dataDirectory, { recursive: true });
    await fs.writeFile(adminKeyFile, adminSecret, { encoding: "utf8", mode: 0o600 });
    console.log("Создан локальный ключ оператора. Он сохранён в backend/order-service/data/admin-key.txt.");
  }
}

async function writeJsonFile(filePath, value) {
  await fs.mkdir(dataDirectory, { recursive: true });
  const temporaryFile = `${filePath}.tmp`;
  await fs.writeFile(temporaryFile, JSON.stringify(value, null, 2), "utf8");
  await fs.rename(temporaryFile, filePath);
}

let saveQueue = Promise.resolve();
let supportSaveQueue = Promise.resolve();
let userSaveQueue = Promise.resolve();

function saveOrder(order) {
  const saveTask = saveQueue.then(async () => {
    const orders = await loadOrders();
    const userOrders = orders.filter((savedOrder) => savedOrder.userId === order.userId);
    const reservedOrders = orders.filter((savedOrder) => savedOrder.status !== "Отменён");
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const recentOrders = userOrders.filter((savedOrder) => Date.parse(savedOrder.createdAt) >= dayAgo);
    const userActiveOrders = userOrders.filter((savedOrder) => activeOrderStatuses.has(savedOrder.status));
    if (userActiveOrders.length >= maximumActiveOrders) {
      throw new ApiError(429, "ACTIVE_ORDER_LIMIT", "У вас уже есть 3 активных заказа.");
    }
    if (recentOrders.length >= maximumOrdersPerDay) {
      throw new ApiError(429, "DAILY_ORDER_LIMIT", "За сутки можно оформить не более 5 заказов.");
    }

    const reservedByProduct = new Map();
    for (const savedOrder of reservedOrders) {
      for (const item of savedOrder.items || []) {
        reservedByProduct.set(
          item.productId,
          (reservedByProduct.get(item.productId) || 0) + Number(item.quantity || 0)
        );
      }
    }
    for (const item of order.items) {
      const alreadyReserved = reservedByProduct.get(item.productId) || 0;
      if (alreadyReserved + item.quantity > item.stockLimit) {
        throw new ApiError(409, "INSUFFICIENT_STOCK", `Недостаточно товара «${item.productName}» для нового заказа.`);
      }
    }

    orders.unshift(order);
    await writeJsonFile(ordersFile, orders);
  });
  saveQueue = saveTask.catch(() => {});
  return saveTask;
}

function saveSupportRequest(supportRequest) {
  const saveTask = supportSaveQueue.then(async () => {
    const requests = await loadSupportRequests();
    requests.unshift(supportRequest);
    await writeJsonFile(supportRequestsFile, requests);
  });
  supportSaveQueue = saveTask.catch(() => {});
  return saveTask;
}

function saveUser(user) {
  const saveTask = userSaveQueue.then(async () => {
    const users = await loadUsers();
    if (users.some((savedUser) => savedUser.email === user.email)) {
      throw new ApiError(409, "EMAIL_ALREADY_REGISTERED", "Аккаунт с таким email уже зарегистрирован.");
    }
    users.push(user);
    await writeJsonFile(usersFile, users);
  });
  userSaveQueue = saveTask.catch(() => {});
  return saveTask;
}

function validateRegistration(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ApiError(400, "INVALID_REGISTRATION", "Передайте данные для создания аккаунта.");
  }

  const name = typeof data.name === "string" ? data.name.trim() : "";
  const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
  const phone = normalizeRussianPhone(data.phone);
  const password = typeof data.password === "string" ? data.password : "";

  if (name.length < 2 || name.length > 60) {
    throw new ApiError(400, "INVALID_NAME", "Укажите имя длиной от 2 до 60 символов.");
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError(400, "INVALID_EMAIL", "Укажите корректный адрес электронной почты.");
  }
  if (!phone) {
    throw new ApiError(400, "INVALID_PHONE", "Введите российский номер в формате +7 (900) 000-00-00.");
  }
  if (password.length < 8 || password.length > 128) {
    throw new ApiError(400, "INVALID_PASSWORD", "Пароль должен содержать от 8 до 128 символов.");
  }

  return { name, email, phone, password };
}

function derivePasswordHash(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, derivedKey) => {
      if (error) {
        reject(error);
      } else {
        resolve(derivedKey);
      }
    });
  });
}

async function registerUser(data) {
  const validated = validateRegistration(data);
  const passwordSalt = crypto.randomBytes(16).toString("hex");
  const passwordHash = await derivePasswordHash(validated.password, passwordSalt);
  const user = {
    id: crypto.randomBytes(12).toString("hex"),
    name: validated.name,
    email: validated.email,
    phone: validated.phone,
    passwordSalt,
    passwordHash: passwordHash.toString("hex"),
    createdAt: new Date().toISOString()
  };

  await saveUser(user);
  return user;
}

async function authenticateUser(data) {
  const email = data && typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
  const password = data && typeof data.password === "string" ? data.password : "";
  const emailIsValid = email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const passwordIsValid = password.length >= 1 && password.length <= 128;
  const users = await loadUsers();
  const user = emailIsValid ? users.find((entry) => entry.email === email) : null;
  const salt = user?.passwordSalt || "00000000000000000000000000000000";
  const suppliedHash = await derivePasswordHash(passwordIsValid ? password : "invalid-password", salt);
  const storedHash = user ? Buffer.from(user.passwordHash, "hex") : Buffer.alloc(64);
  const passwordMatches = storedHash.length === suppliedHash.length
    && crypto.timingSafeEqual(storedHash, suppliedHash);

  if (!user || !passwordIsValid || !passwordMatches) {
    throw new ApiError(401, "INVALID_CREDENTIALS", "Неверный email или пароль.");
  }
  return user;
}

async function getCatalogProduct(productId) {
  let catalogResponse;
  try {
    catalogResponse = await fetch(`${catalogUrl}/api/products/${productId}`, {
      signal: AbortSignal.timeout(4000)
    });
  } catch {
    throw new ApiError(503, "CATALOG_UNAVAILABLE", "Сервис каталога сейчас недоступен.");
  }

  if (catalogResponse.status === 404) {
    throw new ApiError(400, "PRODUCT_NOT_FOUND", "Один из товаров больше не найден в каталоге.");
  }
  if (!catalogResponse.ok) {
    throw new ApiError(502, "CATALOG_ERROR", "Не удалось проверить товары в каталоге.");
  }

  return catalogResponse.json();
}

function validateOrder(data, user) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ApiError(400, "INVALID_ORDER", "Передайте данные заказа.");
  }

  const customerName = user.name;
  const phone = user.phone;
  const paymentMethod = typeof data.paymentMethod === "string" ? data.paymentMethod : "";
  if (!["cash_on_receipt", "card_on_receipt"].includes(paymentMethod)) {
    throw new ApiError(400, "INVALID_PAYMENT_METHOD", "Выберите оплату наличными или картой при получении.");
  }
  if (!Array.isArray(data.items) || data.items.length === 0 || data.items.length > 20) {
    throw new ApiError(400, "INVALID_ITEMS", "В корзине должны быть товары для заказа.");
  }

  const quantities = new Map();
  for (const item of data.items) {
    const productId = Number(item?.productId);
    const quantity = Number(item?.quantity);
    if (!Number.isInteger(productId) || productId < 1 || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
      throw new ApiError(400, "INVALID_ITEM", "Проверьте товары и их количество.");
    }
    const combinedQuantity = (quantities.get(productId) || 0) + quantity;
    if (combinedQuantity > 10) {
      throw new ApiError(400, "INVALID_QUANTITY", "Количество одного товара не может превышать 10.");
    }
    quantities.set(productId, combinedQuantity);
  }

  return { customerName, phone, paymentMethod, quantities };
}

function validateSupportRequest(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ApiError(400, "INVALID_SUPPORT_REQUEST", "Передайте данные обращения.");
  }

  const customerName = typeof data.customerName === "string" ? data.customerName.trim() : "";
  const email = typeof data.email === "string" ? data.email.trim() : "";
  const rawPhone = typeof data.phone === "string" ? data.phone.trim() : "";
  const phone = rawPhone ? normalizeRussianPhone(rawPhone) : "";
  const subject = typeof data.subject === "string" ? data.subject.trim() : "Вопрос по товарам";
  const message = typeof data.message === "string" ? data.message.trim() : "";

  if (customerName.length < 2 || customerName.length > 60) {
    throw new ApiError(400, "INVALID_NAME", "Укажите имя длиной от 2 до 60 символов.");
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError(400, "INVALID_EMAIL", "Проверьте адрес электронной почты.");
  }
  if (rawPhone && !phone) {
    throw new ApiError(400, "INVALID_PHONE", "Введите российский номер в формате +7 (900) 000-00-00 или оставьте поле пустым.");
  }
  if (subject.length < 2 || subject.length > 100) {
    throw new ApiError(400, "INVALID_SUBJECT", "Тема должна содержать от 2 до 100 символов.");
  }
  if (message.length < 10 || message.length > 2000) {
    throw new ApiError(400, "INVALID_MESSAGE", "Сообщение должно содержать от 10 до 2000 символов.");
  }

  return { customerName, email, phone, subject, message };
}

async function createSupportRequest(data) {
  const validated = validateSupportRequest(data);
  const request = {
    id: `TM-S-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
    ...validated,
    status: "Новое",
    createdAt: new Date().toISOString()
  };

  await saveSupportRequest(request);
  return {
    id: request.id,
    status: request.status,
    createdAt: request.createdAt
  };
}

async function createOrder(data, user) {
  const { customerName, phone, paymentMethod, quantities } = validateOrder(data, user);
  const orderItems = await Promise.all(
    [...quantities.entries()].map(async ([productId, quantity]) => {
      const product = await getCatalogProduct(productId);
      if (!Number.isInteger(product.price) || typeof product.name !== "string") {
        throw new ApiError(502, "INVALID_CATALOG_RESPONSE", "Сервис каталога вернул некорректные данные.");
      }
      if (quantity > product.stock) {
        throw new ApiError(409, "INSUFFICIENT_STOCK", `Недостаточно товара «${product.name}» на складе.`);
      }
      return {
        productId: product.id,
        productName: product.name,
        quantity,
        unitPrice: product.price,
        lineTotal: product.price * quantity,
        stockLimit: product.stock
      };
    })
  );

  const order = {
    id: `TM-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
    userId: user.id,
    customerName,
    phone,
    country: "Россия",
    city: "Саратов",
    items: orderItems,
    total: orderItems.reduce((sum, item) => sum + item.lineTotal, 0),
    paymentMethod,
    paymentStatus: "Не оплачено",
    fulfillmentStatus: "Способ получения не согласован",
    status: "Ожидает подтверждения",
    createdAt: new Date().toISOString(),
    statusHistory: [{
      status: "Ожидает подтверждения",
      changedAt: new Date().toISOString(),
      actor: "Покупатель"
    }]
  };

  await saveOrder(order);
  return publicOrder(order);
}

async function cancelOrder(orderId, user) {
  const saveTask = saveQueue.then(async () => {
    const orders = await loadOrders();
    const order = orders.find((savedOrder) => savedOrder.id === orderId && savedOrder.userId === user.id);
    if (!order) {
      throw new ApiError(404, "ORDER_NOT_FOUND", "Заказ не найден.");
    }
    if (order.status !== "Ожидает подтверждения") {
      throw new ApiError(409, "ORDER_CANNOT_BE_CANCELLED", "Этот заказ уже нельзя отменить через сайт.");
    }

    order.status = "Отменён";
    order.fulfillmentStatus = "Отменён покупателем";
    order.cancelledAt = new Date().toISOString();
    order.statusHistory = [
      ...(Array.isArray(order.statusHistory) ? order.statusHistory : []),
      { status: "Отменён", changedAt: order.cancelledAt, actor: "Покупатель" }
    ];
    await writeJsonFile(ordersFile, orders);
    return publicOrder(order);
  });
  saveQueue = saveTask.catch(() => {});
  return saveTask;
}

async function updateOrderStatus(orderId, nextStatus) {
  const saveTask = saveQueue.then(async () => {
    const orders = await loadOrders();
    const order = orders.find((savedOrder) => savedOrder.id === orderId);
    if (!order) {
      throw new ApiError(404, "ORDER_NOT_FOUND", "Заказ не найден.");
    }

    const allowedNextStatuses = orderStatusTransitions[order.status] || [];
    if (!allowedNextStatuses.includes(nextStatus)) {
      throw new ApiError(409, "INVALID_STATUS_TRANSITION", "Такой переход статуса недоступен.");
    }

    const changedAt = new Date().toISOString();
    order.status = nextStatus;
    order.updatedAt = changedAt;
    if (nextStatus === "Отменён") {
      order.fulfillmentStatus = "Отменён оператором";
      order.cancelledAt = changedAt;
    } else {
      order.fulfillmentStatus = nextStatus;
    }
    if (nextStatus === "Выполнен") {
      order.paymentStatus = "Оплачено при получении";
      order.completedAt = changedAt;
    }
    order.statusHistory = [
      ...(Array.isArray(order.statusHistory) ? order.statusHistory : []),
      { status: nextStatus, changedAt, actor: "Оператор" }
    ];

    await writeJsonFile(ordersFile, orders);
    return publicOrder(order);
  });
  saveQueue = saveTask.catch(() => {});
  return saveTask;
}

async function handleRequest(request, response) {
  if (request.method === "OPTIONS") {
    sendEmpty(response, 204);
    return;
  }

  const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  if (request.method === "GET" && requestUrl.pathname === "/health") {
    sendJson(response, 200, { service: "order-service", status: "ok" });
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/admin/me") {
    sendJson(response, 200, { admin: await getRequestAdmin(request) });
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/admin/login") {
    enforceRateLimit(request, "admin-login", 5, 15 * 60 * 1000);
    const data = await readJsonBody(request);
    const suppliedKey = typeof data?.key === "string" ? Buffer.from(data.key) : Buffer.alloc(0);
    const expectedKey = Buffer.from(adminSecret);
    if (suppliedKey.length !== expectedKey.length || !crypto.timingSafeEqual(suppliedKey, expectedKey)) {
      throw new ApiError(401, "INVALID_ADMIN_KEY", "Неверный ключ оператора.");
    }
    const token = createSession("operator", "admin");
    sendJson(response, 200, { admin: true }, {
      "Set-Cookie": sessionCookie(token, sessionLifetimeSeconds, adminCookieName)
    });
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/admin/logout") {
    const token = readCookie(request, adminCookieName);
    if (/^[a-f0-9]{64}$/i.test(token)) {
      sessions.delete(hashSessionToken(token));
    }
    sendJson(response, 200, { ok: true }, {
      "Set-Cookie": sessionCookie("", 0, adminCookieName)
    });
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/admin/orders") {
    await requireAdmin(request);
    const orders = await loadOrders();
    sendJson(response, 200, { orders: orders.map(publicOrder) });
    return;
  }

  const adminStatusMatch = requestUrl.pathname.match(/^\/api\/admin\/orders\/([a-zA-Z0-9-]+)\/status$/);
  if (request.method === "POST" && adminStatusMatch) {
    await requireAdmin(request);
    const data = await readJsonBody(request);
    const order = await updateOrderStatus(adminStatusMatch[1], data?.status);
    sendJson(response, 200, { order });
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/auth/me") {
    const user = await getRequestUser(request);
    sendJson(response, 200, { user: user ? publicUser(user) : null });
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/auth/register") {
    enforceRateLimit(request, "register", 5, 60 * 60 * 1000);
    const data = await readJsonBody(request);
    const user = await registerUser(data);
    const token = createSession(user.id);
    sendJson(response, 201, { user: publicUser(user) }, {
      "Set-Cookie": sessionCookie(token)
    });
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/auth/login") {
    enforceRateLimit(request, "login", 12, 15 * 60 * 1000);
    const data = await readJsonBody(request);
    const user = await authenticateUser(data);
    const token = createSession(user.id);
    sendJson(response, 200, { user: publicUser(user) }, {
      "Set-Cookie": sessionCookie(token)
    });
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/auth/logout") {
    const token = readCookie(request, sessionCookieName);
    if (/^[a-f0-9]{64}$/i.test(token)) {
      sessions.delete(hashSessionToken(token));
    }
    sendJson(response, 200, { ok: true }, {
      "Set-Cookie": sessionCookie("", 0)
    });
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/orders/mine") {
    const user = await requireUser(request);
    const orders = await loadOrders();
    sendJson(response, 200, {
      orders: orders
        .filter((order) => order.userId === user.id)
        .map(publicOrder)
    });
    return;
  }

  const cancelMatch = requestUrl.pathname.match(/^\/api\/orders\/([a-zA-Z0-9-]+)\/cancel$/);
  if (request.method === "POST" && cancelMatch) {
    const user = await requireUser(request);
    const order = await cancelOrder(cancelMatch[1], user);
    sendJson(response, 200, { order });
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/orders") {
    const user = await requireUser(request);
    const data = await readJsonBody(request);
    const order = await createOrder(data, user);
    sendJson(response, 201, { order });
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/support-requests") {
    const data = await readJsonBody(request);
    const supportRequest = await createSupportRequest(data);
    sendJson(response, 201, { supportRequest });
    return;
  }

  const orderMatch = requestUrl.pathname.match(/^\/api\/orders\/([a-zA-Z0-9-]+)$/);
  if (request.method === "GET" && orderMatch) {
    const user = await requireUser(request);
    const orders = await loadOrders();
    const order = orders.find((savedOrder) => savedOrder.id === orderMatch[1] && savedOrder.userId === user.id);
    if (!order) {
      throw new ApiError(404, "ORDER_NOT_FOUND", "Заказ не найден.");
    }
    sendJson(response, 200, { order: publicOrder(order) });
    return;
  }

  if (request.method !== "GET" && request.method !== "POST") {
    throw new ApiError(405, "METHOD_NOT_ALLOWED", "Метод не поддерживается.");
  }
  throw new ApiError(404, "NOT_FOUND", "Маршрут не найден.");
}

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    if (error instanceof ApiError) {
      sendJson(response, error.status, { error: error.message, code: error.code });
      return;
    }
    console.error(error);
    sendJson(response, 500, { error: "Внутренняя ошибка сервиса.", code: "INTERNAL_ERROR" });
  });
});

server.on("error", (error) => {
  console.error(`Не удалось запустить сервис заказов: ${error.message}`);
  process.exitCode = 1;
});

initializeAdminSecret()
  .then(() => {
    server.listen(port, "0.0.0.0", () => {
      console.log(`Сервис заказов запущен: http://localhost:${port}`);
      console.log(`Сервис каталога: ${catalogUrl}`);
      console.log(`Панель оператора: http://localhost:${process.env.FRONTEND_PORT || 5173}/web/admin`);
      console.log(process.env.TECHMARKET_ADMIN_KEY
        ? "Ключ оператора загружен из окружения."
        : `Ключ оператора: ${adminKeyFile}`);
    });
  })
  .catch((error) => {
    console.error(`Не удалось подготовить сервис заказов: ${error.message}`);
    process.exitCode = 1;
  });
