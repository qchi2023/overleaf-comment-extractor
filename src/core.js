/**
 * Overleaf Comment Exporter — Pure Core Engine
 * Shared by the browser extension (globalThis.OverleafExporterCore) and Node tests (module.exports).
 * Contains no DOM or network side effects.
 */
(function attachOverleafExporterCore(root) {
  "use strict";

  const CONFIG = {
    schemaVersion: "1.0.0",
    defaultContextLines: 2,
    filenamePrefix: "overleaf_comments",
    maxPathSegmentLength: 80,
    maxSnippetLength: 160,
    domMatchKeyLength: 60,
  };

  function cleanText(value) {
    return String(value ?? "")
      .replace(/\r\n/g, "\n")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function normWhitespace(value) {
    return cleanText(value).replace(/\s+/g, " ");
  }

  function safeFilenameSegment(value, fallback = "overleaf-project") {
    const cleaned = String(value || "")
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ")
      .replace(/\s+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, CONFIG.maxPathSegmentLength);
    return cleaned || fallback;
  }

  function formatUtcTimestamp(dateObj = new Date()) {
    return dateObj.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  function formatPathStamp(dateObj = new Date()) {
    return formatUtcTimestamp(dateObj).replace(/:/g, "-");
  }

  function parseProjectId(pathname, metaProjectId) {
    const pathMatch = String(pathname || "").match(/\/project\/([0-9a-f]{24})(?:\/|$)/i);
    if (pathMatch) return pathMatch[1];
    const metaVal = String(metaProjectId || "").trim();
    if (/^[0-9a-f]{24}$/i.test(metaVal)) return metaVal;
    return null;
  }

  function normalizeTimestamp(raw) {
    if (raw === null || raw === undefined || raw === "") {
      return { iso: "", ms: null, display: "" };
    }
    let ms = null;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      ms = raw < 1e12 ? raw * 1000 : raw;
    } else if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
        const numeric = Number(trimmed);
        if (Number.isFinite(numeric)) {
          ms = numeric < 1e12 ? numeric * 1000 : numeric;
        }
      } else {
        const parsed = Date.parse(trimmed);
        if (Number.isFinite(parsed)) ms = parsed;
      }
    }
    if (ms === null || !Number.isFinite(ms)) {
      return { iso: "", ms: null, display: String(raw) };
    }
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) {
      return { iso: "", ms: null, display: String(raw) };
    }
    const iso = d.toISOString();
    const display = iso.slice(0, 16).replace("T", " ") + " UTC";
    return { iso, ms, display };
  }

  function formatAuthor(user, fallbackId) {
    if (user && typeof user === "object") {
      const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
      if (fullName) return fullName;
      if (user.name) return String(user.name).trim();
      if (user.email) return String(user.email).trim();
    }
    if (typeof user === "string" && user.trim()) return user.trim();
    if (fallbackId) return String(fallbackId).trim();
    return "Unknown";
  }

  function fileNameFromDisposition(headerValue) {
    if (!headerValue) return "";
    const utf8Match = String(headerValue).match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/i);
    if (utf8Match) {
      try {
        return decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ""));
      } catch {
        return utf8Match[1].trim().replace(/^"|"$/g, "");
      }
    }
    const basicMatch = String(headerValue).match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;]+)/i);
    if (basicMatch) {
      return (basicMatch[1] || basicMatch[2] || "").trim();
    }
    return "";
  }

  function flattenFiles(folderNode, prefix = "") {
    const out = [];
    if (!folderNode) return out;
    const nodes = Array.isArray(folderNode) ? folderNode : [folderNode];
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      const name = node.name && node.name !== "rootFolder" ? node.name : "";
      const nextPrefix = name ? (prefix ? `${prefix}/${name}` : name) : prefix;
      for (const doc of node.docs || []) {
        const docId = doc?._id || doc?.id;
        if (docId && doc?.name) {
          out.push({
            docId: String(docId),
            pathname: nextPrefix ? `${nextPrefix}/${doc.name}` : doc.name,
          });
        }
      }
      if (Array.isArray(node.folders)) {
        out.push(...flattenFiles(node.folders, nextPrefix));
      }
    }
    return out;
  }

  function placeDocPaths(docNamesById, entityPaths) {
    const cleanPaths = (entityPaths || [])
      .filter((p) => typeof p === "string" && p.trim())
      .map((p) => p.replace(/^\/+/, ""));
    const byBasename = new Map();
    for (const fullPath of cleanPaths) {
      const base = fullPath.split("/").pop();
      if (!byBasename.has(base)) byBasename.set(base, []);
      byBasename.get(base).push(fullPath);
    }

    const result = {};
    const used = new Set();
    for (const [docId, baseName] of Object.entries(docNamesById || {})) {
      if (!baseName) continue;
      const matches = (byBasename.get(baseName) || []).filter((p) => !used.has(p));
      if (matches.length === 1) {
        result[docId] = matches[0];
        used.add(matches[0]);
      } else if (matches.length > 1) {
        // Ambiguous duplicate basename across folders: keep basename with short docId suffix
        result[docId] = `${baseName} (${docId.slice(-6)})`;
      } else {
        result[docId] = baseName;
      }
    }
    return result;
  }

  function stripTexComment(line) {
    let escaped = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === "\\" && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === "%" && !escaped) {
        return line.slice(0, i);
      }
      escaped = false;
    }
    return line;
  }

  function findIncludes(texSource) {
    const refs = [];
    if (!texSource) return refs;
    const lines = String(texSource).split(/\r?\n/);
    const singleArgRe = /\\(?:input|include|subfile)\s*\{([^}]+)\}/g;
    const importRe = /\\(?:sub)?import\*?\s*\{([^}]+)\}\s*\{([^}]+)\}/g;
    for (const rawLine of lines) {
      const code = stripTexComment(rawLine);
      let m;
      while ((m = singleArgRe.exec(code)) !== null) {
        refs.push(m[1].trim());
      }
      while ((m = importRe.exec(code)) !== null) {
        const dir = m[1].trim().replace(/\/+$/, "");
        const file = m[2].trim().replace(/^\/+/, "");
        refs.push(dir ? `${dir}/${file}` : file);
      }
    }
    return refs;
  }

  function resolveInclude(ref, pathToDocId, currentPath = "") {
    if (!ref) return null;
    const cleanRef = ref.trim().replace(/^\.\//, "").replace(/^\/+/, "");
    const dir = currentPath.includes("/") ? currentPath.slice(0, currentPath.lastIndexOf("/")) : "";
    const candidates = [
      cleanRef,
      `${cleanRef}.tex`,
    ];
    if (dir) {
      candidates.push(`${dir}/${cleanRef}`, `${dir}/${cleanRef}.tex`);
    }
    for (const candidate of candidates) {
      if (pathToDocId && candidate in pathToDocId) return candidate;
    }
    return null;
  }

  function pickRootPath(textsByPath) {
    const entries = Object.entries(textsByPath || {});
    if (!entries.length) return null;
    const withDocClass = entries.filter(([, text]) => /\\documentclass(?:\[[^\]]*\])?\{/.test(text || ""));
    if (withDocClass.length === 1) return withDocClass[0][0];
    if (withDocClass.length > 1) {
      const mainMatch = withDocClass.find(([p]) => /(?:^|\/)main\.tex$/i.test(p));
      return mainMatch ? mainMatch[0] : withDocClass[0][0];
    }
    const fallbackMain = entries.find(([p]) => /(?:^|\/)main\.tex$/i.test(p));
    return fallbackMain ? fallbackMain[0] : entries[0][0];
  }

  function computeDocumentOrder(rootPath, textsByPath, pathToDocId) {
    const ordered = [];
    const visited = new Set();

    function visit(filePath) {
      if (!filePath || visited.has(filePath)) return;
      visited.add(filePath);
      ordered.push(filePath);
      const text = textsByPath[filePath] || "";
      for (const ref of findIncludes(text)) {
        const resolved = resolveInclude(ref, pathToDocId, filePath);
        if (resolved) visit(resolved);
      }
    }

    if (rootPath) visit(rootPath);
    const remaining = Object.keys(textsByPath || {})
      .filter((p) => !visited.has(p))
      .sort((a, b) => a.localeCompare(b));
    ordered.push(...remaining);
    return ordered;
  }

  function scanLatexStructure(orderedPaths, textsByPath) {
    const structureByPath = {};
    let figureCounter = 0;
    let tableCounter = 0;
    let currentSection = "";

    const headingRe = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{([^}]+)\}/;
    const beginFloatRe = /\\begin\{(figure|table)\*?\}/;
    const endFloatRe = /\\end\{(figure|table)\*?\}/;
    const captionRe = /\\caption(?:\[[^\]]*\])?\{([^}]+)\}/;

    for (const filePath of orderedPaths) {
      const rawText = textsByPath[filePath] || "";
      const lines = rawText.split(/\r?\n/);
      const lineMeta = new Array(lines.length);
      let activeFloat = null;

      for (let i = 0; i < lines.length; i += 1) {
        const code = stripTexComment(lines[i]);
        const headingMatch = code.match(headingRe);
        if (headingMatch) {
          currentSection = normWhitespace(headingMatch[2]);
        }

        const beginMatch = code.match(beginFloatRe);
        if (beginMatch) {
          const kind = beginMatch[1];
          if (kind === "figure") {
            figureCounter += 1;
            activeFloat = { kind: "Figure", number: figureCounter, caption: "" };
          } else {
            tableCounter += 1;
            activeFloat = { kind: "Table", number: tableCounter, caption: "" };
          }
        }

        if (activeFloat) {
          const capMatch = code.match(captionRe);
          if (capMatch && !activeFloat.caption) {
            activeFloat.caption = normWhitespace(capMatch[1]).slice(0, 120);
          }
        }

        lineMeta[i] = {
          section: currentSection,
          floatContext: activeFloat
            ? `${activeFloat.kind} ${activeFloat.number}${activeFloat.caption ? ` (${activeFloat.caption})` : ""}`
            : "",
        };

        if (activeFloat && endFloatRe.test(code)) {
          activeFloat = null;
        }
      }

      // Backfill caption onto earlier lines inside the same float block
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (i + 1 < lines.length && lineMeta[i].floatContext && lineMeta[i + 1].floatContext) {
          const curPrefix = lineMeta[i].floatContext.split(" (")[0];
          const nextPrefix = lineMeta[i + 1].floatContext.split(" (")[0];
          if (curPrefix === nextPrefix && lineMeta[i + 1].floatContext.length > lineMeta[i].floatContext.length) {
            lineMeta[i].floatContext = lineMeta[i + 1].floatContext;
          }
        }
      }

      structureByPath[filePath] = lineMeta;
    }

    return structureByPath;
  }

  function offsetToLocation(sourceText, rawOffset, spanText, contextLines = CONFIG.defaultContextLines) {
    const text = String(sourceText || "");
    if (!text) {
      return {
        lineStart: null,
        lineEnd: null,
        colStart: null,
        lineSnippet: "",
        contextBlock: [],
      };
    }

    const totalLen = text.length;
    const offset = Math.max(0, Math.min(totalLen, Number.isFinite(Number(rawOffset)) ? Number(rawOffset) : 0));
    const spanLen = typeof spanText === "string" ? spanText.length : 0;
    const endOffset = Math.max(offset, Math.min(totalLen, offset + spanLen));

    const lines = text.split("\n");
    const lineStarts = new Array(lines.length);
    let cursor = 0;
    for (let i = 0; i < lines.length; i += 1) {
      lineStarts[i] = cursor;
      cursor += lines[i].length + 1;
    }

    function indexForPos(pos) {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= pos) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    }

    const startIdx = indexForPos(offset);
    const endIdx = indexForPos(spanLen > 0 ? Math.max(offset, endOffset - 1) : offset);
    const colStart = offset - lineStarts[startIdx] + 1;

    const rawLine = lines[startIdx].replace(/\r$/, "");
    let lineSnippet = rawLine;
    if (spanLen > 0 && startIdx === endIdx) {
      const relStart = Math.max(0, offset - lineStarts[startIdx]);
      const relEnd = Math.min(rawLine.length, relStart + spanLen);
      lineSnippet = `${rawLine.slice(0, relStart)}▸${rawLine.slice(relStart, relEnd)}◂${rawLine.slice(relEnd)}`;
    } else if (spanLen > 0) {
      const relStart = Math.max(0, offset - lineStarts[startIdx]);
      lineSnippet = `${rawLine.slice(0, relStart)}▸${rawLine.slice(relStart)}◂ …`;
    }

    const pad = Math.max(0, Number(contextLines) || 0);
    const ctxStart = Math.max(0, startIdx - pad);
    const ctxEnd = Math.min(lines.length - 1, endIdx + pad);
    const contextBlock = [];
    for (let i = ctxStart; i <= ctxEnd; i += 1) {
      contextBlock.push({
        line: i + 1,
        text: lines[i].replace(/\r$/, ""),
        isTarget: i >= startIdx && i <= endIdx,
      });
    }

    return {
      lineStart: startIdx + 1,
      lineEnd: endIdx + 1,
      colStart,
      lineSnippet: lineSnippet.trim(),
      contextBlock,
    };
  }

  function normalizeDocumentRanges(rangesPayload) {
    const out = [];
    if (!rangesPayload) return out;
    const list = Array.isArray(rangesPayload)
      ? rangesPayload
      : Array.isArray(rangesPayload.docs)
        ? rangesPayload.docs
        : typeof rangesPayload === "object"
          ? Object.entries(rangesPayload).map(([id, val]) => ({ _id: id, ranges: val?.ranges || val }))
          : [];

    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const docId = item._id || item.id || item.doc_id || item.docId;
      if (!docId) continue;
      const ranges = item.ranges || item;
      const comments = Array.isArray(ranges?.comments) ? ranges.comments : [];
      const changes = Array.isArray(ranges?.changes) ? ranges.changes : [];
      out.push({ docId: String(docId), comments, changes });
    }
    return out;
  }

  function recoverAnchorsFromHistory(historyChanges, lostThreadIds) {
    const recovered = {};
    if (!Array.isArray(historyChanges) || !lostThreadIds || !lostThreadIds.length) {
      return recovered;
    }
    const targetSet = new Set(lostThreadIds.map(String));

    function inspectOps(ops) {
      if (!Array.isArray(ops)) return;
      for (const op of ops) {
        if (!op || typeof op !== "object") continue;
        const inner = op.op || op;
        const threadId = inner.t || inner.threadId || op.t;
        const text = inner.c || inner.commentText;
        if (threadId && targetSet.has(String(threadId)) && typeof text === "string" && text.length > 0) {
          if (!recovered[String(threadId)]) {
            recovered[String(threadId)] = text;
          }
        }
      }
    }

    for (const change of historyChanges) {
      if (!change || typeof change !== "object") continue;
      inspectOps(change.ops);
      inspectOps(change.operations);
      inspectOps(change.comments);
      if (Array.isArray(change.updates)) {
        for (const u of change.updates) {
          inspectOps(u?.ops || u?.operations);
        }
      }
    }

    return recovered;
  }

  function matchesReviewer(record, reviewerFilter) {
    const needle = String(reviewerFilter || "").trim().toLowerCase();
    if (!needle) return true;
    const haystacks = [];
    if (Array.isArray(record.messages)) {
      for (const m of record.messages) {
        haystacks.push(m.author || "", m.email || "", m.user_id || "");
      }
    } else if (record.author || record.user_id) {
      haystacks.push(record.author || "", record.user_id || "");
    }
    return haystacks.some((val) => String(val).toLowerCase().includes(needle));
  }

  function assembleExport({
    projectId,
    projectName,
    rawThreads,
    resolvedIds = [],
    rangesPayload = null,
    docTexts = {},
    docIdToPath = {},
    rootDocId = null,
    openDocId = null,
    options = {},
    recoveredAnchors = {},
    domFallbackEntries = [],
    extractionMode = "api_ranges",
    warnings = [],
    exportedAt = new Date(),
  }) {
    const includeResolved = options.includeResolved !== false;
    const includeChanges = Boolean(options.includeChanges);
    const currentFileOnly = Boolean(options.currentFileOnly);
    const reviewer = String(options.reviewer || "").trim();
    const contextLines = options.includeContext === false ? 0 : CONFIG.defaultContextLines;

    const resolvedSet = new Set((resolvedIds || []).map(String));
    const threadsObj =
      rawThreads && typeof rawThreads === "object" && rawThreads.threads && typeof rawThreads.threads === "object"
        ? rawThreads.threads
        : rawThreads && typeof rawThreads === "object"
          ? rawThreads
          : {};

    const rangeEntries = normalizeDocumentRanges(rangesPayload);
    const anchorByThreadId = new Map();
    const elsewhereThreadIds = new Set();

    for (const entry of rangeEntries) {
      for (const comment of entry.comments) {
        const op = comment?.op || comment || {};
        const threadId = op.t || comment?.t || comment?.thread_id;
        if (!threadId) continue;
        const tid = String(threadId);
        if (openDocId && currentFileOnly && entry.docId !== openDocId) {
          elsewhereThreadIds.add(tid);
          continue;
        }
        if (!anchorByThreadId.has(tid)) {
          anchorByThreadId.set(tid, {
            docId: entry.docId,
            offset: Number.isFinite(Number(op.p)) ? Number(op.p) : null,
            text: typeof op.c === "string" ? op.c : "",
          });
        }
      }
    }

    // Build path maps and document reading order
    const textsByPath = {};
    const pathToDocId = {};
    for (const [docId, text] of Object.entries(docTexts || {})) {
      const path = docIdToPath[docId] || docId;
      textsByPath[path] = text;
      pathToDocId[path] = docId;
    }
    const rootPath = (rootDocId && docIdToPath[rootDocId]) || pickRootPath(textsByPath);
    const orderedPaths = computeDocumentOrder(rootPath, textsByPath, pathToDocId);
    const pathRank = new Map(orderedPaths.map((p, idx) => [p, idx]));
    const structureByPath = scanLatexStructure(orderedPaths, textsByPath);

    // Optional DOM fallback lookup keyed by normalized root message prefix
    const domByRootKey = new Map();
    for (const item of domFallbackEntries || []) {
      const key = normWhitespace(item.rootBody || "").slice(0, CONFIG.domMatchKeyLength);
      if (key && !domByRootKey.has(key)) domByRootKey.set(key, item);
    }

    // Build normalized comment records
    const rawCommentRecords = [];
    const threadEntries = Object.entries(threadsObj);

    if (threadEntries.length > 0) {
      for (const [threadId, t] of threadEntries) {
        if (!t || typeof t !== "object") continue;
        if (currentFileOnly && openDocId && elsewhereThreadIds.has(threadId)) continue;

        const isResolved = Boolean(t.resolved) || resolvedSet.has(threadId);
        if (!includeResolved && isResolved) continue;

        const messages = (Array.isArray(t.messages) ? t.messages : [])
          .map((m) => {
            const ts = normalizeTimestamp(m?.timestamp ?? m?.created_at);
            return {
              id: m?.id ? String(m.id) : "",
              author: formatAuthor(m?.user, m?.user_id),
              email: m?.user?.email ? String(m.user.email) : "",
              user_id: m?.user_id ? String(m.user_id) : "",
              timestamp_iso: ts.iso,
              timestamp_display: ts.display,
              timestamp_ms: ts.ms,
              content: cleanText(m?.content),
            };
          })
          .filter((m) => m.content.length > 0);

        if (!messages.length) continue;

        const anchor = anchorByThreadId.get(threadId) || null;
        let file = "";
        let docId = "";
        let offset = null;
        let highlightedText = "";
        let lineStart = null;
        let lineEnd = null;
        let colStart = null;
        let lineSnippet = "";
        let contextBlock = [];
        let section = "";
        let floatContext = "";
        let anchorStatus = "unlocated";
        let recoveredText = "";

        if (anchor) {
          docId = anchor.docId;
          file = docIdToPath[docId] || docId;
          offset = anchor.offset;
          highlightedText = anchor.text;
          const docText = docTexts[docId] || "";
          const loc = offsetToLocation(docText, offset, highlightedText, contextLines);
          lineStart = loc.lineStart;
          lineEnd = loc.lineEnd;
          colStart = loc.colStart;
          lineSnippet = loc.lineSnippet;
          contextBlock = loc.contextBlock;

          const metaList = structureByPath[file];
          if (metaList && lineStart && lineStart <= metaList.length) {
            section = metaList[lineStart - 1].section || "";
            floatContext = metaList[lineStart - 1].floatContext || "";
          }

          if (highlightedText && highlightedText.length > 0) {
            anchorStatus = "live";
          } else {
            anchorStatus = "deleted_text";
            recoveredText = recoveredAnchors[threadId] || "";
          }
        } else {
          const domKey = normWhitespace(messages[0].content).slice(0, CONFIG.domMatchKeyLength);
          const domHit = domByRootKey.get(domKey);
          if (domHit) {
            file = domHit.file || "(current file)";
            highlightedText = domHit.fragment || "";
            lineSnippet = domHit.context || "";
            anchorStatus = highlightedText ? "dom_fallback" : "unlocated";
          } else {
            file = isResolved ? "(resolved — no live anchor)" : "(unlocated)";
            anchorStatus = "unlocated";
          }
        }

        const resolvedTs = normalizeTimestamp(t.resolved_at);
        const createdAt = messages[0].timestamp_iso;
        const lastActivityAt = messages[messages.length - 1].timestamp_iso;

        const record = {
          short_id: "",
          thread_id: threadId,
          status: isResolved ? "resolved" : "open",
          resolved: isResolved,
          resolved_at: resolvedTs.iso,
          file,
          doc_id: docId,
          line_start: lineStart,
          line_end: lineEnd,
          col_start: colStart,
          offset,
          section,
          float_context: floatContext,
          highlighted_text: highlightedText,
          recovered_text: recoveredText,
          line_snippet: lineSnippet,
          context_lines: contextBlock,
          anchor_status: anchorStatus,
          created_at: createdAt,
          last_activity_at: lastActivityAt,
          reply_count: Math.max(0, messages.length - 1),
          messages,
        };

        if (!matchesReviewer(record, reviewer)) continue;
        rawCommentRecords.push(record);
      }
    } else if (domFallbackEntries.length > 0) {
      // Pure DOM fallback when /threads itself failed
      for (const item of domFallbackEntries) {
        const messages = (item.notes || []).map((n) => ({
          id: "",
          author: n.author || "Unknown",
          email: "",
          user_id: "",
          timestamp_iso: "",
          timestamp_display: n.time || "",
          timestamp_ms: null,
          content: cleanText(n.body),
        })).filter((m) => m.content);
        if (!messages.length) continue;
        const record = {
          short_id: "",
          thread_id: "",
          status: "open",
          resolved: false,
          resolved_at: "",
          file: item.file || "(current file)",
          doc_id: "",
          line_start: null,
          line_end: null,
          col_start: null,
          offset: Number.isFinite(item.pos) ? item.pos : null,
          section: "",
          float_context: "",
          highlighted_text: item.fragment || "",
          recovered_text: "",
          line_snippet: item.context || "",
          context_lines: [],
          anchor_status: item.fragment ? "dom_fallback" : "unlocated",
          created_at: "",
          last_activity_at: "",
          reply_count: Math.max(0, messages.length - 1),
          messages,
        };
        if (!matchesReviewer(record, reviewer)) continue;
        rawCommentRecords.push(record);
      }
    }

    // Sort comments in document reading order, then by line/offset, then creation time
    rawCommentRecords.sort((a, b) => {
      const rankA = pathRank.has(a.file) ? pathRank.get(a.file) : Number.MAX_SAFE_INTEGER;
      const rankB = pathRank.has(b.file) ? pathRank.get(b.file) : Number.MAX_SAFE_INTEGER;
      if (rankA !== rankB) return rankA - rankB;
      if (a.file !== b.file) return a.file.localeCompare(b.file);
      const lineA = a.line_start ?? Number.MAX_SAFE_INTEGER;
      const lineB = b.line_start ?? Number.MAX_SAFE_INTEGER;
      if (lineA !== lineB) return lineA - lineB;
      const offA = a.offset ?? Number.MAX_SAFE_INTEGER;
      const offB = b.offset ?? Number.MAX_SAFE_INTEGER;
      if (offA !== offB) return offA - offB;
      return (a.created_at || "").localeCompare(b.created_at || "");
    });

    // Assign stable short IDs (C001, C002, ...)
    const comments = rawCommentRecords.map((rec, idx) => ({
      ...rec,
      short_id: `C${String(idx + 1).padStart(3, "0")}`,
    }));

    // Build tracked changes if requested
    const trackedChanges = [];
    if (includeChanges) {
      for (const entry of rangeEntries) {
        if (currentFileOnly && openDocId && entry.docId !== openDocId) continue;
        const file = docIdToPath[entry.docId] || entry.docId;
        const docText = docTexts[entry.docId] || "";
        const metaList = structureByPath[file];

        for (const ch of entry.changes) {
          const op = ch?.op || ch || {};
          const isInsert = typeof op.i === "string" && op.i.length > 0;
          const isDelete = typeof op.d === "string" && op.d.length > 0;
          if (!isInsert && !isDelete) continue;

          const changeText = isInsert ? op.i : op.d;
          const offset = Number.isFinite(Number(op.p)) ? Number(op.p) : null;
          const loc = offsetToLocation(docText, offset, isInsert ? changeText : "", contextLines);
          const meta = ch?.metadata || op.metadata || {};
          const ts = normalizeTimestamp(meta.ts ?? op.ts ?? op.t);
          const author = formatAuthor(meta.user || op.user, meta.user_id || op.u);

          const item = {
            change_id: ch?.id ? String(ch.id) : "",
            type: isInsert ? "insertion" : "deletion",
            file,
            doc_id: entry.docId,
            line_start: loc.lineStart,
            line_end: loc.lineEnd,
            offset,
            section: metaList && loc.lineStart && loc.lineStart <= metaList.length
              ? metaList[loc.lineStart - 1].section || ""
              : "",
            text: changeText,
            line_snippet: loc.lineSnippet,
            author,
            user_id: String(meta.user_id || op.u || ""),
            timestamp_iso: ts.iso,
            timestamp_display: ts.display,
          };

          if (!matchesReviewer(item, reviewer)) continue;
          trackedChanges.push(item);
        }
      }

      trackedChanges.sort((a, b) => {
        const rankA = pathRank.has(a.file) ? pathRank.get(a.file) : Number.MAX_SAFE_INTEGER;
        const rankB = pathRank.has(b.file) ? pathRank.get(b.file) : Number.MAX_SAFE_INTEGER;
        if (rankA !== rankB) return rankA - rankB;
        return (a.line_start ?? Number.MAX_SAFE_INTEGER) - (b.line_start ?? Number.MAX_SAFE_INTEGER);
      });
    }

    // Aggregate summary statistics
    const openCount = comments.filter((c) => !c.resolved).length;
    const resolvedCount = comments.filter((c) => c.resolved).length;
    const deletedAnchorCount = comments.filter((c) => c.anchor_status === "deleted_text").length;
    const reviewerCounts = {};
    const fileCountsMap = new Map();
    for (const c of comments) {
      fileCountsMap.set(c.file, (fileCountsMap.get(c.file) || 0) + 1);
      for (const m of c.messages) {
        reviewerCounts[m.author] = (reviewerCounts[m.author] || 0) + 1;
      }
    }
    const perFile = Array.from(fileCountsMap.entries()).map(([file, count]) => ({ file, count }));
    const topReviewers = Object.entries(reviewerCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count }));

    const exportedIso = formatUtcTimestamp(exportedAt);

    return {
      schema_version: CONFIG.schemaVersion,
      exported_at: exportedIso,
      extraction_mode: extractionMode,
      project: {
        id: projectId || "",
        title: cleanText(projectName) || projectId || "Overleaf Project",
        root_file: rootPath || "",
      },
      options: {
        include_resolved: includeResolved,
        include_changes: includeChanges,
        current_file_only: currentFileOnly,
        reviewer_filter: reviewer,
        context_lines: contextLines,
      },
      summary: {
        thread_count: comments.length,
        open_count: openCount,
        resolved_count: resolvedCount,
        tracked_change_count: trackedChanges.length,
        deleted_anchor_count: deletedAnchorCount,
        files_with_comments: perFile.length,
        per_file: perFile,
        reviewers: topReviewers,
      },
      warnings: [...new Set(warnings || [])],
      comments,
      tracked_changes: trackedChanges,
    };
  }

  function renderMarkdown(payload) {
    const lines = [];
    const title = payload.project?.title || "Overleaf Project";
    const s = payload.summary;

    lines.push(`# Overleaf Comments — ${title}`, "");
    lines.push(`- **Exported:** ${payload.exported_at}`);
    lines.push(`- **Project ID:** \`${payload.project?.id || "unknown"}\``);
    lines.push(`- **Extraction mode:** \`${payload.extraction_mode}\``);
    lines.push(`- **Threads:** ${s.thread_count} (${s.open_count} open, ${s.resolved_count} resolved)`);
    if (payload.options.include_changes) {
      lines.push(`- **Tracked changes:** ${s.tracked_change_count}`);
    }
    if (payload.options.current_file_only) {
      lines.push("- **Scope:** Current file only");
    }
    if (payload.options.reviewer_filter) {
      lines.push(`- **Reviewer filter:** ${payload.options.reviewer_filter}`);
    }
    if (s.reviewers.length) {
      const revStr = s.reviewers.map((r) => `${r.name} (${r.count})`).join(", ");
      lines.push(`- **Reviewers:** ${revStr}`);
    }
    lines.push("");

    if (payload.warnings.length) {
      lines.push("## Warnings", "");
      for (const w of payload.warnings) {
        lines.push(`- ${w}`);
      }
      lines.push("");
    }

    if (s.per_file.length) {
      lines.push("## Comments by File", "");
      for (const item of s.per_file) {
        lines.push(`- \`${item.file}\` — **${item.count}**`);
      }
      lines.push("");
    }

    // Group comments by file
    const byFile = new Map();
    for (const c of payload.comments) {
      if (!byFile.has(c.file)) byFile.set(c.file, []);
      byFile.get(c.file).push(c);
    }

    for (const [file, items] of byFile.entries()) {
      lines.push(`## \`${file}\` (${items.length})`, "");
      let lastSection = null;

      for (const c of items) {
        if (c.section && c.section !== lastSection) {
          lines.push(`### § ${c.section}`, "");
          lastSection = c.section;
        }

        const locParts = [];
        if (c.line_start) {
          locParts.push(
            c.line_end && c.line_end !== c.line_start
              ? `Lines ${c.line_start}–${c.line_end}`
              : `Line ${c.line_start}`
          );
        }
        if (c.float_context) locParts.push(c.float_context);
        const locHeader = locParts.length ? ` — ${locParts.join(" · ")}` : "";
        const replyTag = c.reply_count > 0 ? ` · ${c.reply_count} ${c.reply_count === 1 ? "reply" : "replies"}` : "";

        lines.push(`#### ${c.short_id} _(${c.status}${replyTag})_${locHeader}`);
        if (c.thread_id) lines.push(`_Thread ID: \`${c.thread_id}\`_`);
        lines.push("");

        if (c.anchor_status === "deleted_text") {
          lines.push("> ⚠ Original commented text was deleted (line is approximate).");
          if (c.recovered_text) {
            lines.push(`> Recovered text: \`${normWhitespace(c.recovered_text)}\``);
          }
          lines.push("");
        } else if (c.highlighted_text) {
          lines.push(`**Highlighted text:** \`${normWhitespace(c.highlighted_text)}\``);
          lines.push("");
        }

        if (c.line_snippet) {
          lines.push(`> ${c.line_snippet}`, "");
        }

        if (c.context_lines && c.context_lines.length > 0) {
          lines.push("```tex");
          for (const ctx of c.context_lines) {
            const marker = ctx.isTarget ? ">" : " ";
            lines.push(`${marker} ${String(ctx.line).padStart(4, " ")} | ${ctx.text}`);
          }
          lines.push("```", "");
        }

        c.messages.forEach((m, idx) => {
          const tsPart = m.timestamp_display ? ` · ${m.timestamp_display}` : "";
          const prefix = idx === 0 ? "-" : "  - ↳";
          lines.push(`${prefix} **${m.author}**${tsPart}: ${m.content}`);
        });
        if (c.resolved && c.resolved_at) {
          lines.push(`  - _Resolved: ${c.resolved_at}_`);
        }
        lines.push("");
      }
    }

    if (payload.tracked_changes && payload.tracked_changes.length > 0) {
      lines.push(`## Tracked Changes (${payload.tracked_changes.length})`, "");
      for (const ch of payload.tracked_changes) {
        const lineStr = ch.line_start ? `:${ch.line_start}` : "";
        const tsStr = ch.timestamp_display ? ` · ${ch.timestamp_display}` : "";
        const label = ch.type === "insertion" ? "INSERT" : "DELETE";
        lines.push(`- **[${label}]** \`${ch.file}${lineStr}\` (${ch.author}${tsStr}): \`${normWhitespace(ch.text)}\``);
      }
      lines.push("");
    }

    if (CONFIG.includeChecklist !== false && payload.comments.length > 0) {
      lines.push("## Review Checklist", "");
      for (const c of payload.comments) {
        const box = c.resolved ? "x" : " ";
        const loc = c.line_start ? `${c.file}:${c.line_start}` : c.file;
        const snippet = normWhitespace(c.messages[0]?.content || "").slice(0, CONFIG.maxSnippetLength);
        lines.push(`- [${box}] **${c.short_id}** (\`${loc}\`) — ${c.messages[0]?.author || "Unknown"}: ${snippet}`);
      }
      lines.push("");
    }

    return lines.join("\n");
  }

  function renderJson(payload) {
    return `${JSON.stringify(payload, null, 2)}\n`;
  }

  function buildFlatFilenamePrefix(projectTitle, exportedIso) {
    const safeTitle = safeFilenameSegment(projectTitle, "overleaf-project");
    const stamp = String(exportedIso || formatUtcTimestamp())
      .slice(0, 16)
      .replace("T", "_")
      .replace(/:/g, "-");
    return `${CONFIG.filenamePrefix}_${safeTitle}_${stamp}`;
  }

  function buildOutputFiles(payload, formats = {}) {
    const base = buildFlatFilenamePrefix(payload.project?.title, payload.exported_at);
    const files = [];

    if (formats.markdown !== false) {
      files.push({
        filename: `${base}.md`,
        mimeType: "text/markdown;charset=utf-8",
        content: renderMarkdown(payload),
      });
    }
    if (formats.json !== false) {
      files.push({
        filename: `${base}.json`,
        mimeType: "application/json;charset=utf-8",
        content: renderJson(payload),
      });
    }

    return files;
  }

  const api = {
    CONFIG,
    cleanText,
    normWhitespace,
    safeFilenameSegment,
    formatUtcTimestamp,
    formatPathStamp,
    parseProjectId,
    normalizeTimestamp,
    formatAuthor,
    fileNameFromDisposition,
    flattenFiles,
    placeDocPaths,
    stripTexComment,
    findIncludes,
    resolveInclude,
    pickRootPath,
    computeDocumentOrder,
    scanLatexStructure,
    offsetToLocation,
    normalizeDocumentRanges,
    recoverAnchorsFromHistory,
    assembleExport,
    renderMarkdown,
    renderJson,
    buildFlatFilenamePrefix,
    buildOutputFiles,
  };

  root.OverleafExporterCore = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
