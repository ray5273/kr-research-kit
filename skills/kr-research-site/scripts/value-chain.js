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

// A chain shows one drawing (`drawing`) or several switchable ones (`figures`).
// Both forms are normalized here: every part gets the figure it belongs to and
// the single `shareBar` becomes a one-item `shareBars` list.
function figuresOf(chain) {
  return chain.figures?.length ? chain.figures : [{ id: "main", drawing: chain.drawing, label: "" }];
}

function partFigure(chain, part) {
  const figures = figuresOf(chain);
  return part.figure || (figures.find(figure => DRAWINGS[figure.drawing]?.shapes[part.id]) || figures[0]).id;
}

function shareBarsOf(chain) {
  return chain.shareBars || (chain.shareBar ? [chain.shareBar] : []);
}

// Site paths a company `link` may point to: "/<article slug>/".
function linkSlug(link) {
  return String(link || "").replace(/^\/+|\/+$/g, "");
}

function validateChain(chain, file, articleSlugs) {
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
  const figures = new Map();
  for (const figure of figuresOf(chain)) {
    if (!SLUG_RX.test(figure.id || "") || figures.has(figure.id)) fail(`bad or duplicate figure id: ${figure.id}`);
    if (!DRAWINGS[figure.drawing]) fail(`unknown drawing: ${figure.drawing} (use ${Object.keys(DRAWINGS).join(", ")})`);
    figures.set(figure.id, figure);
  }
  for (const part of chain.parts) {
    // A part with no shape must name its figure on purpose; it then shows as a chip only.
    if (part.figure !== undefined && !figures.has(part.figure)) fail(`part ${part.id} points to unknown figure: ${part.figure}`);
    if (part.drill !== undefined && !figures.has(part.drill)) fail(`part ${part.id} drills into unknown figure: ${part.drill}`);
    if (part.figure === undefined && ![...figures.values()].some(figure => DRAWINGS[figure.drawing].shapes[part.id])) fail(`drawing ${[...figures.values()].map(figure => figure.drawing).join(", ")} has no region for part: ${part.id}`);
    for (const company of [...(part.kr || []), ...(part.global || [])]) {
      if (company.link === undefined) continue;
      if (!/^\/[a-z0-9/-]+\/$/.test(company.link)) fail(`company link must be a site path like /kr/slug/: ${company.link}`);
      if (articleSlugs && !articleSlugs.has(linkSlug(company.link))) fail(`company link points to no published article: ${company.link}`);
    }
  }
  for (const figure of figures.values()) if (!chain.parts.some(part => partFigure(chain, part) === figure.id)) fail(`figure ${figure.id} has no parts`);
  for (const bar of shareBarsOf(chain)) {
    const segments = bar.segments || [];
    if (segments.length > 8) fail(`share bar has ${segments.length} segments; at most 8 (colors vc-c0..vc-c7)`);
    for (const segment of segments) if (!ids.has(segment.part)) fail(`share bar points to unknown part: ${segment.part}`);
  }
  const robotIds = new Set();
  for (const line of chain.robots?.lines || []) {
    if (!SLUG_RX.test(line.id || "") || robotIds.has(line.id)) fail(`bad or duplicate robot id: ${line.id}`);
    robotIds.add(line.id);
    for (const row of line.rows || []) if (!ids.has(row.part)) fail(`robot ${line.id} points to unknown part: ${row.part}`);
  }
  const sources = new Set((chain.sources || []).map(source => source.no));
  for (const n of citedNumbers({ ...chain, sources: [] })) if (!sources.has(n)) fail(`citation [${n}] has no numbered source`);
}

function loadValueChains(dir, safety, articleSlugs) {
  if (!dir || !fs.existsSync(dir)) return [];
  const chains = fs.readdirSync(dir).filter(name => name.endsWith(".json")).sort().map(name => {
    const file = safety.checkPath(path.join(dir, name), "Value chain");
    const raw = fs.readFileSync(file, "utf8");
    safety.checkContent(raw, `Value chain ${name}`);
    const chain = JSON.parse(raw);
    validateChain(chain, name, articleSlugs);
    return chain;
  });
  // `related` links point at other chains, so they can only be checked once all are loaded.
  const slugs = new Set(chains.map(chain => chain.slug));
  for (const chain of chains) for (const item of chain.related || []) {
    if (!slugs.has(item.slug) || item.slug === chain.slug) throw new Error(`${chain.slug}: related points to unknown value chain: ${item.slug}`);
    if (!item.label) throw new Error(`${chain.slug}: related ${item.slug} needs a label`);
  }
  return chains;
}

// ---------- product drawings ----------
// Each figure names one drawing. Shapes are tagged with the part id they open,
// badges sit at [x, y], statics are unclickable outlines and labels sit on top.
// All drawings are portrait (about 260×580) so the layout fits every industry.

const rect = (x, y, width, height, rx = 0, cls = "") => `<rect${cls ? ` class="${cls}"` : ""} x="${x}" y="${y}" width="${width}" height="${height}"${rx ? ` rx="${rx}"` : ""}/>`;
const repeat = (count, fn) => Array.from({ length: count }, (_, i) => fn(i)).join("");
const label = (x, y, text) => `<text class="vc-label" x="${x}" y="${y}">${text}</text>`;

