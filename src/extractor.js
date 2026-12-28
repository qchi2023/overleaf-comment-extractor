/**
 * Overleaf Comment Exporter — Read-Only Page Collector
 * Injected on demand into the active Overleaf tab (ISOLATED world).
 * Strictly read-only: issues only same-origin HTTP GET requests and never modifies Overleaf data.
 */
(function attachOverleafPageExtractor(root) {
  "use strict";

  const CONFIG = {
    docFetchConcurrency: 4,
    includeWalkMaxPasses: 8,
    historyTimeoutMs: 25000,
    domScrollStepRatio: 0.8,
    domMinScrollStepPx: 100,
    domScrollDelayMs: 160,
    domTopTolerancePx: 60,
  };

  const state = {
    stopRequested: false,
    progress: { stage: "idle", detail: "", done: 0, total: 0 },
  };

  function setProgress(stage, detail = "", done = 0, total = 0) {
    state.progress = { stage, detail, done, total };
  }

  class ExportStoppedError extends Error {
    constructor() {
      super("Export cancelled by user.");
      this.name = "ExportStoppedError";
    }
  }

  function throwIfStopped() {
    if (state.stopRequested) {
      throw new ExportStoppedError();
    }
  }

  function decodeMetaContent(raw) {
    if (raw === null || raw === undefined) return null;
    let value = String(raw).trim();
    for (let i = 0; i < 2 && value.includes("%"); i += 1) {
      try {
        const decoded = decodeURIComponent(value);
        if (decoded === value) break;
        value = decoded;
      } catch {
        break;
      }
    }
    if (!value) return "";
    if (/^[{[]/.test(value) || /^(true|false|null|-?\d)/.test(value)) {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  }

  function readMeta(...names) {
    for (const name of names) {
      const el = document.querySelector(`meta[name="${name}"]`);
      if (el && el.content !== undefined) {
        return decodeMetaContent(el.content);
      }
    }
    return null;
  }

  function detectOpenDocId() {
    const urlMatch = location.pathname.match(/\/doc\/([0-9a-f]{24})/i);
    if (urlMatch) return urlMatch[1];
    const metaDoc = readMeta("ol-openDocId", "ol-open-doc-id");
    if (metaDoc && /^[0-9a-f]{24}$/i.test(String(metaDoc))) return String(metaDoc);

    const openIds = [];
    const selectedItems = document.querySelectorAll('li[role="treeitem"][aria-selected="true"]');
    for (const item of selectedItems) {
      const entity = item.querySelector("[data-file-id]");
      if (entity && entity.getAttribute("data-file-type") === "doc") {
        openIds.push(entity.getAttribute("data-file-id"));
      }
    }
    return openIds.length === 1 ? openIds[0] : null;
  }

  function readProjectMetadata(core, projectId) {
    const projectMeta = readMeta("ol-project");
    const nameMeta = readMeta("ol-projectName", "ol-project-name", "ol-project_name");
    let title = typeof nameMeta === "string" ? nameMeta : "";
    let filesRoot = null;
    let rootDocId = null;

    if (projectMeta && typeof projectMeta === "object") {
      title = title || projectMeta.name || projectMeta.projectName || "";
      filesRoot = projectMeta.rootFolder || projectMeta.root_folder || projectMeta.files || null;
      rootDocId = projectMeta.rootDocId || projectMeta.rootDoc_id || projectMeta.root_doc_id || null;
    }

    if (!title) {
      title = String(document.title || "")
        .replace(/\s*[-–—|]\s*Overleaf.*$/i, "")
        .replace(/^Overleaf\s*[-–—|]\s*/i, "")
        .trim();
    }

    return {
      title: core.cleanText(title) || projectId,
      filesRoot,
      rootDocId: rootDocId ? String(rootDocId) : null,
    };
  }

  async function fetchReadOnly(path, responseType, core) {
    throwIfStopped();
    const res = await fetch(path, {
      method: "GET",
      credentials: "include",
      headers: {
        Accept: responseType === "json" ? "application/json, text/plain, */*" : "text/plain, */*",
      },
    });

    if (res.status === 401) {
      const err = new Error("Not signed in to Overleaf in this tab. Reload and sign in first.");
      err.status = 401;
      throw err;
    }
    if (res.status === 403) {
      const err = new Error("Overleaf denied access (HTTP 403). Check project access in this tab.");
      err.status = 403;
      throw err;
    }
    if (!res.ok) {
      const err = new Error(`Overleaf endpoint ${path} returned HTTP ${res.status}.`);
      err.status = res.status;
      throw err;
    }

    if (responseType === "doc" || responseType === "text") {
      // Preserve UTF-8 BOM because Overleaf character offsets include it
      const buffer = await res.arrayBuffer();
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(buffer);
      if (responseType === "doc") {
        return {
          text,
          name: core.fileNameFromDisposition(res.headers.get("content-disposition")),
        };
      }
      return text;
    }

    return res.json();
  }

  async function mapWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;

    async function runWorker() {
      while (cursor < items.length) {
        throwIfStopped();
        const idx = cursor;
        cursor += 1;
        results[idx] = await worker(items[idx], idx);
      }
    }

    const count = Math.min(Math.max(1, limit), items.length);
    await Promise.all(Array.from({ length: count }, () => runWorker()));
    return results;
  }

  async function fetchDocumentSource(projectId, docId, core) {
    const encoded = encodeURIComponent(docId);
    try {
      return await fetchReadOnly(`/Project/${projectId}/doc/${encoded}/download`, "doc", core);
    } catch (err) {
      if (err.status === 404) {
        return fetchReadOnly(`/project/${projectId}/doc/${encoded}/download`, "doc", core);
      }
      throw err;
    }
  }

  async function readProjectHistory(projectId, core) {
    const changes = [];
    const deadline = Date.now() + CONFIG.historyTimeoutMs;
    try {
      while (Date.now() < deadline) {
        throwIfStopped();
        setProgress("history", `Scanning history (${changes.length} entries)...`, changes.length, 0);
        const page = await fetchReadOnly(
          `/project/${projectId}/changes?since=${changes.length}&paginated=true`,
          "json",
          core
        );
        const batch = Array.isArray(page) ? page : page?.changes || [];
        changes.push(...batch);
        if (!page?.hasMore || !batch.length) break;
      }
    } catch (err) {
      if (err instanceof ExportStoppedError) throw err;
    }
    return changes;
  }

  async function scanCurrentEditorDom(core) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const scroller = document.querySelector(".cm-scroller");
    const cmContent = document.querySelector(".cm-content");
    const currentFile = core.cleanText(
      Array.from(document.querySelectorAll(".ol-cm-breadcrumbs div"))
        .map((el) => el.textContent)
        .filter(Boolean)
        .join("/")
    ) || "(current file)";

    const entryMap = new Map();
    const highlightMap = new Map();
    const getContentTop = () => (cmContent ? cmContent.getBoundingClientRect().top : 0);

    function harvestDom() {
      const reviewRoot =
        document.querySelector("#review-panel-current-file") ||
        document.querySelector(".review-panel-container") ||
        document;

      for (const el of reviewRoot.querySelectorAll(".review-panel-entry-comment")) {
        const notes = Array.from(el.querySelectorAll(".review-panel-comment"))
          .map((box) => ({
            author: core.cleanText(box.querySelector(".review-panel-entry-user")?.textContent),
            time: core.cleanText(box.querySelector(".review-panel-entry-time")?.textContent),
            body: core.cleanText(
              box.querySelector(".review-panel-comment-body")?.textContent ||
              box.querySelector(".review-panel-expandable-content")?.textContent
            ),
          }))
          .filter((n) => n.body);
        if (!notes.length) continue;

        const pos = Number(el.dataset.pos);
        const top = Number(el.dataset.top);
        const key = `${Number.isFinite(pos) ? pos : ""}|${core.normWhitespace(notes[0].body)}`;
        if (!entryMap.has(key)) entryMap.set(key, { pos, top, notes });
      }

      const ct = getContentTop();
      const highlightSelector =
        ".cm-content .ol-cm-change-c, .cm-content .ol-cm-change-highlight-c, .cm-content .ol-cm-change-focus-c";
      for (const el of document.querySelectorAll(highlightSelector)) {
        const text = core.cleanText(el.textContent);
        if (!text) continue;
        const rects = Array.from(el.getClientRects()).filter((r) => r.width && r.height);
        const rect = rects[0] || el.getBoundingClientRect();
        const top = rect.top - ct;
        const context = core.cleanText(el.closest(".cm-line")?.textContent || "");
        const key = `${Math.round(top)}|${core.normWhitespace(text)}`;
        if (!highlightMap.has(key)) highlightMap.set(key, { top, text, context });
      }
    }

    if (scroller) {
      const originalTop = scroller.scrollTop;
      try {
        const step = Math.max(
          CONFIG.domMinScrollStepPx,
          Math.floor(scroller.clientHeight * CONFIG.domScrollStepRatio)
        );
        harvestDom();
        for (let y = 0; y <= scroller.scrollHeight; y += step) {
          throwIfStopped();
          scroller.scrollTop = y;
          await sleep(CONFIG.domScrollDelayMs);
          harvestDom();
        }
        scroller.scrollTop = scroller.scrollHeight;
        await sleep(CONFIG.domScrollDelayMs);
        harvestDom();
      } finally {
        scroller.scrollTop = originalTop;
      }
    } else {
      harvestDom();
    }

    const highlights = Array.from(highlightMap.values());
    return Array.from(entryMap.values()).map((entry) => {
      let best = null;
      if (Number.isFinite(entry.top)) {
        for (const h of highlights) {
          const dist = Math.abs(h.top - entry.top);
          if (dist <= CONFIG.domTopTolerancePx && (!best || dist < Math.abs(best.top - entry.top))) {
            best = h;
          }
        }
      }
      return {
        file: currentFile,
        pos: entry.pos,
        fragment: best?.text || "",
        context: best?.context || "",
        notes: entry.notes,
        rootBody: core.normWhitespace(entry.notes[0].body),
      };
    });
  }

  async function collectInternal(userOptions = {}) {
    const core = root.OverleafExporterCore;
    if (!core) {
      return { ok: false, error: "Core exporter module was not loaded." };
    }

    state.stopRequested = false;
    setProgress("init", "Detecting Overleaf project...", 0, 0);

    const metaPid = readMeta("ol-project_id", "ol-projectId", "ol-project-id");
    const projectId = core.parseProjectId(location.pathname, metaPid);
    if (!projectId) {
      return { ok: false, error: "Open an Overleaf project editor tab first (URL must include /project/<id>)." };
    }

    const options = {
      includeResolved: userOptions.includeResolved !== false,
      includeChanges: Boolean(userOptions.includeChanges),
      currentFileOnly: Boolean(userOptions.currentFileOnly),
      reviewer: String(userOptions.reviewer || "").trim(),
      includeContext: userOptions.includeContext !== false,
    };

    const openDocId = options.currentFileOnly ? detectOpenDocId() : null;
    if (options.currentFileOnly && !openDocId) {
      return {
        ok: false,
        error: "Could not detect which file is currently open. Click the file in the left tree or turn off 'This file only'.",
      };
    }

    const warnings = [];
    const metadata = readProjectMetadata(core, projectId);
    let rootDocId = metadata.rootDocId;

    // 1. Fetch comment threads
    setProgress("threads", "Fetching comment threads...", 0, 0);
    let rawThreads = null;
    try {
      rawThreads = await fetchReadOnly(`/project/${projectId}/threads`, "json", core);
    } catch (err) {
      if (err instanceof ExportStoppedError || err.status === 401 || err.status === 403) throw err;
      warnings.push(`Could not read /threads endpoint (${err.message}); falling back to DOM scan.`);
    }

    // 2. Fetch separate resolved thread IDs if available
    let resolvedIds = [];
    try {
      const resolvedPayload = await fetchReadOnly(`/project/${projectId}/resolved-thread-ids`, "json", core);
      if (Array.isArray(resolvedPayload)) {
        resolvedIds = resolvedPayload.map(String);
      } else if (Array.isArray(resolvedPayload?.resolvedThreadIds)) {
        resolvedIds = resolvedPayload.resolvedThreadIds.map(String);
      }
    } catch (err) {
      if (err instanceof ExportStoppedError) throw err;
      if (err.status !== 404) {
        warnings.push("Could not read /resolved-thread-ids; using thread-level resolved flag.");
      }
    }

    // 3. Fetch comment & tracked-change ranges
    setProgress("ranges", "Fetching comment anchors...", 0, 0);
    let rangesPayload = null;
    try {
      rangesPayload = await fetchReadOnly(`/project/${projectId}/ranges`, "json", core);
    } catch (err) {
      if (err instanceof ExportStoppedError || err.status === 401 || err.status === 403) throw err;
      warnings.push("Overleaf /ranges endpoint was unavailable; used DOM fallback for active editor highlights.");
    }

    const docIdToPath = {};
    for (const entry of core.flattenFiles(metadata.filesRoot)) {
      docIdToPath[entry.docId] = entry.pathname;
    }

    const rangeEntries = core.normalizeDocumentRanges(rangesPayload);
    const hasRanges = rangeEntries.length > 0;
    const docTexts = {};
    const docNames = {};
    let domFallbackEntries = [];
    let extractionMode = "api_ranges";
    let recoveredAnchors = {};

    if (hasRanges) {
      // Determine which docs need source text
      const targetDocIds = [
        ...new Set(
          rangeEntries
            .filter((e) => !openDocId || e.docId === openDocId)
            .filter((e) => e.comments.length > 0 || (options.includeChanges && e.changes.length > 0))
            .map((e) => e.docId)
        ),
      ];
      if (rootDocId && !targetDocIds.includes(rootDocId)) {
        targetDocIds.push(rootDocId);
      }

      let fetchedCount = 0;
      const totalInitial = targetDocIds.length;
      async function fetchDocsBatch(ids, warnOnFail) {
        await mapWithConcurrency(ids, CONFIG.docFetchConcurrency, async (docId) => {
          try {
            const doc = await fetchDocumentSource(projectId, docId, core);
            docTexts[docId] = doc.text;
            if (doc.name) docNames[docId] = doc.name;
          } catch (err) {
            if (err instanceof ExportStoppedError) throw err;
            if (warnOnFail) {
              warnings.push(`Could not read source text for ${docIdToPath[docId] || docId}.`);
            }
          }
          fetchedCount += 1;
          setProgress("files", `Reading LaTeX files (${fetchedCount}/${totalInitial})...`, fetchedCount, totalInitial);
        });
      }

      if (targetDocIds.length) {
        setProgress("files", `Reading ${targetDocIds.length} LaTeX file(s)...`, 0, targetDocIds.length);
        await fetchDocsBatch(targetDocIds, true);
      }

      // Resolve folder paths via /entities when meta tree isn't embedded
      if (!Object.keys(docIdToPath).length) {
        let entityPaths = [];
        try {
          const listing = await fetchReadOnly(`/project/${projectId}/entities`, "json", core);
          entityPaths = (listing?.entities || [])
            .filter((e) => e?.type === "doc" && typeof e.path === "string")
            .map((e) => e.path.replace(/^\/+/, ""));
        } catch (err) {
          if (err instanceof ExportStoppedError) throw err;
        }

        // For multi-file projects without known rootDocId, read remaining docs so root + reading order resolve cleanly
        if (!rootDocId && entityPaths.filter((p) => /\.tex$/i.test(p)).length > 1) {
          const remainingIds = [...new Set(rangeEntries.map((e) => e.docId))].filter((id) => !(id in docTexts));
          if (remainingIds.length) {
            await fetchDocsBatch(remainingIds, false);
          }
        }

        Object.assign(docIdToPath, core.placeDocPaths(docNames, entityPaths));
        if (!rootDocId) {
          const byPath = {};
          for (const [id, text] of Object.entries(docTexts)) {
            if (docIdToPath[id]) byPath[docIdToPath[id]] = text;
          }
          const pickedRoot = core.pickRootPath(byPath);
          if (pickedRoot) {
            rootDocId = Object.keys(docIdToPath).find((id) => docIdToPath[id] === pickedRoot) || null;
          }
        }
      }

      // Follow \input / \include files so figure/table numbers remain consistent
      const pathToDocId = {};
      for (const [id, path] of Object.entries(docIdToPath)) pathToDocId[path] = id;
      for (let pass = 0; pass < CONFIG.includeWalkMaxPasses; pass += 1) {
        throwIfStopped();
        const wanted = [];
        for (const [id, text] of Object.entries(docTexts)) {
          const curPath = docIdToPath[id] || "";
          for (const ref of core.findIncludes(text)) {
            const targetPath = core.resolveInclude(ref, pathToDocId, curPath);
            const targetId = targetPath ? pathToDocId[targetPath] : null;
            if (targetId && !(targetId in docTexts) && !wanted.includes(targetId)) {
              wanted.push(targetId);
            }
          }
        }
        if (!wanted.length) break;
        await fetchDocsBatch(wanted, false);
      }

      // Attempt non-fatal recovery for anchors whose live text was deleted
      const lostIds = rangeEntries
        .filter((e) => !openDocId || e.docId === openDocId)
        .flatMap((e) => e.comments)
        .filter((c) => !(c?.op?.c || c?.c))
        .map((c) => String(c?.op?.t || c?.t || ""))
        .filter(Boolean);

      if (lostIds.length) {
        const historyChanges = await readProjectHistory(projectId, core);
        recoveredAnchors = core.recoverAnchorsFromHistory(historyChanges, lostIds);
      }
    } else {
      extractionMode = "dom_fallback";
      setProgress("dom", "Scanning editor highlights (DOM fallback)...", 0, 0);
      domFallbackEntries = await scanCurrentEditorDom(core);
    }

    throwIfStopped();
    setProgress("building", "Formatting export...", 0, 0);

    const payload = core.assembleExport({
      projectId,
      projectName: metadata.title,
      rawThreads,
      resolvedIds,
      rangesPayload: hasRanges ? rangesPayload : null,
      docTexts,
      docIdToPath,
      rootDocId,
      openDocId,
      options,
      recoveredAnchors,
      domFallbackEntries,
      extractionMode,
      warnings,
    });

    if (payload.summary.deleted_anchor_count > 0) {
      payload.warnings.push(
        `${payload.summary.deleted_anchor_count} comment(s) point to deleted text; line numbers are approximate.`
      );
    }

    setProgress("done", "Export ready.", 1, 1);
    return { ok: true, payload };
  }

  async function collect(userOptions) {
    try {
      return await collectInternal(userOptions);
    } catch (err) {
      const stopped = err instanceof ExportStoppedError;
      setProgress(stopped ? "stopped" : "error", err?.message || String(err), 0, 0);
      return {
        ok: false,
        stopped,
        error: err?.message || String(err),
      };
    }
  }

  root.__overleafCommentExporter = {
    CONFIG,
    collect,
    requestStop() {
      state.stopRequested = true;
    },
    getProgress() {
      return state.progress;
    },
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
