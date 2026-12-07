#!/usr/bin/env node

// Build the public research site from opt-in memos listed in site/published.json.
// Output is a static directory (default site-dist/) with article pages, list
// pages, sitemap.xml, feed.xml, robots.txt, llms.txt, llms-full.txt, urls.json
// and — only when adsense.client is configured — ads.txt and ad slots.

const research = require("./research");
const {related, neighbors} = require("./discovery");
const {shareCard, coverCard, naverCard} = require("./share-card");
const valueChain = require("./value-chain");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const NAVER_SCRIPTS = path.resolve(__dirname, "..", "..", "kr-naver-blog-publish", "scripts");
function requireNaver(name) {
  try {
    return require(path.join(NAVER_SCRIPTS, name));
  } catch (error) {
    throw new Error(`kr-research-site needs kr-naver-blog-publish installed next to it (${name}): ${error.message}`);
  }
}
const {
  EXCLUDED_SECTIONS,
  HEADING_MAP,
  cleanInternalLinks,
  deriveIssue,
  normalizeHeading,
  parseMarkdownTableBlock,
  parseMetadata,
  parseSections,
  stripLeadingMetadataLines,
} = requireNaver("memo-to-post");
const { COLOR_MARKER_PATTERN, markdownVisibleText } = requireNaver("color-markers");

const TEMPLATE_DIR = path.resolve(__dirname, "..", "templates");
const DEFAULT_DISCLAIMER = "본 글은 공개된 자료를 바탕으로 작성한 개인 리서치이며, 특정 종목의 매수·매도를 권유하지 않습니다. 투자 판단과 그 결과에 대한 책임은 투자자 본인에게 있습니다. 이 글은 AI 도구의 보조를 받아 작성했으며, 작성 방식은 소개 페이지에 공개합니다.";
const MARKET_LABELS = { kr: "한국 주식", us: "미국 주식", sector: "섹터·산업", global: "해외 주식", cn: "중국 주식" };
const MARKET_SHORT = { kr: "한국", us: "미국", sector: "섹터", global: "해외", cn: "중국" };
const STANCES = { pos: ["pos", "긍정"], 긍정: ["pos", "긍정"], neu: ["neu", "중립"], 중립: ["neu", "중립"], neg: ["neg", "부정"], 부정: ["neg", "부정"] };
const TONE_CLASS = { red: "tone-pos", blue: "tone-neg", brown: "tone-spec" };
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/;
const ANSWER_HEADING = "@@answer@@";
const UPDATES_HEADING = "업데이트 내역";
const SOURCES_HEADING = "출처";

// Holdings, the decision ledger and the private voice corpus must never reach
// the public site (same guard as kr-chatgpt-review).
const PRIVATE_CONTENT_RX = /decision-ledger|ledger\.ndjson|portfolio\.json|holdings\.json|voice-profile\.md|voice-metrics\.json|stock-analysis-private|folio-private|KR_PORTFOLIO_GUARD_HOME/i;

// ---------- small utilities ----------

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) throw new Error(`Unexpected argument: ${key}`);
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) { args[key.slice(2)] = true; continue; }
    args[key.slice(2)] = value;
    i += 1;
  }
  return args;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeXml(value) {
  return escapeHtml(value);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function fill(template, vars) {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key) => (vars[key] ?? ""));
}

function jsonLdScript(value) {
  return `<script type="application/ld+json">${JSON.stringify(value).replace(/</g, "\\u003c")}</script>`;
}

// Strip markdown syntax for meta descriptions, llms.txt and JSON-LD text.
function plainText(markdown) {
  return markdownVisibleText(String(markdown || ""))
    .replace(/⟦cite:\d+⟧/g, "")
    .replace(/!\[([^\]]*)]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(text, max) {
  const chars = [...text];
  if (chars.length <= max) return text;
  return `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

function isoKst(date) {
  return `${date}T09:00:00+09:00`;
}

function pngSize(buffer) {
  if (buffer.length < 24 || buffer.toString("ascii", 1, 4) !== "PNG") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

// ---------- safety: opt-in, tracked, non-private ----------

function loadEnvFile(root) {
  const envPath = path.join(root, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const name = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!(name in process.env)) process.env[name] = value;
  }
}

function privateRoots() {
  const roots = [path.join(os.homedir(), "stock-analysis-private"), path.join(os.homedir(), "folio-private")];
  if (process.env.KR_PORTFOLIO_GUARD_HOME) roots.unshift(path.resolve(process.env.KR_PORTFOLIO_GUARD_HOME));
  return roots;
}

function isInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function createSafety({ root, requireTracked }) {
  const realRoot = fs.realpathSync(root);
  const roots = privateRoots().map(dir => (fs.existsSync(dir) ? fs.realpathSync(dir) : dir));
  const guardHome = process.env.KR_PORTFOLIO_GUARD_HOME ? path.resolve(process.env.KR_PORTFOLIO_GUARD_HOME) : null;

  function checkPath(filePath, label) {
    assert(fs.existsSync(filePath), `${label} not found: ${filePath}`);
    const real = fs.realpathSync(filePath);
    assert(!roots.some(dir => isInside(real, dir)), `${label} is inside a private directory and cannot be published: ${filePath}`);
    assert(isInside(real, realRoot), `${label} is outside the repository and cannot be published: ${filePath}`);
    if (requireTracked) {
      const relative = path.relative(realRoot, real);
      try {
        execFileSync("git", ["-C", realRoot, "ls-files", "--error-unmatch", "--", relative], { stdio: "ignore" });
      } catch {
        throw new Error(`${label} is not tracked by git; commit it before publishing: ${relative}`);
      }
    }
    return real;
  }

  function checkContent(text, label) {
    const match = text.match(PRIVATE_CONTENT_RX);
    assert(!match, `${label} references private holdings/ledger data (${match?.[0]}); refusing to publish`);
    if (guardHome) assert(!text.includes(guardHome), `${label} references KR_PORTFOLIO_GUARD_HOME; refusing to publish`);
  }

  return { checkPath, checkContent };
}

// ---------- citations ----------

const LINK_RX = /(?<!!)\[([^\]]+)]\((https?:\/\/[^)\s]+)\)/g;
const BARE_URL_RX = /https?:\/\/[^\s)<>]+/g;

const CITE_LINK = String.raw`(?<!!)\[[^\]]+]\(https?:\/\/[^)\s]+\)`;
const CITE_CHAIN = `${CITE_LINK}(?:\\s*[·,/]?\\s*${CITE_LINK})*`;
const CITE_PAREN_RX = new RegExp(`\\s*[(（]\\s*(${CITE_CHAIN})\\s*[)）]`, "g");
const CITE_TAIL_RX = new RegExp(`([.!?。…][*\\]"'”’)）]*)\\s*(${CITE_CHAIN})[\\s.]*(?=\\||$)`, "g");
const CITE_ONLY_RX = new RegExp(`^(?:(?:출처|자료|근거)\\s*[:：]\\s*)?(${CITE_CHAIN})$`);
const CITE_MARK = "⟦c⟧";
const SOURCE_NOTE_RX = /^출처(⟦cite:\d+⟧)+$/;

// Links used only as evidence become number-only markers: their labels would
// otherwise read as body text. Links that are part of a sentence keep the label.
function markCitationLinks(markdown) {
  const mark = chain => [...chain.matchAll(LINK_RX)].map(link => `[${CITE_MARK}${link[1]}](${link[2]})`).join("");
  const lines = [];
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (line.trimStart().startsWith("```")) fenced = !fenced;
    if (fenced) { lines.push(line); continue; }
    const only = line.trim().match(CITE_ONLY_RX);
    if (only) {
      let previous = lines.length - 1;
      while (previous >= 0 && !lines[previous].trim()) previous--;
      const before = previous >= 0 ? lines[previous].trim() : "";
      if (before && !/^(#|\||```|!\[|\*\*[^*]+\*\*$)/.test(before)) {
        lines.length = previous + 1;
        lines[previous] = lines[previous].trimEnd() + mark(only[1]);
      } else {
        lines.push(`출처${mark(only[1])}`);
      }
      continue;
    }
    lines.push(line
      .replace(CITE_PAREN_RX, (_match, chain) => mark(chain))
      .replace(CITE_TAIL_RX, (_match, end, chain) => `${end}${mark(chain)}`));
  }
  return lines.join("\n");
}

// Keep the label of links inside a sentence and add a numbered footnote marker;
// numbering follows first appearance in the body, then the remaining Sources entries.
// A footnote label must say what the document is: publisher or broker plus a date.
// "11월 원문" or a bare broker name cannot be told apart once the list is long.
const LABEL_DATE_RX = /\d{4}[-./]\d{1,2}|\d{1,2}[/.]\d{1,2}|\d{1,2}월(?:\s*\d{1,2}일)?|\d{8,}/;
function isVagueSourceLabel(label) {
  const text = String(label || "").trim();
  return !LABEL_DATE_RX.test(text) || text.replace(LABEL_DATE_RX, "").replace(/[\s·—()-]/g, "").length < 4;
}

function collectCitations(bodyMarkdown, sourceLines) {
  const sources = [];
  const byUrl = new Map();
  function add(url, label) {
    const key = url || `text:${label}`;
    if (!byUrl.has(key)) {
      let fallback = url;
      try { fallback = new URL(url).hostname; } catch {}
      byUrl.set(key, sources.length + 1);
      sources.push({ url, label: String(label || "").trim() || fallback });
    }
    return byUrl.get(key);
  }
  // Preserve explicitly numbered references before URL citations are renumbered.
  // Protect inline/fenced code and numeric labels on actual Markdown links.
  const referenceUrls = new Map();
  for (const line of sourceLines) {
    const id = line.match(/^\s*(\d+)\.\s+/)?.[1];
    const link = [...line.matchAll(LINK_RX)][0];
    if (id) {
      const bareUrl = line.match(BARE_URL_RX)?.[0]?.replace(/[.,;]+$/, "");
      referenceUrls.set(id, link ? { url: link[2], label: link[1] } : { url: bareUrl || null, label: line.replace(/^\s*\d+\.\s+/, "").trim() });
    }
  }
  const referenced = markCitationLinks(bodyMarkdown).replace(/(```[\s\S]*?```|`[^`\n]+`)|(?<!!)\[(\d+)\](?!\()/g, (match, code, id) => {
    if (code || !referenceUrls.has(id)) return match;
    return `⟦source:${id}⟧`;
  });
  const body = referenced.replace(/⟦source:(\d+)⟧|(?<!!)\[([^\]]+)]\((https?:\/\/[^)\s]+)\)/g, (_match, id, label, url) => {
    if (id) {
      const source = referenceUrls.get(id);
      return `⟦cite:${add(source.url, source.label)}⟧`;
    }
    if (label.startsWith(CITE_MARK)) return `⟦cite:${add(url, label.slice(CITE_MARK.length))}⟧`;
    return `${label}⟦cite:${add(url, label)}⟧`;
  });
  for (const line of sourceLines) {
    let matched = false;
    for (const match of line.matchAll(LINK_RX)) {
      // The Sources entry usually carries the fuller label (publisher + date).
      const number = add(match[2], match[1]);
      if (match[1].trim()) sources[number - 1].label = match[1].trim();
      matched = true;
    }
    if (matched) continue;
    let hasUrl = false;
    for (const match of line.matchAll(BARE_URL_RX)) {
      hasUrl = true;
      const url = match[0].replace(/[.,;]+$/, "");
      const label = line.slice(0, match.index).replace(/^\s*(?:[-*]|\d+\.)\s*/, "").replace(/(?:Source|출처)\s*[:：]\s*$/i, "").trim();
      add(url, label);
    }
    if (!hasUrl && line.trim() && !/^\s*(?:#|---)/.test(line)) {
      const label = line.replace(/^\s*(?:[-*]|\d+\.)\s+/, "").trim();
      if (label) add(null, label);
    }
  }
  return { body, sources };
}

// ---------- markdown → HTML ----------

function renderInline(text, ctx) {
  const codes = [];
  let value = String(text).replace(/`([^`]+)`/g, (_match, code) => {
    codes.push(code);
    return `⟦code:${codes.length - 1}⟧`;
  });
  value = escapeHtml(value);
  value = value.replace(/!\[([^\]]*)]\(([^)\s]+)\)/g, (_match, alt, src) => {
    const image = ctx.resolveImage ? ctx.resolveImage(src, alt) : null;
    return image ? `<img src="${escapeHtml(image.src)}" alt="${alt}" loading="lazy" decoding="async">` : alt;
  });
  value = value.replace(/\[([^\]]+)]\(([^)\s]+)\)/g, (_match, label, href) => {
    if (/^(?:https?:\/\/|mailto:|\/|#)/.test(href)) {
      const external = /^https?:\/\//.test(href) && !(ctx.baseUrl && href.startsWith(ctx.baseUrl));
      return `<a href="${href}"${external ? ' rel="noopener"' : ""}>${label}</a>`;
    }
    return label;
  });
  value = value.replace(/\[(red|blue|brown):\s*([^\]]+)]/g, (_match, color, inner) => `<span class="${TONE_CLASS[color]}">${inner.trim()}</span>`);
  value = value.replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>");
  value = value.replace(/&lt;br\s*\/?&gt;/gi, "<br>");
  value = value.replace(/\s+(?=⟦cite:)/g, "\u2060");
  value = value.replace(/⟦cite:(\d+)⟧/g, (_match, n) => `\u2060<sup class="cite"><a href="#src-${n}" aria-label="출처 ${n}">[${n}]</a></sup>`);
  value = value.replace(/⟦code:(\d+)⟧/g, (_match, index) => `<code>${escapeHtml(codes[Number(index)])}</code>`);
  return value;
}

