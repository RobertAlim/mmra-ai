/* MMRA website chat widget.
 * Add to your website:  <script src="https://YOUR-APP-URL/chat-widget.js" defer></script>
 * Conversations are recorded in the CRM; the Sales Development Agent replies to routine
 * questions when auto-reply is enabled for Website chat, and escalates others to staff.
 */
(function () {
  if (window.__mmraChat) return;
  window.__mmraChat = true;
  var script = document.currentScript;
  var base = script ? new URL(script.src).origin : "";
  var key = "mmra_chat_session";
  var session = localStorage.getItem(key);
  if (!session) {
    session = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/[^a-zA-Z0-9-]/g, "");
    localStorage.setItem(key, session);
  }
  var last = localStorage.getItem(key + "_last") || new Date(0).toISOString();

  var css = "#mmra-chat-btn{position:fixed;right:20px;bottom:20px;z-index:99999;background:#0f4c81;color:#fff;border:none;border-radius:24px;padding:12px 18px;font:600 14px system-ui;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.2)}" +
    "#mmra-chat{position:fixed;right:20px;bottom:76px;z-index:99999;width:330px;max-width:calc(100vw - 40px);height:440px;background:#fff;border:1px solid #dde3ea;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.18);display:none;flex-direction:column;font:14px system-ui;color:#16202c}" +
    "#mmra-chat header{background:#0f4c81;color:#fff;padding:10px 14px;border-radius:12px 12px 0 0;font-weight:600}" +
    "#mmra-chat .log{flex:1;overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:6px}" +
    "#mmra-chat .m{padding:7px 10px;border-radius:10px;max-width:85%;white-space:pre-wrap}#mmra-chat .you{align-self:flex-end;background:#e8f0f8}#mmra-chat .mmra{align-self:flex-start;background:#f1f3f5}" +
    "#mmra-chat form{display:flex;border-top:1px solid #eee}#mmra-chat input{flex:1;border:none;padding:10px;font:inherit;outline:none}#mmra-chat button{border:none;background:none;color:#0f4c81;font-weight:600;padding:0 14px;cursor:pointer}" +
    "#mmra-chat .note{font-size:11px;color:#777;padding:0 10px 6px}";
  var style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  var btn = document.createElement("button");
  btn.id = "mmra-chat-btn";
  btn.textContent = "Chat with us";
  var box = document.createElement("div");
  box.id = "mmra-chat";
  box.innerHTML = '<header>MMRA IT Solutions – CCTV</header><div class="log"></div><div class="note">Replies may be AI-assisted. Type STOP to end messages.</div><form><input placeholder="Type your message…" maxlength="2000" /><button type="submit">Send</button></form>';
  document.body.appendChild(btn);
  document.body.appendChild(box);
  var log = box.querySelector(".log");
  var input = box.querySelector("input");
  var seen = {};

  function add(from, text, at) {
    var id = from + "|" + text; // de-duplicate optimistic and polled copies
    if (seen[id]) return;
    seen[id] = 1;
    var d = document.createElement("div");
    d.className = "m " + from;
    d.textContent = text;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
  }

  function poll() {
    fetch(base + "/api/public/chat?session=" + encodeURIComponent(session) + "&after=" + encodeURIComponent(last))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        (d.messages || []).forEach(function (m) {
          add(m.from, m.text, m.at);
          last = m.at;
        });
        localStorage.setItem(key + "_last", last);
      })
      .catch(function () {});
  }

  btn.onclick = function () {
    var open = box.style.display === "flex";
    box.style.display = open ? "none" : "flex";
    if (!open) {
      if (!log.children.length) { last = new Date(0).toISOString(); poll(); }
      input.focus();
    }
  };

  box.querySelector("form").onsubmit = function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    input.value = "";
    var at = new Date().toISOString();
    add("you", text, "local-" + at);
    fetch(base + "/api/public/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: session, message: text }) })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (d.reply) add("mmra", d.reply, "reply-" + at); else if (d.error) add("mmra", d.error, "err-" + at); })
      .catch(function () { add("mmra", "Sorry, we couldn't send that. Please try again.", "err-" + at); });
  };

  setInterval(function () { if (box.style.display === "flex") poll(); }, 15000);
})();
