"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT_DIR = path.resolve(__dirname, "..");
const core = require(path.join(ROOT_DIR, "src", "core.js"));

const CONFIG = {
  manifestPath: path.join(ROOT_DIR, "manifest.json"),
  extractorPath: path.join(ROOT_DIR, "src", "extractor.js"),
  iconsDir: path.join(ROOT_DIR, "icons"),
  expectedIcons: ["icon16.png", "icon48.png", "icon128.png"],
};

test("manifest.json is valid MV3 for Chrome, Edge, and Firefox 109+ with minimal permissions", () => {
  const manifest = JSON.parse(fs.readFileSync(CONFIG.manifestPath, "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.action.default_popup, "popup.html");
  assert.equal(manifest.background, undefined);
  assert.deepEqual(manifest.permissions.slice().sort(), ["activeTab", "downloads", "scripting", "storage"]);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.browser_specific_settings?.gecko?.strict_min_version, "109.0");

  for (const iconFile of CONFIG.expectedIcons) {
    const iconPath = path.join(CONFIG.iconsDir, iconFile);
    assert.equal(fs.existsSync(iconPath), true, `Missing icon ${iconFile}`);
    const sig = fs.readFileSync(iconPath).subarray(0, 8);
    assert.deepEqual(Array.from(sig), [137, 80, 78, 71, 13, 10, 26, 10], `${iconFile} is not a valid PNG`);
  }
});

test("extractor.js strictly enforces GET-only requests (no write HTTP methods)", () => {
  const src = fs.readFileSync(CONFIG.extractorPath, "utf8");
  assert.match(src, /method:\s*"GET"/);
  assert.doesNotMatch(src, /method:\s*["'](POST|PUT|PATCH|DELETE)["']/i);
});

test("parseProjectId handles project URLs and meta fallbacks", () => {
  const id = "6a7a2841276c76c4bad70940";
  assert.equal(core.parseProjectId(`/project/${id}`, ""), id);
  assert.equal(core.parseProjectId(`/project/${id}/det`, ""), id);
  assert.equal(core.parseProjectId("/projects", id), id);
  assert.equal(core.parseProjectId("/projects", "not-an-id"), null);
});

test("normalizeTimestamp handles numeric epoch ms, string epoch ms, and ISO-8601 strings", () => {
  const epochMs = 1700000000000;
  const fromNum = core.normalizeTimestamp(epochMs);
  const fromStr = core.normalizeTimestamp(String(epochMs));
  const fromIso = core.normalizeTimestamp("2026-03-05T14:26:37.000Z");

  assert.equal(fromNum.iso, "2023-11-14T22:13:20.000Z");
  assert.equal(fromStr.iso, "2023-11-14T22:13:20.000Z");
  assert.equal(fromIso.iso, "2026-03-05T14:26:37.000Z");
  assert.equal(fromIso.display, "2026-03-05 14:26 UTC");
});

test("offsetToLocation preserves BOM offsets and computes exact 1-based lines and context", () => {
  const bomText = "\uFEFF\\section{Intro}\nLine two has target phrase here.\nLine three.\nLine four.\n";
  const idx = bomText.indexOf("target phrase");
  const loc = core.offsetToLocation(bomText, idx, "target phrase", 1);

  assert.equal(loc.lineStart, 2);
  assert.equal(loc.lineEnd, 2);
  assert.match(loc.lineSnippet, /▸target phrase◂/);
  assert.deepEqual(
    loc.contextBlock.map((c) => c.line),
    [1, 2, 3]
  );
  assert.equal(loc.contextBlock[1].isTarget, true);
});

test("assembleExport links multi-file comments in \\input order with full replies, figures, tracked changes, and deleted anchors", () => {
  const mainText = [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\section{Introduction}",
    "We study spin squeezing in an optical cavity.",
    "\\begin{figure}",
    "\\caption{First schematic}",
    "\\end{figure}",
    "\\input{sections/method}",
    "\\end{document}",
  ].join("\n");

  const methodText = [
    "\\section{Method}",
    "\\begin{figure}",
    "We measured twelve samples across all runs.",
    "\\caption{Measured spectrum}",
    "\\end{figure}",
    "Here is a deleted anchor location.",
  ].join("\n");

  const rawThreads = {
    t_method: {
      resolved: false,
      messages: [
        {
          id: "m1",
          content: "Clarify sample count.",
          timestamp: 1700000100000,
          user_id: "u1",
          user: { first_name: "Alice", last_name: "Reviewer", email: "alice@uni.edu" },
        },
        {
          id: "m2",
          content: "Updated to 12 independent runs.",
          timestamp: "2023-11-15T01:00:00Z",
          user_id: "u2",
          user: { first_name: "Hassan", last_name: "" },
        },
      ],
    },
    t_intro: {
      resolved: false,
      messages: [
        {
          id: "m3",
          content: "Add citation for squeezing.",
          timestamp: 1700000000000,
          user_id: "u3",
          user: { email: "coauthor@uni.edu" },
        },
      ],
    },
    t_resolved: {
      resolved: false,
      messages: [
        {
          id: "m4",
          content: "Fixed typo.",
          timestamp: 1700000050000,
          user_id: "u1",
          user: { first_name: "Alice", last_name: "Reviewer" },
        },
      ],
    },
    t_deleted: {
      resolved: false,
      messages: [
        {
          id: "m5",
          content: "Reword this sentence.",
          timestamp: 1700000200000,
          user_id: "u1",
          user: { first_name: "Alice", last_name: "Reviewer" },
        },
      ],
    },
  };

  const rangesPayload = [
    {
      _id: "doc_method",
      ranges: {
        comments: [
          { op: { t: "t_method", p: methodText.indexOf("twelve samples"), c: "twelve samples" } },
          { op: { t: "t_deleted", p: methodText.indexOf("Here is"), c: "" } },
        ],
        changes: [
          {
            id: "chg1",
            op: { p: methodText.indexOf("twelve"), i: "twelve ", metadata: { user_id: "u2", ts: 1700000150000 } },
          },
        ],
      },
    },
    {
      _id: "doc_main",
      ranges: {
        comments: [
          { op: { t: "t_intro", p: mainText.indexOf("spin squeezing"), c: "spin squeezing" } },
          { op: { t: "t_resolved", p: mainText.indexOf("optical cavity"), c: "optical cavity" } },
        ],
        changes: [],
      },
    },
  ];

  const docTexts = { doc_main: mainText, doc_method: methodText };
  const docIdToPath = core.placeDocPaths(
    { doc_main: "main.tex", doc_method: "method.tex" },
    ["main.tex", "sections/method.tex"]
  );
  const recovered = core.recoverAnchorsFromHistory(
    [{ ops: [{ op: { t: "t_deleted", c: "old deleted wording" } }] }],
    ["t_deleted"]
  );

  const payload = core.assembleExport({
    projectId: "6a7a2841276c76c4bad70940",
    projectName: "Cavity QED Paper",
    rawThreads,
    resolvedIds: ["t_resolved"],
    rangesPayload,
    docTexts,
    docIdToPath,
    options: { includeResolved: true, includeChanges: true, includeContext: true },
    recoveredAnchors: recovered,
    exportedAt: new Date("2026-12-28T16:00:00Z"),
  });

  // Reading order: main.tex comes before sections/method.tex via \input
  assert.equal(payload.summary.thread_count, 4);
  assert.equal(payload.summary.open_count, 3);
  assert.equal(payload.summary.resolved_count, 1);
  assert.equal(payload.summary.tracked_change_count, 1);
  assert.equal(payload.summary.deleted_anchor_count, 1);

  assert.equal(payload.comments[0].thread_id, "t_intro");
  assert.equal(payload.comments[0].short_id, "C001");
  assert.equal(payload.comments[0].file, "main.tex");
  assert.equal(payload.comments[0].section, "Introduction");
  assert.equal(payload.comments[0].messages[0].author, "coauthor@uni.edu");

  assert.equal(payload.comments[1].thread_id, "t_resolved");
  assert.equal(payload.comments[1].resolved, true);

  assert.equal(payload.comments[2].thread_id, "t_method");
  assert.equal(payload.comments[2].file, "sections/method.tex");
  assert.equal(payload.comments[2].section, "Method");
  assert.match(payload.comments[2].float_context, /^Figure 2 \(Measured spectrum\)$/);
  assert.equal(payload.comments[2].messages.length, 2);
  assert.equal(payload.comments[2].reply_count, 1);

  assert.equal(payload.comments[3].thread_id, "t_deleted");
  assert.equal(payload.comments[3].anchor_status, "deleted_text");
  assert.equal(payload.comments[3].recovered_text, "old deleted wording");

  // Verify flat Markdown and JSON filenames (no subfolder separators)
  const files = core.buildOutputFiles(payload, { markdown: true, json: true });
  const names = files.map((f) => f.filename);
  assert.deepEqual(names, [
    "overleaf_comments_Cavity_QED_Paper_2026-12-28_16-00.md",
    "overleaf_comments_Cavity_QED_Paper_2026-12-28_16-00.json",
  ]);
  for (const name of names) {
    assert.equal(name.includes("/"), false, `Expected flat filename without folders: ${name}`);
  }

  const mdContent = files[0].content;
  assert.match(mdContent, /Figure 2 \(Measured spectrum\)/);
  assert.match(mdContent, /Updated to 12 independent runs/);
  assert.match(mdContent, /old deleted wording/);
  assert.match(mdContent, /## Tracked Changes \(1\)/);
  assert.match(mdContent, /- \[ \] \*\*C001\*\*/);

  const jsonParsed = JSON.parse(files[1].content);
  assert.equal(jsonParsed.comments.length, 4);
  assert.equal(jsonParsed.tracked_changes.length, 1);

  const mdOnly = core.buildOutputFiles(payload, { markdown: true, json: false });
  assert.deepEqual(mdOnly.map((f) => f.filename), ["overleaf_comments_Cavity_QED_Paper_2026-12-28_16-00.md"]);
  const jsonOnly = core.buildOutputFiles(payload, { markdown: false, json: true });
  assert.deepEqual(jsonOnly.map((f) => f.filename), ["overleaf_comments_Cavity_QED_Paper_2026-12-28_16-00.json"]);
});

test("currentFileOnly and reviewer filters work accurately", () => {
  const mainText = "Alpha text in main.";
  const otherText = "Beta text in other.";
  const rawThreads = {
    t1: { resolved: false, messages: [{ content: "Main note", timestamp: 1700000000000, user: { first_name: "Alice" } }] },
    t2: { resolved: false, messages: [{ content: "Other note", timestamp: 1700000001000, user: { first_name: "Bob" } }] },
  };
  const rangesPayload = [
    { _id: "d1", ranges: { comments: [{ op: { t: "t1", p: 0, c: "Alpha" } }], changes: [] } },
    { _id: "d2", ranges: { comments: [{ op: { t: "t2", p: 0, c: "Beta" } }], changes: [] } },
  ];

  const onlyCurrent = core.assembleExport({
    projectId: "6a7a2841276c76c4bad70940",
    projectName: "Filter Test",
    rawThreads,
    rangesPayload,
    docTexts: { d1: mainText, d2: otherText },
    docIdToPath: { d1: "main.tex", d2: "other.tex" },
    openDocId: "d1",
    options: { currentFileOnly: true },
  });
  assert.equal(onlyCurrent.comments.length, 1);
  assert.equal(onlyCurrent.comments[0].thread_id, "t1");

  const onlyBob = core.assembleExport({
    projectId: "6a7a2841276c76c4bad70940",
    projectName: "Filter Test",
    rawThreads,
    rangesPayload,
    docTexts: { d1: mainText, d2: otherText },
    docIdToPath: { d1: "main.tex", d2: "other.tex" },
    options: { reviewer: "bob" },
  });
  assert.equal(onlyBob.comments.length, 1);
  assert.equal(onlyBob.comments[0].thread_id, "t2");
});

test("DOM fallback preserves 1-char highlights and links entries when /ranges is absent", () => {
  const rawThreads = {
    t_one: {
      resolved: false,
      messages: [{ content: "Check symbol x here.", timestamp: 1700000000000, user: { first_name: "Reviewer" } }],
    },
  };
  const payload = core.assembleExport({
    projectId: "6a7a2841276c76c4bad70940",
    projectName: "DOM Fallback Paper",
    rawThreads,
    rangesPayload: null,
    domFallbackEntries: [
      {
        file: "main.tex",
        pos: 42,
        fragment: "x",
        context: "Let $x$ denote the coupling.",
        rootBody: "Check symbol x here.",
        notes: [{ author: "Reviewer", time: "now", body: "Check symbol x here." }],
      },
    ],
    extractionMode: "dom_fallback",
  });

  assert.equal(payload.comments.length, 1);
  assert.equal(payload.comments[0].anchor_status, "dom_fallback");
  assert.equal(payload.comments[0].highlighted_text, "x");
  assert.equal(payload.comments[0].file, "main.tex");
});
