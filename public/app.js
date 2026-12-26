const $ = (selector) => document.querySelector(selector);
let config = { sandbox: false };
let banks = [];
let accounts = [];
const sessionResults = new Map();

async function call(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

function log(name, data) {
  const li = document.createElement("li");
  li.textContent = `${new Date().toLocaleTimeString("vi-VN")} ${name} ${data === undefined ? "" : JSON.stringify(data)}`;
  $("#callback-log").prepend(li);
}

const money = (v) => Number(v).toLocaleString("vi-VN");
const date = (v) => (v ? new Date(v).toLocaleString("vi-VN") : "—");
const escape = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const pointText = (v) => `${money(v)} point`;

/** Thẻ chọn gói — đối tác thật hiển thị y như vậy trên FE của họ, rồi gửi `plan.id` lên. */
function renderPlans(container, plans, inputName) {
  if (plans.length === 0) {
    container.innerHTML = '<p class="empty">Chưa có gói nào.</p>';
    return;
  }
  container.innerHTML = plans
    .map((plan, i) => {
      const price = plan.salePoint ?? plan.point;
      const saving = plan.salePoint === null ? 0 : Math.round((1 - Number(plan.salePoint) / Number(plan.point)) * 100);
      return `<label class="choice">
        <input type="radio" name="${inputName}" value="${plan.id}" required ${i === 0 ? "checked" : ""} />
        ${saving > 0 ? `<span class="badge">-${saving}%</span>` : ""}
        <span class="title">${escape(plan.name)}</span>
        <span class="price">${pointText(price)}</span>
        ${saving > 0 ? `<span class="was">${pointText(plan.point)}</span>` : ""}
        <span class="sub">${plan.planMonths} tháng · ${plan.transactionLimit === null ? "không giới hạn GD" : `${money(plan.transactionLimit)} GD/tháng`}</span>
        ${plan.overagePoint === null ? "" : `<span class="sub">vượt ngưỡng ${pointText(plan.overagePoint)}/GD</span>`}
      </label>`;
    })
    .join("");
}

async function loadBanks() {
  banks = await call("GET", "/api/banks");
  $("#banks").innerHTML = banks
    .map(
      (b) => `<tr>
        <td>${escape(b.code)}</td>
        <td>${escape(b.name)}</td>
        <td><code>${escape(b.bin)}</code></td>
        <td>${b.plans.map((p) => escape(p.name)).join(", ") || "—"}</td>
      </tr>`,
    )
    .join("");
}

/** Hộp chọn gói: mua cho một STK (gói của đúng ngân hàng STK) hoặc mua trước theo email (gói mọi ngân hàng). */
function pickPlan({ account, title, hint }) {
  const dialog = $("#plan-dialog");
  const plans = account
    ? banks.find((b) => b.code === account.bankCode)?.plans ?? []
    : banks.flatMap((b) => b.plans.map((plan) => ({ ...plan, name: `${b.shortName} · ${plan.name}` })));
  $("#plan-dialog-title").textContent = title;
  $("#plan-dialog-hint").innerHTML = hint;
  $("#plan-dialog-ok").textContent = "Mua gói";
  $("#plan-dialog-account").textContent = account ? `${account.bankCode} ${account.accountNumber}` : "";
  $("#plan-dialog-email").hidden = !!account;
  dialog.querySelector("input[name=email]").required = !account;
  renderPlans($("#plan-dialog-picker"), plans, "newPlanId");
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => {
        const picked = dialog.querySelector("input[name=newPlanId]:checked");
        const email = dialog.querySelector("input[name=email]").value.trim();
        resolve(dialog.returnValue === "save" && picked ? { planId: picked.value, email } : null);
      },
      { once: true },
    );
  });
}

const supportsOverage = (sub) =>
  sub.source !== "FREE" && sub.source !== "GIFT" && sub.transactionLimit !== null && sub.overagePoint !== null;