// Numbers, signed values and amounts with a short unit; dates stay text.
const NUMERIC_CELL_RX = /^[-+−±~≈△▲▼(]*[$₩]?\d[\d,.]*(?:\s*[-–~]\s*[\d,.]+)?\s*[%a-zA-Z가-힣)]{0,6}(?:\s+\d[\d,.]*\s*[%가-힣]{0,3})?$/;
const DATE_CELL_RX = /^\d{4}[-./]\d/;

function isNumericCell(cell) {
  const text = plainText(String(cell)).replace(/⟦cite:\d+⟧/g, "").replace(/\[\d+]/g, "").trim();
  return NUMERIC_CELL_RX.test(text) && !DATE_CELL_RX.test(text);
}

// A column is numeric when most of its filled cells are; the first column labels rows.
function numericColumns(table) {
  return table.headers.map((_header, column) => {
    if (column === 0) return false;
    const filled = table.rows.map(row => row[column]).filter(cell => cell && !/^[-–—]$/.test(String(cell).trim()));
    return filled.length > 0 && filled.filter(isNumericCell).length / filled.length >= 0.7;
  });
}

function renderTable(table, ctx) {
  // Report opinions need the article's full reading width, rather than a narrow cell.
  if (table.headers.join('|') === '작성일|증권사·원문|당시 의견·목표가|핵심 의견') {
    const cards = table.rows.map(([date, broker, rating, opinion]) => `<article class="report-note"><header><strong>${renderInline(broker, ctx)}</strong><time datetime="${escapeHtml(date)}">${renderInline(date, ctx)}</time></header><p class="report-rating">${renderInline(rating, ctx)}</p><p>${renderInline(opinion, ctx)}</p></article>`);
    const previous = cards.length > 2 ? `<details class="report-archive"><summary>이전 리포트 ${cards.length - 2}건 <span>의견 펼쳐 보기</span></summary><div class="report-notes">${cards.slice(2).join('\n')}</div></details>` : '';
    return `<div class="report-notes">${cards.slice(0, 2).join('\n')}</div>${previous}`;
  }
  // Markdown alignment hints are ignored: text columns stay left, numeric columns align right.
  const numeric = numericColumns(table);
  const cls = column => (numeric[column] ? ' class="num"' : "");
  const head = table.headers.map((cell, column) => `<th${cls(column)}>${renderInline(cell, ctx)}</th>`).join("");
  const rows = table.rows.map(row => `<tr>${row.map((cell, column) => `<td${cls(column)}>${renderInline(cell, ctx)}</td>`).join("")}</tr>`).join("\n");
  return `<div class="table-scroll" role="region" aria-label="표" tabindex="0"><table><thead><tr>${head}</tr></thead><tbody>\n${rows}\n</tbody></table></div>`;
}

const LIST_ITEM_RX = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const IMAGE_BLOCK_RX = /^!\[([^\]]*)]\(([^)\s]+)\)\s*$/;

function buildList(items, start, ctx) {
  const baseIndent = items[start].indent;
  const ordered = items[start].ordered;
  const first = ordered ? Number.parseInt(items[start].marker, 10) : 1;
  let html = ordered ? (first !== 1 ? `<ol start="${first}">` : "<ol>") : "<ul>";
  let i = start;
  while (i < items.length && items[i].indent >= baseIndent) {
    const item = items[i];
    i += 1;
    let inner = renderInline(item.text, ctx);
    if (i < items.length && items[i].indent > baseIndent) {
      const [nested, next] = buildList(items, i, ctx);
      inner += nested;
      i = next;
    }
    html += `<li>${inner}</li>`;
  }
  return [`${html}${ordered ? "</ol>" : "</ul>"}`, i];
}