const HUMANOID = {
  viewBox: "20 8 260 580",
  title: "휴머노이드 부품 그림",
  note: "부품 위치를 보여 주는 개념도다. 관절 방식과 수량은 제품마다 다르다.",
  statics: '<rect class="vc-static" x="98" y="562" width="48" height="16" rx="7"/><rect class="vc-static" x="154" y="562" width="48" height="16" rx="7"/>',
  shapes: {
    wiring: '<rect x="138" y="96" width="24" height="20" rx="4"/>',
    vision: '<rect x="113" y="18" width="74" height="80" rx="32"/><rect class="vc-detail" x="126" y="46" width="48" height="18" rx="9"/>',
    compute: '<path d="M98 118h104a14 14 0 0 1 14 14v92a12 12 0 0 1-12 12H96a12 12 0 0 1-12-12v-92a14 14 0 0 1 14-14z"/><rect class="vc-detail" x="134" y="150" width="32" height="32" rx="4"/>',
    battery: '<rect x="104" y="240" width="92" height="50" rx="10"/><rect class="vc-detail" x="128" y="254" width="44" height="22" rx="3"/>',
    structure: '<rect x="58" y="150" width="30" height="86" rx="14"/><rect x="212" y="150" width="30" height="86" rx="14"/><rect x="60" y="262" width="26" height="78" rx="12"/><rect x="214" y="262" width="26" height="78" rx="12"/>',
    rotary: '<circle cx="73" cy="132" r="17"/><circle cx="227" cy="132" r="17"/><circle cx="73" cy="249" r="13"/><circle cx="227" cy="249" r="13"/><rect x="100" y="294" width="100" height="36" rx="12"/><circle cx="127" cy="342" r="12"/><circle cx="173" cy="342" r="12"/>',
    ft: '<circle cx="73" cy="347" r="8"/><circle cx="227" cy="347" r="8"/><circle cx="127" cy="556" r="8"/><circle cx="173" cy="556" r="8"/>',
    hand: '<path d="M58 356h30a4 4 0 0 1 4 4v26l-4 22h-6l-2-18-2 20h-6l-1-20-2 19h-6l-2-19-1 14h-5l-2-18v-26a4 4 0 0 1 5-4z"/><path d="M242 356h-30a4 4 0 0 0-4 4v26l4 22h6l2-18 2 20h6l1-20 2 19h6l2-19 1 14h5l2-18v-26a4 4 0 0 0-5-4z"/>',
    linear: '<rect x="110" y="356" width="34" height="88" rx="15"/><rect x="156" y="356" width="34" height="88" rx="15"/><circle cx="127" cy="456" r="13"/><circle cx="173" cy="456" r="13"/><rect x="112" y="471" width="30" height="76" rx="13"/><rect x="158" y="471" width="30" height="76" rx="13"/><path class="vc-detail vc-dash" d="M127 368v64M173 368v64M127 482v54M173 482v54"/>',
  },
  badges: { vision: [150, 30], compute: [150, 166], battery: [150, 265], structure: [44, 196], rotary: [256, 132], ft: [256, 347], hand: [44, 400], linear: [206, 404], wiring: [182, 106] },
};

// GB200 NVL72 front view: power shelves, 10 compute trays, 9 NVLink switch trays,
// 8 compute trays, power shelves; coolant manifold (left) and copper spine (right)
// drawn as side bands; one compute tray enlarged underneath.
const GB200_RACK = {
  viewBox: "20 8 260 580",
  title: "GB200 NVL72 초기 공개 구성 (2024년) 부품 그림",
  note: "2024년 초기 공개 구성의 개념도다. 전원 선반·DPU 수량은 제품과 시점에 따라 다르다.",
  statics: repeat(10, i => rect(62, 70 + 11 * i, 176, 10, 1, "vc-static")) + repeat(8, i => rect(62, 290 + 11 * i, 176, 10, 1, "vc-static"))
    + '<path class="vc-static vc-dash" d="M62 378L34 462M238 378L266 462"/>' + rect(30, 462, 240, 122, 4, "vc-static"),
  shapes: {
    rack: rect(30, 14, 240, 10, 2) + rect(30, 24, 10, 404) + rect(260, 24, 10, 404) + rect(30, 428, 240, 10, 2) + '<circle cx="48" cy="446" r="5"/><circle cx="252" cy="446" r="5"/>',
    cable: rect(242, 26, 15, 400, 3) + '<path class="vc-detail vc-dash" d="M246 32v388M250 32v388M254 32v388"/>',
    power: repeat(3, i => rect(62, 28 + 12 * i, 176, 11, 1)) + repeat(3, i => rect(62, 384 + 12 * i, 176, 11, 1)),
    switch: repeat(9, i => rect(62, 186 + 11 * i, 176, 10, 1)),
    pcb: rect(38, 480, 196, 98, 3),
    gpu: [[44, 486], [98, 486], [44, 538], [98, 538]].map(([x, y]) => rect(x, y, 48, 36, 2) + rect(x + 12, y + 9, 24, 18, 2, "vc-detail")).join(""),
    cpu: [486, 538].map(y => rect(152, y, 40, 36, 2) + rect(162, y + 9, 20, 18, 2, "vc-detail")).join(""),
    cooling: rect(43, 26, 15, 400, 3) + '<path class="vc-detail vc-dash" d="M48 32v388M53 32v388"/>' + rect(44, 525, 184, 8, 3) + '<circle cx="40" cy="529" r="4"/>',
    network: repeat(4, i => rect(240, 486 + 23 * i, 24, 19, 2)),
  },
  labels: label(150, 128, "컴퓨트 트레이 10개") + label(150, 336, "컴퓨트 트레이 8개") + label(150, 474, "컴퓨트 트레이 1개 확대"),
  badges: { power: [150, 46], switch: [150, 235], cooling: [50, 230], cable: [250, 230], rack: [150, 433], gpu: [68, 504], cpu: [172, 504], pcb: [213, 556], network: [252, 476] },
};