/** Gói đối tác mua: gia hạn + vượt ngưỡng. Gói quà: chuyển FREE khi hết hạn. */
function askSettings(sub, title) {
  const dialog = $("#settings-dialog");
  const form = dialog.querySelector("form");
  const gift = sub.source === "GIFT";
  const overage = supportsOverage(sub);
  $("#settings-dialog-plan").textContent = title;
  $("#settings-renew").hidden = gift;
  $("#settings-gift").hidden = !gift;
  $("#settings-gift-expires").textContent = date(sub.expiresAt);
  form.elements.fallbackToFree.checked = sub.fallbackToFree;
  form.elements.autoRenew.checked = sub.autoRenew;
  form.elements.allowOverage.checked = sub.allowOverage;
  form.elements.overagePointCap.value = sub.overagePointCap ?? "";
  $("#settings-overage").hidden = !overage;
  $("#settings-overage-hint").textContent = overage
    ? `Hết lượt của tháng, mỗi giao dịch thêm trừ ${pointText(sub.overagePoint)}. Chỉ áp dụng trong thời hạn gói — gói hết hạn không trừ vượt ngưỡng.`
    : "";
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => {
        if (dialog.returnValue !== "save") return resolve(null);
        if (gift) return resolve({ fallbackToFree: form.elements.fallbackToFree.checked });
        const cap = form.elements.overagePointCap.value;
        resolve({
          autoRenew: form.elements.autoRenew.checked,
          ...(overage
            ? { allowOverage: form.elements.allowOverage.checked, overagePointCap: cap === "" ? null : Number(cap) }
            : {}),
        });
      },
      { once: true },
    );
  });
}

function askSimulation(account) {
  const dialog = $("#simulate-dialog");
  const { type, vaAccountNumber } = dialog.querySelector("form").elements;
  const vas = activeVas(account);
  $("#simulate-dialog-account").textContent = `${account.bank.code} ${account.accountNumber}`;
  vaAccountNumber.innerHTML = [
    ...(account.vaRequired ? [] : [`<option value="">STK chính ${escape(account.accountNumber)}</option>`]),
    ...vas.map((va) => `<option value="${escape(va.accountNumber)}">VA ${escape(va.accountNumber)}</option>`),
  ].join("");
  $("#simulate-dialog-va").hidden = !vas.length;
  $("#simulate-dialog-va-hint").textContent = !account.vaRequired
    ? ""
    : vas.length
      ? "Ngân hàng chỉ báo biến động của VA, không báo của STK chính nên phải chọn VA."
      : "STK này chỉ nhận biến động qua VA nhưng chưa có VA nào đang hoạt động, chưa giả lập được.";
  $("#simulate-dialog-ok").disabled = account.vaRequired && !vas.length;
  // VA chỉ ghi nhận tiền vào.
  const syncType = () => {
    const incomingOnly = account.vaRequired || !!vaAccountNumber.value;
    type.querySelector('[value="OUT"]').disabled = incomingOnly;
    if (incomingOnly) type.value = "IN";
  };
  vaAccountNumber.onchange = syncType;
  syncType();
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => {
        const form = new FormData(dialog.querySelector("form"));
        resolve(
          dialog.returnValue === "save"
            ? { vaAccountNumber: form.get("vaAccountNumber"), type: form.get("type"), amount: form.get("amount"), transferContent: form.get("transferContent") }
            : null,
        );
      },
      { once: true },
    );
  });
}

/** Đọc tuỳ chọn hiển thị: popup (có thể chỉnh kích thước) hoặc nhúng, font và cỡ chữ. */
function displayOptions() {
  const form = new FormData($("#display-form"));
  const number = (name) => Number(form.get(name)) || undefined;
  const fontFamily = form.get("fontFamily") || undefined;
  const inline = form.get("display") === "inline";
  $("#inline-section").hidden = !inline;
  $("#inline-widget").innerHTML = "";
  return {
    ...(inline
      ? { container: "#inline-widget" }
      : { popup: { width: number("popupWidth"), height: number("popupHeight") } }),
    appearance: {
      fontFamily,
      fontUrl: fontFamily
        ? `https://fonts.googleapis.com/css2?family=${encodeURIComponent(fontFamily)}:wght@400;600;700&display=swap`
        : undefined,
      fontSize: number("fontSize"),
    },
  };
}

function openWidget(linkToken, sessionId) {
  const options = displayOptions();
  if (options.container) $("#inline-section").scrollIntoView({ behavior: "smooth" });
  window.GPMPayConnect.open({
    ...options,
    token: linkToken,
    onSuccess: (result) => {
      log("onSuccess", result);
      $("#inline-section").hidden = true;
      reloadAll();
      checkSession(sessionId);
    },
    // Người dùng có thể đóng widget sau khi đã kết nối xong: tra lại phiên để biết kết quả thật.
    onExit: (exit) => {
      log("onExit", exit);
      $("#inline-section").hidden = true;
      checkSession(sessionId);
    },
    onEvent: (name, data) => log(`onEvent:${name}`, data),
  });
}

