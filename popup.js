/**
 * Overleaf Comment Exporter — Popup Controller
 * Cross-browser Manifest V3 controller (Chrome, Edge, Firefox 109+).
 */
(function initPopup() {
  "use strict";

  const CONFIG = {
    storagePrefsKey: "overleaf_exporter_prefs_v1",
    progressPollIntervalMs: 250,
    blobRevokeDelayMs: 15000,
    defaults: {
      includeResolved: false,
      includeChanges: false,
      includeContext: true,
      currentFileOnly: false,
      reviewer: "",
      formats: {
        markdown: true,
        json: true,
      },
    },
  };

  const extApi = typeof browser !== "undefined" ? browser : chrome;
  const core = globalThis.OverleafExporterCore;

  const ui = {
    statusPill: document.getElementById("statusPill"),
    statusDesc: document.getElementById("statusDesc"),
    optResolved: document.getElementById("optResolved"),
    optChanges: document.getElementById("optChanges"),
    optContext: document.getElementById("optContext"),
    optCurrentFile: document.getElementById("optCurrentFile"),
    optReviewer: document.getElementById("optReviewer"),
    fmtMd: document.getElementById("fmtMd"),
    fmtJson: document.getElementById("fmtJson"),
    exportBtn: document.getElementById("exportBtn"),
    copyMdBtn: document.getElementById("copyMdBtn"),
    stopBtn: document.getElementById("stopBtn"),
    progressBox: document.getElementById("progressBox"),
    resultCard: document.getElementById("resultCard"),
  };

  let activeTab = null;
  let pollTimer = null;
  let lastMarkdown = "";
  let busy = false;

  function storageGet(keys) {
    const area = extApi.storage.local;
    const maybePromise = area.get(keys);
    if (maybePromise && typeof maybePromise.then === "function") {
      return maybePromise;
    }
    return new Promise((resolve) => area.get(keys, resolve));
  }

  function storageSet(items) {
    const area = extApi.storage.local;
    const maybePromise = area.set(items);
    if (maybePromise && typeof maybePromise.then === "function") {
      return maybePromise;
    }
    return new Promise((resolve) => area.set(items, resolve));
  }

  function queryActiveTab() {
    const query = { active: true, currentWindow: true };
    const maybePromise = extApi.tabs.query(query);
    if (maybePromise && typeof maybePromise.then === "function") {
      return maybePromise.then((tabs) => tabs[0] || null);
    }
    return new Promise((resolve) => extApi.tabs.query(query, (tabs) => resolve((tabs && tabs[0]) || null)));
  }

  function runScript(details) {
    const maybePromise = extApi.scripting.executeScript(details);
    if (maybePromise && typeof maybePromise.then === "function") {
      return maybePromise;
    }
    return new Promise((resolve, reject) => {
      extApi.scripting.executeScript(details, (res) => {
        if (extApi.runtime?.lastError) reject(new Error(extApi.runtime.lastError.message));
        else resolve(res);
      });
    });
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);

    function fallbackAnchor() {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename.split("/").pop();
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), CONFIG.blobRevokeDelayMs);
    }

    if (extApi.downloads && typeof extApi.downloads.download === "function") {
      const req = {
        url,
        filename,
        saveAs: false,
        conflictAction: "uniquify",
      };
      try {
        const maybePromise = extApi.downloads.download(req);
        if (maybePromise && typeof maybePromise.then === "function") {
          return maybePromise
            .then(() => {
              setTimeout(() => URL.revokeObjectURL(url), CONFIG.blobRevokeDelayMs);
            })
            .catch(() => fallbackAnchor());
        }
        return new Promise((resolve) => {
          extApi.downloads.download(req, () => {
            if (extApi.runtime?.lastError) {
              fallbackAnchor();
            } else {
              setTimeout(() => URL.revokeObjectURL(url), CONFIG.blobRevokeDelayMs);
            }
            resolve();
          });
        });
      } catch {
        fallbackAnchor();
        return Promise.resolve();
      }
    }

    fallbackAnchor();
    return Promise.resolve();
  }

  function isOverleafProjectUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
      return Boolean(core.parseProjectId(parsed.pathname, ""));
    } catch {
      return false;
    }
  }

  function setStatus(kind, pillText, descText) {
    ui.statusPill.textContent = pillText;
    ui.statusPill.className = `status-pill status-${kind}`;
    ui.statusDesc.textContent = descText;
  }

  function readOptionsFromUi() {
    return {
      includeResolved: ui.optResolved.checked,
      includeChanges: ui.optChanges.checked,
      includeContext: ui.optContext.checked,
      currentFileOnly: ui.optCurrentFile.checked,
      reviewer: ui.optReviewer.value.trim(),
      formats: {
        markdown: ui.fmtMd.checked,
        json: ui.fmtJson.checked,
      },
    };
  }

  function applyOptionsToUi(prefs) {
    const merged = {
      ...CONFIG.defaults,
      ...(prefs || {}),
      formats: {
        ...CONFIG.defaults.formats,
        ...(prefs?.formats || {}),
      },
    };
    ui.optResolved.checked = Boolean(merged.includeResolved);
    ui.optChanges.checked = Boolean(merged.includeChanges);
    ui.optContext.checked = Boolean(merged.includeContext);
    ui.optCurrentFile.checked = Boolean(merged.currentFileOnly);
    ui.optReviewer.value = merged.reviewer || "";
    ui.fmtMd.checked = Boolean(merged.formats.markdown);
    ui.fmtJson.checked = Boolean(merged.formats.json);
  }

  async function savePrefs() {
    await storageSet({ [CONFIG.storagePrefsKey]: readOptionsFromUi() });
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling(tabId) {
    stopPolling();
    ui.progressBox.hidden = false;
    ui.progressBox.textContent = "Starting read-only export...";
    pollTimer = setInterval(async () => {
      try {
        const res = await runScript({
          target: { tabId },
          func: () => globalThis.__overleafCommentExporter?.getProgress?.() || null,
        });
        const prog = res?.[0]?.result;
        if (prog && prog.detail) {
          ui.progressBox.textContent = prog.detail;
        }
      } catch {
        // Ignore transient polling errors while tab is busy
      }
    }, CONFIG.progressPollIntervalMs);
  }

  function setBusy(nextBusy) {
    busy = nextBusy;
    const validTab = Boolean(activeTab && isOverleafProjectUrl(activeTab.url));
    ui.exportBtn.disabled = nextBusy || !validTab;
    ui.copyMdBtn.disabled = nextBusy || !validTab;
    ui.stopBtn.hidden = !nextBusy;
    if (!nextBusy) {
      stopPolling();
      ui.progressBox.hidden = true;
    }
  }

  function clearElement(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function renderError(message) {
    ui.resultCard.hidden = false;
    ui.resultCard.className = "card result-card result-err";
    ui.resultCard.textContent = message;
  }

  function renderSuccess(payload, savedFiles, copiedOnly) {
    const s = payload.summary;
    ui.resultCard.hidden = false;
    ui.resultCard.className = "card result-card result-ok";
    clearElement(ui.resultCard);

    const headline = document.createElement("div");
    headline.style.fontWeight = "700";
    headline.textContent = copiedOnly
      ? `Copied Markdown — ${s.thread_count} thread(s) (${s.open_count} open, ${s.resolved_count} resolved)`
      : `Exported ${s.thread_count} thread(s) (${s.open_count} open, ${s.resolved_count} resolved)`;
    ui.resultCard.appendChild(headline);

    const meta = document.createElement("div");
    meta.className = "subtitle";
    meta.style.marginTop = "2px";
    meta.textContent = copiedOnly
      ? `Mode: ${payload.extraction_mode}`
      : `Saved to Downloads: ${savedFiles.map((f) => f.filename).join(", ")}`;
    ui.resultCard.appendChild(meta);

    if (s.per_file.length) {
      const table = document.createElement("table");
      table.className = "result-table";
      for (const row of s.per_file) {
        const tr = document.createElement("tr");
        const tdFile = document.createElement("td");
        tdFile.textContent = row.file;
        const tdCount = document.createElement("td");
        tdCount.textContent = String(row.count);
        tr.appendChild(tdFile);
        tr.appendChild(tdCount);
        table.appendChild(tr);
      }
      ui.resultCard.appendChild(table);
    }

    if (payload.warnings && payload.warnings.length) {
      const ul = document.createElement("ul");
      ul.className = "warn-list";
      for (const w of payload.warnings) {
        const li = document.createElement("li");
        li.textContent = w;
        ul.appendChild(li);
      }
      ui.resultCard.appendChild(ul);
    }
  }

  async function runExtraction(options) {
    if (!activeTab?.id) {
      throw new Error("No active Overleaf tab found.");
    }
    await runScript({
      target: { tabId: activeTab.id },
      files: ["src/core.js", "src/extractor.js"],
    });
    startPolling(activeTab.id);
    const execResult = await runScript({
      target: { tabId: activeTab.id },
      func: (opts) => globalThis.__overleafCommentExporter.collect(opts),
      args: [options],
    });
    const result = execResult?.[0]?.result;
    if (!result) {
      throw new Error("The page extractor returned no result. Reload the Overleaf tab and try again.");
    }
    if (!result.ok) {
      throw new Error(result.error || "Extraction failed.");
    }
    return result.payload;
  }

  async function handleExport(copyOnly = false) {
    if (busy) return;
    const options = readOptionsFromUi();
    await savePrefs();

    if (!copyOnly) {
      const anyFormat = options.formats.markdown || options.formats.json;
      if (!anyFormat) {
        renderError("Select Markdown (.md) and/or JSON (.json) before exporting.");
        return;
      }
    }

    ui.resultCard.hidden = true;
    setStatus("working", "WORKING", "Reading comments from active Overleaf tab...");
    setBusy(true);

    try {
      const payload = await runExtraction(options);
      lastMarkdown = core.renderMarkdown(payload);

      if (copyOnly) {
        await navigator.clipboard.writeText(lastMarkdown);
        setStatus("ready", "COPIED", "Markdown copied to clipboard.");
        renderSuccess(payload, [], true);
        return;
      }

      const files = core.buildOutputFiles(payload, options.formats);
      if (!files.length) {
        renderError("No output files selected.");
        setStatus("ready", "READY", "Select Markdown (.md) or JSON (.json) and export again.");
        return;
      }

      for (const file of files) {
        await downloadFile(file.filename, file.content, file.mimeType);
      }

      setStatus("ready", "DONE", `Finished exporting ${payload.project.title}.`);
      renderSuccess(payload, files, false);
    } catch (err) {
      setStatus("blocked", "ERROR", "Export did not complete.");
      renderError(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleStop() {
    if (!activeTab?.id) return;
    ui.stopBtn.disabled = true;
    ui.progressBox.textContent = "Stopping export...";
    try {
      await runScript({
        target: { tabId: activeTab.id },
        func: () => globalThis.__overleafCommentExporter?.requestStop?.(),
      });
    } catch {
      // Ignore if tab is already closed or navigating
    } finally {
      ui.stopBtn.disabled = false;
    }
  }

  async function init() {
    const stored = await storageGet({ [CONFIG.storagePrefsKey]: CONFIG.defaults });
    applyOptionsToUi(stored[CONFIG.storagePrefsKey]);

    const persistEls = [
      ui.optResolved,
      ui.optChanges,
      ui.optContext,
      ui.optCurrentFile,
      ui.fmtMd,
      ui.fmtJson,
    ];
    for (const el of persistEls) {
      el.addEventListener("change", savePrefs);
    }
    ui.optReviewer.addEventListener("change", savePrefs);

    ui.exportBtn.addEventListener("click", () => handleExport(false));
    ui.copyMdBtn.addEventListener("click", () => handleExport(true));
    ui.stopBtn.addEventListener("click", handleStop);

    activeTab = await queryActiveTab();
    if (!activeTab || !isOverleafProjectUrl(activeTab.url)) {
      setStatus(
        "blocked",
        "NOT OVERLEAF",
        "Open an Overleaf project editor tab (/project/<id>), then click this icon again."
      );
      ui.exportBtn.disabled = true;
      ui.copyMdBtn.disabled = true;
      return;
    }

    const projectId = core.parseProjectId(new URL(activeTab.url).pathname, "");
    setStatus("ready", "READY", `Project detected (${projectId.slice(0, 8)}…). Click Export Files.`);
    ui.exportBtn.disabled = false;
    ui.copyMdBtn.disabled = false;
  }

  document.addEventListener("DOMContentLoaded", init);
})();