// 2U two-socket server seen from above, rear at the top and front bays at the bottom.
const CPU_SERVER = {
  viewBox: "20 8 260 580",
  title: "2U 2소켓 CPU 서버 부품 그림",
  note: "일반적인 배치의 개념도다. DIMM·드라이브·팬 수량은 특정 제품 사양을 뜻하지 않는다.",
  statics: "",
  shapes: {
    chassis: rect(34, 22, 232, 8, 2) + rect(34, 30, 8, 532) + rect(258, 30, 8, 532) + rect(34, 562, 232, 8, 2),
    psu: [46, 202].map(x => rect(x, 36, 52, 70, 3) + `<circle class="vc-detail" cx="${x + 26}" cy="71" r="14"/>`).join(""),
    nic: rect(106, 36, 88, 26, 2) + rect(106, 68, 88, 32, 2) + rect(116, 76, 24, 16, 2, "vc-detail"),
    board: rect(46, 112, 208, 316, 3),
    bmc: rect(56, 122, 24, 24, 2) + rect(62, 128, 12, 12, 1, "vc-detail"),
    dram: [50, 128, 152, 230].map(x => rect(x, 160, 22, 180, 2) + `<path class="vc-detail vc-dash" d="M${x + 5.5} 166v168M${x + 11} 166v168M${x + 16.5} 166v168"/>`).join(""),
    cpu: [76, 178].map(x => rect(x, 220, 48, 60, 3) + rect(x + 10, 234, 28, 32, 2, "vc-detail")).join(""),
    cooling: repeat(5, i => rect(48 + 42 * i, 436, 38, 34, 3) + `<circle class="vc-detail" cx="${67 + 42 * i}" cy="453" r="13"/>`),
    ssd: repeat(12, i => rect(48 + 17.4 * i, 478, 14, 78, 2)),
  },
  labels: label(150, 17, "뒷면") + label(150, 584, "앞면 (드라이브 베이)"),
  badges: { chassis: [38, 300], psu: [72, 50], nic: [150, 49], bmc: [68, 134], dram: [61, 196], cpu: [100, 250], board: [150, 392], cooling: [150, 453], ssd: [150, 517] },
};

// Storage Pod 6.0: 4 rows of 15 HDDs, 12 five-port backplanes, 4 DIMMs and
// 3 chassis fans. The SSD inset is a separate configuration, outside the Pod.
const STORAGE_SERVER = {
  viewBox: "20 8 260 580",
  title: "Storage Pod 6.0 구성과 별도 SSD 구성의 개념도",
  note: "위는 Pod 6.0의 부품 수량을 반영한 개념도다. 아래 SSD는 별도 구성의 예시이며 Pod 원가에 포함하지 않는다.",
  statics: rect(100, 32, 100, 96, 3, "vc-static") + repeat(3, i => rect(65 + 60 * i, 134, 50, 26, 3, "vc-static"))
    + rect(42, 510, 216, 66, 4, "vc-static"),
  shapes: {
    chassis: rect(34, 22, 232, 8, 2) + rect(34, 30, 8, 444) + rect(258, 30, 8, 444) + rect(34, 474, 232, 8, 2),
    psu: [46, 206].map(x => rect(x, 36, 48, 70, 3) + `<circle class="vc-detail" cx="${x + 24}" cy="71" r="13"/>`).join(""),
    dram: [104, 118, 174, 188].map(x => rect(x, 40, 10, 80, 2)).join(""),
    controller: rect(132, 40, 36, 36, 2) + rect(140, 48, 20, 20, 1, "vc-detail"),
    nic: rect(132, 82, 36, 38, 2),
    hdd: repeat(4, g => repeat(3, r => repeat(5, c => rect(50 + 41 * c, 170 + 70 * g + 17 * r, 36, 13, 1)))),
    backplane: repeat(4, g => repeat(3, c => rect(46 + 70 * c, 223 + 70 * g, 66, 6, 2))),
    ssd: repeat(3, i => rect(72 + 56 * i, 540, 44, 26, 2)),
  },
  labels: label(150, 17, "뒷면") + label(150, 152, "팬 3개")
    + label(150, 467, "HDD 60개 · 백플레인 12장") + label(150, 497, "앞면") + label(150, 528, "별도 SSD 구성 · Pod에는 없음"),
  badges: { chassis: [38, 300], psu: [70, 50], controller: [150, 58], dram: [112, 80], nic: [150, 101], hdd: [150, 195], backplane: [150, 296], ssd: [150, 553] },
};