$("#connect-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  try {
    const { linkToken, sessionId } = await call("POST", "/api/connect", {
      email: form.get("email"),
      name: form.get("name"),
      phone: form.get("phone"),
      autoWebhook: form.get("autoWebhook") === "on",
    });
    log("Đã tạo phiên", { sessionId });
    loadSessions().catch((err) => log("Lỗi tải", err.message));
    openWidget(linkToken, sessionId);
  } catch (err) {
    log("Lỗi tạo phiên", err.message);
    alert(err.message);
  }
});

const SUBSCRIPTION_STATUS_LABEL = { PENDING: "Chờ kết nối", ACTIVE: "Đang chạy", EXPIRED: "Hết hạn", CANCELLED: "Đã huỷ" };
const SUBSCRIPTION_SOURCE_LABEL = { PURCHASE: "mua", GIFT: "quà", FREE: "FREE", MIGRATED: "chuyển đổi" };

const subscriptionText = (sub) =>
  sub
    ? `${SUBSCRIPTION_SOURCE_LABEL[sub.source] ?? sub.source} · ${SUBSCRIPTION_STATUS_LABEL[sub.status] ?? sub.status}`
    : "Chưa có gói";

const accountData = (a) =>
  `data-bank="${escape(a.bank.code)}" data-account-number="${escape(a.accountNumber)}"`;

const activeVas = (a) => (a.vaAccounts ?? []).filter((va) => va.status === "ACTIVE");

const VA_STATUS_LABEL = { DEACTIVE: "Tạm tắt", PENDING: "Chờ kích hoạt" };

/** STK chính kèm các VA; số nào ngân hàng báo biến động thì gắn nhãn "Nhận tiền". */
function receiversCell(a) {
  if (a.deletedAt) return `<ul class="receivers"><li class="muted">${escape(a.accountNumber)}</li></ul>`;
  const receive = '<span class="tag receive">Nhận tiền</span>';
  const vas = (a.vaAccounts ?? []).map((va) =>
    va.status === "ACTIVE"
      ? `<li><strong>${escape(va.accountNumber)}</strong> <span class="tag">VA</span> ${receive}</li>`
      : `<li class="muted">${escape(va.accountNumber)} <span class="tag">VA</span> ${escape(VA_STATUS_LABEL[va.status] ?? va.status)}</li>`,
  );
  const main = a.vaRequired
    ? `<li class="muted">${escape(a.accountNumber)} <span class="tag">STK chính</span> Không báo biến động</li>`
    : `<li><strong>${escape(a.accountNumber)}</strong> <span class="tag">STK chính</span> ${receive}</li>`;
  const missing =
    a.vaRequired && !activeVas(a).length
      ? '<li class="bad">Cần có VA đang hoạt động để nhận biến động</li>'
      : "";
  return `<ul class="receivers">${a.vaRequired ? vas.join("") + main : main + vas.join("")}${missing}</ul>`;
}

let shownAccounts = [];

async function loadAccounts() {
  const day = $("#expiry-filter").elements.expiresBefore.value;
  // Hết ngày đã chọn theo giờ Việt Nam.
  const query = day ? `?expiresBefore=${encodeURIComponent(`${day}T23:59:59.999+07:00`)}` : "";
  const { data } = await call("GET", `/api/bank-accounts${query}`);
  shownAccounts = data;
  if (!day) fillTransactionAccounts(data);
  $("#accounts").innerHTML = data
    .map(
      (a) => `<tr>
        <td>${escape(a.user.email)}</td>
        <td>${escape(a.bank.shortName)} · <small>${escape(a.ownerName)}</small>${receiversCell(a)}</td>
        <td>${escape(a.platform?.name ?? "—")}</td>
        <td>${a.deletedAt ? "Đã huỷ" : escape(a.status)}</td>
        <td>${a.active ? `<span class="ok">${escape(subscriptionText(a.subscription))}</span>` : `<span class="bad">${escape(a.subscription ? subscriptionText(a.subscription) : "Chưa có gói")}</span>`}</td>
        <td>${date(a.expiresAt)}</td>
        <td>${
          a.deletedAt
            ? ""
            : `<div class="actions">
                <button class="small" data-buy="${a.id}" ${accountData(a)}>Mua gói</button>
                ${a.subscription && a.subscription.status !== "CANCELLED" && a.subscription.source !== "FREE" ? `<button class="small" data-account-settings="${a.id}">Cài đặt gói</button>` : ""}
                ${config.paymentSimulation ? `<button class="small" data-simulate="${a.id}">Giả lập giao dịch</button>` : ""}
                <button class="small danger" data-disconnect="${a.id}">Huỷ kết nối</button>
              </div>`
        }</td>
      </tr>`,
    )
    .join("");
}

