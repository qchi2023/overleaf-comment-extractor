(async function() {
  const projectId = '67edb7eca8bcf179f5ada664';
  
  // Step 1: Get all threads, filter unresolved
  const allThreads = await fetch(`/project/${projectId}/threads`).then(r => r.json());
  const unresolved = {};
  Object.entries(allThreads).forEach(([id, t]) => {
    if (!t.resolved && t.messages && t.messages.length > 0) {
      const msg = t.messages[0];
      unresolved[id] = {
        author: `${msg.user?.first_name || ''} ${msg.user?.last_name || ''}`.trim(),
        comment: msg.content,
        date: new Date(parseInt(msg.timestamp)).toLocaleString()
      };
    }
  });
  console.log(`Found ${Object.keys(unresolved).length} unresolved comments. Scanning highlights...`);
  
  // Step 2: Scroll through document, collect highlights
  const editor = document.querySelector('.cm-scroller');
  let highlights = [];
  const step = editor.clientHeight - 50;
  for (let pos = 0; pos < editor.scrollHeight; pos += step) {
    editor.scrollTop = pos;
    await new Promise(r => setTimeout(r, 300));
    document.querySelectorAll('.ol-cm-change-c').forEach(h => {
      const text = h.textContent;
      const rect = h.getBoundingClientRect();
      if (text && text.length > 0) {
        highlights.push({text, scrollPos: pos + rect.top, order: highlights.length});
      }
    });
  }
  editor.scrollTop = 0;
  
  // Deduplicate highlights by text
  let uniqueHighlights = [];
  let seen = new Set();
  highlights.forEach(h => {
    if (!seen.has(h.text) && h.text.length > 1) {
      seen.add(h.text);
      uniqueHighlights.push(h);
    }
  });
  console.log(`Found ${uniqueHighlights.length} unique highlighted texts.`);
  
  // Step 3: Build output
  let output = "=== OVERLEAF UNRESOLVED COMMENTS ===\n";
  output += `Exported: ${new Date().toISOString()}\n`;
  output += `Unresolved comments: ${Object.keys(unresolved).length}\n`;
  output += `Highlighted texts: ${uniqueHighlights.length}\n\n`;
  
  output += "--- UNRESOLVED COMMENTS (chronological) ---\n\n";
  let i = 1;
  Object.entries(unresolved).forEach(([id, c]) => {
    output += `[${i}] ${c.author} (${c.date})\n`;
    output += `    Comment: ${c.comment}\n`;
    output += `    ThreadID: ${id}\n\n`;
    i++;
  });
  
  output += "\n--- HIGHLIGHTED TEXTS (document order) ---\n\n";
  uniqueHighlights.forEach((h, i) => {
    output += `[${i+1}] "${h.text}"\n\n`;
  });
  
  // Step 4: Download as file
  const blob = new Blob([output], {type: 'text/plain'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'overleaf_comments_export.txt';
  a.click();
  
  console.log("✅ File downloaded as overleaf_comments_export.txt!");
})();