// Electric car seen from above, front at the top: e-axles at both ends, the
// battery pack filling the floor between them, heat pump module up front.
const EV_CAR = {
  viewBox: "20 8 260 580",
  title: "전기차 부품 그림 (위에서 본 모습)",
  note: "앞뒤 구동계를 갖춘 전기차의 개념도다. 팩 안의 모듈 수량은 특정 차량 사양을 뜻하지 않는다.",
  statics: rect(66, 120, 168, 6, 3, "vc-static") + rect(66, 468, 168, 6, 3, "vc-static")
    + '<path class="vc-static vc-dash" d="M104 74V200M196 74V200"/>',
  shapes: {
    body: '<path d="M150 24c52 0 84 14 88 46v458c-4 32-36 44-88 44s-84-12-88-44V70c4-32 36-46 88-46z"/>'
      + '<path class="vc-detail" d="M92 176h116l-14 22h-88zM96 520h108l-12-20h-84z"/>' + rect(70, 32, 26, 10, 4, "vc-detail") + rect(204, 32, 26, 10, 4, "vc-detail"),
    chassis: [[40, 90], [236, 90], [40, 438], [236, 438]].map(([x, y]) => rect(x, y, 24, 66, 7)).join("") + rect(84, 150, 132, 8, 3),
    thermal: rect(92, 46, 116, 26, 6) + repeat(5, i => rect(100 + 21 * i, 51, 15, 16, 2, "vc-detail")),
    drive: [100, 448].map(y => rect(110, y, 80, 46, 8) + `<circle class="vc-detail" cx="132" cy="${y + 23}" r="13"/>` + rect(152, y + 10, 30, 26, 3, "vc-detail")).join(""),
    battery: rect(82, 210, 136, 228, 8) + repeat(2, c => repeat(5, r => rect(92 + 60 * c, 220 + 42 * r, 56, 36, 3, "vc-detail"))),
    adas: rect(136, 180, 28, 12, 4) + rect(126, 26, 48, 9, 4),
  },
  labels: label(150, 18, "앞") + label(150, 584, "뒤"),
  badges: { body: [150, 540], chassis: [52, 76], thermal: [150, 59], drive: [208, 123], battery: [150, 324], adas: [182, 186] },
};

// Pouch-style cell cut open: aluminium foil, cathode, separator, anode on copper
// foil, mirrored again; electrolyte fills the case; raw metals sit on top.
const EV_CELL = {
  viewBox: "20 8 260 580",
  title: "배터리 셀 단면 그림",
  note: "적층 순서를 단순화한 개념도다. 위의 금속은 화학별 원재료 예시이며 Fe는 LFP 계열에 해당한다.",
  statics: '<path class="vc-static vc-dash" d="M150 46v14"/>',
  shapes: {
    raw: [62, 106, 150, 194, 238].map(cx => `<circle cx="${cx}" cy="30" r="14"/>`).join(""),
    process: rect(32, 62, 236, 506, 14) + rect(80, 52, 32, 14, 3) + rect(188, 52, 32, 14, 3),
    electrolyte: rect(46, 76, 208, 478, 8) + [[54, 90], [246, 160], [54, 300], [246, 380], [54, 520], [246, 540]].map(([cx, cy]) => `<circle class="vc-detail" cx="${cx}" cy="${cy}" r="3"/>`).join(""),
    foil: rect(62, 90, 176, 16, 2) + rect(62, 306, 176, 16, 2) + rect(62, 522, 176, 16, 2),
    cathode: [110, 448].map(y => rect(62, y, 176, 70, 3) + repeat(8, i => `<circle class="vc-detail" cx="${74 + 22 * i}" cy="${y + 35}" r="7"/>`)).join(""),
    separator: [184, 430].map(y => rect(62, y, 176, 14, 2) + `<path class="vc-detail vc-dash" d="M66 ${y + 7}h168"/>`).join(""),
    anode: [202, 326].map(y => rect(62, y, 176, 100, 3) + repeat(6, i => rect(70 + 28 * i, y + 40, 22, 20, 2, "vc-detail"))).join(""),
  },
  labels: ["Li", "Ni", "Co", "Mn", "Fe"].map((text, i) => label([62, 106, 150, 194, 238][i], 34, text)).join("")
    + label(150, 102, "알루미늄박") + label(150, 318, "동박") + label(150, 534, "알루미늄박"),
  badges: { raw: [262, 14], process: [44, 74], electrolyte: [254, 300], foil: [252, 98], cathode: [252, 145], separator: [252, 191], anode: [252, 252] },
};

const DRAWINGS = { humanoid: HUMANOID, "gb200-rack": GB200_RACK, "cpu-server": CPU_SERVER, "storage-server": STORAGE_SERVER, "ev-car": EV_CAR, "ev-cell": EV_CELL };

function drawingSvg(chain, figure = figuresOf(chain)[0]) {
  const drawing = DRAWINGS[figure.drawing];
  const parts = new Map(chain.parts.filter(part => partFigure(chain, part) === figure.id).map(part => [part.id, part]));
  const regions = Object.entries(drawing.shapes).filter(([id]) => parts.has(id)).map(([id, shapes]) => {
    const part = parts.get(id);
    return `<a class="vc-region" data-part="${id}" href="#vc-${id}" aria-label="${escapeHtml(`${part.no}. ${part.name}`)}">${shapes}</a>`;
  });
  const badges = Object.entries(drawing.badges).filter(([id]) => parts.has(id)).map(([id, [x, y]]) => {
    const part = parts.get(id);
    return `<a class="vc-badge" data-part="${id}" href="#vc-${id}" aria-label="${escapeHtml(`${part.no}. ${part.name}`)}"><circle cx="${x}" cy="${y}" r="11"/><text x="${x}" y="${y + 4}" aria-hidden="true">${part.no}</text></a>`;
  });
  const titleId = figure.id === "main" ? "vc-drawing-title" : `vc-drawing-title-${figure.id}`;
  return `<svg class="vc-drawing" viewBox="${drawing.viewBox}" role="group" aria-labelledby="${titleId}"><title id="${titleId}">${escapeHtml(drawing.title)}. 번호를 누르면 부품 설명이 열립니다.</title>${drawing.statics}${regions.join("")}${drawing.labels || ""}${badges.join("")}</svg>`;
}