const selectedAccounts = new Set();
let activeOption = 0;

function fillTransactionAccounts(data) {
  accounts = data;
  renderAccountCombo();
  renderQuickAccounts();
}

const accountText = (a) =>
  `${a.bank.code} ${a.bank.shortName} ${a.accountNumber} ${(a.vaAccounts ?? []).map((va) => va.accountNumber).join(" ")} ${a.ownerName} ${a.user.email}`.toLowerCase();

function filteredAccounts() {
  const words = $("#account-search").value.toLowerCase().split(/\s+/).filter(Boolean);
  return accounts.filter((a) => words.every((w) => accountText(a).includes(w)));
}

function renderAccountCombo() {
  $("#account-chips").innerHTML = [...selectedAccounts]
    .map(
      (id) =>
        `<span class="chip">${escape(accountLabel(id))}<button type="button" data-unselect="${escape(id)}" aria-label="Bỏ chọn">×</button></span>`,
    )
    .join("");
  $("#account-search").placeholder = selectedAccounts.size ? "Thêm STK…" : "Tất cả — gõ để tìm STK, ngân hàng, email";
  const options = filteredAccounts();
  activeOption = Math.min(activeOption, Math.max(options.length - 1, 0));
  $("#account-options").innerHTML = options.length
    ? options
        .map(
          (a, i) =>
            `<li role="option" id="account-option-${i}" data-account="${a.id}" aria-selected="${selectedAccounts.has(a.id)}" class="${i === activeOption ? "active" : ""}">
              <span>${escape(a.bank.code)} ${escape(a.accountNumber)}${a.deletedAt ? " (đã huỷ)" : ""}</span>
              <small>${escape(a.ownerName)} · ${escape(a.user.email)}</small>
            </li>`,
        )
        .join("")
    : '<li class="empty">Không có STK phù hợp</li>';
  $("#account-search").setAttribute("aria-activedescendant", options.length ? `account-option-${activeOption}` : "");
}

function toggleAccountList(open) {
  $("#account-options").hidden = !open;
  $("#account-search").setAttribute("aria-expanded", String(open));
}

function toggleAccount(id) {
  if (selectedAccounts.has(id)) selectedAccounts.delete(id);
  else selectedAccounts.add(id);
  $("#account-search").value = "";
  renderAccountCombo();
}

const accountLabel = (id) => {
  const a = accounts.find((x) => x.id === id);
  return a ? `${a.bank.code} ${a.accountNumber}` : id;
};

async function loadTransactions() {
  const form = new FormData($("#transaction-filter"));
  const query = new URLSearchParams();
  if (selectedAccounts.size) query.set("bankAccountId", [...selectedAccounts].join(","));
  for (const key of ["transferType", "source"]) {
    if (form.get(key)) query.set(key, form.get(key));
  }
  // Mốc ngày theo giờ Việt Nam.
  if (form.get("from")) query.set("startDate", `${form.get("from")}T00:00:00+07:00`);
  if (form.get("to")) query.set("endDate", `${form.get("to")}T23:59:59.999+07:00`);
  const { data } = await call("GET", `/api/transactions?${query}`);
  $("#transactions").innerHTML = data.length
    ? data
        .map(
          (t) => `<tr>
        <td>${date(t.transactionTime)}</td>
        <td>${escape(accountLabel(t.bankAccountId))}${t.vaAccountNumber ? `<br><small>VA ${escape(t.vaAccountNumber)}</small>` : ""}</td>
        <td>${t.type === "IN" ? '<span class="ok">vào</span>' : '<span class="bad">ra</span>'}</td>
        <td><strong>${money(t.amount)}</strong></td>
        <td>${escape(t.transferContent)}</td>
        <td><code>${escape(t.referenceCode)}</code></td>
        <td>${escape(t.source)}</td>
      </tr>`,
        )
        .join("")
    : '<tr><td colspan="7" class="empty">Không có giao dịch.</td></tr>';
}

const SESSION_STATUS_LABEL = {
  PENDING: "Chưa mở widget",
  OPENED: "Đang mở",
  COMPLETED: '<span class="ok">Hoàn tất</span>',
  EXPIRED: '<span class="bad">Hết hạn</span>',
};

