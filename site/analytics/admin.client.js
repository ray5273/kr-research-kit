(() => {
  // The badge is a convenience: statistics must still load if it fails.
  Promise.resolve()
    .then(() => fetch("/admin/api/comments/summary"))
    .then((r) => (r.ok ? r.json() : null))
    .then((v) => {
      if (v?.pending)
        document.querySelector("#comment-badge").textContent = ` (대기 ${v.pending})`;
    })
    .catch(() => {});
  const $ = (s) => document.querySelector(s),
    esc = (v) =>
      String(v ?? "").replace(
        /[&<>"']/g,
        (c) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[c],
      );
  const n = (v) => Number(v || 0).toLocaleString("ko-KR"),
    pct = (v, d) => (d ? `${((v / d) * 100).toFixed(1)}%` : "—");
  const time = (v) =>
    v
      ? new Date(Number(v)).toLocaleString("ko-KR", {
          timeZone: "Asia/Seoul",
          hour12: false,
        })
      : "없음";
  let days = 7,
    screen = "overview",
    data = null,
    search = "",
    market = "",
    sort = "all",
    sequence = 0;
  const articles = () => data.articles,
    title = (path) => articles().find((a) => a.path === path)?.title || path;
  const rows = (dim) => data.rows.filter((r) => r.dimension === dim);
  // Consent-free counts cover every visitor; consented rows are a reading sample.
  const pv = () =>
      data.pageviews || { trend: [], paths: [], referrers: [], since: null },
    pvTotal = () => pv().trend.reduce((a, r) => a + r.views, 0),
    pvViews = (path) => pv().paths.find((r) => r.path === path)?.views || 0,
    label = (path) => (path === "/" ? "홈" : title(path));
  const SOURCES = [
    [/(^|\.)naver\.com$/, "네이버"],
    [/(^|\.)google\./, "구글"],
    [/(^|\.)(daum\.net|kakao\.com)$/, "다음·카카오"],
    [/(^|\.)bing\.com$/, "빙"],
    [/(^|\.)(t\.co|x\.com|twitter\.com)$/, "X"],
    [/(^|\.)facebook\.com$/, "페이스북"],
  ];
  const source = (host) =>
    host
      ? `${esc(SOURCES.find(([re]) => re.test(host))?.[1] || host)} <small class="muted">${esc(host)}</small>`
      : "직접·알 수 없음";
  const share = (v, total) =>
    `${pct(v, total)}<span class="bar" style="width:${total ? Math.round((v / total) * 60) : 0}px"></span>`;
  const sum = (list) =>
    list.reduce((a, r) => {
      for (const k of [
        "views",
        "sessions",
        "returning_sessions",
        "completed",
        "active",
        "clicked",
        "depth",
      ])
        a[k] = (a[k] || 0) + r[k];
      return a;
    }, {});
  const metric = (label, value, note = "") =>
    `<div class="metric"><span>${esc(label)}</span><b>${esc(value)}</b><span>${esc(note)}</span></div>`;
  const empty = (message) => `<p class="empty">${esc(message)}</p>`;
  const table = (heads, body) =>
    `<div class="table-wrap"><table><thead><tr>${heads.map((h) => `<th scope="col">${esc(h)}</th>`).join("")}</tr></thead><tbody>${body.join("")}</tbody></table></div>`;
  // Days after counting began are real zeros; earlier days stay blank as unknown.
  function chart() {
    const counted = new Map(pv().trend.map((r) => [r.day, r.views])),
      sample = new Map(data.trend.map((r) => [r.day, r])),
      list = [];
    for (let t = Date.parse(data.start); t <= Date.parse(data.today); t += 86400000) {
      const day = new Date(t).toISOString().slice(0, 10),
        known = pv().since && day >= pv().since;
      list.push({ day, views: known ? counted.get(day) || 0 : null });
    }
    if (!pv().since) return empty("익명 조회수 집계가 아직 없습니다.");
    const max = Math.max(1, ...list.map((r) => r.views || 0)),
      step = 930 / list.length;
    const bars = list
      .map((r, i) => {
        const h = r.views === null ? 0 : Math.max(r.views ? 2 : 0, (r.views / max) * 140);
        return `<rect x="${15 + i * step}" y="${150 - h}" width="${Math.max(1, Math.min(36, step * 0.7))}" height="${h}" rx="2" fill="currentColor" opacity="${r.day === data.today ? 0.45 : 1}"><title>${esc(r.day)}${r.day === data.today ? " 잠정치" : ""}: ${r.views === null ? "미집계" : n(r.views) + "회"}</title></rect>`;
      })
      .join("");
    return `<p class="muted">하루 최고 ${n(max)}회</p><svg class="chart" viewBox="0 0 960 170" role="img" aria-label="${esc(data.start)}부터 일별 조회수. 상세 수치는 아래 표에 표시."><line x1="10" x2="950" y1="150.5" y2="150.5" stroke="currentColor" opacity="0.2"/>${bars}</svg><div class="chart-labels"><span>${data.start}</span><span>${data.today} · 잠정치</span></div><details><summary>일별 수치</summary>${table(
      ["날짜(KST)", "조회(전체)", "조회(동의 표본)", "고유 브라우저(동의)"],
      list
        .slice()
        .reverse()
        .map(
          (r) =>
            `<tr><td>${r.day}${r.day === data.today ? " · 잠정치" : ""}</td><td>${r.views === null ? "미집계" : n(r.views)}</td><td>${sample.has(r.day) ? n(sample.get(r.day).views) : "—"}</td><td>${sample.has(r.day) ? n(sample.get(r.day).uniques) : "—"}</td></tr>`,
        ),
    )}</details>`;
  }
  function referrerTable() {
    const total = pv().referrers.reduce((a, r) => a + r.views, 0);
    return pv().referrers.length
      ? table(
          ["유입 경로", "조회", "비중"],
          pv().referrers.map(
            (r) =>
              `<tr><td>${source(r.referrer)}</td><td>${n(r.views)}</td><td>${share(r.views, total)}</td></tr>`,
          ),
        )
      : empty("관측된 유입이 없습니다.");
  }
  function sampleMetrics(selected, overall) {
    const reads = selected
        ? overall
        : sum(rows("article").filter((r) => articles().some((a) => a.path === r.path))),
      size = overall.views || 0;
    return `<section class="panel"><h2>읽기 행동 · 동의 표본</h2><p class="muted">‘통계 허용’을 누른 브라우저만 · 표본 조회 ${n(size)}회${size < 30 ? " · <span class=\"tag\">표본 부족</span>30회 미만이라 비율은 참고만" : ""}</p><div class="metrics">${metric(selected ? "이 글에서 시작한 세션" : "세션 수", n(overall.sessions))}${metric("재방문 세션 비율", pct(overall.returning_sessions, overall.sessions), "이전 세션 이력 기준")}${metric("완독 추정률", pct(reads.completed, reads.views), "공개 글 조회 기준")}${metric("다음 글 클릭률", pct(reads.clicked, reads.views), "내부 글 링크")}</div><p class="muted">${data.uniqueBrowsers === null ? "일별 고유 수는 일별 표에서 확인" : `고유 브라우저 ${n(data.uniqueBrowsers)}개`} · ${esc(data.uniqueMode)}</p></section>`;
  }
  function sourceTables() {
    function grouped(dim) {
      const map = new Map();
      for (const r of rows(dim)) {
        const old = map.get(r.key);
        map.set(r.key, { ...r, ...sum(old ? [old, r] : [r]) });
      }
      return [...map.values()].sort((a, b) => b.views - a.views);
    }
    const block = (heading, dim, label) =>
      `<section class="panel"><h2>${heading}</h2>${
        rows(dim).length
          ? table(
              [
                label,
                "조회",
                "완독 추정률",
                "평균 활성 시간",
                "다음 글 클릭률",
              ],
              grouped(dim).map(
                (r) =>
                  `<tr><td>${esc(
                    dim === "utm"
                      ? JSON.parse(r.key)
                          .map((v) => v || "없음")
                          .join(" / ")
                      : dim === "entry"
                        ? title(r.key)
                        : r.key || "직접·알 수 없음",
                  )}</td><td>${n(r.views)}</td><td>${pct(r.completed, r.views)}</td><td>${r.views ? Math.round(r.active / r.views) : 0}초</td><td>${pct(r.clicked, r.views)}</td></tr>`,
              ),
            )
          : empty("관측된 유입이 없습니다.")
      }</section>`;
    return (
      `<section class="panel"><h2>유입 경로 · 전체</h2><p class="muted">동의와 무관한 익명 집계 · 외부 리퍼러 도메인만 저장</p>${referrerTable()}</section>` +
      block("유입 도메인 · 동의 표본", "referrer", "도메인") +
      block("캠페인", "utm", "source / medium / campaign") +
      block("첫 진입 페이지", "entry", "페이지") +
      `<section class="panel"><h2>실제 글 사이 이동</h2><p class="muted">동일 세션에서 관측된 연속 페이지 조회입니다. 링크 클릭 수와 별도로 집계합니다.</p>${table(
        ["이전 페이지 → 다음 페이지", "실제 조회"],
        rows("transition")
          .filter(
            (r) =>
              articles().some((a) => a.path === r.key) &&
              articles().some((a) => a.path === r.path),
          )
          .map(
            (r) =>
              `<tr><td>${esc(title(r.key))} → ${esc(title(r.path))}</td><td>${n(r.views)}</td></tr>`,
          ),
      )}</section>`
    );
  }
  function articleTable() {
    const list = articles()
      .map((a) => ({
        ...a,
        ...(rows("article").find((r) => r.path === a.path) || {}),
        all: pvViews(a.path),
        entries: rows("entry").find((r) => r.path === a.path)?.views || 0,
      }))
      .filter(
        (a) =>
          (!$("#article").value || a.path === $("#article").value) &&
          (!market || a.market === market) &&
          `${a.title} ${a.tags.join(" ")}`
            .toLowerCase()
            .includes(search.toLowerCase()),
      );
    const rank = (r) =>
      sort === "completion"
        ? (r.completed || 0) / (r.views || 1)
        : sort === "reading"
          ? (r.active || 0) / (r.views || 1)
          : sort === "clicks"
            ? (r.clicked || 0) / (r.views || 1)
            : r[sort] || 0;
    list.sort((a, b) => rank(b) - rank(a));
    return list.length
      ? table(
          [
            "글 / 시장",
            "조회(전체)",
            "조회(동의)",
            "첫 진입",
            "완독 추정률",
            "평균 활성 시간",
            "다음 글 클릭률",
          ],
          list.map(
            (r) =>
              `<tr><td><button data-path="${esc(r.path)}">${esc(r.title)}</button><br><small class="muted">${esc(r.market.toUpperCase())}</small></td><td>${n(r.all)}</td><td>${r.views === undefined ? "—" : n(r.views)}</td><td>${r.views === undefined ? "—" : n(r.entries)}</td><td>${pct(r.completed || 0, r.views)}</td><td>${r.views ? Math.round(r.active / r.views) + "초" : "—"}</td><td>${pct(r.clicked || 0, r.views)}</td></tr>`,
          ),
        )
      : empty("조건에 맞는 글이 없습니다.");
  }
  function render() {
    if (!data) return;
    const selected = $("#article").value,
      overall = selected ? sum(rows("article")) : sum(rows("overview"));
    if (screen === "overview") {
      const total = pvTotal(),
        today = pv().trend.find((r) => r.day === data.today)?.views || 0,
        from = pv().since > data.start ? pv().since : data.start,
        complete = pv().since
          ? Math.round((Date.parse(data.today) - Date.parse(from)) / 86400000)
          : 0,
        external = pv().referrers
          .filter((r) => r.referrer)
          .reduce((a, r) => a + r.views, 0),
        top = pv().paths.slice(0, 10);
      $("#content").innerHTML =
        `<div class="metrics">${metric("조회수", pv().since ? n(total) : "—", "모든 방문자 · 익명")}${metric("오늘 조회수", pv().since ? n(today) : "—", "잠정치")}${metric("하루 평균", complete > 0 ? n(Math.round((total - today) / complete)) : "—", "오늘 제외")}${metric("외부 유입 비율", pct(external, total), "검색·SNS 등 리퍼러 있음")}</div><p class="muted">${pv().since ? `익명 조회수는 ${esc(pv().since)}부터 집계 · 그 전 날짜는 빈칸` : "익명 조회수 집계가 아직 없습니다. 배포 후 첫 방문부터 쌓입니다."}</p><section class="panel"><h2>${selected ? esc(title(selected)) : "전체 공개 페이지"} · 일별 조회</h2>${chart()}</section>${
          selected
            ? ""
            : `<section class="panel"><h2>많이 읽힌 페이지</h2>${
                top.length
                  ? table(
                      ["페이지", "조회", "비중"],
                      top.map(
                        (r) =>
                          `<tr><td>${articles().some((a) => a.path === r.path) ? `<button data-path="${esc(r.path)}">${esc(label(r.path))}</button>` : esc(label(r.path))}</td><td>${n(r.views)}</td><td>${share(r.views, total)}</td></tr>`,
                      ),
                    )
                  : empty("기간 내 조회가 없습니다.")
              }</section>`
        }${selected ? "" : `<section class="panel"><h2>유입 경로</h2>${referrerTable()}</section>`}${sampleMetrics(selected, overall)}${selected ? `<section class="panel"><h2>읽기 깊이</h2><div class="reading"><span>평균 깊이 ${overall.views ? Math.round(overall.depth / overall.views) : "—"}%</span><span>평균 활성 시간 ${overall.views ? Math.round(overall.active / overall.views) : "—"}초</span><span>내부 글 클릭률 ${pct(overall.clicked, overall.views)}</span><a href="${esc(selected)}">글 열기 ↗</a></div></section>${sourceTables()}` : ""}`;
    } else if (screen === "articles") {
      $("#content").innerHTML =
        `<div class="toolbar"><label>검색 <input id="search" placeholder="제목 또는 태그" value="${esc(search)}"></label><label>시장 <select id="market"><option value="">전체</option>${[...new Set(articles().map((a) => a.market))].map((m) => `<option ${m === market ? "selected" : ""} value="${esc(m)}">${esc(m.toUpperCase())}</option>`).join("")}</select></label><label>정렬 <select id="sort">${[
          ["all", "조회(전체)"],
          ["views", "조회(동의)"],
          ["entries", "첫 진입"],
          ["completion", "완독률"],
          ["reading", "읽기 시간"],
          ["clicks", "다음 글 클릭률"],
        ]
          .map(
            ([v, l]) =>
              `<option value="${v}" ${v === sort ? "selected" : ""}>${l}</option>`,
          )
          .join(
            "",
          )}</select></label></div><div id="article-table">${articleTable()}</div>`;
      $("#search").addEventListener("input", (e) => {
        search = e.target.value;
        $("#article-table").innerHTML = articleTable();
      });
      $("#market").onchange = (e) => {
        market = e.target.value;
        render();
      };
      $("#sort").onchange = (e) => {
        sort = e.target.value;
        render();
      };
    } else if (screen === "sources") $("#content").innerHTML = sourceTables();
    else {
      const list = data.insights.filter(
        (r) =>
          articles().some((a) => a.path === r.path) &&
          (!selected || r.path === selected),
      );
      const missing = articles().filter(
        (a) =>
          (!selected || a.path === selected) &&
          !list.some((r) => r.path === a.path),
      );
      $("#content").innerHTML =
        '<h2>최근 완료된 7일의 개선 제안</h2><p class="muted">조회 30회 이상에서만 판정합니다. 수치에 근거한 규칙이며 원인을 확정하지 않습니다. 선택한 조회 기간과 별도로 최근 완료된 7일을 사용합니다.</p>' +
        list
          .map(
            (r) =>
              `<article class="insight"><h3><a href="${esc(r.path)}">${esc(title(r.path))} ↗</a></h3><p>${r.rules.length ? r.rules.map((x) => `<span class="tag">${esc(x)}</span>`).join("") : "해당 규칙 없음"}</p><p>${r.start} ~ ${r.end} · 표본 ${n(r.views)}회 · 직전 7일 ${n(r.prior)}회${r.prior ? ` · 조회 증감 ${((r.views / r.prior - 1) * 100).toFixed(1)}%` : ""}<br>완독 ${n(r.completed)} / ${n(r.views)} = ${pct(r.completed, r.views)} · 내부 글 클릭 ${n(r.clicked)} / ${n(r.views)} = ${pct(r.clicked, r.views)}</p></article>`,
          )
          .join("") +
        missing
          .map(
            (a) =>
              `<article class="insight"><h3>${esc(a.title)}</h3><span class="tag">표본 부족</span> 관측 데이터 없음 · <a href="${esc(a.path)}">글 열기</a></article>`,
          )
          .join("") +
        '<p class="muted">유입 증가: 직전도 30회 이상·50% 증가 / 읽기: 완독률 30% 미만 / 이어 읽기: 클릭률 10% 미만 / 추천 검토: 완독률 60% 이상·클릭률 20% 이상</p>';
    }
  }
  async function load() {
    const current = ++sequence;
    $("#content").setAttribute("aria-busy", "true");
    $("#status").textContent = "통계를 불러오는 중입니다.";
    try {
      const response = await fetch(
        `/admin/api/analytics?days=${days}&path=${encodeURIComponent($("#article").value)}`,
        { cache: "no-store" },
      );
      if (!response.ok)
        throw Error(
          [401, 403].includes(response.status)
            ? "관리자 로그인이 필요합니다. /admin/login에서 다시 로그인하세요."
            : "통계 DB 오류 또는 한도 초과입니다. 잠시 후 새로고침하세요.",
        );
      const result = await response.json();
      if (current !== sequence) return;
      data = result;
      const selected = $("#article").value;
      $("#article").innerHTML =
        '<option value="">전체 공개 페이지</option>' +
        articles()
          .map((a) => `<option value="${esc(a.path)}">${esc(a.title)}</option>`)
          .join("");
      $("#article").value = selected;
      const h = data.health;
      $("#status").dataset.error = h.state === "delayed";
      $("#status").textContent =
        `${h.state === "empty" ? (data.pageviews?.since ? "익명 조회수 집계 중 · 읽기 지표는 통계 허용 방문부터 쌓입니다." : "수집 기록 없음 · 첫 방문부터 통계가 쌓입니다.") : h.state === "delayed" ? "집계 지연 · 아래 수치는 마지막 집계 기준입니다." : "시간별 집계"} | 수집 시작 ${time(h.startedAt)} | 마지막 수신 ${time(h.lastCollectedAt)} | 집계 ${time(h.aggregatedAt)} · ${data.start} ~ ${data.today} KST`;
      render();
    } catch (e) {
      if (current !== sequence) return;
      $("#status").dataset.error = "true";
      $("#status").textContent = e.message;
      $("#content").innerHTML = empty(
        "통계를 확인할 수 없습니다. 미수집 기간을 조회수 0으로 표시하지 않습니다.",
      );
    } finally {
      if (current === sequence)
        $("#content").setAttribute("aria-busy", "false");
    }
  }
  $("#periods").addEventListener("click", (e) => {
    if (e.target.dataset.days) {
      days = Number(e.target.dataset.days);
      for (const b of $("#periods").children)
        b.setAttribute("aria-pressed", String(Number(b.dataset.days) === days));
      load();
    }
  });
  $("#screens").addEventListener("click", (e) => {
    if (e.target.dataset.screen) {
      screen = e.target.dataset.screen;
      for (const b of document.querySelectorAll("#screens button"))
        b.removeAttribute("aria-current");
      e.target.setAttribute("aria-current", "page");
      render();
    }
  });
  $("#article").onchange = load;
  $("#refresh").onclick = load;
  $("#content").addEventListener("click", (e) => {
    const path = e.target.dataset.path;
    if (path) {
      $("#article").value = path;
      screen = "overview";
      for (const b of document.querySelectorAll("#screens button")) {
        b.removeAttribute("aria-current");
        if (b.dataset.screen === screen) b.setAttribute("aria-current", "page");
      }
      load();
    }
  });
  load();
})();
