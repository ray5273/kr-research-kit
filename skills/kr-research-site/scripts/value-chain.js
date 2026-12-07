"use strict";

// Value-chain pages: one industry per site/value-chains/<slug>.json, rendered as
// a clickable product drawing (left) with part details (right), then cost and
// supplier tables. Every part detail is in the HTML; the script only switches
// which one is shown, so the page reads fine without JavaScript.

const fs = require("fs");
const path = require("path");

const SLUG_RX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;

function escapeHtml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Escapes text and turns [n] into a link to the numbered source on the page.
function citeHtml(text) {
  return escapeHtml(text).replace(/\[(\d{1,2})\]/g, (_, n) => `<a class="vc-cite" href="#vc-src-${n}">[${n}]</a>`);
}

function citedNumbers(value) {
  return [...JSON.stringify(value).matchAll(/\[(\d{1,2})\]/g)].map(match => Number(match[1]));
}

function validateChain(chain, file) {
  const fail = message => { throw new Error(`${file}: ${message}`); };
  if (!SLUG_RX.test(chain.slug || "")) fail("slug must be lowercase a-z0-9-");
  for (const key of ["title", "headline", "summary"]) if (!chain[key]) fail(`missing ${key}`);
  for (const key of ["asOf", "datePublished", "dateModified"]) if (!DATE_RX.test(chain[key] || "")) fail(`${key} must be YYYY-MM-DD`);
  if (!Array.isArray(chain.parts) || !chain.parts.length) fail("parts must be a non-empty array");
  const ids = new Set();
  for (const part of chain.parts) {
    if (!SLUG_RX.test(part.id || "") || ids.has(part.id)) fail(`bad or duplicate part id: ${part.id}`);
    ids.add(part.id);
  }
  for (const segment of chain.shareBar?.segments || []) if (!ids.has(segment.part)) fail(`share bar points to unknown part: ${segment.part}`);
  const sources = new Set((chain.sources || []).map(source => source.no));
  for (const n of citedNumbers({ ...chain, sources: [] })) if (!sources.has(n)) fail(`citation [${n}] has no numbered source`);
}

function loadValueChains(dir, safety) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => name.endsWith(".json")).sort().map(name => {
    const file = safety.checkPath(path.join(dir, name), "Value chain");
    const raw = fs.readFileSync(file, "utf8");
    safety.checkContent(raw, `Value chain ${name}`);
    const chain = JSON.parse(raw);
    validateChain(chain, name);
    return chain;
  });
}