// One figure block per drawing: tabs switch between them when JS runs; without
// JS every figure is stacked so all regions stay reachable.
function figuresHtml(chain) {
  const figures = figuresOf(chain);
  const chips = figure => `<ul class="vc-chips" aria-label="${escapeHtml(figure.label || "부품")} 목록">${chain.parts.filter(part => partFigure(chain, part) === figure.id).map(part => `<li><a data-part="${part.id}" href="#vc-${part.id}"><b>${part.no}</b>${escapeHtml(part.name)}</a></li>`).join("")}</ul>`;
  const caption = `<figcaption>번호·부위·아래 목록을 누르면 부품 설명이 열린다.${figures.map(figure => DRAWINGS[figure.drawing].note).filter(Boolean).map(note => `<br>${escapeHtml(note)}`).join("")}</figcaption>`;
  if (figures.length === 1) return `<figure class="vc-figure">${drawingSvg(chain, figures[0])}${caption}${chips(figures[0])}</figure>`;
  const tabs = `<div class="vc-tabs" role="tablist">${figures.map(figure => `<button type="button" role="tab" data-fig="${figure.id}">${escapeHtml(figure.label)}</button>`).join("")}</div>`;
  const blocks = figures.map(figure => `<div class="vc-fig" data-fig="${figure.id}" role="tabpanel"><p class="vc-fig-label">${escapeHtml(figure.label)}</p>${drawingSvg(chain, figure)}${chips(figure)}</div>`).join("");
  return `<figure class="vc-figure">${tabs}${blocks}${caption}</figure>`;
}

// ---------- detail panel ----------

function companyList(items, kind) {
  return `<ul class="vc-cos">${items.map(item => {
    const tag = kind === "kr" ? (item.ticker ? `<span class="vc-tk">${escapeHtml(item.ticker)}</span>` : `<span class="vc-tk vc-tk-none">비상장·미기재</span>`) : `<span class="vc-tk">${escapeHtml(item.country)}</span>`;
    const link = item.link ? ` <a class="vc-link" href="${escapeHtml(item.link)}">사이트 리서치 →</a>` : "";
    return `<li><b>${escapeHtml(item.name)}</b>${tag}<p>${citeHtml(item.what)}${link}</p></li>`;
  }).join("")}</ul>`;
}

// A part with `drill` gets a button that opens the first part of that figure.
function drillHtml(chain, part) {
  if (!part.drill) return "";
  const figure = figuresOf(chain).find(item => item.id === part.drill);
  const target = chain.parts.find(item => partFigure(chain, item) === figure.id);
  return `<p><a class="vc-drill" data-part="${target.id}" href="#vc-${target.id}">${escapeHtml(figure.label)} 속 소재 보기 →</a></p>`;
}

function partHtml(part, active, chain) {
  const prices = part.prices?.length ? `<dl class="vc-prices">${part.prices.map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${citeHtml(v)}</dd></div>`).join("")}</dl>` : "";
  const kr = part.kr?.length ? companyList(part.kr, "kr") : `<p class="vc-none">${citeHtml(part.krNote || "검토한 자료에서 명시된 국내 기업이 없었다.")}</p>`;
  const global = part.global?.length ? companyList(part.global, "global") : `<p class="vc-none">${citeHtml(part.globalNote || "검토한 자료에서 명시된 해외 기업이 없었다.")}</p>`;
  return `<section class="vc-part${active ? " on" : ""}" id="vc-${part.id}" data-part="${part.id}" data-fig="${partFigure(chain, part)}" tabindex="-1">
<p class="vc-where">${part.no}. ${escapeHtml(part.where)}</p>
<h3>${escapeHtml(part.name)}</h3>
<div class="vc-share"><span>원가 비중</span><strong>${escapeHtml(part.share)}</strong></div>
<p class="vc-note">${citeHtml(part.shareNote)}</p>
<p>${citeHtml(part.role)}</p>
${prices}${part.count ? `<p class="vc-count"><span>대당 수량</span> ${citeHtml(part.count)}</p>` : ""}
<p class="vc-point">${citeHtml(part.point)}</p>
${drillHtml(chain, part)}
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

function shareBarHtml(chain, bar) {
  const parts = new Map(chain.parts.map(part => [part.id, part]));
  const segments = bar.segments.map((segment, index) => `<a class="vc-seg vc-c${index}" data-part="${segment.part}" href="#vc-${segment.part}" style="flex-basis:${segment.share}%" title="${escapeHtml(`${segment.label} ${segment.share}%`)}"><span>${segment.share >= 8 ? `${segment.share}%` : ""}</span></a>`).join("");
  const legend = bar.segments.map((segment, index) => `<li><a data-part="${segment.part}" href="#vc-${segment.part}"><i class="vc-c${index}"></i>${escapeHtml(segment.label)} <b>${segment.share}%</b><small>${parts.get(segment.part).no}</small></a></li>`).join("");
  return `<figure class="vc-bar"><figcaption>${escapeHtml(bar.title)}</figcaption><div class="vc-bar-track">${segments}</div><ul class="vc-legend">${legend}</ul><p class="vc-src">자료: ${citeHtml(bar.source)}</p></figure>`;
}