function sessionStatusCell(sessionId) {
  const result = sessionResults.get(sessionId);
  if (!result) return "—";
  const account = result.bankAccount
    ? `<br><small>${escape(result.bankAccount.bank.code)} ${escape(result.bankAccount.accountNumber)} · ${escape(result.bankAccount.status)}${result.bankAccount.deletedAt ? " · đã huỷ" : ` · ${escape(subscriptionText(result.bankAccount.subscription))}`}</small>`
    : "";
  return `${SESSION_STATUS_LABEL[result.status] ?? escape(result.status)}${account}`;
}

async function loadSessions() {
  const items = await call("GET", "/api/sessions");
  $("#sessions").innerHTML = items
    .map(
      (s) => `<tr>
        <td>${date(s.createdAt)}</td>
        <td>${s.mode === "CONNECT" ? "Kết nối" : "Huỷ"}</td>
        <td>${escape(s.email ?? accountLabel(s.bankAccountId))}</td>
        <td><code>${escape(s.sessionId)}</code></td>
        <td data-session-status="${escape(s.sessionId)}">${sessionStatusCell(s.sessionId)}</td>
        <td><button class="small" data-check-session="${escape(s.sessionId)}">Tra cứu</button></td>
      </tr>`,
    )
    .join("");
}

async function checkSession(sessionId) {
  if (!sessionId) return;
  try {
    const result = await call("GET", `/api/connect-sessions/${sessionId}`);
    sessionResults.set(sessionId, result);
    log("GET /partner/connect-sessions/:id", { id: result.id, status: result.status, bankAccountId: result.bankAccountId });
    const cell = document.querySelector(`[data-session-status="${CSS.escape(sessionId)}"]`);
    if (cell) cell.innerHTML = sessionStatusCell(sessionId);
  } catch (err) {
    log("Lỗi tra phiên", err.message);
  }
}

async function loadBalance() {
  const { balance, transactions } = await call("GET", "/api/balance");
  $("#balance").textContent = money(balance);
  $("#balance-transactions").innerHTML = transactions.data.length
    ? transactions.data
        .map(
          (t) => `<tr>
        <td>${date(t.createdAt)}</td>
        <td><code>${escape(t.code)}</code></td>
        <td>${escape(t.type)}${t.partnerId ? " · đối tác" : ""}</td>
        <td>${t.bankAccount ? `${escape(t.bankAccount.bank.shortName)} ${escape(t.bankAccount.accountNumber)}` : ""}</td>
        <td class="${Number(t.point) < 0 ? "bad" : "ok"}">${money(t.point)}</td>
        <td>${money(t.balanceAfter)}</td>
        <td>${escape(t.note)}</td>
      </tr>`,
        )
        .join("")
    : '<tr><td colspan="7" class="empty">Chưa có biến động point.</td></tr>';
}

let subscriptions = [];

function subscriptionSettingsText(sub) {
  if (sub.source === "FREE") return "";
  if (sub.source === "GIFT") return sub.fallbackToFree ? "chuyển FREE khi hết hạn" : "không chuyển FREE";
  const parts = [sub.autoRenew ? "tự gia hạn" : "không tự gia hạn"];
  if (supportsOverage(sub)) {
    parts.push(
      sub.allowOverage
        ? `vượt ngưỡng${sub.overagePointCap === null ? "" : `, trần ${money(sub.overagePointCap)}`}`
        : "không vượt ngưỡng",
    );
  }
  return parts.join(" · ");
}

async function loadSubscriptions() {
  ({ data: subscriptions } = await call("GET", "/api/subscriptions"));
  $("#subscriptions").innerHTML = subscriptions.length
    ? subscriptions
        .map((s) => {
          const account = s.snapshotBankAccount
            ? `${escape(s.snapshotBank?.shortName)} ${escape(s.snapshotBankAccount.accountNumber)}`
            : `${escape(s.snapshotBank?.shortName ?? "")} · chưa gắn STK`;
          const usage = s.usage
            ? `${money(s.usage.count)}${s.usage.limit === null ? "" : `/${money(s.usage.limit)}`}${Number(s.usage.overagePointUsed) > 0 ? `<br><small>vượt ngưỡng ${pointText(s.usage.overagePointUsed)}</small>` : ""}`
            : "—";
          return `<tr>
        <td>${escape(s.bankPlan?.name)}</td>
        <td>${account}</td>
        <td>${escape(SUBSCRIPTION_STATUS_LABEL[s.status] ?? s.status)}</td>
        <td>${s.status === "PENDING" ? "Tính từ lúc kết nối" : `${date(s.startedAt)} → ${date(s.expiresAt)}`}</td>
        <td>${usage}</td>
        <td><small>${escape(subscriptionSettingsText(s))}</small></td>
        <td>${s.status === "CANCELLED" || s.source === "FREE" ? "" : `<button class="small" data-settings="${s.id}">Cài đặt</button>`}</td>
      </tr>`;
        })
        .join("")
    : '<tr><td colspan="7" class="empty">Chưa mua gói nào.</td></tr>';
}

