"use strict";

const state = {
  tabId: null,
  data: null,
  recordingActionPending: false,
  mode: "domains",
  query: "",
  refreshInFlight: false
};

const elements = {
  pageLabel: document.querySelector("#page-label"),
  domainCount: document.querySelector("#domain-count"),
  hostCount: document.querySelector("#host-count"),
  requestCount: document.querySelector("#request-count"),
  monitorStatus: document.querySelector("#monitor-status"),
  monitorToggle: document.querySelector("#monitor-toggle"),
  filter: document.querySelector("#filter"),
  resultLabel: document.querySelector("#result-label"),
  results: document.querySelector("#results"),
  copyHosts: document.querySelector("#copy-hosts"),
  copyDomains: document.querySelector("#copy-domains"),
  export: document.querySelector("#export"),
  clear: document.querySelector("#clear"),
  rowTemplate: document.querySelector("#row-template")
};

function summarizeTypes(types = {}) {
  return Object.entries(types)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([type, count]) => `${type.replaceAll("_", " ")} ${count}`)
    .join(" · ");
}

function domainRows() {
  return Object.values(state.data?.domains || {}).map(domain => ({
    name: domain.name,
    count: domain.count,
    types: domain.types,
    firstParty: domain.name === state.data.pageDomain
  }));
}

function hostRows() {
  return Object.values(state.data?.domains || {}).flatMap(domain =>
    Object.values(domain.hosts || {}).map(host => ({
      name: host.name,
      count: host.count,
      types: host.types,
      firstParty: domain.name === state.data.pageDomain
    }))
  );
}

function matchingRows(rows) {
  const query = state.query.trim().toLowerCase();

  return rows
    .filter(row => !query || row.name.includes(query))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function visibleRows() {
  return matchingRows(state.mode === "domains" ? domainRows() : hostRows());
}

function setControlsEnabled(rows) {
  const hasRequests = (state.data?.totalRequests || 0) > 0;
  const query = state.query.trim().toLowerCase();
  elements.copyHosts.disabled = !hostRows().some(row => row.name.includes(query));
  elements.copyDomains.disabled = !domainRows().some(row => row.name.includes(query));
  elements.export.disabled = rows.length === 0;
  elements.clear.disabled = !hasRequests || isRecording() || state.recordingActionPending;
}

function render() {
  const domains = domainRows();
  const hosts = hostRows();
  const rows = visibleRows();

  elements.domainCount.textContent = domains.length.toLocaleString();
  elements.hostCount.textContent = hosts.length.toLocaleString();
  elements.requestCount.textContent =
    (state.data?.totalRequests || 0).toLocaleString();

  elements.pageLabel.textContent =
    state.data?.pageUrl || "No recording for this tab";
  elements.pageLabel.title = state.data?.pageUrl || "";

  elements.resultLabel.textContent =
    state.mode === "domains" ? "Domains contacted" : "Exact hosts contacted";

  setControlsEnabled(rows);
  elements.results.replaceChildren();

  if (!rows.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = state.query
      ? "No matching entries."
      : state.data?.startedAt == null
        ? "Start recording to collect requests from this tab."
        : "No requests recorded.";
    elements.results.append(empty);
    return;
  }

  const fragment = document.createDocumentFragment();

  for (const row of rows) {
    const node = elements.rowTemplate.content.firstElementChild.cloneNode(true);
    node.classList.toggle("first-party", row.firstParty);
    node.querySelector(".name").textContent = row.name;
    node.querySelector(".types").textContent = summarizeTypes(row.types);
    node.querySelector(".count").textContent = row.count.toLocaleString();
    const copyButton = node.querySelector(".copy-row");
    copyButton.setAttribute("aria-label", `Copy ${row.name}`);
    node.addEventListener("click", () => copyNames(copyButton, [row.name]));
    fragment.append(node);
  }

  elements.results.append(fragment);
}

function isRecording() {
  return state.data?.startedAt != null && state.data.stoppedAt === null;
}

function renderRecordingState() {
  const recording = isRecording();
  const startedAt = state.data?.startedAt;
  let label = "Idle";
  if (startedAt != null) {
    const elapsed = Math.max(0, Math.floor(((state.data.stoppedAt ?? Date.now()) - startedAt) / 1000));
    const minutes = Math.floor(elapsed / 60);
    const seconds = String(elapsed % 60).padStart(2, "0");
    label = `${recording ? "Recording" : "Stopped"} · ${minutes}:${seconds}`;
  }

  elements.monitorStatus.classList.toggle("paused", !recording);
  elements.monitorStatus.querySelector("span").textContent = label;
  elements.monitorToggle.textContent = recording ? "Stop" : "Start";
  elements.monitorToggle.setAttribute("aria-pressed", String(recording));
  elements.monitorToggle.title = recording
    ? "Stop recording this tab"
    : "Start a new recording in this tab";
}

function showError(message) {
  elements.pageLabel.textContent = message;
  elements.pageLabel.title = message;
  elements.pageLabel.classList.add("error");
}

async function refresh() {
  if (state.tabId === null || state.refreshInFlight || state.recordingActionPending) return;

  state.refreshInFlight = true;

  try {
    const data = await browser.runtime.sendMessage({
      type: "getTabData",
      tabId: state.tabId
    });

    if (!data) {
      throw new Error("The background page returned no data.");
    }

    if (state.recordingActionPending) return;
    state.data = data;
    elements.pageLabel.classList.remove("error");
    renderRecordingState();
    render();
  } catch (error) {
    console.error("Tab Domain Recorder could not refresh the popup:", error);
    showError("Could not read this tab. Reopen the popup to retry.");
  } finally {
    state.refreshInFlight = false;
  }
}

function copyWithSelection(text) {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.readOnly = true;
  textarea.setAttribute("aria-hidden", "true");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  document.body.append(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);

  let copied = false;

  try {
    copied = document.execCommand("copy");
  } finally {
    textarea.remove();
  }

  return copied;
}

function copyText(text) {
  if (!text) {
    return Promise.reject(new Error("There are no domains to copy."));
  }

  // Keep a synchronous fallback inside the trusted click event for Firefox.
  if (copyWithSelection(text)) {
    return Promise.resolve();
  }

  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }

  return Promise.reject(new Error("Clipboard access is unavailable."));
}