// Suppliers per robot maker: tabs when JavaScript runs, stacked panels without it.
function robotsHtml(chain) {
  const robots = chain.robots;
  if (!robots?.lines?.length) return "";
  const parts = new Map(chain.parts.map(part => [part.id, part]));
  const tabs = `<div class="vc-rtabs" role="tablist">${robots.lines.map(line => `<button type="button" role="tab" data-robot="${line.id}">${escapeHtml(line.tab || line.label)}</button>`).join("")}</div>`;
  const panels = robots.lines.map(line => {
    // Consecutive rows for one part share a single part cell.
    const rows = line.rows.map((row, index) => {
      if (index && line.rows[index - 1].part === row.part) return `<tr><td>${citeHtml(row.who)}</td><td>${citeHtml(row.status)}</td></tr>`;
      let span = 1;
      while (line.rows[index + span]?.part === row.part) span += 1;
      return `<tr><td${span > 1 ? ` rowspan="${span}"` : ""}><a href="#vc-${row.part}">${escapeHtml(parts.get(row.part).name)}</a></td><td>${citeHtml(row.who)}</td><td>${citeHtml(row.status)}</td></tr>`;
    }).join("\n");
    return `<div class="vc-robot" data-robot="${line.id}" role="tabpanel"><h3>${escapeHtml(line.label)}</h3>${line.summary ? `<p>${citeHtml(line.summary)}</p>` : ""}<div class="table-scroll" role="region" aria-label="${escapeHtml(line.label)} 부품 공급사" tabindex="0"><table><thead><tr><th>부품</th><th>기업</th><th>확인 수준</th></tr></thead><tbody>\n${rows}\n</tbody></table></div></div>`;
  }).join("\n");
  return `<section class="vc-robots" id="vc-robots"><h2>${escapeHtml(robots.title)}</h2>${robots.intro ? `<p>${citeHtml(robots.intro)}</p>` : ""}${tabs}${panels}${robots.note ? `<p class="vc-src">${citeHtml(robots.note)}</p>` : ""}</section>`;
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
const fig=root.querySelector('#vc-'+id).dataset.fig;root.querySelectorAll('.vc-fig').forEach(f=>f.classList.toggle('on',f.dataset.fig===fig));
root.querySelectorAll('.vc-tabs button').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.fig===fig)));
root.querySelectorAll('[data-part]').forEach(el=>{if(el.classList.contains('vc-part'))return;const active=el.dataset.part===id;el.classList.toggle('is-on',active);if(el.matches('a,button')){if(active)el.setAttribute('aria-current','true');else el.removeAttribute('aria-current')}});
if(scroll&&matchMedia('(max-width:860px)').matches)detail.scrollIntoView({behavior:'smooth',block:'start'});
if(focus)root.querySelector('#vc-'+id).focus({preventScroll:true});}
root.addEventListener('click',e=>{const a=e.target.closest('a[data-part]');if(!a||!root.contains(a))return;e.preventDefault();const id=a.dataset.part;history.replaceState(null,'','#vc-'+id);show(id,{focus:true,scroll:true});});
root.addEventListener('mouseover',e=>{const a=e.target.closest('.vc-region,.vc-seg');root.querySelectorAll('.is-hover').forEach(el=>el.classList.remove('is-hover'));if(a)root.querySelectorAll('[data-part="'+a.dataset.part+'"]').forEach(el=>el.classList.add('is-hover'));});
root.addEventListener('mouseleave',()=>root.querySelectorAll('.is-hover').forEach(el=>el.classList.remove('is-hover')));
function showHash(){const id=location.hash.replace(/^#vc-/,'');if(ids.has(id))show(id);else if(!location.hash)show(panes[0].dataset.part);}
show(panes[0].dataset.part);showHash();
window.addEventListener('hashchange',showHash);
window.addEventListener('popstate',showHash);
root.querySelectorAll('.vc-tabs button').forEach(b=>b.addEventListener('click',()=>{const p=panes.find(x=>x.dataset.fig===b.dataset.fig);if(!p)return;history.replaceState(null,'','#vc-'+p.dataset.part);show(p.dataset.part);}));
root.querySelectorAll('.vc-robots').forEach(sec=>{const bs=[...sec.querySelectorAll('.vc-rtabs button')],ps=[...sec.querySelectorAll('.vc-robot')];
function pick(id){bs.forEach(b=>b.setAttribute('aria-selected',String(b.dataset.robot===id)));ps.forEach(p=>p.classList.toggle('on',p.dataset.robot===id));}
bs.forEach(b=>b.addEventListener('click',()=>pick(b.dataset.robot)));if(bs[0])pick(bs[0].dataset.robot);});
})();</script>`;

const VC_STYLE = `<style>
.vc-head{padding:32px 0 8px}.vc-head .vc-kicker{color:var(--accent-text);font-weight:700;font-size:var(--fs-sm);margin:0 0 8px}
.vc-head h1{font-size:var(--fs-2xl);line-height:1.25;letter-spacing:-.03em;margin:0 0 12px}
.vc-meta{color:var(--muted);font-size:var(--fs-sm);margin:0 0 20px}
.vc-lead p{font-size:var(--fs-base);line-height:1.85;margin:0 0 16px;max-width:var(--read)}
.vc-related{font-size:var(--fs-sm);color:var(--muted);margin:0 0 8px}.vc-related a{color:var(--accent-text);font-weight:700}
.vc-facts{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--line);border:1px solid var(--line);margin:24px 0 8px}
.vc-facts div{background:var(--bg);padding:14px 16px}.vc-facts dt{font-size:var(--fs-sm);color:var(--muted)}.vc-facts dd{margin:4px 0 0}.vc-facts strong{display:block;font-size:var(--fs-lg);letter-spacing:-.02em}.vc-facts small{color:var(--muted);font-size:var(--fs-xs)}
.vc-explore{display:grid;grid-template-columns:minmax(260px,380px) 1fr;gap:32px;margin:32px 0 16px;align-items:start}
.vc-figure{position:sticky;top:88px;margin:0;background:var(--surface);border-radius:8px;padding:16px}
.vc-figure figcaption{font-size:var(--fs-sm);color:var(--muted);margin-top:8px;text-align:center}
.vc-drawing{display:block;width:100%;max-height:68vh}
.vc-drawing .vc-region>*,.vc-drawing .vc-static{fill:var(--bg);stroke:var(--ink-2);stroke-width:2;transition:fill .15s,stroke .15s}
.vc-drawing .vc-region .vc-detail{fill:var(--surface);stroke-width:1.5}.vc-drawing .vc-region .vc-dash,.vc-drawing .vc-static.vc-dash{fill:none;stroke-dasharray:3 3}
.vc-drawing .vc-region{cursor:pointer;outline:none}
.vc-drawing .vc-region.is-hover>*{fill:var(--accent-soft);stroke:var(--accent)}
.vc-drawing .vc-region.is-on>*{fill:var(--accent-soft);stroke:var(--accent);stroke-width:3}
.vc-drawing .vc-region.is-on .vc-dash{fill:none}
.vc-drawing .vc-label{fill:var(--muted);font:600 11px var(--sans);text-anchor:middle;pointer-events:none;paint-order:stroke;stroke:var(--surface);stroke-width:5px;stroke-linejoin:round}
.vc-drawing .vc-region:focus-visible>*{stroke:var(--accent);stroke-width:4}
.vc-badge circle{fill:var(--ink);stroke:var(--bg);stroke-width:2}.vc-badge text{fill:var(--bg);font:700 12px var(--sans);text-anchor:middle;pointer-events:none}.vc-badge{cursor:pointer;text-decoration:none}
.vc-badge:focus-visible{outline:none}.vc-badge:focus-visible circle{fill:var(--accent);stroke:var(--ink);stroke-width:4}
.vc-badge.is-on circle,.vc-badge.is-hover circle{fill:var(--accent)}
.vc-tabs,.vc-rtabs{display:none;gap:4px;margin:0 0 12px;padding:3px;background:var(--line);border-radius:999px}
.vc.vc-js .vc-tabs,.vc.vc-js .vc-rtabs{display:flex}
.vc-tabs button,.vc-rtabs button{flex:1;border:0;background:none;border-radius:999px;padding:8px 12px;font:600 var(--fs-sm) var(--sans);color:var(--ink-2);cursor:pointer}
.vc-tabs button[aria-selected="true"],.vc-rtabs button[aria-selected="true"]{background:var(--bg);color:var(--accent-text);box-shadow:0 1px 2px rgba(0,0,0,.08)}
.vc-fig+.vc-fig{margin-top:24px;padding-top:16px;border-top:1px solid var(--line)}
.vc-fig-label{font-weight:700;font-size:var(--fs-sm);margin:0 0 8px;color:var(--ink-2)}
.vc.vc-js .vc-fig{display:none}.vc.vc-js .vc-fig.on{display:block}.vc.vc-js .vc-fig+.vc-fig{margin-top:0;padding-top:0;border-top:0}.vc.vc-js .vc-fig-label{display:none}
.vc-drill{display:inline-block;padding:8px 14px;border:1px solid var(--accent);border-radius:999px;color:var(--accent-text);font-weight:700;font-size:var(--fs-sm);text-decoration:none}
.vc-drill:hover{background:var(--accent-soft)}
.vc-link{font-size:var(--fs-xs);color:var(--accent-text);white-space:nowrap;margin-left:4px}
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
.vc-history table{table-layout:fixed;min-width:600px}
.vc-history-cases table{width:100%;min-width:0}
.vc-history th:first-child{width:26%;overflow-wrap:anywhere}
.vc-history-cases th:first-child{width:36%}
.vc-history-cases td{overflow-wrap:anywhere}
.vc-robot+.vc-robot{margin-top:28px}
.vc.vc-js .vc-robot{display:none}.vc.vc-js .vc-robot.on{display:block}.vc.vc-js .vc-robot+.vc-robot{margin-top:0}
.vc-robot table{width:100%;min-width:0;table-layout:fixed}.vc-robot td{overflow-wrap:anywhere;font-size:var(--fs-sm);line-height:1.7}
.vc-robot th:first-child{width:22%}.vc-robot td[rowspan]{vertical-align:top}.vc-robot th:last-child{width:26%}
.vc-groups{margin:0;border-top:1px solid var(--line)}.vc-groups div{display:grid;grid-template-columns:160px 1fr;gap:16px;padding:14px 0;border-bottom:1px solid var(--line)}
.vc-groups dt{font-weight:700;font-size:var(--fs-md)}.vc-groups dd{margin:0;font-size:var(--fs-md);line-height:1.75}
.vc-sources{padding-left:0;list-style:none}.vc-sources li{font-size:var(--fs-sm);line-height:1.7;margin:0 0 10px}.vc-src-no{color:var(--muted);font-family:var(--mono)}
.vc-trust{display:inline-block;font-size:var(--fs-xs);color:var(--muted);border:1px solid var(--line);border-radius:3px;padding:0 6px;margin-left:4px}
.vc-disclaimer{font-size:var(--fs-sm);color:var(--muted);border-top:1px solid var(--line);padding-top:16px;margin:48px 0 64px}
.vc-index{display:grid;gap:16px;margin:16px 0 64px}.vc-card{display:block;border:1px solid var(--line);border-radius:8px;padding:20px 24px;color:var(--ink);text-decoration:none}
.vc-card:hover{border-color:var(--accent)}.vc-card b{display:block;font-size:var(--fs-lg);letter-spacing:-.02em;margin-bottom:6px}.vc-card p{margin:0 0 8px;color:var(--ink-2)}.vc-card small{color:var(--muted)}
@media(max-width:860px){
.vc-explore{grid-template-columns:1fr;gap:16px}
.vc-figure{position:static;padding:12px}.vc-drawing{max-height:none;width:auto;height:min(440px,62vh);margin:0 auto}
.vc-facts{grid-template-columns:1fr 1fr}.vc-legend{grid-template-columns:1fr 1fr}
.vc-detail-pane{min-height:0}
.vc-groups div{grid-template-columns:1fr;gap:4px}
}
@media(max-width:600px){.vc-rtabs button{padding:8px 6px}.vc-head h1{font-size:28px}.vc-prices div{grid-template-columns:1fr;gap:2px}.vc-bar-track{height:36px}.vc-seg{font-size:var(--fs-xs)}}
@media (prefers-reduced-motion:reduce){.vc-drawing .vc-region>*,.vc-seg{transition:none}}
</style>`;

function renderValueChain(chain, { baseUrl }) {
  const url = `${baseUrl}/value-chain/${chain.slug}/`;
  const start = chain.parts[0].id;
  const facts = (chain.keyFacts || []).map(fact => `<div><dt>${escapeHtml(fact.label)}</dt><dd><strong>${escapeHtml(fact.value)}</strong><small>${citeHtml(fact.note)}</small></dd></div>`).join("");
  const groups = chain.assemblers ? `<h2>${escapeHtml(chain.assemblers.title)}</h2><p>${citeHtml(chain.assemblers.intro)}</p><dl class="vc-groups">${chain.assemblers.groups.map(group => `<div><dt>${escapeHtml(group.label)}</dt><dd>${citeHtml(group.items)}</dd></div>`).join("")}</dl>` : "";
  const forecast = chain.forecast?.length ? `<h2>앞으로의 원가와 물량</h2>${chain.forecast.map(text => `<p>${citeHtml(text)}</p>`).join("")}` : "";
  const table = section => section ? `<h2>${escapeHtml(section.title)}</h2>${section.intro ? `<p>${citeHtml(section.intro)}</p>` : ""}${tableHtml(section)}${section.note ? `<p class="vc-src">${citeHtml(section.note)}</p>` : ""}${section.source ? `<p class="vc-src">자료: ${citeHtml(section.source)}</p>` : ""}` : "";
  const content = `<div class="wrap vc">