// ---------- humanoid drawing ----------
// Front view, 300×600. Each region is tagged with the part id it opens.
const ROBOT_SHAPES = [
  ["wiring", '<rect x="138" y="96" width="24" height="20" rx="4"/>'],
  ["vision", '<rect x="113" y="18" width="74" height="80" rx="32"/><rect class="vc-detail" x="126" y="46" width="48" height="18" rx="9"/>'],
  ["compute", '<path d="M98 118h104a14 14 0 0 1 14 14v92a12 12 0 0 1-12 12H96a12 12 0 0 1-12-12v-92a14 14 0 0 1 14-14z"/><rect class="vc-detail" x="134" y="150" width="32" height="32" rx="4"/>'],
  ["battery", '<rect x="104" y="240" width="92" height="50" rx="10"/><rect class="vc-detail" x="128" y="254" width="44" height="22" rx="3"/>'],
  ["structure", '<rect x="58" y="150" width="30" height="86" rx="14"/><rect x="212" y="150" width="30" height="86" rx="14"/><rect x="60" y="262" width="26" height="78" rx="12"/><rect x="214" y="262" width="26" height="78" rx="12"/>'],
  ["rotary", '<circle cx="73" cy="132" r="17"/><circle cx="227" cy="132" r="17"/><circle cx="73" cy="249" r="13"/><circle cx="227" cy="249" r="13"/><rect x="100" y="294" width="100" height="36" rx="12"/><circle cx="127" cy="342" r="12"/><circle cx="173" cy="342" r="12"/>'],
  ["ft", '<circle cx="73" cy="347" r="8"/><circle cx="227" cy="347" r="8"/><circle cx="127" cy="556" r="8"/><circle cx="173" cy="556" r="8"/>'],
  ["hand", '<path d="M58 356h30a4 4 0 0 1 4 4v26l-4 22h-6l-2-18-2 20h-6l-1-20-2 19h-6l-2-19-1 14h-5l-2-18v-26a4 4 0 0 1 5-4z"/><path d="M242 356h-30a4 4 0 0 0-4 4v26l4 22h6l2-18 2 20h6l1-20 2 19h6l2-19 1 14h5l2-18v-26a4 4 0 0 0-5-4z"/>'],
  ["linear", '<rect x="110" y="356" width="34" height="88" rx="15"/><rect x="156" y="356" width="34" height="88" rx="15"/><circle cx="127" cy="456" r="13"/><circle cx="173" cy="456" r="13"/><rect x="112" y="471" width="30" height="76" rx="13"/><rect x="158" y="471" width="30" height="76" rx="13"/><path class="vc-detail vc-screw" d="M127 368v64M173 368v64M127 482v54M173 482v54"/>'],
];
// Where each numbered badge sits on the drawing.
const BADGES = { vision: [150, 30], compute: [150, 166], battery: [150, 265], structure: [44, 196], rotary: [256, 132], ft: [256, 347], hand: [44, 400], linear: [206, 404], wiring: [182, 106] };
const FEET = '<rect class="vc-static" x="98" y="562" width="48" height="16" rx="7"/><rect class="vc-static" x="154" y="562" width="48" height="16" rx="7"/>';

function robotSvg(chain) {
  const parts = new Map(chain.parts.map(part => [part.id, part]));
  const regions = ROBOT_SHAPES.filter(([id]) => parts.has(id)).map(([id, shapes]) => {
    const part = parts.get(id);
    return `<a class="vc-region" data-part="${id}" href="#vc-${id}" aria-label="${escapeHtml(`${part.no}. ${part.name}`)}">${shapes}</a>`;
  });
  const badges = Object.entries(BADGES).filter(([id]) => parts.has(id)).map(([id, [x, y]]) => `<g class="vc-badge" data-part="${id}" aria-hidden="true"><circle cx="${x}" cy="${y}" r="11"/><text x="${x}" y="${y + 4}">${parts.get(id).no}</text></g>`);
  return `<svg class="vc-robot" viewBox="20 8 260 580" role="img" aria-labelledby="vc-robot-title"><title id="vc-robot-title">휴머노이드 부품 그림. 번호를 누르면 부품 설명이 열립니다.</title>${FEET}${regions.join("")}${badges.join("")}</svg>`;
}

// ---------- detail panel ----------

function companyList(items, kind) {
  return `<ul class="vc-cos">${items.map(item => {
    const tag = kind === "kr" ? (item.ticker ? `<span class="vc-tk">${escapeHtml(item.ticker)}</span>` : `<span class="vc-tk vc-tk-none">비상장·미기재</span>`) : `<span class="vc-tk">${escapeHtml(item.country)}</span>`;
    return `<li><b>${escapeHtml(item.name)}</b>${tag}<p>${citeHtml(item.what)}</p></li>`;
  }).join("")}</ul>`;
}

function partHtml(part, active) {
  const prices = part.prices?.length ? `<dl class="vc-prices">${part.prices.map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${citeHtml(v)}</dd></div>`).join("")}</dl>` : "";
  const kr = part.kr?.length ? companyList(part.kr, "kr") : `<p class="vc-none">${citeHtml(part.krNote || "검토한 자료에서 명시된 국내 기업이 없었다.")}</p>`;
  const global = part.global?.length ? companyList(part.global, "global") : `<p class="vc-none">${citeHtml(part.globalNote || "검토한 자료에서 명시된 해외 기업이 없었다.")}</p>`;
  return `<section class="vc-part${active ? " on" : ""}" id="vc-${part.id}" data-part="${part.id}" tabindex="-1">