function setButtonFeedback(button, text) {
  const original = button.dataset.copyLabel ?? button.textContent;
  button.dataset.copyLabel = original;
  button.textContent = text;
  window.setTimeout(() => {
    if (button.isConnected) button.textContent = original;
  }, 900);
}

function copyNames(button, names) {
  copyText(names.join("\n"))
    .then(() => setButtonFeedback(button, "Copied"))
    .catch(error => {
      console.error("Tab Domain Recorder could not copy the list:", error);
      setButtonFeedback(button, "Copy failed");
    });
}

elements.filter.addEventListener("input", event => {
  state.query = event.target.value.toLowerCase();
  render();
});

document.querySelectorAll(".mode").forEach(button => {
  button.addEventListener("click", () => {
    state.mode = button.dataset.mode;
    document.querySelectorAll(".mode").forEach(candidate => {
      const selected = candidate === button;
      candidate.classList.toggle("active", selected);
      candidate.setAttribute("aria-pressed", String(selected));
    });
    render();
  });
});

async function updateRecording(type) {
  if (state.tabId === null || state.recordingActionPending) return;
  state.recordingActionPending = true;
  elements.monitorToggle.disabled = true;
  elements.clear.disabled = true;

  try {
    const data = await browser.runtime.sendMessage({
      type,
      tabId: state.tabId
    });

    if (!data) throw new Error("No response from the background page.");
    state.data = data;
    elements.pageLabel.classList.remove("error");
    renderRecordingState();
    render();
  } catch (error) {
    console.error("Tab Domain Recorder could not change recording state:", error);
    showError("Could not change recording state.");
  } finally {
    state.recordingActionPending = false;
    elements.monitorToggle.disabled = false;
    setControlsEnabled(visibleRows());
  }
}

elements.monitorToggle.addEventListener("click", () => {
  updateRecording(isRecording() ? "stopRecording" : "startRecording");
});

elements.copyHosts.addEventListener("click", () => {
  copyNames(elements.copyHosts, matchingRows(hostRows()).map(row => row.name));
});

elements.copyDomains.addEventListener("click", () => {
  copyNames(elements.copyDomains, matchingRows(domainRows()).map(row => row.name));
});

elements.export.addEventListener("click", () => {
  const lines = [
    ["name", "requests", "resource_types", "first_party"],
    ...visibleRows().map(row => [
      row.name,
      row.count,
      summarizeTypes(row.types),
      row.firstParty ? "yes" : "no"
    ])
  ];

  const csv = lines
    .map(fields =>
      fields
        .map(value => `"${String(value).replaceAll('"', '""')}"`)
        .join(",")
    )
    .join("\n");

  const url = URL.createObjectURL(
    new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" })
  );
  const link = document.createElement("a");
  const timestamp = new Date().toISOString().replaceAll(":", "-");
  link.href = url;
  link.download = `tab-domain-recorder-${state.mode}-${timestamp}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
});

elements.clear.addEventListener("click", () => {
  updateRecording("clearTabData");
});

(async () => {
  try {
    const [tab] = await browser.tabs.query({
      active: true,
      currentWindow: true
    });

    if (!Number.isInteger(tab?.id)) {
      showError("No active tab");
      return;
    }

    state.tabId = tab.id;
    await refresh();
    window.setInterval(refresh, 1000);
  } catch (error) {
    console.error("Tab Domain Recorder could not initialize the popup:", error);
    showError("Could not initialize Tab Domain Recorder.");
  }
})();