<header class="vc-head"><p class="vc-kicker"><a href="/value-chain/">밸류체인</a></p><h1>${escapeHtml(chain.headline)}</h1>
<p class="vc-meta">${escapeHtml(chain.title)} · 자료 기준일 <time datetime="${chain.asOf}">${chain.asOf}</time>${chain.dateModified !== chain.datePublished ? ` · 수정 ${chain.dateModified}` : ""}</p>
<div class="vc-lead">${(chain.lead || []).map(text => `<p>${citeHtml(text)}</p>`).join("")}</div>
${chain.related?.length ? `<p class="vc-related">함께 보기: ${chain.related.map(item => `<a href="/value-chain/${item.slug}/">${escapeHtml(item.label)}</a>`).join(" · ")}</p>` : ""}
${facts ? `<dl class="vc-facts">${facts}</dl>` : ""}</header>
${shareBarsOf(chain).map(bar => shareBarHtml(chain, bar)).join("\n")}
<div class="vc-explore">
${figuresHtml(chain)}
<div class="vc-detail-pane" aria-live="polite">${chain.parts.map(part => partHtml(part, part.id === start, chain)).join("\n")}</div>
</div>
<div class="vc-body">
${robotsHtml(chain)}
${(chain.historyTables || []).map(section => `<section class="vc-history${section.headers.length === 2 ? " vc-history-cases" : ""}">${table(section)}</section>`).join("\n")}
${table(chain.costTable)}
${table(chain.priceTable)}
${groups}
${forecast}
${sourcesHtml(chain)}
<p class="vc-disclaimer">이 페이지는 공개 자료를 대조해 정리한 개인 리서치이며 특정 종목의 매수·매도를 권유하지 않는다. 원가 비중은 자료마다 기준 시점과 대상 제품이 다른 추정치다. 기업 목록은 검토한 자료에 이름이 나온 곳만 담았고, 빠진 기업이 해당 부품을 만들지 않는다는 뜻은 아니다.</p>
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

module.exports = { DRAWINGS, loadValueChains, renderValueChain, renderValueChainIndex, validateChain };
