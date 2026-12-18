(() => {
  "use strict";

  const root = document.querySelector("main");
  if (!root) return;

  const style = document.createElement("style");
  style.textContent = `
    .apex-account{margin:0 0 22px;padding:20px;background:#fff;border:1px solid #e8ecf3;border-radius:16px;box-shadow:0 12px 36px rgba(29,45,78,.05)}
    .apex-account-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
    .apex-account h3{margin:0;font-size:16px}.apex-account p{color:#778198;font-size:12px;margin:5px 0 14px}
.apex-account button{border:0;border-radius:9px;padding:11px 14px;font:inherit;font-size:12px;font-weight:700;cursor:pointer;min-height:44px}
    .apex-upgrade{background:#f5c542;color:#252a34;margin-top:10px}
    .apex-login{background:#2864e8;color:#fff}.apex-logout,.apex-revoke{background:#eef2f8;color:#4f5b70}
    .apex-broker-message{margin-top:12px;padding:10px 12px;border-radius:9px;background:#f3f5f9;color:#657086;font-size:12px}
    .apex-broker-message[data-kind=bad]{background:#fff0ee;color:#a23a31}
    .apex-machine-list{display:grid;gap:9px;margin-top:12px}
    .apex-machine-row{display:flex;align-items:center;justify-content:space-between;gap:12px;border:1px solid #e8ecf3;border-radius:11px;padding:12px}
    .apex-machine-row strong{display:block;font-size:13px}.apex-machine-row small{color:#778198;font-size:11px}
    .apex-session-note{font-size:11px;color:#80632d;background:#fff8e9;border:1px solid #f1e4c7;border-radius:9px;padding:10px;margin-top:12px}
    @media(max-width:650px){.apex-machine-row{align-items:flex-start;flex-direction:column}.apex-machine-row button{width:100%}}
  `;
  document.head.append(style);

  const panel = document.createElement("section");
  panel.className = "apex-account";
  panel.innerHTML = `
    <div class="apex-account-head"><h3>Secure Apex Cloud account</h3><button class="apex-login" id="apexBrokerLogin" type="button">Sign in securely</button></div>
    <p>Sign in through your configured identity provider. Your account can only see machines assigned to that account.</p>
    <div id="apexBrokerMessage" class="apex-broker-message" role="status" aria-live="polite">Checking secure account service…</div>
    <div id="apexBrokerAccount" hidden></div>
    <button class="apex-upgrade" id="apexBrokerUpgrade" type="button" hidden>Upgrade to Paid</button>
    <button class="apex-login" id="apexBrokerCreate" type="button" hidden>Create Windows PC</button>
    <div id="apexBrokerMachines" class="apex-machine-list"></div>
    <div class="apex-session-note">Each account gets its own Windows VM and private RDP route. KVM desktops use the private Guacamole gateway; AWS desktops open AWS WorkSpaces Web Access in a new tab.</div>
  `;
  const welcome = root.querySelector(".welcome");
  welcome ? welcome.insertAdjacentElement("afterend", panel) : root.prepend(panel);

  const $ = (id) => document.getElementById(id);
  const message = $("apexBrokerMessage");
  const loginButton = $("apexBrokerLogin");
  const accountBox = $("apexBrokerAccount");
  const upgradeButton = $("apexBrokerUpgrade");
  const createButton = $("apexBrokerCreate");
  const machineList = $("apexBrokerMachines");
  let config = null;
  let accessToken = "";
  let busy = false;
  const activeStreams = new Map();

  function status(text, kind = "") {
    message.textContent = text;
    message.dataset.kind = kind;
  }
  function randomText(bytes = 32) {
    const values = crypto.getRandomValues(new Uint8Array(bytes));
    return btoa(String.fromCharCode(...values)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  async function challenge(verifier) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  async function broker(path, options = {}) {
    const response = await fetch("/broker" + path, {
      ...options,
      headers: {
        ...(options.headers || {}),
        ...(accessToken ? { Authorization: "Bearer " + accessToken } : {})
      },
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Secure account request failed (" + response.status + ")");
    return data;
  }
  function clearAccount() {
    accessToken = "";
    accountBox.hidden = true;
    accountBox.textContent = "";
    upgradeButton.hidden = true;
    createButton.hidden = true;
    machineList.replaceChildren();
    loginButton.textContent = "Sign in securely";
    loginButton.disabled = false;
  }
  function addMachine(machine) {
    const row = document.createElement("div");
    row.className = "apex-machine-row";
    const info = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = machine.name;
    const meta = document.createElement("small");
    meta.textContent = machine.platform + " · " + machine.status;
    info.append(name, meta);
    const create = document.createElement("button");
    create.className = "apex-login";
    create.type = "button";
    create.textContent = "Create remote session";
    create.disabled = machine.status !== "ready";
    create.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      create.disabled = true;
      let sessionId = null;
      let viewer = null;
      try {
        const result = await broker("/v1/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ machineId: machine.id })
        });
        sessionId = result.session.id;
        const streamResult = await broker("/v1/sessions/" + encodeURIComponent(sessionId) + "/stream", {
          method: "POST",
          headers: { "X-Apex-Session-Credential": result.streamCredential }
        });
        viewer = document.createElement("div");
        viewer.className = "apex-remote-viewer";
        row.insertAdjacentElement("afterend", viewer);
        if (streamResult.stream.adapter === "aws-workspaces-web-access") {
          activeStreams.set(sessionId, { disconnect() {} });
          const showAwsResult = (data) => {
            viewer.replaceChildren();
            if (data.stream?.state === "starting") {
              const note = document.createElement("p");
              note.textContent = "Your AWS cloud PC is starting. Check again in a minute.";
              const retry = document.createElement("button");
              retry.type = "button";
              retry.className = "apex-login";
              retry.textContent = "Check connection";
              retry.addEventListener("click", async () => {
                retry.disabled = true;
                try {
                  const next = await broker("/v1/sessions/" + encodeURIComponent(sessionId) + "/stream", {
                    method: "POST",
                    headers: { "X-Apex-Session-Credential": result.streamCredential }
                  });
                  showAwsResult(next);
                } catch (error) {
                  status(error.message, "bad");
                  retry.disabled = false;
                }
              });
              viewer.append(note, retry);
              status("AWS is starting your cloud PC. Keep this page open and check again shortly.", "good");
              create.textContent = "Starting…";
              create.disabled = true;
              return;
            }
            if (typeof data.stream?.launchUrl !== "string") throw new Error("AWS did not return a browser sign-in URL.");
            const link = document.createElement("a");
            link.href = data.stream.launchUrl;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.className = "apex-login";
            link.textContent = "Open your Windows PC";
            link.style.display = "inline-block";
            link.style.textDecoration = "none";
            link.style.margin = "10px 0";
            link.style.padding = "11px 14px";
            link.style.borderRadius = "9px";
            link.style.fontWeight = "700";
            const note = document.createElement("p");
            note.textContent = "AWS WorkSpaces opens in a new tab. Sign in there with your assigned WorkSpaces directory account.";
            viewer.append(note, link);
            status("Your AWS Windows PC is ready. Open it in the new tab; the session expires at " + new Date(result.session.expiresAt).toLocaleTimeString() + ".", "good");
            create.textContent = "Connected";
            create.disabled = true;
          };
          showAwsResult(streamResult);
        } else {
          if (!window.ApexGuacClient) throw new Error("The browser streaming client did not load.");
          const remote = window.ApexGuacClient.mount(viewer, streamResult.stream);
          activeStreams.set(sessionId, remote);
          status("Your private Windows desktop stream is starting. The session expires at " + new Date(result.session.expiresAt).toLocaleTimeString() + ".", "good");
          create.textContent = "Connected";
        }
        const revoke = document.createElement("button");
        revoke.className = "apex-logout";
        revoke.type = "button";
        revoke.textContent = "Disconnect";
        revoke.addEventListener("click", async () => {
          revoke.disabled = true;
          try {
            await broker("/v1/sessions/" + encodeURIComponent(sessionId), { method: "DELETE" });
            activeStreams.get(sessionId)?.disconnect();
            activeStreams.delete(sessionId);
            status("Remote desktop disconnected and session revoked.", "good");
            revoke.textContent = "Disconnected";
            create.textContent = "Connect again";
            create.disabled = false;
          } catch (error) {
            status(error.message, "bad");
            revoke.disabled = false;
          }
        });
        row.append(revoke);
      } catch (error) {
        if (sessionId) await broker("/v1/sessions/" + encodeURIComponent(sessionId), { method: "DELETE" }).catch(() => {});
        viewer?.remove();
        status(error.message, "bad");
        create.disabled = false;
        create.textContent = "Connect";
      } finally { busy = false; }
    });
    row.append(info, create);
    machineList.append(row);
  }
  async function loadAccount() {
    const result = await broker("/v1/me");
    const account = result.account || {};
    accountBox.hidden = false;
    const planLabel = account.plan === "owner" ? "Owner · unlimited account quota" : (account.plan === "paid" ? "Paid · up to 3 machines" : "Free · 1 machine");
    accountBox.textContent = "Signed in" + (account.email ? " as " + account.email : "") + " · " + planLabel + ".";
    upgradeButton.hidden = account.isOwner || account.plan === "paid";
    createButton.hidden = false;
    loginButton.textContent = "Sign out";
    loginButton.className = "apex-logout";
    loginButton.disabled = false;
    const data = await broker("/v1/machines");
    machineList.replaceChildren();
    if (!data.machines.length) {
      const empty = document.createElement("p");
      empty.textContent = "No Windows PCs yet. Create one to queue a dedicated VM for this account.";
      machineList.append(empty);
    } else {
      data.machines.forEach(addMachine);
    }
    const maximum = account.limits && account.limits.machines;
    const activeMachines = data.machines.filter((machine) => !["disabled", "error"].includes(machine.status)).length;
    createButton.disabled = maximum !== null && maximum !== undefined && activeMachines >= maximum;
    createButton.textContent = createButton.disabled ? "Machine limit reached" : "Create Windows PC";
  }
  async function waitForMachine(machineId) {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10000));
      if (!accessToken) return;
      try {
        const data = await broker("/v1/machines");
        const machine = data.machines.find((item) => item.id === machineId);
        if (!machine) return;
        if (machine.status !== "provisioning") {
          await loadAccount();
          status(machine.status === "ready" ? "Your Windows PC is ready. Select Connect to open it." : "Windows PC setup failed on the cloud host. You can try creating another one.", machine.status === "ready" ? "good" : "bad");
          return;
        }
      } catch { return; }
    }
    status("Windows is still installing. Refresh the dashboard later to check its status.", "");
  }
  createButton.addEventListener("click", async () => {
    if (busy || !accessToken) return;
    busy = true;
    createButton.disabled = true;
    createButton.textContent = "Queueing Windows PC…";
    try {
      const result = await broker("/v1/machines", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "My Windows PC" })
      });
      status("Windows PC queued. Its dedicated VM will appear as ready after the cloud host finishes installation.", "good");
      await loadAccount();
      void waitForMachine(result.machine.id);
    } catch (error) {
      status(error.message, "bad");
      createButton.disabled = false;
      createButton.textContent = "Create Windows PC";
    } finally { busy = false; }
  });
  async function finishLogin() {
    const current = new URL(location.href);
    const code = current.searchParams.get("code");
    const returnedState = current.searchParams.get("state");
    if (!code) return false;
    const expectedState = sessionStorage.getItem("apex_oidc_state");
    const verifier = sessionStorage.getItem("apex_oidc_verifier");
    sessionStorage.removeItem("apex_oidc_state");
    sessionStorage.removeItem("apex_oidc_verifier");
    history.replaceState({}, document.title, location.pathname + location.hash);
    if (!expectedState || returnedState !== expectedState || !verifier) throw new Error("Sign-in state check failed. Please try again.");
    const redirectUri = config.redirectUri || (location.origin + "/");
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: config.clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier
    });
    const response = await fetch("/broker/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      cache: "no-store"
    });
    const tokenData = await response.json().catch(() => ({}));
    if (!response.ok || typeof tokenData.access_token !== "string") throw new Error(tokenData.error_description || tokenData.error || "Identity provider sign-in failed.");
    accessToken = tokenData.access_token;
    await loadAccount();
    status("Your account is authenticated. Machine access is scoped to your account.", "good");
    return true;
  }
  async function startLogin() {
    if (!config || busy) return;
    const state = randomText();
    const verifier = randomText(48);
    const codeChallenge = await challenge(verifier);
    sessionStorage.setItem("apex_oidc_state", state);
    sessionStorage.setItem("apex_oidc_verifier", verifier);
    const redirectUri = config.redirectUri || (location.origin + "/");
    const authorize = new URL(config.authorizationEndpoint);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: config.clientId,
      redirect_uri: redirectUri,
      scope: config.scope,
      audience: config.audience,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256"
    }).toString();
    location.assign(authorize.toString());
  }

  upgradeButton.addEventListener("click", async () => {
    if (busy || !accessToken) return;
    busy = true;
    upgradeButton.disabled = true;
    upgradeButton.textContent = "Opening secure checkout…";
    try {
      const result = await broker("/v1/billing/checkout", { method: "POST" });
      if (!result.checkoutUrl || new URL(result.checkoutUrl).hostname !== "checkout.stripe.com") {
        throw new Error("Payment provider returned an unexpected checkout destination.");
      }
      location.assign(result.checkoutUrl);
    } catch (error) {
      status(error.message, "bad");
      upgradeButton.disabled = false;
      upgradeButton.textContent = "Upgrade to Paid";
    } finally { busy = false; }
  });

  loginButton.addEventListener("click", async () => {
    if (accessToken) { clearAccount(); status("Signed out. Your access token was cleared from page memory."); return; }
    try { await startLogin(); } catch (error) { status(error.message, "bad"); }
  });

  (async () => {
    try {
      config = await broker("/config");
      if (!config.issuer || !config.authorizationEndpoint || !config.tokenEndpoint || !config.clientId || !config.audience) throw new Error("Identity provider configuration is incomplete.");
      if (config.redirectUri && new URL(config.redirectUri).origin !== location.origin) throw new Error("OIDC redirect URI must use this dashboard's origin.");
      await finishLogin();
      if (!accessToken) status("Secure account service is ready. Sign in to view your own machines.");
    } catch (error) {
      clearAccount();
      status(error.message || "Secure account service is unavailable.", "bad");
      loginButton.disabled = true;
    }
  })();
})();