async function loadWebhooks() {
  const items = await call("GET", "/api/webhooks");
  $("#webhooks").innerHTML = items
    .map((w) => {
      const sig = w.signatureValid === null ? "chưa cấu hình secret" : w.signatureValid ? "chữ ký hợp lệ" : "chữ ký SAI";
      const cls = w.signatureValid === false ? "bad" : "ok";
      return `<li>${date(w.receivedAt)} <span class="${cls}">[${sig}]</span> ${escape(JSON.stringify(w.payload))}</li>`;
    })
    .join("");
}

// ---- Tab Demo nhanh: trang quản trị mô phỏng của đối tác, widget thật nhúng vào khung ----

function quickLog(name, data) {
  log(name, data);
  const li = document.createElement("li");
  li.textContent = `${new Date().toLocaleTimeString("vi-VN")} ${name} ${data === undefined ? "" : JSON.stringify(data)}`;
  $("#quick-log").prepend(li);
}

function quickStep(step) {
  for (const li of document.querySelectorAll("#quick-steps [data-step]")) {
    const n = Number(li.dataset.step);
    li.classList.toggle("active", n === step);
    li.classList.toggle("done", n < step);
  }
  $("#quick-list").hidden = step !== 1;
  $("#quick-widget-page").hidden = step !== 2;
  $("#quick-done").hidden = step !== 3;
  if (step !== 2) $("#quick-widget").innerHTML = "";
}

function renderQuickAccounts() {
  const rows = accounts.filter((a) => !a.deletedAt);
  $("#quick-accounts").innerHTML = rows.length
    ? rows
        .map(
          (a, i) => `<tr>
        <td>${i + 1}</td>
        <td>${escape(a.bank.shortName)}</td>
        <td>${receiversCell(a)}</td>
        <td>${escape(a.ownerName)}</td>
        <td>${escape(a.user.email)}</td>
        <td>${escape(subscriptionText(a.subscription))}</td>
        <td>${a.active ? `<span class="ok">${escape(a.status)}</span>` : `<span class="bad">${escape(a.status)}</span>`}</td>
      </tr>`,
        )
        .join("")
    : '<tr><td colspan="7" class="empty">Chưa có tài khoản ngân hàng liên kết. Bấm "+ Thêm mới" để bắt đầu.</td></tr>';
}

async function quickFinish(sessionId) {
  quickStep(3);
  $("#quick-done-account").textContent = "";
  reloadAll();
  await checkSession(sessionId);
  const account = sessionResults.get(sessionId)?.bankAccount;
  if (account) {
    $("#quick-done-account").innerHTML = `<strong>${escape(account.bank.shortName ?? account.bank.code)} · ${escape(account.accountNumber)}</strong><br>${escape(account.ownerName ?? "")}${receiversCell(account)}`;
  }
}

$("#quick-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = new FormData(event.target).get("email");
  try {
    const { linkToken, sessionId } = await call("POST", "/api/connect", { email, autoWebhook: true });
    quickLog("POST /partner/connect-sessions", { sessionId });
    loadSessions().catch((err) => log("Lỗi tải", err.message));
    quickStep(2);
    let finished = false;
    window.GPMPayConnect.open({
      token: linkToken,
      container: "#quick-widget",
      onSuccess: (result) => {
        finished = true;
        quickLog("onSuccess", result);
        quickFinish(sessionId);
      },
      onExit: (exit) => {
        quickLog("onExit", exit);
        if (!finished) quickStep(1);
        checkSession(sessionId);
      },
      onEvent: (name, data) => quickLog(`onEvent:${name}`, data),
    });
  } catch (err) {
    quickLog("Lỗi tạo phiên", err.message);
    alert(err.message);
  }
});
$("#quick-cancel").addEventListener("click", () => quickStep(1));
$("#quick-finish").addEventListener("click", () => quickStep(1));
quickStep(1);