function isBlockStart(lines, index) {
  const line = lines[index];
  return /^\s*```/.test(line)
    || /^#{1,6}\s+/.test(line)
    || /^>/.test(line)
    || /^---+\s*$/.test(line)
    || LIST_ITEM_RX.test(line)
    || IMAGE_BLOCK_RX.test(line.trim())
    || Boolean(parseMarkdownTableBlock(lines, index));
}

function renderBlocks(markdown, ctx) {
  const lines = String(markdown || "").split(/\r?\n/);
  const html = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    if (/^\s*```/.test(line)) {
      const code = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { code.push(lines[i]); i += 1; }
      i += 1;
      html.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    const table = parseMarkdownTableBlock(lines, i);
    if (table) {
      html.push(renderTable(table, ctx));
      i = table.endIndex;
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const question = heading[1] === '###' && heading[2].match(/^Q([1-9]\d*)[.)]\s+(.+)$/);
      if (question) {
        const body = [];
        let fenced = false;
        i += 1;
        while (i < lines.length) {
          if (!fenced && /^#{1,3}\s+/.test(lines[i])) break;
          if (/^\s*```/.test(lines[i])) fenced = !fenced;
          body.push(lines[i]);
          i += 1;
        }
        html.push(`<article class="qa-card"><header><h3><span class="qa-number">Q${question[1]}</span><span>${renderInline(question[2], ctx)}</span></h3></header><div class="qa-content">${renderBlocks(body.join('\n'), {...ctx, qaCard:true})}</div></article>`);
        continue;
      }
      const level = Math.min(6, Math.max(3, heading[1].length));
      html.push(`<h${level}>${renderInline(heading[2], ctx)}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^---+\s*$/.test(line)) { html.push("<hr>"); i += 1; continue; }
    const image = line.trim().match(IMAGE_BLOCK_RX);
    if (image) {
      const resolved = ctx.resolveImage ? ctx.resolveImage(image[2], image[1]) : null;
      if (resolved) {
        const size = resolved.width ? ` width="${resolved.width}" height="${resolved.height}"` : "";
        const caption = image[1] ? `<figcaption>${escapeHtml(image[1])}</figcaption>` : "";
        html.push(`<figure><img src="${escapeHtml(resolved.src)}" alt="${escapeHtml(image[1])}"${size} loading="lazy" decoding="async">${caption}</figure>`);
      }
      i += 1;
      continue;
    }
    if (/^>/.test(line)) {
      const quoted = [];
      while (i < lines.length && /^>/.test(lines[i])) { quoted.push(lines[i].replace(/^>\s?/, "")); i += 1; }
      html.push(`<blockquote>${renderBlocks(quoted.join("\n"), ctx)}</blockquote>`);
      continue;
    }
    if (LIST_ITEM_RX.test(line)) {
      const items = [];
      while (i < lines.length) {
        const match = lines[i].match(LIST_ITEM_RX);
        if (match) {
          items.push({ indent: match[1].replace(/\t/g, "    ").length, marker: match[2], ordered: /\d/.test(match[2]), text: match[3] });
          i += 1;
          continue;
        }
        // Indented continuation lines belong to the previous item.
        if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && !parseMarkdownTableBlock(lines, i)) {
          items.at(-1).text += ` ${lines[i].trim()}`;
          i += 1;
          continue;
        }
        break;
      }
      let index = 0;
      while (index < items.length) {
        const [listHtml, next] = buildList(items, index, ctx);
        html.push(listHtml);
        index = next;
      }
      continue;
    }
    const paragraph = [];
    while (i < lines.length && lines[i].trim() && (paragraph.length === 0 || !isBlockStart(lines, i))) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    const text = paragraph.join(" ");
    const answer = ctx.qaCard && text.match(/^\*\*(회사 답변 요약|회사 답변|분석|다음 확인):\*\*\s*(.+)$/);
    if (answer) {
      const company = answer[1].startsWith('회사 답변');
      const label = answer[1] === '회사 답변 요약' ? '회사 답변 · 요약' : answer[1];
      html.push(`<div class="${company ? 'qa-answer' : 'qa-followup'}"><p class="qa-label">${label}</p><p>${renderInline(answer[2], ctx)}</p></div>`);
      continue;
    }
    html.push(`<p${SOURCE_NOTE_RX.test(text) ? ' class="src-note"' : ""}>${renderInline(text, ctx)}</p>`);
  }
  return html.join("\n");
}

// ---------- memo → article model ----------

// Whole sentences up to max chars, so card summaries never stop mid-number.
function sentenceSummary(text, max) {
  const sentences = String(text).split(/(?<=[.!?。])\s+/).filter(Boolean);
  let out = "";
  for (const sentence of sentences) {
    if (out && (out + " " + sentence).length > max) break;
    out = out ? `${out} ${sentence}` : sentence;
  }
  return out.length > max ? truncate(out, max) : out;
}

function cleanCompany(raw) {
  return String(raw || "")
    .replace(/\*\*/g, "")
    .replace(/\s+보통주.*$/, "")
    .replace(/\s*\|.*$/, "")
    .replace(/\s*\(\d{6}\).*$/, "")
    .replace(/\s+투자\s*(?:메모|분석).*$/, "")
    .replace(/,.*$/, "")
    .replace(/\s+[—-]\s+.*$/, "")
    .trim();
}

function marketFromPath(relativeMemo) {
  const segment = relativeMemo.split(/[\\/]/)[1] || "";
  if (/sector/.test(segment)) return "sector";
  if (MARKET_LABELS[segment]) return segment;
  return segment || "kr";
}

// Pull the "결론 한 문장 + 숫자" answer from the first blocks of the lead section.
function extractAnswer(body) {
  const blocks = stripLeadingMetadataLines(body).split(/\n\s*\n/);
  let lead = "";
  let answer = "";
  let consumed = 0;
  const first = (blocks[0] || "").trim();
  const wholeBold = first.match(/^\*\*([^*]+)\*\*$/);
  const leadingBold = first.match(/^\*\*([^*]+)\*\*\s*([\s\S]*)$/);
  const isProse = block => block && !/^\s*(?:[-*+]\s|\d+\.\s|\||!\[|#|>|```)/.test(block);
  if (wholeBold) {
    lead = wholeBold[1].trim();
    consumed = 1;
    if (isProse((blocks[1] || "").trim())) { answer = blocks[1].trim(); consumed = 2; }
  } else if (leadingBold && isProse(first)) {
    lead = leadingBold[1].trim();
    answer = leadingBold[2].trim();
    consumed = 1;
  } else if (isProse(first)) {
    const sentence = first.split(/(?<=[.!?。다])\s/)[0];
    // A sentence cut inside **bold** or a [tone: …] marker closes it in the lead and reopens it in the answer.
    const open = [];
    if ((sentence.match(/\*\*/g) || []).length % 2) open.push({ at: sentence.lastIndexOf("**"), start: "**", end: "**" });
    const tone = /\[(red|blue|brown):\s*[^\]]*$/.exec(sentence);
    if (tone) open.push({ at: tone.index, start: `[${tone[1]}: `, end: "]" });
    open.sort((a, b) => b.at - a.at);
    lead = sentence + open.map(span => span.end).join("");
    lead = lead.match(/^\*\*([^*]+)\*\*$/)?.[1] || lead;
    answer = first.slice(sentence.length).trim();
    if (answer) answer = [...open].reverse().map(span => span.start).join("") + answer;
    if ((answer.match(/\*\*/g) || []).length % 2) answer += "**";
    consumed = 1;
  }
  return { lead, answer, rest: blocks.slice(consumed).join("\n\n").trim() };
}

function updateDates(markdown) {
  const section = parseSections(markdown).find(item => normalizeHeading(item.heading) === "update log");
  if (!section) return [];
  return [...section.body.matchAll(/^#{3,6}\s+(\d{4}-\d{2}-\d{2})/gm)].map(match => match[1]);
}

// Newest Update Log entry (the last one on the newest date) and its 판단 change, for the home "최근 업데이트" list.
function latestUpdate(markdown) {
  const section = parseSections(markdown).find(item => normalizeHeading(item.heading) === "update log");
  const heads = section ? [...section.body.matchAll(/^#{3,6}\s+(\d{4}-\d{2}-\d{2})\s*(?:[—-]\s*)?(.*)$/gm)] : [];
  if (!heads.length) return null;
  const i = heads.reduce((best, head, k) => head[1] >= heads[best][1] ? k : best, 0);
  const body = section.body.slice(heads[i].index, heads[i + 1]?.index);
  const verdict = body.match(/\*\*판단:\*\*\s*([^.\n]*)/)?.[1] || "";
  const [from, to] = verdict.split("→").map(text => text.trim());
  const known = ["강한 매수", "매수", "중립", "매도", "강한 매도", "판단 보류"];
  return { date: heads[i][1], title: heads[i][2].trim() || "업데이트", change: known.includes(from) && known.includes(to) ? { from, to } : null };
}

function faqFromMarkdown(markdown) {
  const lines = markdown.split(/\r?\n/);
  const faq = [];
  for (let i = 0; i < lines.length; i += 1) {
    const table = parseMarkdownTableBlock(lines, i);
    if (!table) continue;
    i = table.endIndex - 1;
    if (table.headers.length < 2 || !/질문/.test(table.headers[0])) continue;
    for (const row of table.rows) {
      const question = plainText(row[0]);
      const answer = plainText(row.slice(1).filter(Boolean).join(" "));
      if (question && answer) faq.push({ question, answer });
    }
  }
  return faq;
}

function markdownTables(markdown) {
  const lines = markdown.split(/\r?\n/);
  const tables = [];
  for (let i = 0; i < lines.length; i += 1) {
    const table = parseMarkdownTableBlock(lines, i);
    if (!table) continue;
    tables.push(table.lines.map(line => markdownVisibleText(line).replace(/⟦cite:\d+⟧/g, "")).join("\n"));
    i = table.endIndex - 1;
  }
  return tables;
}

// Older notes also use bold metadata labels, footer dates or a date in the title.
// Only explicit document labels/title qualify; event dates in prose never do.
function researchMetadata(markdown) {
  const normalized = markdown.replace(/\*\*/g, "").replace(/`/g, "");
  const metadata = parseMetadata(normalized);
  if (!metadata["기준일"]) {
    const explicit = normalized.match(/^(?:[-*]\s+)?(?:작성 )?기준일\s*[:：]?\s*(\d{4}-\d{2}-\d{2})/m);
    const titled = normalized.match(/^#\s+[^\n]*?(\d{4}-\d{2}-\d{2})[^\n]*$/m);
    if (explicit || titled) metadata["기준일"] = (explicit || titled)[1];
  }
  return metadata;
}

function loadArticle(entry, options) {
  const { root, safety, config } = options;
  assert(entry && typeof entry.memo === "string", "published.json entries need a memo path");
  assert(SLUG_PATTERN.test(entry.slug || ""), `Invalid slug for ${entry.memo}: use lowercase a-z, 0-9, '-' and '/'`);
  const memoPath = safety.checkPath(path.resolve(root, entry.memo), "Memo");
  assert(entry.article === undefined || typeof entry.article === "string", "article must be a path");
  assert(entry.sectors === undefined || (Array.isArray(entry.sectors) && entry.sectors.every(s => typeof s === "string" && s.trim())), "sectors must be a string array");
  assert(entry.archive === undefined || typeof entry.archive === "boolean", "archive must be a boolean");
  const contentPath = entry.article ? safety.checkPath(path.resolve(root, entry.article), "Article") : memoPath;
  const markdown = fs.readFileSync(contentPath, "utf8");
  safety.checkContent(markdown, `Article ${entry.article || entry.memo}`);
  if (entry.article) {
    const original = fs.readFileSync(memoPath, "utf8");
    safety.checkContent(original, `Memo ${entry.memo}`);
    const originalDate = (researchMetadata(original)["기준일"] || "").match(/\d{4}-\d{2}-\d{2}/)?.[0];
    const articleDate = (researchMetadata(markdown)["기준일"] || "").match(/\d{4}-\d{2}-\d{2}/)?.[0];
    assert(originalDate && originalDate === articleDate, "Article must preserve the memo 기준일");
  }
  const metadata = researchMetadata(markdown);
  const asOfDate = (metadata["기준일"] || "").match(/\d{4}-\d{2}-\d{2}/)?.[0];
  assert(asOfDate, `Memo has no YYYY-MM-DD 기준일 and cannot be published: ${entry.memo}`);
  const researchData = research.loadResearch(entry, {root, safety, asOfDate});
  const updatedMeta = (metadata["최근 업데이트일"] || "").match(/\d{4}-\d{2}-\d{2}/)?.[0];
  const researchDate = [asOfDate, updatedMeta, ...updateDates(markdown)].filter(Boolean).sort().at(-1);
  const dateModified = [researchDate, entry.datePublished, entry.dateModified].filter(Boolean).sort().at(-1);
  const datePublished = entry.datePublished || asOfDate;

  const h1 = markdown.match(/^#\s+(.+?)\s*$/m)?.[1]?.trim() || entry.slug;
  const target = metadata["대상"] || "";
  const company = entry.company || cleanCompany(target) || cleanCompany(h1);
  const ticker = entry.ticker ?? (metadata["티커"] || target.match(/\b(\d{6})\b/)?.[1] || "");
  const market = entry.market || marketFromPath(entry.memo);

  const allSections = parseSections(markdown);
  const sections = allSections.filter(section => {
    const key = normalizeHeading(section.heading);
    return !EXCLUDED_SECTIONS.has(key) && key !== "sources";
  });
  const leadIndex = Math.max(0, ["summary", "decision frame"].map(key => sections.findIndex(section => normalizeHeading(section.heading) === key)).find(index => index >= 0) ?? 0);
  assert(sections.length, `Memo has no publishable ## sections: ${entry.memo}`);
  const answer = extractAnswer(sections[leadIndex].body);
  assert(answer.lead, `Could not derive a core answer from the memo's lead section: ${entry.memo}`);
  const issue = (entry.issue || deriveIssue(`**${answer.lead}**`)).replace(/[.。]+$/, "");

  // The lead is re-wrapped in bold, so inner bold would end the wrapper early on the second pass.
  const parts = [`## ${ANSWER_HEADING}`, "", `**${answer.lead.replace(/\*\*/g, "")}**`, "", answer.answer];
  sections.forEach((section, index) => {
    const key = normalizeHeading(section.heading);
    let body = index === leadIndex ? answer.rest : section.body;
    if (key === "summary" && index !== leadIndex) body = stripLeadingMetadataLines(body);
    body = cleanInternalLinks(body).trim();
    if (body) parts.push("", `## ${HEADING_MAP.get(key) || section.heading}`, "", body);
  });
  const updateLog = allSections.find(section => normalizeHeading(section.heading) === "update log");
  if (updateLog?.body.trim()) parts.push("", `## ${UPDATES_HEADING}`, "", cleanInternalLinks(updateLog.body.trim()));
  const sourceLines = allSections
    .filter(section => normalizeHeading(section.heading) === "sources")
    .flatMap(section => section.body.split(/\r?\n/))
    .filter(line => line.trim());
  const cited = collectCitations(parts.join("\n"), sourceLines);
  // Legacy memos predate the label rule; only structured research pages are held to it.
  const vague = entry.analysisData ? cited.sources.filter(source => source.url && isVagueSourceLabel(source.label)) : [];
  if (vague.length) console.warn(`[sources] ${entry.memo}: ${vague.length} footnote label(s) lack a publisher+date — add them to ## Sources: ${vague.slice(0, 5).map(source => `"${source.label}"`).join(", ")}`);
  const citedSections = parseSections(cited.body);

  const answerSection = citedSections.find(section => section.heading === ANSWER_HEADING);
  const answerExtracted = extractAnswer(answerSection.body);
  const oneLiner = metadata["한줄요약"] || (entry.article ? researchMetadata(fs.readFileSync(memoPath, "utf8"))["한줄요약"] : "");
  const summary = entry.summary || (oneLiner ? plainText(oneLiner) : sentenceSummary(plainText(answer.answer || answer.lead), 120));
  const description = summary;
  const title = [ticker ? `${company}(${ticker})` : company, issue, asOfDate].join(" | ");

  // Stance badge and quote cells are display-only and come from published.json,
  // never derived: the author states them explicitly or they are not shown.
  assert(!entry.stance || STANCES[entry.stance], `Invalid stance for ${entry.memo}: use pos/neu/neg or 긍정/중립/부정`);
  const quote = (entry.quote || []).slice(0, 4).map(cell => {
    assert(cell && cell.label && cell.value !== undefined, `quote cells need label and value: ${entry.memo}`);
    return { label: String(cell.label), value: String(cell.value), unit: cell.unit ? String(cell.unit) : "", tone: ["up", "down"].includes(cell.tone) ? cell.tone : "" };
  });
  const bodyChars = citedSections.reduce((sum, section) => sum + plainText(section.body).length, 0);
  return {
    entry,
    companyId: research.identity({...entry, market, ticker}),
    research: researchData,
    slug: entry.slug,
    url: `${config.baseUrl}/${entry.slug}/`,
    memoPath,
    memoDir: path.dirname(contentPath),
    archive: entry.archive === true,
    originalMarkdown: entry.article ? fs.readFileSync(memoPath, "utf8") : null,
    markdown,
    h1,
    company,
    ticker,
    exchange: entry.exchange || (market === "kr" && ticker ? "KRX" : ""),
    market,
    sectors: [...new Set(entry.sectors || [])],
    tags: (entry.tags && entry.tags.length ? entry.tags : [company, ticker]).filter(Boolean),
    asOfDate,
    researchDate,
    latestUpdate: researchDate !== asOfDate ? latestUpdate(markdown) : null,
    datePublished,
    dateModified,
    issue,
    title,
    description,
    answerLead: answerExtracted.lead,
    answerBody: answerExtracted.answer,
    sections: citedSections.filter(section => section.heading !== ANSWER_HEADING),
    sources: cited.sources,
    hasColorMarkers: COLOR_MARKER_PATTERN.test(markdown),
    faq: faqFromMarkdown(markdown),
    tables: markdownTables(cited.body),
    headline: entry.headline || h1,
    summary,
    stance: entry.stance ? STANCES[entry.stance] : null,
    quote,
    featured: Number.isFinite(entry.featured) ? entry.featured : null,
    popular: Number.isFinite(entry.popular) ? entry.popular : null,
    readMinutes: Math.max(1, Math.round(bodyChars / 600)),
    cardImage: null,
  };
}

// ---------- ads ----------

function adsEnabled(config) {
  return Boolean(config.adsense && config.adsense.client);
}

function adHead(config) {
  if (!adsEnabled(config)) return "";
  return `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${escapeHtml(config.adsense.client)}" crossorigin="anonymous"></script>`;
}

function adSlot(config, name) {
  if (!adsEnabled(config)) return "";
  const slot = config.adsense.slots?.[name];
  if (!slot) return "";
  return `<div class="ad" data-slot="${escapeHtml(name)}"><ins class="adsbygoogle" style="display:block" data-ad-client="${escapeHtml(config.adsense.client)}" data-ad-slot="${escapeHtml(slot)}" data-ad-format="auto" data-full-width-responsive="true"></ins><script>(adsbygoogle=window.adsbygoogle||[]).push({});</script></div>`;
}

// ---------- page rendering ----------

function navHtml(site, section) {
  const current = key => (key === section ? ' aria-current="page"' : "");
  const links = [`<a href="/earnings/"${current("earnings")}>실적 리뷰</a>`, `<a href="/strategies/"${current("strategies")}>포트폴리오 전략</a>`];
  for (const market of site.markets) links.push(`<a href="/${market}/"${current(market)}>${escapeHtml(MARKET_SHORT[market] || MARKET_LABELS[market] || market)}</a>`);
  if (site.valueChains?.length) links.push(`<a href="/value-chain/"${current("value-chain")}>밸류체인</a>`);
  return links.join("");
}

// The phone menu: research sections as tiles, site pages as a quiet row underneath.
const MENU_NOTES = { "value-chain": "원가·부품 지도", strategies: "한국·미국 투자 전략", earnings: "분기 실적 판단", kr: "KRX 상장사", us: "미국 상장사", sector: "산업 리포트", global: "글로벌 기업", cn: "중국 기업" };
function menuHtml(site, section) {
  const current = key => (key === section ? ' aria-current="page"' : "");
  const tile = (key, href, label) => `<a href="${href}"${current(key)}><b>${escapeHtml(label)}</b><small>${MENU_NOTES[key] || ""}</small></a>`;
  const tiles = [tile("earnings", "/earnings/", "실적 리뷰"), tile("strategies", "/strategies/", "포트폴리오 전략"), ...site.markets.map(market => tile(market, `/${market}/`, MARKET_SHORT[market] || MARKET_LABELS[market] || market))];
  if (site.valueChains?.length) tiles.push(tile("value-chain", "/value-chain/", "밸류체인"));
  const extras = [];
  if (site.pages.some(page => page.slug === "about")) extras.push(`<a href="/about/"${current("about")}>소개</a>`);
  extras.push(`<a href="/search/"${current("search")}>검색</a>`, `<a href="/feed.xml">RSS</a>`);
  return `<p class="menu-label">리서치</p><div class="menu-tiles">${tiles.join("")}</div><div class="menu-extra">${extras.join("")}</div>`;
}

function footerHtml(site) {
  return site.pages.map(page => `<a href="/${page.slug}/">${escapeHtml(page.title)}</a>`).join("") + `<a href="/feed.xml">RSS</a>`;
}

// Search-console ownership meta tags. A *.workers.dev site cannot use DNS
// verification, so Google, Naver and Bing are verified with these instead.
function verificationMeta(config) {
  const names = { google: "google-site-verification", naver: "naver-site-verification", bing: "msvalidate.01" };
  return Object.entries(names)
    .filter(([key]) => config.verification?.[key])
    .map(([key, name]) => `<meta name="${name}" content="${escapeHtml(config.verification[key])}">`)
    .join("\n");
}

function renderLayout(site, page) {
  const { config } = site;
  const image = page.image || config.defaultOgImage;
  const imageSize = page.imageAlt ? {width:1200,height:630} : image === config.defaultOgImage ? site.defaultOgImageSize : null;
  const ogImage = image
    ? `<meta property="og:image" content="${escapeHtml(image)}">\n<meta name="twitter:image" content="${escapeHtml(image)}">${imageSize ? `\n<meta property="og:image:width" content="${imageSize.width}">\n<meta property="og:image:height" content="${imageSize.height}">` : ""}${page.imageAlt ? `<meta property="og:image:type" content="image/png"><meta property="og:image:alt" content="${escapeHtml(page.imageAlt)}"><meta name="twitter:image:alt" content="${escapeHtml(page.imageAlt)}">` : ""}`
    : "";
  return fill(site.templates.layout, {
    title: escapeHtml(page.title),
    shareTitle: escapeHtml(page.shareTitle || page.title),
    description: escapeHtml(page.description),
    canonical: escapeHtml(page.canonical),
    baseUrl: escapeHtml(config.baseUrl),
    siteName: escapeHtml(config.siteName),
    tagline: escapeHtml(config.tagline || ""),
    robots: page.robots || "index,follow,max-image-preview:large",
    ogType: page.ogType || "website",
    ogImage,
    twitterCard: image ? "summary_large_image" : "summary",
    head: [verificationMeta(config), adHead(config), page.head || ""].filter(Boolean).join("\n"),
    jsonLd: (page.jsonLd || []).map(jsonLdScript).join("\n"),
    nav: navHtml(site, page.section),
    menu: menuHtml(site, page.section),
    content: page.content,
    footerLinks: footerHtml(site),
    year: String(site.buildYear),
    author: escapeHtml(config.author?.name || config.siteName),
  });
}

function createImageResolver(article, outDir, safety, config) {
  const copied = new Map();
  const used = new Set();
  return function resolveImage(src, _alt) {
    if (/^https?:\/\//.test(src)) return { src };
    let clean = src.split("?")[0];
    try { clean = decodeURI(clean); } catch {}
    if (!/\.(?:png|jpe?g|webp|gif|svg)$/i.test(clean)) return null;
    const absolute = path.resolve(article.memoDir, clean);
    if (copied.has(absolute)) return copied.get(absolute);
    const real = safety.checkPath(absolute, `Image ${clean}`);
    let name = path.basename(real).replace(/[^\w.-]+/g, "-");
    while (used.has(name)) name = `x-${name}`;
    used.add(name);
    const buffer = fs.readFileSync(real);
    writeFile(path.join(outDir, article.slug, "assets", name), buffer);
    const size = pngSize(buffer);
    const result = { src: `assets/${name}`, absolute: `${config.baseUrl}/${article.slug}/assets/${name}`, ...(size || {}) };
    copied.set(absolute, result);
    return result;
  };
}

function articleJsonLd(article, site, image) {
  const { config } = site;
  const author = { "@type": "Person", name: config.author?.name || config.siteName, url: config.author?.url || `${config.baseUrl}/about/` };
  const graph = [{
    "@context": "https://schema.org",
    "@type": "Article",
    headline: truncate(article.headline, 110),
    description: article.description,
    inLanguage: "ko-KR",
    datePublished: isoKst(article.datePublished),
    dateModified: isoKst(article.dateModified),
    author,
    publisher: { "@type": "Organization", name: config.siteName, url: config.baseUrl },
    mainEntityOfPage: { "@type": "WebPage", "@id": article.url },
    ...(image ? { image: [image] } : {}),
    ...(article.company ? {
      about: {
        "@type": "Corporation",
        name: article.company,
        ...(article.ticker ? { tickerSymbol: [article.exchange, article.ticker].filter(Boolean).join(" ") } : {}),
      },
    } : {}),
  }, {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "홈", item: `${config.baseUrl}/` },
      ...(isStrategy(article) ? [
        { "@type": "ListItem", position: 2, name: "포트폴리오 전략", item: `${config.baseUrl}/strategies/` },
        { "@type": "ListItem", position: 3, name: MARKET_SHORT[article.market] || article.market, item: `${config.baseUrl}/strategies/${article.market}/` },
      ] : [{ "@type": "ListItem", position: 2, name: MARKET_LABELS[article.market] || article.market, item: `${config.baseUrl}/${article.market}/` }]),
      { "@type": "ListItem", position: isStrategy(article) ? 4 : 3, name: article.title, item: article.url },
    ],
  }];
  if (article.faq.length) {
    graph.push({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: article.faq.map(item => ({ "@type": "Question", name: item.question, acceptedAnswer: { "@type": "Answer", text: item.answer } })),
    });
  }
  return graph;
}

function renderArticle(article, site, outDir, safety) {
  const { config } = site;
  const resolveImage = createImageResolver(article, outDir, safety, config);
  const ctx = { resolveImage, baseUrl: config.baseUrl };
  const bodySections = article.sections.filter(section => section.heading !== UPDATES_HEADING).map(section => article.research && section.heading === "한눈에 보는 결론" ? {...section,heading:"이번 실적의 판단 기준"} : section);
  const midIndex = bodySections.length >= 4 ? Math.floor(bodySections.length / 2) : -1;
  const bodyHtml = [], bodyToc=[];
  const parts=research.widgetParts(article.research), remaining=new Set(Object.keys(parts));
  const take=(key,embedded=false)=>{if(!remaining.has(key))return '';remaining.delete(key);return `<div class="research-widgets">${embedded?parts[key].replace(/<h2>[^<]*<\/h2>/,''):parts[key]}</div>`;};
  bodySections.forEach((section, index) => {
    if (index === midIndex) bodyHtml.push(adSlot(config, "midArticle"));
    bodyToc.push([`s-${index+1}`,plainText(section.heading)]);
    bodyHtml.push(`<h2 id="s-${index + 1}">${renderInline(section.heading, ctx)}</h2>`);
    if(/발표 전 기대/.test(section.heading)) bodyHtml.push(take('comparison',true));
    bodyHtml.push(renderBlocks(section.body, ctx));
    if(/실적 차이의 원인/.test(section.heading)) {const charts=take('charts');if(charts){bodyHtml.push(charts);bodyToc.push(['quarterly-metrics','8분기 핵심 지표']);}}
    if(/다음 해 이익/.test(section.heading)) {const calculator=take('calculator');if(calculator){bodyHtml.push(calculator);bodyToc.push(['scenario-calculator','가정 조절 계산기']);}}
    if(/경영진 약속/.test(section.heading)) bodyHtml.push(take('promises',true));
    if(/다음 분기 검증/.test(section.heading)) bodyHtml.push(take('checks',true));
    if (index === 0) {const level=take('rating');if(level){bodyHtml.push(level);bodyToc.push(['rating','판단 레벨']);}bodyHtml.push(adSlot(config, "afterSummary"));}
  });
  if (!bodySections.length) bodyHtml.push(adSlot(config, "afterSummary"));
  for(const key of [...remaining]) {bodyHtml.push(take(key));if(key==='rating')bodyToc.push(['rating','판단 레벨']);if(key==='comparison')bodyToc.push(['earnings-comparison','실적 비교표']);if(key==='charts')bodyToc.push(['quarterly-metrics','8분기 핵심 지표']);if(key==='calculator')bodyToc.push(['scenario-calculator','가정 조절 계산기']);}
  article.cardImage = coverCard(article, outDir);

  const updates = article.sections.find(section => section.heading === UPDATES_HEADING);
  const updatesHtml = updates ? `<section class="updates"><h2 id="updates">${UPDATES_HEADING}</h2>\n${renderBlocks(updates.body, ctx)}</section>` : "";
  const sourcesHtml = article.sources.length
    ? `${adSlot(config, "endArticle")}<section class="sources"><h2 id="sources">${SOURCES_HEADING}</h2>\n<ol>\n${article.sources.map((source, index) => `<li id="src-${index + 1}">${source.url ? `<a href="${escapeHtml(source.url)}" rel="noopener">${renderInline(source.label, {})}</a>` : renderInline(source.label, {})}</li>`).join("\n")}\n</ol></section>`
    : adSlot(config, "endArticle");
  const legend = article.hasColorMarkers
    ? `<p class="legend">색상 안내 — <span class="tone-pos">빨간색: 좋은 것</span> · <span class="tone-neg">파란색: 안 좋은 의견</span> · <span class="tone-spec">갈색: 추측성 의견</span></p>`
    : "";
  const tocItems = [
    ["answer", "핵심 답변"],
    ...bodyToc,
    ...(updates ? [["updates", UPDATES_HEADING]] : []),
    ...(article.sources.length ? [["sources", SOURCES_HEADING]] : []),
  ];
  const shareImage = article.shareImage || (article.shareImage = shareCard(article, config, outDir));
  article.naverImage ||= naverCard(article, config, outDir);
  const content = fill(site.templates.article, {
    toc: `<nav class="toc" aria-label="목차">${tocItems.map(([id, label], index) => `<a href="#${id}"${index === 0 ? ' class="on"' : ""}>${escapeHtml(truncate(label, 24))}</a>`).join("")}</nav>`,
    tocMobile: tocItems.length > 2 ? `<details class="toc-mobile"><summary><span class="toc-icon" aria-hidden="true">☷</span><span class="toc-title">이 글의 목차<small data-toc-current>원하는 부분으로 바로 이동</small></span><span class="toc-count">${tocItems.length}</span><span class="toc-chevron" aria-hidden="true"></span></summary><nav aria-label="모바일 목차"><ol>${tocItems.map(([id, label],index) => `<li><a href="#${id}"${index===0?' class="on" aria-current="location"':''}><span class="toc-number" aria-hidden="true">${String(index+1).padStart(2,'0')}</span><span>${escapeHtml(label)}</span></a></li>`).join("")}</ol></nav></details>` : "",
    crumbs: isStrategy(article)
      ? `<a href="/">홈</a><span aria-hidden="true">/</span><a href="/strategies/">포트폴리오 전략</a><span aria-hidden="true">/</span><a href="/strategies/${article.market}/">${escapeHtml(MARKET_SHORT[article.market] || article.market)}</a>`
      : `<a href="/">홈</a><span aria-hidden="true">/</span><a href="/${article.market}/">${escapeHtml(MARKET_LABELS[article.market] || article.market)}</a>`,
    keyLinks: keyLinksHtml(bodySections),
    dates: `<p class="dates"><span><b>자료 기준일</b><time datetime="${article.asOfDate}">${article.asOfDate}</time></span>${article.researchDate !== article.asOfDate ? `<span><b>자료 업데이트</b><time datetime="${article.researchDate}">${article.researchDate}</time></span>` : ""}</p>`,
    tocScript: TOC_SCRIPT,
    sharing: sharingHtml(article, config),
    shareDigest: shareDigestScript(article, config),
    comments: commentsHtml(),
    chips: chipsHtml(article, { exchange: true }),
    headline: escapeHtml(article.headline),
    metaLine: `${escapeHtml(config.author?.name || config.siteName)} · 사이트 발행 <time datetime="${article.datePublished}">${article.datePublished}</time> · 최근 편집 <time datetime="${article.dateModified}">${article.dateModified}</time> · ${article.readMinutes}분 · <span data-share-count title="사이트 공유 기능 이용 횟수이며 요약+링크 복사를 포함합니다">공유 —</span> · <a href="#comments" data-comment-count>댓글 —</a>`,
    archiveNotice: article.archive ? '<p class="archive-note">기록 글 · 자료 기준일과 원문에 기록된 업데이트의 수치·판단을 보존했습니다. 이후 변동은 반영하지 않았습니다.</p>' : "",
    quote: article.quote.length ? `<div class="quote">${article.quote.map(cell => `<div><div class="k">${escapeHtml(cell.label)}</div><div class="v${cell.tone ? ` ${cell.tone}` : ""}">${escapeHtml(cell.value)}${cell.unit ? `<small>${escapeHtml(cell.unit)}</small>` : ""}</div></div>`).join("")}</div>` : "",
    more: moreHtml(article, site),
    answerLead: renderInline(article.answerLead, ctx),
    answerBody: article.answerBody ? renderBlocks(article.answerBody, ctx) : "",
    ratingLine: research.ratingLine(article.research),
    nextCheck: research.nextCheck(article.research),
    asOfDate: article.asOfDate,
    dateModified: article.dateModified,
    legend,
    research: "",
    body: bodyHtml.filter(Boolean).join("\n"),
    updates: updatesHtml,
    sources: sourcesHtml,
    tags: article.tags.map(tag => `<a href="${tagHref(tag)}">#${escapeHtml(tag)}</a>`).join(""),
    disclaimer: escapeHtml(config.disclaimer || DEFAULT_DISCLAIMER),
  });
  const html = renderLayout(site, {
    title: article.title,
    shareTitle: article.headline,
    imageAlt: `${article.headline} · ${article.summary} · 자료 기준일 ${article.asOfDate}`,
    description: article.description,
    canonical: article.url,
    ogType: "article",
    image: shareImage,
    head: [
      `<script src="/scenario.js" defer></script><script src="/research-client.js" defer></script>`,
      `<script src="/engagement.js" defer></script>`,
      ...(config.kakao?.javascriptKey || process.env.KAKAO_JAVASCRIPT_KEY ? [`<script defer src="https://t1.kakaocdn.net/kakao_js_sdk/2.8.4/kakao.min.js" crossorigin="anonymous"></script>`] : []),
      `<meta property="article:published_time" content="${isoKst(article.datePublished)}">`,
      `<meta property="article:modified_time" content="${isoKst(article.dateModified)}">`,
    ].join("\n"),
    jsonLd: articleJsonLd(article, site, shareImage),
    section: isStrategy(article) ? "strategies" : article.market,
    content,
  });
  writeFile(path.join(outDir, article.slug, "index.html"), html);
  if (article.originalMarkdown) writeFile(path.join(outDir, article.slug, "memo.md"), article.originalMarkdown);
  return html;
}

function tagDir(tag) {
  return String(tag).trim().replace(/[\s/\\?#%]+/g, "-");
}

function tagHref(tag) {
  return `/tags/${encodeURIComponent(tagDir(tag))}/`;
}

// Highlights the section being read and keeps it visible inside a long TOC;
// the page works without it.
const TOC_SCRIPT = `<script>(()=>{
const desktop=document.querySelector('.toc'), links=[...document.querySelectorAll('.toc a,.toc-mobile a')], current=document.querySelector('[data-toc-current]');
document.querySelectorAll('.toc-mobile a').forEach(a=>a.addEventListener('click',()=>{a.closest('details').open=false;const target=document.getElementById(decodeURIComponent(a.hash.slice(1)));if(target){target.setAttribute('tabindex','-1');target.focus({preventScroll:true})}}));
if(!links.length||!('IntersectionObserver' in window))return;
const groups=new Map();links.forEach(a=>{const id=decodeURIComponent(a.hash.slice(1));groups.set(id,[...(groups.get(id)||[]),a])});
const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const active=groups.get(entry.target.id);if(!active)continue;links.forEach(a=>{a.classList.remove('on');a.removeAttribute('aria-current')});active.forEach(a=>{a.classList.add('on');a.setAttribute('aria-current','location')});if(current)current.textContent=active[0].textContent.trim();const a=active.find(a=>a.closest('.toc'));if(a&&desktop&&(a.offsetTop<desktop.scrollTop||a.offsetTop+a.offsetHeight>desktop.scrollTop+desktop.clientHeight))desktop.scrollTop=a.offsetTop-desktop.clientHeight/2}},{rootMargin:'-140px 0px -50% 0px'});
groups.forEach((_a,id)=>{const target=document.getElementById(id);if(target)observer.observe(target)})
})();</script>`;

// Executive-summary shortcuts point at sections the article already has and add
// no text of their own, so they cannot introduce an opinion the memo lacks.
const KEY_LINKS = [
  ["투자 판단", /투자 판단|판단의 핵심/],
  ["주요 근거", /투자 논지|주요 근거|핵심 근거/],
  ["리스크", /리스크|위험 요인/],
  ["확인할 지표", /판단을 바꿀|확인할 지표|체크포인트|모니터링/],
];

function keyLinksHtml(sections) {
  const links = KEY_LINKS.flatMap(([label, pattern]) => {
    const index = sections.findIndex(section => pattern.test(plainText(section.heading)));
    return index < 0 ? [] : [`<a href="#s-${index + 1}">${label}</a>`];
  });
  return links.length ? `<nav class="keylinks" aria-label="주요 섹션 바로가기">${links.join("")}</nav>` : "";
}

// Earnings reviews carry a rating and quarter-bound targets, so lists keep them apart from long-lived research.
const isEarnings = article => article.entry?.articleType === "earnings-review";
const isStrategy = article => article.entry?.articleType === "portfolio-strategy";

function chipsHtml(article, { exchange = false } = {}) {
  const market = MARKET_SHORT[article.market] || MARKET_LABELS[article.market] || article.market;
  const ticker = [exchange ? article.exchange : "", article.ticker].filter(Boolean).join(" · ");
  return [
    article.company ? (exchange && research.companyHref(article) ? `<a class="co" href="${research.companyHref(article)}">${escapeHtml(article.company)}</a>` : `<span class="co">${escapeHtml(article.company)}</span>`) : "",
    `<span class="mk">${escapeHtml(market)}</span>`,
    article.archive ? '<span class="arc">기록 글</span>' : "",
    isEarnings(article) ? '<span class="type-chip">실적 리뷰</span>' : "",
    isStrategy(article) ? '<span class="type-chip">포트폴리오 전략</span>' : "",
    ticker ? `<span class="tk">${escapeHtml(ticker)}</span>` : "",
    article.stance ? `<span class="badge ${article.stance[0]}">${article.stance[1]}</span>` : "",
  ].filter(Boolean).join("");
}

function asOfTag(article) {
  return `<span class="asof"><b>${article.researchDate !== article.asOfDate ? "자료 업데이트" : "기준일"}</b>${article.researchDate}</span>`;
}

function imageHtml(article, className = "") {
  return article.cardImage
    ? `<img src="${escapeHtml(article.cardImage)}" alt="" loading="lazy"${className ? ` class="${className}"` : ""}>`
    : `<div class="ph">${escapeHtml((article.company || "").slice(0, 2))}</div>`;
}

// Filled by card-counts.js; stays hidden if the counts API is unavailable.
function countsHtml(article, tag) {
  return `<${tag} class="${tag === "div" ? "sub " : ""}counts" data-counts="/${article.slug}/" hidden></${tag}>`;
}

function cardHtml(article, { summary = false } = {}) {
  return `<a class="card" href="/${article.slug}/"${freshAttrs(article)}><div class="img">${imageHtml(article)}${asOfTag(article)}</div><div class="in"><div class="chips">${chipsHtml(article)}</div><h3>${escapeHtml(article.headline)}</h3>${summary ? `<p>${escapeHtml(article.summary)}</p>` : ""}<div class="sub asof-text">${asOfTag(article)}</div>${countsHtml(article, "div")}</div></a>`;
}

// Read by freshness.js, which adds NEW/업데이트 badges against the reader's own date, so a quiet week of no builds never leaves stale badges.
function freshAttrs(article) {
  return ` data-asof="${article.asOfDate}" data-research="${article.researchDate}"`;
}

function rowHtml(article, rank, { typeChip = true } = {}) {
  const market = MARKET_SHORT[article.market] || MARKET_LABELS[article.market] || article.market;
  const tags = [
    `<span class="mk">${escapeHtml(market)}</span>`,
    ...article.sectors.slice(0, 1).map(sector => `<span>${escapeHtml(sector)}</span>`),
    article.archive ? '<span title="자료 기준일 당시 수치·판단 보존">기록 글</span>' : "",
    typeChip && isEarnings(article) ? '<span class="type-chip">실적 리뷰</span>' : "",
    isStrategy(article) ? '<span class="type-chip">포트폴리오 전략</span>' : "",
    article.stance ? `<span class="badge ${article.stance[0]}">${article.stance[1]}</span>` : "",
  ].filter(Boolean).join("");
  const updated = article.researchDate !== article.asOfDate ? `<span>자료 업데이트 ${article.researchDate}</span>` : "";
  return `<a class="row" href="/${article.slug}/"${freshAttrs(article)}><div class="row-id">${rank ? `<span class="rank">${rank}</span>` : ""}<span class="co">${escapeHtml(article.company)}</span>${article.ticker ? `<span class="tk">${escapeHtml(article.ticker)}</span>` : ""}<span class="row-tags">${tags}</span></div><div class="row-main"><h3>${escapeHtml(article.headline)}</h3><p>${escapeHtml(article.summary)}</p></div><div class="row-meta"><span><b>기준일 ${article.asOfDate}</b></span>${updated}<span>${article.readMinutes}분</span>${countsHtml(article, "span")}</div>${imageHtml(article)}</a>`;
}

function moreHtml(article, site) {
  const picks = related(article, site.articles), {previous, next} = neighbors(article, site.articles);
  const link = (a,label) => a ? `<a href="/${a.slug}/"><span class="sub">${label}</span><h3>${escapeHtml(a.headline)}</h3></a>` : "";
  return (picks.length ? `<section class="more" aria-label="연관글"><h2>연관글</h2><div class="pair">${picks.map(pick=>cardHtml(pick)).join("")}</div></section>` : "") +
    (previous || next ? `<nav class="more" aria-label="이어서 읽기"><h2>이어서 읽기</h2><div class="pair">${link(previous,"이전 글")}${link(next,"다음 글")}</div></nav>` : "");
}
function sharingHtml(article, config) {
 return `<div class="sharing" data-url="${escapeHtml(article.url)}" data-title="${escapeHtml(article.headline)}" data-summary="${escapeHtml(article.summary)}" data-image="${escapeHtml(article.shareImage)}" data-naver-image="${escapeHtml(article.naverImage || "")}" data-kakao-key="${escapeHtml(config.kakao?.javascriptKey || process.env.KAKAO_JAVASCRIPT_KEY || "")}">
 <div class="share-buttons" role="group" aria-label="글 공유"><button type="button" data-share="kakao">카카오톡</button><button type="button" data-share="native">공유하기</button><button type="button" data-share="copy">요약+링크 복사</button>${article.naverImage ? '<button type="button" data-share="thumbnail">썸네일 저장</button>' : ""}</div><p class="sub" role="status" aria-live="polite"></p></div>`;
}
// ---------- share digest ----------
// "요약+링크 복사" puts the answer, one key table and the canonical link on the
// clipboard as HTML (for the Naver blog editor) and plain text. Inline styles only:
// pasted markup keeps no site CSS.
// Wide tables keep fewer rows (about 30 data cells, never under 3 rows) so the paste stays a
// summary; columns are never dropped because the key figure can sit in any of them.
const DIGEST_MAX_ROWS = 8;
const DIGEST_CELL_BUDGET = 30;
const DIGEST_CELL = 'style="border:1px solid #ccc;padding:4px 8px"';

function digestInline(text, baseUrl) {
  const html = renderInline(markdownVisibleText(text).replace(/⟦cite:\d+⟧/g, ""), { baseUrl });
  return html.replace(/<a href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_match, href, label) =>
    href.startsWith("#") ? label : `<a href="${href.startsWith("/") ? baseUrl + href : href}">${label}</a>`);
}

// Answer lines as [plain, html]; images, tables and blank lines are left to the table section.
function digestLines(markdown, baseUrl) {
  return String(markdown || "").split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith("|") && !/^!\[[^\]]*]\([^)]*\)$/.test(line))
    .map(line => {
      const bullet = /^(?:[-*+]|\d+\.)\s+/.test(line), body = line.replace(/^(?:[-*+]|\d+\.)\s+/, "");
      return [`${bullet ? "• " : ""}${plainText(body)}`, `${bullet ? "• " : ""}${digestInline(body, baseUrl)}`];
    })
    .filter(([plain]) => plain.replace(/^• /, ""));
}

// Earnings reviews lead with the expectation-vs-actual table; other notes use their first table.
function digestTable(article) {
  const comparison = research.comparisonDigest(article.research);
  if (comparison) return { ...comparison, plain: true };
  const sections = [{ heading: "핵심 답변", body: article.answerBody || "" }, ...article.sections.filter(section => section.heading !== UPDATES_HEADING)];
  for (const section of sections) {
    const lines = section.body.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const table = parseMarkdownTableBlock(lines, i);
      if (table) return { title: plainText(section.heading), note: "", headers: table.headers, rows: table.rows };
    }
  }
  return null;
}

// Plain text has no grid, so each row reads as one line ("▸ 매출액: 시장 예상 5,230 · 실제 4,896")
// or, when the cells are long, as the row label with one indented line per column.
const DIGEST_LINE_MAX = 60;
function digestPlainRows(headers, rows) {
  const parsed = rows.map(([label, ...cells]) => [label, cells.map((value, i) => [headers[i + 1], String(value || "").trim()]).filter(([, value]) => value && !/^[-–—]$/.test(value))]);
  const pair = headers.length === 2;
  const inline = cells => pair ? cells[0]?.[1] || "" : cells.map(([header, value]) => `${header} ${value}`).join(" · ");
  // One layout per table: every row fits on a line, or every row gets its own block.
  const short = parsed.every(([label, cells]) => label.length + inline(cells).length <= DIGEST_LINE_MAX);
  if (short) return parsed.map(([label, cells]) => cells.length ? `▸ ${label}${pair ? " — " : ": "}${inline(cells)}` : `▸ ${label}`).join("\n");
  return parsed.map(([label, cells]) => [`▸ ${label}`, ...cells.map(([header, value]) => pair ? `   ${value}` : `   · ${header}: ${value}`)].join("\n")).join("\n\n");
}

function shareDigest(article, config) {
  const baseUrl = config.baseUrl;
  const lead = plainText(article.answerLead);
  const answer = digestLines(article.answerBody, baseUrl);
  const table = digestTable(article);
  const text = [article.headline, `기준일 ${article.asOfDate}`, "", "■ 핵심 요약", lead, ...answer.map(([plain]) => plain)];
  const html = [`<p><strong>${escapeHtml(article.headline)}</strong></p>`, `<p>기준일 ${article.asOfDate}</p>`, "<p><strong>■ 핵심 요약</strong></p>", `<p><strong>${digestInline(article.answerLead, baseUrl)}</strong></p>`, ...answer.map(([, line]) => `<p>${line}</p>`)];
  if (table) {
    const headers = table.headers;
    const limit = Math.max(3, Math.min(DIGEST_MAX_ROWS, Math.floor(DIGEST_CELL_BUDGET / Math.max(1, headers.length - 1))));
    const rows = table.rows.slice(0, limit);
    const cell = value => table.plain ? escapeHtml(value) : digestInline(value, baseUrl);
    const flat = value => table.plain ? String(value) : plainText(value);
    text.push("", `■ ${table.title}`, ...(table.note ? [table.note] : []), digestPlainRows(headers.map(flat), rows.map(row => row.map(flat))));
    html.push(`<p><strong>■ ${escapeHtml(table.title)}</strong></p>`, ...(table.note ? [`<p>${escapeHtml(table.note)}</p>`] : []),
      `<table style="border-collapse:collapse"><thead><tr>${headers.map(h => `<th ${DIGEST_CELL}>${cell(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(v => `<td ${DIGEST_CELL}>${cell(v)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
    if (table.rows.length > rows.length) {
      text.push(`… 원문에서 전체 표 (${table.rows.length}행)`);
      html.push(`<p>… 원문에서 전체 표 (${table.rows.length}행)</p>`);
    }
  }
  const more = "▶ 밸류에이션·리스크·차트·이후 업데이트는 원문에서 이어집니다.";
  const notice = "※ 공개 자료 기반 개인 리서치이며 매수·매도 권유가 아닙니다.";
  text.push("", more, `원문 전체 보기: ${article.url}`, "", notice);
  html.push(`<p>${more}</p>`, `<p><strong>원문 전체 보기: <a href="${escapeHtml(article.url)}">${escapeHtml(article.url)}</a></strong></p>`, `<p>${notice}</p>`);
  return { text: text.join("\n"), html: html.join("") };
}

function shareDigestScript(article, config) {
  return `<script type="application/json" id="share-digest">${JSON.stringify(shareDigest(article, config)).replace(/</g, "\\u003c")}</script>`;
}

function commentsHtml() {
 return `<section class="comments more" id="comments" aria-labelledby="comments-title"><h2 id="comments-title">댓글</h2><p class="sub">관리자 승인 후 공개됩니다. 삭제 요청은 <a href="/contact/">문의</a>로 보내 주세요. <a href="/privacy/">개인정보 안내</a></p>
 <form id="comment-form"><label>닉네임<input name="nickname" maxlength="30" required autocomplete="off"></label><label>댓글<textarea name="body" maxlength="2000" rows="5" required></textarea></label><div class="spam-trap" aria-hidden="true"><label>웹사이트<input name="website" tabindex="-1" autocomplete="off"></label></div><button type="submit">댓글 등록</button><p role="status" aria-live="polite" id="comment-status"></p></form>
 <p id="comments-status" role="status" aria-live="polite"></p><ol id="comment-list"></ol><button type="button" id="comments-more" hidden>댓글 더 불러오기</button><button type="button" id="comments-retry" hidden>다시 시도</button><noscript>댓글을 보거나 작성하려면 JavaScript를 켜 주세요.</noscript></section>
 <a href="#comments" class="comment-jump" id="comment-jump" hidden>댓글</a>`;
}

// Recommended: entries with a `featured` rank first, then the latest ones.
function featuredArticles(articles) {
  const ranked = articles.filter(article => article.featured !== null).sort((a, b) => a.featured - b.featured);
  return [...ranked, ...articles.filter(article => article.featured === null)].slice(0, 3);
}

// Popular: explicit ranks first, then research-date order (no visit stats yet).
function popularArticles(articles) {
  const ranked = articles.filter(article => article.popular !== null).sort((a, b) => a.popular - b.popular);
  const rest = articles.filter(article => article.popular === null);
  return [...ranked, ...rest];
}

// Newest research updates (not site edits), with the 판단 change in the level colors.
function updatesHtml(articles) {
  const picks = articles.filter(article => article.latestUpdate).sort((a, b) => b.latestUpdate.date.localeCompare(a.latestUpdate.date) || a.order - b.order).slice(0, 3);
  if (!picks.length) return "";
  const item = article => {
    const { date, title, change } = article.latestUpdate;
    const verdict = change ? `<span class="upd-change">${research.verdictBadge(change.from)}<span aria-label="에서">→</span>${research.verdictBadge(change.to)}</span>` : "";
    return `<li><a href="/${article.slug}/"><time datetime="${date}">${date.slice(5).replace("-", "/")}</time><span class="co">${escapeHtml(article.company)}</span><span class="upd-title">${escapeHtml(title)}</span></a>${verdict}</li>`;
  };
  return `<section class="updates" aria-labelledby="upd-head"><h2 class="sec-head" id="upd-head">최근 업데이트</h2><ol>${picks.map(item).join("")}</ol></section>`;
}

// Filled by popular.js from consented visit counts; stays hidden until a list has three ranked posts.
function hotHtml(articles) {
  const data = Object.fromEntries(articles.map(article => [`/${article.slug}/`, { c: article.company, h: article.headline }]));
  return `<section class="hot" id="hot" hidden aria-labelledby="hot-head"><div class="hot-bar"><h2 class="sec-head" id="hot-head">인기 리서치</h2><div class="seg"><button type="button" data-hot="week" aria-pressed="true">이번 주</button><button type="button" data-hot="all" aria-pressed="false">전체</button></div></div><ol class="hot-list"></ol><p class="sub">분석 수집에 동의한 방문 기준 · 전체는 최근 1년</p><script type="application/json" id="hot-data">${JSON.stringify(data).replace(/</g, "\\u003c")}</script></section>`;
}

// Latest quarter's reviews: rating badge and the first-horizon target, linking to the full /earnings/ list.
function earningsStripHtml(articles) {
  const reviews = articles.filter(isEarnings);
  const period = reviews.map(article => article.entry.period || "").sort().at(-1);
  const picks = reviews.filter(article => (article.entry.period || "") === period);
  if (!picks.length) return "";
  const target = article => {
    const t = article.research?.targets;
    if (!t) return `<span class="er-target er-hl">${escapeHtml(article.headline)}</span>`;
    const h = research.horizonTargets(t, article.research.currency)[0];
    if (h.prices.base === null) return `<span class="er-target">${h.months}개월 목표 <b>가치 음수</b></span>`;
    const pct = `${h.upside >= 0 ? "+" : "−"}${Math.abs(h.upside * 100).toFixed(1)}%`;
    return `<span class="er-target">${h.months}개월 ${research.priceText(article.research, h.prices.base)} <b class="${h.upside >= 0 ? "up" : "down"}">${pct}</b></span>`;
  };
  const item = article => `<li><a href="/${article.slug}/"><span class="er-co"><span class="co">${escapeHtml(article.company)}</span>${article.ticker ? `<span class="tk">${escapeHtml(article.ticker)}</span>` : ""}</span>${article.research?.verdict ? research.verdictBadge(article.research.verdict) : "<span></span>"}${target(article)}</a></li>`;
  return `<section class="er" aria-labelledby="er-head"><h2 class="sec-head" id="er-head">이번 분기 실적 리뷰 <small>${escapeHtml(period)}</small></h2><ul class="er-list">${picks.map(item).join("")}</ul><a class="er-all" href="/earnings/">전체 실적 리뷰 →</a></section>`;
}

function heroHtml(site, articles) {
  if (!articles.length) return "";
  const [first, ...rest] = featuredArticles(articles.filter(article => !isEarnings(article)));
  const rec = first ? `<section class="rec" aria-labelledby="rec-head"><h2 class="sec-head" id="rec-head">지금 읽을 만한 리서치</h2><div class="grid${rest.length ? "" : " one"}">${cardHtml(first, { summary: true })}${rest.length ? `<div class="stack">${rest.map(article => cardHtml(article)).join("")}</div>` : ""}</div></section>` : "";
  return `<section class="intro"><h1>${escapeHtml(site.config.description || site.config.siteName)}</h1></section>${rec}${earningsStripHtml(articles)}${hotHtml(articles)}${updatesHtml(articles)}`;
}

// Plain links to the existing market pages, so filtering needs no JavaScript.
function filterHtml(site, current) {
  const research_ = site.articles.filter(article => !isEarnings(article));
  const link = (href, label, count, active) => `<a href="${href}"${active ? ' aria-current="page"' : ""}>${escapeHtml(label)} <span>${count}</span></a>`;
  return `<nav class="filter" aria-label="시장별 보기">${[
    link("/", "전체", research_.length, !current),
    link("/strategies/", "포트폴리오 전략", research_.filter(isStrategy).length, current === "strategies"),
    ...site.markets.map(market => link(`/${market}/`, MARKET_SHORT[market] || market, research_.filter(article => article.market === market && !isStrategy(article)).length, market === current)),
  ].join("")}</nav>`;
}

// Separate country URLs keep strategy filters usable without JavaScript.
function strategyFilterHtml(site, country) {
  const strategies = site.articles.filter(isStrategy);
  const link = (market, label) => `<a href="/strategies/${market ? market + "/" : ""}"${market === (country || "") ? ' aria-current="page"' : ""}>${label} <span>${strategies.filter(a => !market || a.market === market).length}</span></a>`;
  return `<nav class="filter" aria-label="전략 국가별 보기">${link("", "전체")}${link("kr", "한국")}${link("us", "미국")}</nav>`;
}

function renderList(site, { heading, intro, articles, canonical, robots, home = false, market, strategies = false, country }) {
  // Home retains strategies; country research lists exclude them. Tag pages retain every type.
  const research_ = home || market ? articles.filter(article => !isEarnings(article) && (!market || !isStrategy(article))) : articles;
  const rows = list => list.map(article => rowHtml(article)).join("\n") || `<p class="empty">아직 공개된 글이 없습니다.</p>`;
  const list = home
    ? [
      `<h2 class="sec-head">최신 리서치</h2>`,
      `<input class="sort-input" type="radio" name="sort" id="sort-latest" aria-label="자료 최신순" checked><input class="sort-input" type="radio" name="sort" id="sort-popular" aria-label="인기">`,
      `<div class="list-bar">${filterHtml(site)}<div class="seg"><label for="sort-latest">자료 최신순</label><label for="sort-popular">인기</label></div></div>`,
      `<div class="panel latest">${rows(research_)}</div>`,
      `<div class="panel popular">${popularArticles(research_).map((article, index) => rowHtml(article, index + 1)).join("\n")}</div>`,
    ].join("\n")
    : `${strategies ? `<div class="list-bar">${strategyFilterHtml(site, country)}</div>` : ""}${market ? `<div class="list-bar">${filterHtml(site, market)}</div>${earningsStripHtml(articles)}${articles.some(isEarnings) ? `<h2 class="sec-head">리서치</h2>` : ""}` : ""}${rows(research_)}`;
  const content = fill(site.templates.index, {
    hero: home ? heroHtml(site, articles) : `<header class="list-head"><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(intro)}</p></header>`,
    list,
  });
  return renderLayout(site, {
    title: heading === site.config.siteName ? heading : `${heading} | ${site.config.siteName}`,
    description: intro,
    canonical,
    robots,
    section: strategies ? "strategies" : market,
    content,
    jsonLd: [{ "@context": "https://schema.org", "@type": "CollectionPage", name: heading, url: canonical, inLanguage: "ko-KR" }],
  });
}

function loadPages(pagesDir, safety) {
  if (!pagesDir || !fs.existsSync(pagesDir)) return [];
  return fs.readdirSync(pagesDir)
    .filter(name => name.endsWith(".md"))
    .sort()
    .map(name => {
      const filePath = path.join(pagesDir, name);
      const markdown = fs.readFileSync(filePath, "utf8");
      safety.checkContent(markdown, `Page ${name}`);
      const title = markdown.match(/^#\s+(.+?)\s*$/m)?.[1] || name.replace(/\.md$/, "");
      const body = markdown.replace(/^#\s+.+?\s*$/m, "").trim();
      const firstParagraph = body.split(/\n\s*\n/).find(block => block.trim() && !/^\s*[-*#|]/.test(block)) || title;
      return { slug: name.replace(/\.md$/, ""), title, body, description: truncate(plainText(firstParagraph), 160) };
    });
}

// ---------- global SEO/AEO files ----------

function sitemapXml(entries) {
  const urls = entries.map(entry => `  <url><loc>${escapeXml(entry.loc)}</loc>${entry.lastmod ? `<lastmod>${entry.lastmod}</lastmod>` : ""}</url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

function feedXml(site, articles) {
  const { config } = site;
  const latestEdit = articles.map(article => article.dateModified).sort().at(-1);
  const updated = latestEdit ? isoKst(latestEdit) : new Date().toISOString();
  const entries = articles.slice(0, 50).map(article => [
    "  <entry>",
    `    <title>${escapeXml(article.title)}</title>`,
    `    <link href="${escapeXml(article.url)}"/>`,
    `    <id>${escapeXml(article.url)}</id>`,
    `    <published>${isoKst(article.datePublished)}</published>`,
    `    <updated>${isoKst(article.dateModified)}</updated>`,
    `    <summary>${escapeXml(article.description)}</summary>`,
    "  </entry>",
  ].join("\n")).join("\n");
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="ko">',
    `  <title>${escapeXml(config.siteName)}</title>`,
    `  <link href="${escapeXml(config.baseUrl)}/"/>`,
    `  <link rel="self" href="${escapeXml(config.baseUrl)}/feed.xml"/>`,
    `  <id>${escapeXml(config.baseUrl)}/</id>`,
    `  <updated>${updated}</updated>`,
    `  <author><name>${escapeXml(config.author?.name || config.siteName)}</name></author>`,
    entries,
    "</feed>",
    "",
  ].join("\n");
}

function llmsTxt(site, articles) {
  const { config } = site;
  return [
    `# ${config.siteName}`,
    "",
    `> ${config.description || "공시와 숫자로 확인한 한국·미국 주식 리서치. 모든 글에 기준일과 출처가 있습니다."}`,
    "",
    "각 글은 사실(공시·회사 자료), 계산(수록 숫자로 산출), 추론(작성자 판단)을 구분합니다. 투자 권유가 아닙니다.",
    "",
    "## 글",
    "",
    ...articles.map(article => `- [${article.title}](${article.url}): ${article.description} (기준일 ${article.asOfDate}, 최근 업데이트 ${article.dateModified})`),
    "",
    "## 안내",
    "",
    ...site.pages.map(page => `- [${page.title}](${config.baseUrl}/${page.slug}/)`),
    `- [전문 텍스트](${config.baseUrl}/llms-full.txt)`,
    "",
  ].join("\n");
}

function llmsFullTxt(site, articles) {
  const blocks = articles.map(article => [
    `# ${article.title}`,
    "",
    `URL: ${article.url}`,
    `기준일: ${article.asOfDate}`,
    `사이트 발행일: ${article.datePublished}`,
    `최근 편집일: ${article.dateModified}`,
    ...(article.archive ? ["기록 글: 자료 기준일 당시의 수치와 판단이며 이후 변동은 반영하지 않았다."] : []),
    "",
    "## 핵심 답변",
    "",
    plainText(article.answerLead),
    "",
    plainText(article.answerBody),
    ...(article.tables.length ? ["", "## 수치 표", "", article.tables.join("\n\n")] : []),
    "",
    "## 출처",
    "",
    ...article.sources.map((source, index) => `${index + 1}. ${source.label}${source.url ? ` — ${source.url}` : ""}`),
  ].join("\n"));
  return `# ${site.config.siteName} — 전문 요약\n\n${blocks.join("\n\n---\n\n")}\n`;
}

// ---------- build ----------

function validateConfig(config, { production }) {
  assert(config && typeof config === "object", "site.config.json must be an object");
  assert(/^https?:\/\/[^/]+$/.test(config.baseUrl || ""), "site.config.json baseUrl must be an origin like https://example.com (no trailing slash)");
  assert(config.siteName, "site.config.json needs siteName");
  if (production) {
    assert(/^https:\/\//.test(config.baseUrl) && !/example\.(?:com|org|net)$/.test(new URL(config.baseUrl).hostname), "Production build needs a real https baseUrl in site.config.json");
  }
  if (config.adsense?.client) assert(/^ca-pub-\d{10,20}$/.test(config.adsense.client), "adsense.client must look like ca-pub-0000000000000000");
  if (config.indexNow?.key) assert(/^[A-Za-z0-9-]{8,128}$/.test(config.indexNow.key), "indexNow.key must be 8-128 chars of A-Z, a-z, 0-9 or '-'");
}

function buildSite(options) {
  const root = path.resolve(options.root || process.cwd());
  loadEnvFile(root);
  const config = { ...options.config };
  validateConfig(config, { production: Boolean(options.production) });
  const published = options.published;
  assert(Array.isArray(published?.articles), "published.json must contain an articles array");
  const outDir = path.resolve(options.outDir);
  const safety = createSafety({ root, requireTracked: options.requireTracked !== false });

  const slugs = new Set();
  const articles = published.articles.map(entry => {
    assert(!slugs.has(entry.slug), `Duplicate slug in published.json: ${entry.slug}`);
    assert(!/^(admin|api|search|share|earnings|companies|strategies|value-chain)(\/|$)/.test(entry.slug), `Reserved application slug: ${entry.slug}`);
    slugs.add(entry.slug);
    return loadArticle(entry, { root, safety, config });
  }).map((article, order) => Object.assign(article, { order })).sort((a, b) => b.researchDate.localeCompare(a.researchDate) || b.asOfDate.localeCompare(a.asOfDate) || a.slug.localeCompare(b.slug));

  const pages = loadPages(options.pagesDir, safety);
  assert(pages.every(page => !/^(admin|api|search|share|earnings|companies|strategies|value-chain)(\/|$)/.test(page.slug)), "Reserved application page slug");
  const markets = [...new Set(articles.map(article => article.market))].sort((a, b) => Object.keys(MARKET_LABELS).indexOf(a) - Object.keys(MARKET_LABELS).indexOf(b));
  const templates = Object.fromEntries(["layout", "article", "index"].map(name => [name, fs.readFileSync(path.join(TEMPLATE_DIR, `${name}.html`), "utf8")]));
  const valueChains = valueChain.loadValueChains(options.valueChainsDir === undefined ? path.join(root, "site", "value-chains") : options.valueChainsDir, safety, new Set(articles.map(article => article.slug)));
  const site = { config, templates, pages, markets, articles, valueChains, buildYear: options.buildYear || new Date().getFullYear() };

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  // Local public covers are explicitly configured and must pass the same
  // tracked-file/privacy guard as research images. Never copy an entire folder.
  if (config.defaultOgImage && !/^https?:\/\//.test(config.defaultOgImage)) {
    assert(/^\/assets\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp)$/.test(config.defaultOgImage), "defaultOgImage must be an https URL or /assets/image.png path");
    const publicPath = config.defaultOgImage.slice(1);
    const source = safety.checkPath(path.join(root, "site", publicPath), "Default OG image");
    const buffer = fs.readFileSync(source);
    writeFile(path.join(outDir, publicPath), buffer);
    site.defaultOgImageSize = pngSize(buffer);
    config.defaultOgImage = `${config.baseUrl}/${publicPath}`;
  }
  // Browsers and crawlers look for icons at the site root.
  for (const name of ["favicon.ico", "favicon.svg", "apple-touch-icon.png"]) {
    const icon = path.join(root, "site", "assets", name);
    if (fs.existsSync(icon)) writeFile(path.join(outDir, name), fs.readFileSync(safety.checkPath(icon, "Site icon")));
  }
  const urlEntries = [];
  const record = (loc, lastmod, html, inSitemap = true) => urlEntries.push({ loc, lastmod, sha256: sha256(html), inSitemap });

  // First pass copies images and fixes every article's card image, so the
  // "이어서 읽기" cards rendered in the second pass can show other articles' thumbnails.
  for (const article of articles) renderArticle(article, site, outDir, safety);
  for (const article of articles) {
    const html = renderArticle(article, site, outDir, safety);
    record(article.url, article.dateModified, html);
  }
  const latest = articles.map(article => article.dateModified).sort().at(-1);
  const home = renderList(site, { heading: config.siteName, intro: config.description || "공시와 숫자로 확인한 주식 리서치. 모든 글에 기준일과 출처가 있습니다.", articles, canonical: `${config.baseUrl}/`, home: true });
  writeFile(path.join(outDir, "index.html"), home);
  record(`${config.baseUrl}/`, latest, home);
  for (const market of markets) {
    const label = MARKET_LABELS[market] || market;
    const html = renderList(site, { heading: label, intro: `${label} 리서치 글 목록 (자료 기준일·자료 업데이트 최신순)`, articles: articles.filter(article => article.market === market), canonical: `${config.baseUrl}/${market}/`, market });
    writeFile(path.join(outDir, market, "index.html"), html);
    record(`${config.baseUrl}/${market}/`, articles.filter(article => article.market === market).map(article => article.dateModified).sort().at(-1), html);
  }
  for (const country of ["", "kr", "us"]) {
    const path_ = `/strategies/${country ? country + "/" : ""}`;
    const strategies = articles.filter(a => isStrategy(a) && (!country || a.market === country));
    const html = renderList(site, {
      heading: country ? `포트폴리오 전략 · ${MARKET_SHORT[country]}` : "포트폴리오 전략",
      intro: "투자 규칙과 백테스트를 살펴보는 포트폴리오 전략 (자료 기준일·자료 업데이트 최신순)",
      articles: strategies, canonical: `${config.baseUrl}${path_}`, strategies: true, country,
    });
    writeFile(path.join(outDir, path_, "index.html"), html);
    record(`${config.baseUrl}${path_}`, strategies.map(a => a.dateModified).sort().at(-1) || latest, html);
  }
  if (valueChains.length) {
    const pages_ = [valueChain.renderValueChainIndex(valueChains, config), ...valueChains.map(chain => valueChain.renderValueChain(chain, config))];
    const lastmods = [valueChains.map(chain => chain.dateModified).sort().at(-1), ...valueChains.map(chain => chain.dateModified)];
    pages_.forEach((page, index) => {
      const html = renderLayout(site, { ...page, title: `${page.title} | ${config.siteName}`, canonical: page.url, section: "value-chain" });
      writeFile(path.join(outDir, new URL(page.url).pathname, "index.html"), html);
      record(page.url, lastmods[index], html);
    });
  }
  const tags = new Map();
  for (const article of articles) for (const tag of article.tags) tags.set(tagDir(tag), [...(tags.get(tagDir(tag)) || []), article]);
  for (const [tag, tagged] of tags) {
    const html = renderList(site, { heading: `#${tag}`, intro: `${tag} 관련 리서치`, articles: tagged, canonical: `${config.baseUrl}/tags/${encodeURIComponent(tag)}/`, robots: "noindex,follow" });
    writeFile(path.join(outDir, "tags", tag, "index.html"), html);
  }
  for (const page of pages) {
    const html = renderLayout(site, {
      title: `${page.title} | ${config.siteName}`,
      description: page.description,
      canonical: `${config.baseUrl}/${page.slug}/`,
      section: page.slug,
      content: `<div class="narrow page"><article class="body"><h1>${escapeHtml(page.title)}</h1>\n${renderBlocks(page.body, { baseUrl: config.baseUrl })}</article></div>`,
    });
    writeFile(path.join(outDir, page.slug, "index.html"), html);
    record(`${config.baseUrl}/${page.slug}/`, null, html);
  }
  writeFile(path.join(outDir, "404.html"), renderLayout(site, {
    title: `페이지를 찾을 수 없습니다 | ${config.siteName}`,
    description: "요청한 페이지가 없습니다.",
    canonical: `${config.baseUrl}/404.html`,
    robots: "noindex",
    content: `<div class="narrow page"><h1>페이지를 찾을 수 없습니다</h1><p>주소가 바뀌었거나 삭제된 글일 수 있습니다.</p><p><a href="/">홈으로 가기</a> · <a href="/search/">리서치 검색</a></p></div>`,
  }));

  const companyPages = research.companyPages(articles);
  for (const page of companyPages) {
    const html = renderLayout(site, {title:`${page.name} 리서치 이력 | ${config.siteName}`, description:`${page.name} 실적과 판단 변경 이력`, canonical:`${config.baseUrl}${page.url}`, content:page.content});
    writeFile(path.join(outDir, page.url, "index.html"), html);
    record(`${config.baseUrl}${page.url}`,page.updatedAt,html);
  }
  const earnings = articles.filter(a=>a.entry.articleType === 'earnings-review');
  const periods = [...new Set(earnings.map(a=>a.entry.period || ''))].sort().reverse();
  const verdictChip = a => a.research?.verdict ? `<p class="verdict-line">${research.verdictBadge(a.research.verdict)}${a.research.nextCheck ? ` 다음 확인 ${escapeHtml(a.research.nextCheck.expected)}` : ''}</p>` : '';
  const earningsList = periods.map(period=>`<section class="period-group"><h2 class="period-head">${escapeHtml(period || '분기 미지정')}</h2>${earnings.filter(a=>(a.entry.period || '')===period).map(a=>rowHtml(a,undefined,{typeChip:false})+verdictChip(a)).join('')}</section>`).join('');
  const archiveLegend = earnings.some(a=>a.archive) ? '<p class="src-note">기록 글: 자료 기준일 당시의 수치와 판단을 그대로 보존한 글입니다. 이후 변동은 반영하지 않습니다.</p>' : '';
  const earningsHtml = renderLayout(site, {title:`실적 리뷰 | ${config.siteName}`, description:'발표 전 기대, 실제 결과, 추정 변경과 다음 분기 검증', canonical:`${config.baseUrl}/earnings/`,section:'earnings',content:`<div class="wrap"><header class="list-head"><h1>실적 리뷰</h1><p>발표 전 기대 → 실제 결과 → 추정 변경 → 다음 분기 검증</p>${archiveLegend}</header><div class="list">${earnings.length?earningsList:'<p>등록된 실적 리뷰가 없습니다.</p>'}</div></div>`});
  writeFile(path.join(outDir,'earnings/index.html'),earningsHtml);
  record(`${config.baseUrl}/earnings/`,latest,earningsHtml);
  for(const name of ['freshness.js','popular.js']) writeFile(path.join(outDir,name),fs.readFileSync(path.join(__dirname,"../../../site",name),"utf8"));
  for(const name of ['scenario.js','research-client.js']) writeFile(path.join(outDir,name),fs.readFileSync(path.join(__dirname,name),'utf8'));

  writeFile(path.join(outDir, "sitemap.xml"), sitemapXml(urlEntries.filter(entry => entry.inSitemap)));
  const searchIndex = articles.map(a=>({slug:a.slug,headline:a.headline,company:a.company,ticker:a.ticker,market:a.market,articleType:a.entry.articleType || "research",sectors:a.sectors,tags:a.tags,summary:a.summary,datePublished:a.datePublished,order:a.order,asOfDate:a.asOfDate,researchDate:a.researchDate,readMinutes:a.readMinutes,archive:a.archive,image:a.cardImage}));
  writeFile(path.join(outDir,"search-index.json"),JSON.stringify(searchIndex));
  for(const name of ["discovery.js","search.js"]) writeFile(path.join(outDir,name),fs.readFileSync(path.join(__dirname,name),"utf8"));
  writeFile(path.join(outDir,"engagement.js"),fs.readFileSync(path.join(__dirname,"../../../site/engagement.js"),"utf8"));
  writeFile(path.join(outDir,"card-counts.js"),fs.readFileSync(path.join(__dirname,"../../../site/card-counts.js"),"utf8"));
  writeFile(path.join(outDir,"search/index.html"),renderLayout(site,{
   title:`검색 | ${config.siteName}`,description:"공개 리서치 검색",canonical:`${config.baseUrl}/search/`,robots:"noindex,follow",
   head:'<script src="/discovery.js" defer></script><script src="/search.js" defer></script>',
   section:"search",
   content:`<div class="wrap"><div class="search-page"><header class="list-head"><h1>리서치 검색</h1><p>제목·종목·섹터로 다음 글을 찾아보세요.</p></header><form id="search-form" action="/search/" method="get" class="search-form"><label for="search-q">검색어</label><div><input id="search-q" name="q" type="search" autocomplete="off"><button>검색</button><a href="/search/" id="search-reset">초기화</a></div></form><p id="search-status" role="status" aria-live="polite"></p><button id="search-retry" hidden>다시 시도</button></div><div id="search-results" class="list"></div><a href="/" id="search-back">뒤로가기</a><noscript>검색하려면 JavaScript를 켜 주세요.</noscript></div>`
  }));
  writeFile(path.join(outDir, "feed.xml"), feedXml(site, articles));
  writeFile(path.join(outDir, "robots.txt"), `User-agent: *\nAllow: /\nDisallow: /admin\n\nSitemap: ${config.baseUrl}/sitemap.xml\n`);
  writeFile(path.join(outDir, "llms.txt"), llmsTxt(site, articles));
  writeFile(path.join(outDir, "llms-full.txt"), llmsFullTxt(site, articles));
  if (adsEnabled(config)) {
    writeFile(path.join(outDir, "ads.txt"), `google.com, ${config.adsense.client.replace(/^ca-/, "")}, DIRECT, f08c47fec0942fa0\n`);
  }
  if (config.indexNow?.key) writeFile(path.join(outDir, `${config.indexNow.key}.txt`), config.indexNow.key);
  const urls = urlEntries.map(({ loc, lastmod, sha256: hash }) => ({ loc, lastmod: lastmod || null, sha256: hash }));
  writeFile(path.join(outDir, "urls.json"), `${JSON.stringify({ baseUrl: config.baseUrl, urls }, null, 2)}\n`);

  // Public metadata only: never include memo filesystem paths or admin assets.
  const analyticsManifest = {
    baseUrl: config.baseUrl,
    paths: [...new Set([...urlEntries.map(e => new URL(e.loc).pathname), ...[...tags.keys()].map(tag => `/tags/${encodeURIComponent(tag)}/`)])],
    articles: articles.map(a => ({path: `/${a.slug}/`, title: a.headline || a.title, market: a.market, tags: a.tags})),
  };
  writeFile(path.join(outDir, "analytics-manifest.json"), JSON.stringify(analyticsManifest));
  writeFile(path.join(outDir, "analytics.js"), fs.readFileSync(path.join(__dirname, "../../../site/analytics/tracker.js"), "utf8"));

  return { outDir, articles: articles.map(article => ({ slug: article.slug, url: article.url, title: article.title, dateModified: article.dateModified })), pages: pages.map(page => page.slug), ads: adsEnabled(config) };
}

function canonicalUrlFor(memoPath, { root, config, published }) {
  const resolved = path.resolve(memoPath);
  const entry = (published.articles || []).find(item => path.resolve(root, item.memo) === resolved);
  if (!entry) return null;
  return `${config.baseUrl}/${entry.slug}/`;
}

function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    process.stdout.write("Usage: build-site.js [--root .] [--config site/site.config.json] [--published site/published.json] [--pages site/pages] [--out site-dist] [--production]\n");
    return;
  }
  const root = path.resolve(args.root || process.cwd());
  const configPath = path.resolve(root, args.config || "site/site.config.json");
  const publishedPath = path.resolve(root, args.published || "site/published.json");
  const result = buildSite({
    root,
    config: readJson(configPath),
    published: readJson(publishedPath),
    pagesDir: path.resolve(root, args.pages || "site/pages"),
    outDir: path.resolve(root, args.out || "site-dist"),
    production: Boolean(args.production),
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exit(1); }
}

module.exports = {
  buildSite,
  shareDigest,
  canonicalUrlFor,
  collectCitations,
  extractAnswer,
  renderBlocks,
  renderInline,
};
