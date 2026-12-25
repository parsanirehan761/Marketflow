const audience = document.body.dataset.audience;
const authForm = document.getElementById("auth-form");
const errorMessage = document.getElementById("auth-error");
const sessionPanel = document.getElementById("auth-session");
const modes = {
  customer: {
    login: { label: "Sign in to your account", fields: [] },
    register: { label: "Create my account", fields: ["displayName"] }
  },
  seller: {
    login: { label: "Sign in to your store", fields: [] },
    apply: { label: "Submit seller application", fields: ["displayName", "businessName"] }
  },
  delivery: {
    login: { label: "Sign in to delivery", fields: [] },
    apply: { label: "Submit delivery application", fields: ["displayName", "phone"] }
  },
  admin: {
    login: { label: "Verify and continue", fields: ["otp"] }
  }
};
let mode = "login";

function setMode(nextMode) {
  mode = nextMode;
  const selected = modes[audience][mode];
  document.querySelectorAll("[data-mode-choice]").forEach(button => {
    button.classList.toggle("active", button.dataset.modeChoice === mode);
    button.setAttribute("aria-pressed", String(button.dataset.modeChoice === mode));
  });
  document.querySelectorAll("[data-field]").forEach(field => {
    const name = field.dataset.field;
    const enabled = selected.fields.includes(name);
    field.hidden = !enabled;
    field.querySelector("input").required = enabled;
  });
  const otp = authForm.elements.namedItem("otp");
  if (otp) otp.required = selected.fields.includes("otp");
  const password = authForm.elements.namedItem("password");
  password.autocomplete = mode === "login" ? "current-password" : "new-password";
  authForm.querySelector("[data-submit-label]").textContent = selected.label;
  errorMessage.hidden = true;
  errorMessage.classList.remove("success");
}

async function send(path, body) {
  const response = await fetch(`/api/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok || !result.success) {
    const error = new Error(result.error?.message ?? "We couldn’t complete that request.");
    error.status = response.status;
    throw error;
  }
  return result.data;
}

function showSession(user) {
  authForm.hidden = true;
  sessionPanel.hidden = false;
  document.querySelector(".mode-switch")?.setAttribute("hidden", "");
  document.querySelector(".auth-terms")?.setAttribute("hidden", "");
  document.querySelector("#session-name").textContent = `${user.displayName} · ${user.email}`;
  const title = document.querySelector("#session-title");
  if (title) title.textContent = audience === "admin" ? "Secure session established." : "Your session is active.";
}

async function restoreSession() {
  try {
    const response = await fetch(`/api/v1/${audience}/session`, { credentials: "same-origin" });
    if (!response.ok) return;
    const result = await response.json();
    if (result.success && result.data.authenticated) showSession(result.data.user);
  } catch {
    // A fresh sign-in remains available when the API is unreachable.
  }
}

for (const button of document.querySelectorAll("[data-mode-choice]")) {
  button.addEventListener("click", () => setMode(button.dataset.modeChoice));
}

authForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (!authForm.reportValidity()) return;
  errorMessage.hidden = true;
  errorMessage.classList.remove("success");
  const submit = authForm.querySelector('[type="submit"]');
  submit.disabled = true;
  const fields = new FormData(authForm);
  const input = Object.fromEntries(fields.entries());
  const submitText = modes[audience][mode].label;
  submit.querySelector("[data-submit-label]").textContent = "Please wait...";

  try {
    if (mode === "register" || mode === "apply") {
      const endpoint = mode === "register" ? "/auth/customer/register" : `/auth/${audience}/apply`;
      await send(endpoint, input);
      authForm.reset();
      setMode("login");
      errorMessage.textContent = audience === "customer"
        ? "Your account is ready. Sign in to continue."
        : "Application received. Sign-in access is available after verification.";
      errorMessage.classList.add("success");
      errorMessage.hidden = false;
      return;
    }

    const { user } = await send(`/auth/${audience}/login`, input);
    showSession(user);
  } catch (error) {
    errorMessage.textContent = error.message;
    errorMessage.hidden = false;
    if (error.status === 429) errorMessage.classList.add("locked");
  } finally {
    submit.disabled = false;
    const label = submit.querySelector("[data-submit-label]");
    if (label) label.textContent = modes[audience][mode].label ?? submitText;
  }
});

document.getElementById("sign-out").addEventListener("click", async () => {
  try {
    await send(`/${audience}/logout`, {});
    sessionPanel.hidden = true;
    authForm.hidden = false;
    document.querySelector(".mode-switch")?.removeAttribute("hidden");
    document.querySelector(".auth-terms")?.removeAttribute("hidden");
    setMode("login");
  } catch (error) {
    errorMessage.textContent = error.message;
    errorMessage.hidden = false;
  }
});

setMode("login");
restoreSession();