const loaders = {
  accounts: loadAccounts,
  balance: loadBalance,
  subscriptions: loadSubscriptions,
  sessions: loadSessions,
  transactions: loadTransactions,
  webhooks: loadWebhooks,
};

function showTab(name) {
  for (const button of document.querySelectorAll("[data-tab]")) {
    button.setAttribute("aria-selected", String(button.dataset.tab === name));
  }
  for (const panel of document.querySelectorAll(".panel")) {
    panel.hidden = panel.id !== `tab-${name}`;
  }
  try {
    history.replaceState(null, "", `#${name}`);
  } catch {}
}

for (const button of document.querySelectorAll("[data-tab]")) {
  button.addEventListener("click", () => showTab(button.dataset.tab));
}
showTab(document.querySelector(`[data-tab="${location.hash.slice(1)}"]`) ? location.hash.slice(1) : "quick");

$("#transaction-filter").addEventListener("submit", (event) => {
  event.preventDefault();
  loadTransactions().catch((err) => log("Lỗi tải", err.message));
});
$("#transaction-filter").addEventListener("reset", () => {
  selectedAccounts.clear();
  setTimeout(() => {
    renderAccountCombo();
    loadTransactions().catch((err) => log("Lỗi tải", err.message));
  });
});

$("#account-search").addEventListener("focus", () => toggleAccountList(true));
$("#account-search").addEventListener("input", () => {
  activeOption = 0;
  renderAccountCombo();
  toggleAccountList(true);
});
$("#account-search").addEventListener("keydown", (event) => {
  const options = filteredAccounts();
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    toggleAccountList(true);
    const step = event.key === "ArrowDown" ? 1 : -1;
    activeOption = (activeOption + step + options.length) % Math.max(options.length, 1);
    renderAccountCombo();
    $("#account-options .active")?.scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter") {
    // Enter khi danh sách mở là chọn STK, không submit form lọc.
    if ($("#account-options").hidden || !options[activeOption]) return;
    event.preventDefault();
    toggleAccount(options[activeOption].id);
  } else if (event.key === "Escape") {
    toggleAccountList(false);
  } else if (event.key === "Backspace" && !event.target.value && selectedAccounts.size) {
    selectedAccounts.delete([...selectedAccounts].at(-1));
    renderAccountCombo();
  }
});
// mousedown thay vì click: giữ focus ở ô tìm kiếm để chọn liên tiếp nhiều STK.
$("#account-options").addEventListener("mousedown", (event) => {
  event.preventDefault();
  const li = event.target.closest("[data-account]");
  if (li) toggleAccount(li.dataset.account);
});
$("#account-chips").addEventListener("click", (event) => {
  const button = event.target.closest("[data-unselect]");
  if (button) toggleAccount(button.dataset.unselect);
});
document.addEventListener("click", (event) => {
  if (!$("#account-combo").contains(event.target)) toggleAccountList(false);
});

$("#expiry-filter").addEventListener("submit", (event) => {
  event.preventDefault();
  loadAccounts().catch((err) => log("Lỗi tải", err.message));
});
$("#expiry-filter").addEventListener("reset", () => {
  setTimeout(() => loadAccounts().catch((err) => log("Lỗi tải", err.message)));
});

function reloadAll() {
  const fail = (err) => log("Lỗi tải", err.message);
  for (const load of [loadBalance, loadSubscriptions, loadSessions]) load().catch(fail);
  // Bảng giao dịch cần danh sách STK để hiện số tài khoản thay cho id.
  loadAccounts()
    .catch(fail)
    .finally(() => loadTransactions().catch(fail));
}

