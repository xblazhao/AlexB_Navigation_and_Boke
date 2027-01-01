// Minimal fallback used only when src/markdown.js is not yet available.
// Once L2's markdown.js exists, repository dynamically loads and uses it.
export function fallbackMarkdownTools() {
  return {
    extractTasks(source) {
      const lines = String(source || '').split('\n');
      const out = [];
      let inFence = false;
      let fenceChar = '';
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const fence = line.match(/^\s*(`{3,}|~{3,})/);
        if (fence) {
          const ch = fence[1][0];
          if (!inFence) { inFence = true; fenceChar = ch; } else if (ch === fenceChar) { inFence = false; }
          continue;
        }
        if (inFence) continue;
        const m = line.match(/^\s*(?:[-*+]|\d+\.)\s+\[([ xX])\]\s+(.*)$/);
        if (m) out.push({ line: i, text: m[2].trim(), checked: m[1].toLowerCase() === 'x' });
      }
      return out;
    },
    extractLinks(source) {
      const text = String(source || '');
      const out = [];
      const re = /(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+[^)]*)?\)/g;
      let m;
      while ((m = re.exec(text))) out.push({ target: m[3], text: m[2] });
      const wiki = /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;
      while ((m = wiki.exec(text))) out.push({ target: m[1].trim(), text: (m[2] || m[1]).trim() });
      return out;
    },
    markdownToPlainText(source) {
      return String(source || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/[#>*`~|\-[\]()!]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    },
  };
}
