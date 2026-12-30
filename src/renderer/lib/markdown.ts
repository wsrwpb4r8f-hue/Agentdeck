// Minimal, dependency-free and XSS-safe Markdown → HTML renderer.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inline(text: string): string {
  let out = escapeHtml(text);
  // inline code first (protect contents from other rules)
  const codes: string[] = [];
  out = out.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000CODE${codes.length - 1}\u0000`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  // links (http/https only, already escaped so & is &amp;)
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  out = out.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => codes[Number(idx)] || '');
  return out;
}

export function renderMarkdown(md: string): string {
  const text = (md || '').replace(/\r\n/g, '\n');
  const blocks: string[] = [];
  const stash = (html: string) => {
    blocks.push(html);
    return `\u0000BLOCK${blocks.length - 1}\u0000`;
  };

  // fenced code blocks
  let src = text.replace(/```([\w+-]*)\n([\s\S]*?)```/g, (_m, lang: string, code: string) => {
    const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
    return stash(`<pre><code${cls}>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
  });

  const lines = src.split('\n');
  const html: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const blockMatch = /^\u0000BLOCK(\d+)\u0000$/.exec(line.trim());
    if (blockMatch) {
      closeList();
      html.push(blocks[Number(blockMatch[1])] || '');
      i++;
      continue;
    }
    if (line.trim() === '') {
      closeList();
      i++;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      closeList();
      const level = heading[1].length + 2; // h3..h6 style sizing inside chat
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
    if (/^---+$/.test(line.trim()) || /^\*\*\*+$/.test(line.trim())) {
      closeList();
      html.push('<hr/>');
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      closeList();
      const quote: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      html.push(`<blockquote>${quote.map(inline).join('<br/>')}</blockquote>`);
      continue;
    }
    const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      const want: 'ul' | 'ol' = ul ? 'ul' : 'ol';
      if (listType !== want) {
        closeList();
        html.push(`<${want}>`);
        listType = want;
      }
      html.push(`<li>${inline((ul ? ul[1] : ol![1]) || '')}</li>`);
      i++;
      continue;
    }
    closeList();
    const para: string[] = [line];
    i++;
    while (i < lines.length && lines[i].trim() !== '' && !/^(#{1,4})\s|^>\s?|^\s*[-*+]\s|^\s*\d+[.)]\s|^\u0000BLOCK/.test(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    html.push(`<p>${para.map(inline).join('<br/>')}</p>`);
  }
  closeList();
  return html.join('\n');
}