document.addEventListener("click", async (event) => {
  const el = event.target.closest("button");
  if (!el) return;
  try {
    if (el.dataset.reload) await loaders[el.dataset.reload]();
    const account = {
      bankCode: el.dataset.bank,
      accountNumber: el.dataset.accountNumber,
    };
    if (el.dataset.buy) {
      const picked = await pickPlan({
        account,
        title: "Mua gói",
        hint: "Gửi <code>POST /partner/subscriptions</code> với <code>bankAccountId</code> và <code>planId</code>: trừ point của chủ đối tác, gói chạy ngay. STK đang có gói còn hạn thì gói mới bắt đầu khi gói đó hết hạn, và gói đang chạy tắt tự gia hạn.",
      });
      if (!picked) return;
      const sub = await call("POST", "/api/subscriptions", { planId: picked.planId, bankAccountId: el.dataset.buy });
      log("Đã mua gói", { id: sub.id, status: sub.status, expiresAt: sub.expiresAt });
      reloadAll();
    }
    if (el.dataset.prepurchase) {
      const picked = await pickPlan({
        title: "Mua trước theo email",
        hint: "Gửi <code>POST /partner/subscriptions</code> với <code>email</code> và <code>planId</code> (không có <code>bankAccountId</code>): gói ở trạng thái <code>PENDING</code>, chưa tính hạn, tự dùng khi user kết nối STK cùng ngân hàng.",
      });
      if (!picked) return;
      const sub = await call("POST", "/api/subscriptions", { planId: picked.planId, email: picked.email });
      log("Đã mua trước", { id: sub.id, status: sub.status });
      reloadAll();
    }
    if (el.dataset.accountSettings) {
      const a = shownAccounts.find((x) => x.id === el.dataset.accountSettings);
      if (!a) return;
      const label = `${a.bank.code} ${a.accountNumber}`;
      // Dòng STK chỉ có id/source/status/expiresAt; cài đặt hiện tại lấy từ GET /partner/subscriptions.
      const id = a.subscription.id;
      if (!subscriptions.some((s) => s.id === id)) await loadSubscriptions();
      const sub = subscriptions.find((s) => s.id === id);
      if (!sub) throw new Error("Gói này do user tự mua, đối tác không sửa được cài đặt");
      const input = await askSettings(sub, sub.source === "GIFT" ? `Quà · ${label}` : `${sub.bankPlan?.name ?? ""} · ${label}`);
      if (!input) return;
      await call("PATCH", `/api/subscriptions/${sub.id}`, input);
      log("Đã lưu cài đặt gói", { id: sub.id, ...input });
      loadSubscriptions().catch((err) => log("Lỗi tải", err.message));
    }
    if (el.dataset.settings) {
      const sub = subscriptions.find((s) => s.id === el.dataset.settings);
      const input = sub && (await askSettings(sub, sub.bankPlan?.name ?? ""));
      if (!input) return;
      await call("PATCH", `/api/subscriptions/${sub.id}`, input);
      log("Đã lưu cài đặt gói", { id: sub.id, ...input });
      loadSubscriptions().catch((err) => log("Lỗi tải", err.message));
    }
    if (el.dataset.simulate) {
      const target = shownAccounts.find((x) => x.id === el.dataset.simulate);
      const input = target && (await askSimulation(target));
      if (!input) return;
      const tx = await call("POST", `/api/bank-accounts/${el.dataset.simulate}/simulate-transaction`, input);
      log("Đã giả lập giao dịch", { id: tx.id, vaAccountNumber: tx.vaAccountNumber, type: tx.type, amount: tx.amount, source: tx.source });
      loadTransactions().catch((err) => log("Lỗi tải", err.message));
      loadWebhooks().catch((err) => log("Lỗi tải", err.message));
    }
    if (el.dataset.disconnect) {
      const { linkToken, sessionId } = await call("POST", "/api/disconnect", { bankAccountId: el.dataset.disconnect });
      loadSessions().catch((err) => log("Lỗi tải", err.message));
      openWidget(linkToken, sessionId);
    }
    if (el.dataset.checkSession) {
      await checkSession(el.dataset.checkSession);
    }
  } catch (err) {
    log("Lỗi", err.message);
    alert(err.message);
  }
});

(async () => {
  config = await call("GET", "/api/config");
  $("#webhook-url").textContent = `${config.publicUrl}/webhook`;
  $("#quick-url").textContent = `${config.publicUrl.replace(/^https?:\/\//, "")}/admin/lien-ket-ngan-hang`;
  const links = config.links || [];
  $("#resource-links").hidden = !links.length;
  $("#resource-links").innerHTML = links
    .map(
      (l) =>
        `<a href="${escape(l.url)}" target="_blank" rel="noopener noreferrer" data-kind="${escape(l.key)}">${escape(l.label)}</a>`,
    )
    .join("");
  if (!config.hasToken) {
    $("#config-warning").hidden = false;
    $("#config-warning").textContent = "Chưa cấu hình GPMPAY_PARTNER_TOKEN trong .env.";
  }
  if (!window.GPMPayConnect) log("Lỗi", "Không tải được connect.js — kiểm tra WIDGET_SCRIPT_URL");
  loadBanks().catch((err) => log("Lỗi tải gói", err.message));
  reloadAll();
  loadWebhooks().catch((err) => log("Lỗi tải", err.message));
})();