<p class="vc-where">${part.no}. ${escapeHtml(part.where)}</p>
<h3>${escapeHtml(part.name)}</h3>
<div class="vc-share"><span>원가 비중</span><strong>${escapeHtml(part.share)}</strong></div>
<p class="vc-note">${citeHtml(part.shareNote)}</p>
<p>${citeHtml(part.role)}</p>
${prices}${part.count ? `<p class="vc-count"><span>대당 수량</span> ${citeHtml(part.count)}</p>` : ""}
<p class="vc-point">${citeHtml(part.point)}</p>
<h4>한국 기업</h4>${kr}
<h4>해외 기업</h4>${global}
</section>`;
}

// ---------- tables and sections ----------

function tableHtml(table) {
  const head = table.headers.map(cell => `<th>${citeHtml(cell)}</th>`).join("");
  const rows = table.rows.map(row => `<tr>${row.map(cell => `<td>${citeHtml(cell)}</td>`).join("")}</tr>`).join("\n");
  return `<div class="table-scroll" role="region" aria-label="${escapeHtml(table.title)}" tabindex="0"><table><thead><tr>${head}</tr></thead><tbody>\n${rows}\n</tbody></table></div>`;
}

function shareBarHtml(chain) {
  const bar = chain.shareBar;
  if (!bar) return "";
  const parts = new Map(chain.parts.map(part => [part.id, part]));
  const segments = bar.segments.map((segment, index) => `<a class="vc-seg vc-c${index}" data-part="${segment.part}" href="#vc-${segment.part}" style="flex-basis:${segment.share}%" title="${escapeHtml(`${segment.label} ${segment.share}%`)}"><span>${segment.share >= 8 ? `${segment.share}%` : ""}</span></a>`).join("");
  const legend = bar.segments.map((segment, index) => `<li><a data-part="${segment.part}" href="#vc-${segment.part}"><i class="vc-c${index}"></i>${escapeHtml(segment.label)} <b>${segment.share}%</b><small>${parts.get(segment.part).no}</small></a></li>`).join("");
  return `<figure class="vc-bar"><figcaption>${escapeHtml(bar.title)}</figcaption><div class="vc-bar-track">${segments}</div><ul class="vc-legend">${legend}</ul><p class="vc-src">자료: ${citeHtml(bar.source)}</p></figure>`;
}

function sourcesHtml(chain) {
  const items = chain.sources.map(source => `<li id="vc-src-${source.no}"><span class="vc-src-no">[${source.no}]</span> <a href="${escapeHtml(source.url)}" rel="noopener" target="_blank">${escapeHtml(source.label)}</a> <span class="vc-trust">신뢰도 ${escapeHtml(source.trust)}</span></li>`).join("");
  const notUsed = chain.notUsed?.length ? `<h3>검토했지만 숫자를 쓰지 않은 자료</h3><ul>${chain.notUsed.map(text => `<li>${citeHtml(text)}</li>`).join("")}</ul>` : "";
  return `<h2 id="vc-sources">출처</h2><ol class="vc-sources">${items}</ol>${notUsed}<p class="vc-src">증권사 PDF 주소는 시간이 지나면 만료될 수 있다. 링크가 열리지 않으면 증권사 리서치 페이지나 네이버 증권 리서치에서 제목으로 찾으면 된다.</p>`;
}

const VC_SCRIPT = `<script>(()=>{
const root=document.querySelector('.vc');if(!root)return;
root.classList.add('vc-js');
const panes=[...root.querySelectorAll('.vc-part')],ids=new Set(panes.map(p=>p.dataset.part)),detail=root.querySelector('.vc-detail-pane');
function show(id,{focus=false,scroll=false}={}){if(!ids.has(id))return;
panes.forEach(p=>p.classList.toggle('on',p.dataset.part===id));
root.querySelectorAll('[data-part]').forEach(el=>{if(el.classList.contains('vc-part'))return;el.classList.toggle('is-on',el.dataset.part===id);if(el.matches('a,button'))el.toggleAttribute('aria-current',el.dataset.part===id)});
if(scroll&&matchMedia('(max-width:860px)').matches)detail.scrollIntoView({behavior:'smooth',block:'start'});
if(focus)root.querySelector('#vc-'+id).focus({preventScroll:true});}
root.addEventListener('click',e=>{const a=e.target.closest('a[data-part]');if(!a||!root.contains(a))return;e.preventDefault();const id=a.dataset.part;history.replaceState(null,'','#vc-'+id);show(id,{focus:true,scroll:true});});
root.addEventListener('mouseover',e=>{const a=e.target.closest('.vc-region,.vc-seg');root.querySelectorAll('.is-hover').forEach(el=>el.classList.remove('is-hover'));if(a)root.querySelectorAll('[data-part="'+a.dataset.part+'"]').forEach(el=>el.classList.add('is-hover'));});
root.addEventListener('mouseleave',()=>root.querySelectorAll('.is-hover').forEach(el=>el.classList.remove('is-hover')));
const start=location.hash.replace('#vc-','');show(ids.has(start)?start:panes[0].dataset.part);
})();</script>`;

const VC_STYLE = `<style>
.vc-head{padding:32px 0 8px}.vc-head .vc-kicker{color:var(--accent-text);font-weight:700;font-size:var(--fs-sm);margin:0 0 8px}
.vc-head h1{font-size:var(--fs-2xl);line-height:1.25;letter-spacing:-.03em;margin:0 0 12px}
.vc-meta{color:var(--muted);font-size:var(--fs-sm);margin:0 0 20px}
.vc-lead p{font-size:var(--fs-base);line-height:1.85;margin:0 0 16px;max-width:var(--read)}
.vc-facts{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--line);border:1px solid var(--line);margin:24px 0 8px}
.vc-facts div{background:var(--bg);padding:14px 16px}.vc-facts dt{font-size:var(--fs-sm);color:var(--muted)}.vc-facts dd{margin:4px 0 0}.vc-facts strong{display:block;font-size:var(--fs-lg);letter-spacing:-.02em}.vc-facts small{color:var(--muted);font-size:var(--fs-xs)}
.vc-explore{display:grid;grid-template-columns:minmax(260px,380px) 1fr;gap:32px;margin:32px 0 16px;align-items:start}
.vc-figure{position:sticky;top:88px;margin:0;background:var(--surface);border-radius:8px;padding:16px}
.vc-figure figcaption{font-size:var(--fs-sm);color:var(--muted);margin-top:8px;text-align:center}
.vc-robot{display:block;width:100%;max-height:68vh}
.vc-robot .vc-region>*,.vc-robot .vc-static{fill:var(--bg);stroke:var(--ink-2);stroke-width:2;transition:fill .15s,stroke .15s}
.vc-robot .vc-region .vc-detail{fill:var(--surface);stroke-width:1.5}.vc-robot .vc-region .vc-screw{fill:none;stroke-dasharray:3 3}
.vc-robot .vc-region{cursor:pointer;outline:none}
.vc-robot .vc-region.is-hover>*{fill:var(--accent-soft);stroke:var(--accent)}
.vc-robot .vc-region.is-on>*{fill:var(--accent-soft);stroke:var(--accent);stroke-width:3}
.vc-robot .vc-region.is-on .vc-screw{fill:none}
.vc-robot .vc-region:focus-visible>*{stroke:var(--accent);stroke-width:4}
.vc-badge circle{fill:var(--ink);stroke:var(--bg);stroke-width:2}.vc-badge text{fill:var(--bg);font:700 12px var(--sans);text-anchor:middle;pointer-events:none}.vc-badge{pointer-events:none}
.vc-badge.is-on circle,.vc-badge.is-hover circle{fill:var(--accent)}
.vc-chips{display:flex;flex-wrap:wrap;gap:6px;margin:12px 0 0;padding:0;list-style:none}
.vc-chips a{display:inline-flex;gap:6px;align-items:center;padding:6px 10px;border:1px solid var(--line);border-radius:999px;font-size:var(--fs-sm);color:var(--ink);text-decoration:none;background:var(--bg)}
.vc-chips a b{font-size:var(--fs-xs);color:var(--muted)}
.vc-chips a.is-on{border-color:var(--accent);color:var(--accent-text);background:var(--accent-soft)}
.vc-detail-pane{scroll-margin-top:80px;min-height:480px}
.vc-part{border-top:2px solid var(--rule);padding:16px 0 32px;outline:none}
.vc.vc-js .vc-part{display:none}.vc.vc-js .vc-part.on{display:block}
.vc .vc-part:focus,.vc .vc-part:focus-visible{outline:none;box-shadow:none}
.vc-where{color:var(--accent-text);font-weight:700;font-size:var(--fs-sm);margin:0 0 4px}
.vc-part h3{font-size:var(--fs-xl);letter-spacing:-.025em;margin:0 0 16px;line-height:1.3}
.vc-part h4{font-size:var(--fs-md);margin:28px 0 8px;padding-top:12px;border-top:1px solid var(--line)}
.vc-part p{font-size:var(--fs-md);line-height:1.8;margin:0 0 14px}
.vc-share{display:flex;align-items:baseline;gap:12px;background:var(--accent-soft);padding:12px 16px;border-radius:var(--radius)}
.vc-share span{font-size:var(--fs-sm);color:var(--accent-text);font-weight:700}.vc-share strong{font-size:var(--fs-lg);letter-spacing:-.02em}
.vc-part .vc-note{font-size:var(--fs-sm);color:var(--muted);margin:8px 0 16px}
.vc-prices{margin:0 0 14px;border-top:1px solid var(--line)}.vc-prices div{display:grid;grid-template-columns:minmax(120px,38%) 1fr;gap:12px;padding:10px 0;border-bottom:1px solid var(--line);font-size:var(--fs-sm)}
.vc-prices dt{font-weight:700}.vc-prices dd{margin:0}
.vc-count span{font-weight:700;font-size:var(--fs-sm);margin-right:6px}
.vc-part .vc-point{border-left:3px solid var(--accent);padding:4px 0 4px 14px}
.vc-cos{list-style:none;margin:0;padding:0}.vc-cos li{padding:10px 0;border-bottom:1px solid var(--line)}.vc-cos li:last-child{border-bottom:0}
.vc-cos b{font-size:var(--fs-md)}.vc-tk{display:inline-block;margin-left:8px;font-size:var(--fs-xs);color:var(--muted);border:1px solid var(--line);border-radius:3px;padding:1px 6px;font-family:var(--mono)}
.vc-tk-none{font-family:var(--sans)}
.vc-cos p{margin:4px 0 0;font-size:var(--fs-sm);line-height:1.7;color:var(--ink-2)}
.vc-part .vc-none{font-size:var(--fs-sm);color:var(--muted)}
.vc-cite{font-size:.82em;color:var(--accent-text);text-decoration:none;vertical-align:.1em;margin-left:1px}
.vc-bar{margin:40px 0 8px}.vc-bar figcaption{font-weight:700;font-size:var(--fs-md);margin-bottom:12px}
.vc-bar-track{display:flex;height:44px;border-radius:4px;overflow:hidden;gap:2px}
.vc-seg{display:flex;align-items:center;justify-content:center;min-width:0;color:#fff;font-size:var(--fs-sm);font-weight:700;text-decoration:none;transition:opacity .15s}
.vc-bar-track:hover .vc-seg:not(.is-hover){opacity:.55}.vc-seg.is-on{box-shadow:inset 0 -5px 0 var(--ink)}
.vc-c0{background:#c2410c}.vc-c1{background:#ea5a0c}.vc-c2{background:#f59e5b}.vc-c3{background:#4b5563}.vc-c4{background:#6b7280}.vc-c5{background:#9ca3af}.vc-c6{background:#b8bdc4}.vc-c7{background:#d1d5db}
.vc-c5,.vc-c6,.vc-c7{color:#16181a}
.vc-legend{display:grid;grid-template-columns:repeat(4,1fr);gap:4px 16px;list-style:none;padding:0;margin:12px 0 0}
.vc-legend a{display:flex;align-items:center;gap:8px;font-size:var(--fs-sm);color:var(--ink);text-decoration:none;padding:4px 0}
.vc-legend i{width:12px;height:12px;border-radius:2px;flex:none}.vc-legend small{color:var(--muted);margin-left:auto}
.vc-legend a.is-on{color:var(--accent-text);font-weight:700}
.vc-src{font-size:var(--fs-sm);color:var(--muted);margin:8px 0 0}
.vc-body{max-width:var(--read)}
.vc-body h2{font-size:var(--fs-xl);letter-spacing:-.025em;margin:56px 0 16px;padding-top:12px;border-top:2px solid var(--rule)}
.vc-body h3{font-size:var(--fs-md);margin:28px 0 8px}
.vc-body p,.vc-body li{font-size:var(--fs-base);line-height:1.85}.vc-body p{margin:0 0 20px}
.vc-body .table-scroll{margin:0 0 12px}
.vc-groups{margin:0;border-top:1px solid var(--line)}.vc-groups div{display:grid;grid-template-columns:160px 1fr;gap:16px;padding:14px 0;border-bottom:1px solid var(--line)}
.vc-groups dt{font-weight:700;font-size:var(--fs-md)}.vc-groups dd{margin:0;font-size:var(--fs-md);line-height:1.75}
.vc-sources{padding-left:0;list-style:none}.vc-sources li{font-size:var(--fs-sm);line-height:1.7;margin:0 0 10px}.vc-src-no{color:var(--muted);font-family:var(--mono)}
.vc-trust{display:inline-block;font-size:var(--fs-xs);color:var(--muted);border:1px solid var(--line);border-radius:3px;padding:0 6px;margin-left:4px}
.vc-disclaimer{font-size:var(--fs-sm);color:var(--muted);border-top:1px solid var(--line);padding-top:16px;margin:48px 0 64px}
.vc-index{display:grid;gap:16px;margin:16px 0 64px}.vc-card{display:block;border:1px solid var(--line);border-radius:8px;padding:20px 24px;color:var(--ink);text-decoration:none}
.vc-card:hover{border-color:var(--accent)}.vc-card b{display:block;font-size:var(--fs-lg);letter-spacing:-.02em;margin-bottom:6px}.vc-card p{margin:0 0 8px;color:var(--ink-2)}.vc-card small{color:var(--muted)}
@media(max-width:860px){
.vc-explore{grid-template-columns:1fr;gap:16px}
.vc-figure{position:static;padding:12px}.vc-robot{max-height:none;width:auto;height:min(440px,62vh);margin:0 auto}
.vc-facts{grid-template-columns:1fr 1fr}.vc-legend{grid-template-columns:1fr 1fr}
.vc-detail-pane{min-height:0}
.vc-groups div{grid-template-columns:1fr;gap:4px}
}
@media(max-width:600px){.vc-head h1{font-size:28px}.vc-prices div{grid-template-columns:1fr;gap:2px}.vc-bar-track{height:36px}.vc-seg{font-size:var(--fs-xs)}}
@media (prefers-reduced-motion:reduce){.vc-robot .vc-region>*,.vc-seg{transition:none}}
</style>`;

function renderValueChain(chain, { baseUrl }) {
  const url = `${baseUrl}/value-chain/${chain.slug}/`;
  const start = chain.parts[0].id;
  const chips = chain.parts.map(part => `<li><a data-part="${part.id}" href="#vc-${part.id}"><b>${part.no}</b>${escapeHtml(part.name)}</a></li>`).join("");
  const facts = (chain.keyFacts || []).map(fact => `<div><dt>${escapeHtml(fact.label)}</dt><dd><strong>${escapeHtml(fact.value)}</strong><small>${citeHtml(fact.note)}</small></dd></div>`).join("");
  const groups = chain.assemblers ? `<h2>${escapeHtml(chain.assemblers.title)}</h2><p>${citeHtml(chain.assemblers.intro)}</p><dl class="vc-groups">${chain.assemblers.groups.map(group => `<div><dt>${escapeHtml(group.label)}</dt><dd>${citeHtml(group.items)}</dd></div>`).join("")}</dl>` : "";
  const forecast = chain.forecast?.length ? `<h2>앞으로의 원가와 물량</h2>${chain.forecast.map(text => `<p>${citeHtml(text)}</p>`).join("")}` : "";
  const table = section => section ? `<h2>${escapeHtml(section.title)}</h2>${section.intro ? `<p>${citeHtml(section.intro)}</p>` : ""}${tableHtml(section)}${section.note ? `<p class="vc-src">${citeHtml(section.note)}</p>` : ""}${section.source ? `<p class="vc-src">자료: ${citeHtml(section.source)}</p>` : ""}` : "";
  const content = `<div class="wrap vc">
<header class="vc-head"><p class="vc-kicker"><a href="/value-chain/">밸류체인</a></p><h1>${escapeHtml(chain.headline)}</h1>
<p class="vc-meta">${escapeHtml(chain.title)} · 자료 기준일 <time datetime="${chain.asOf}">${chain.asOf}</time>${chain.dateModified !== chain.datePublished ? ` · 수정 ${chain.dateModified}` : ""}</p>
<div class="vc-lead">${(chain.lead || []).map(text => `<p>${citeHtml(text)}</p>`).join("")}</div>
${facts ? `<dl class="vc-facts">${facts}</dl>` : ""}</header>
${shareBarHtml(chain)}
<div class="vc-explore">
<figure class="vc-figure">${robotSvg(chain)}<figcaption>번호나 부위를 누르면 오른쪽에 부품 설명이 열린다.</figcaption><ul class="vc-chips" aria-label="부품 목록">${chips}</ul></figure>
<div class="vc-detail-pane" aria-live="polite">${chain.parts.map(part => partHtml(part, part.id === start)).join("\n")}</div>
</div>
<div class="vc-body">
${table(chain.costTable)}
${table(chain.priceTable)}
${groups}
${forecast}
${sourcesHtml(chain)}
<p class="vc-disclaimer">이 페이지는 공개 자료를 대조해 정리한 개인 리서치이며 특정 종목의 매수·매도를 권유하지 않는다. 원가 비중은 자료마다 기준 시점과 대상 로봇이 다른 추정치다. 기업 목록은 검토한 자료에 이름이 나온 곳만 담았고, 빠진 기업이 해당 부품을 만들지 않는다는 뜻은 아니다.</p>
</div>
</div>`;
  return {
    title: `${chain.title} | 밸류체인`,
    description: chain.summary,
    url,
    head: VC_STYLE,
    content: content + VC_SCRIPT,
    jsonLd: [
      { "@context": "https://schema.org", "@type": "Article", headline: chain.headline, description: chain.summary, datePublished: chain.datePublished, dateModified: chain.dateModified, inLanguage: "ko-KR", mainEntityOfPage: url },
      { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
        { "@type": "ListItem", position: 1, name: "홈", item: `${baseUrl}/` },
        { "@type": "ListItem", position: 2, name: "밸류체인", item: `${baseUrl}/value-chain/` },
        { "@type": "ListItem", position: 3, name: chain.title, item: url },
      ] },
    ],
  };
}

function renderValueChainIndex(chains, { baseUrl }) {
  const cards = chains.map(chain => `<a class="vc-card" href="/value-chain/${chain.slug}/"><b>${escapeHtml(chain.title)}</b><p>${escapeHtml(chain.summary)}</p><small>자료 기준일 ${chain.asOf} · 부품 ${chain.parts.length}개</small></a>`).join("");
  return {
    title: "밸류체인",
    description: "산업별 원가 구조와 부품마다 납품하는 기업을 그림으로 정리한 밸류체인 지도",
    url: `${baseUrl}/value-chain/`,
    head: VC_STYLE,
    content: `<div class="wrap"><header class="list-head"><h1>밸류체인</h1><p>원가가 어디에 몰리는지, 부품마다 누가 납품하는지 그림으로 본다.</p></header><div class="vc-index">${cards}</div></div>`,
  };
}

module.exports = { loadValueChains, renderValueChain, renderValueChainIndex, validateChain };
