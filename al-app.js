/* al-app.js — 公開ページ
   1) Supabase から公開中の記録を取得（失敗したら al-data.json のスナップショットを表示）
   2) 検索・絞り込み・並び替え・カード/表の切り替え（条件は URL に保存）
   3) 詳細表示（写真の切り替え・スワイプ・キーボード）
   4) いいね（お酒ごと・サイト全体。乾杯のアニメーション付き）
   5) GoatCounter（累計表示、?admin=1 で本人のアクセスを除外） */
(() => {
  "use strict";

  const CONFIG = window.AL_CONFIG || {};
  const PAGE_SIZE = 24;
  const PREFS = ["北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県", "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"];
  const TOHOKU = new Set(PREFS.slice(1, 7));

  const state = {
    items: [],
    filter: "all",
    search: "",
    pref: "",
    sort: "new",
    view: "cards",
    limit: PAGE_SIZE,
    source: "live",
    hero: null, // トップの写真の設定（管理画面で選んだもの。null なら自動）
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const esc = (value) =>
    String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");

  // ---------- データの正規化（Supabase 形式・旧JSON形式の両方に対応） ----------
  const imageUrl = (img) => {
    if (!img || !img.path) return "";
    if (img.source === "storage") {
      return `${CONFIG.supabaseUrl}/storage/v1/object/public/${CONFIG.bucket || "photos"}/${img.path.split("/").map(encodeURIComponent).join("/")}`;
    }
    return img.path;
  };

  const normalize = (raw) => {
    if (raw.sake_images || raw.legacy_id !== undefined || raw.drank_on !== undefined) {
      const images = (raw.sake_images || [])
        .slice()
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
        .map((img) => ({ url: imageUrl(img), focus: img.focus || "center" }))
        .filter((img) => img.url);
      return {
        id: raw.id,
        key: raw.legacy_id || raw.id,
        name: raw.name || "",
        reading: raw.reading || "",
        rating: Number(raw.rating) || 0,
        classification: raw.classification || "",
        rice: raw.rice || "",
        prefecture: raw.prefecture || "",
        brewery: raw.brewery || "",
        drankOn: raw.drank_on || "",
        place: raw.place || "",
        comment: raw.comment || "",
        createdAt: raw.created_at || "",
        images,
      };
    }
    // 旧形式（Excel から生成した JSON）
    const paths = Array.isArray(raw.images) && raw.images.length ? raw.images : [raw.image].filter(Boolean);
    const unknown = (v) => (String(v || "").trim() === "不明" ? "" : String(v || "").trim());
    return {
      id: raw.id,
      key: raw.id,
      name: raw.name || "",
      reading: raw.reading || "",
      rating: Number(raw.rating) || 0,
      classification: unknown(raw.type),
      rice: "",
      prefecture: unknown(raw.prefecture),
      brewery: unknown(raw.brewery),
      drankOn: raw.drankDate || "",
      place: "",
      comment: raw.comment || "",
      createdAt: "",
      images: paths.map((p) => ({ url: p, focus: "center" })),
    };
  };

  // ---------- 表示用の小さな部品 ----------
  const starsHtml = (rating) => {
    if (!rating) return `<span class="stars is-none">未評価</span>`;
    return `<span class="stars" aria-label="評価 ${rating} / 6">${"★".repeat(rating)}<span class="off">${"★".repeat(6 - rating)}</span></span>`;
  };
  const starsText = (rating) => (rating ? "★".repeat(rating) + "☆".repeat(6 - rating) : "未評価");
  const formatDate = (value) => {
    if (!value) return "";
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    return m ? `${m[1]}.${m[2]}.${m[3]}` : value;
  };
  const orUnknown = (v, fallback = "不明") => (v ? esc(v) : `<span class="muted">${fallback}</span>`);
  const focusAttr = (img) => (img.focus === "left" || img.focus === "right" ? `class="f-${img.focus}"` : "");

  // ---------- いいね ----------
  // state.likes: undefined = 読み込み中 / null = 使えない（ボタンを出さない） / { site, items } = 件数
  const LIKE_CLIENT_KEY = "al-like-client";
  const LIKED_KEY = "al-liked";
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
  const store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* 保存できない環境では、この表示中だけ覚える */ } },
  };
  let likeClient = store.get(LIKE_CLIENT_KEY);
  const liked = new Set((store.get(LIKED_KEY) || "").split(",").filter(Boolean));
  const likeSending = new Set();

  const likeCount = (id) => (state.likes ? Number(id === "site" ? state.likes.site : state.likes.items[id]) || 0 : 0);
  const CUP_ICON = `<svg class="like__icon" viewBox="0 0 24 20" aria-hidden="true"><path class="like__cup" d="M2 3h20l-3 12H5z"/><path d="M8 18h8"/></svg>`;

  const likeHtml = (id, name) => {
    if (!id || state.likes === null) return "";
    const on = liked.has(id);
    const n = likeCount(id);
    const text = id === "site" ? "このサイトにいいね" : "いいね";
    return `<button class="like${id === "site" ? " like--site" : ""}${on ? " is-liked" : ""}${state.likes ? "" : " is-waiting"}" type="button" data-like="${esc(id)}" aria-pressed="${on}" aria-label="${esc(id === "site" ? text : `${name}に${text}`)}（${n}件）">${CUP_ICON}<span class="like__text">${text}</span><span class="like__count">${n || ""}</span></button>`;
  };

  // 表示中のボタンをその場で更新する（id を渡すと、その対象だけ）
  const refreshLikes = (id) => {
    $$(".like[data-like]").forEach((b) => {
      const key = b.dataset.like;
      if (id && key !== id) return;
      if (!state.likes) { if (state.likes === null) b.remove(); return; }
      const on = liked.has(key);
      const n = likeCount(key);
      b.classList.remove("is-waiting");
      b.classList.toggle("is-liked", on);
      b.setAttribute("aria-pressed", String(on));
      b.setAttribute("aria-label", b.getAttribute("aria-label").replace(/（\d+件）$/, `（${n}件）`));
      $(".like__count", b).textContent = n || "";
    });
  };

  const callRpc = async (name, body) => {
    const res = await withTimeout(fetch(`${CONFIG.supabaseUrl}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: CONFIG.publishableKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    }), 8000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };

  const loadLikes = async () => {
    try {
      const data = await callRpc("like_counts", likeClient ? { p_client: likeClient } : {});
      state.likes = { site: Number(data.site) || 0, items: data.items || {} };
      // 管理画面でクリアされたいいねは、もう一度押せる状態に戻す
      if (Array.isArray(data.mine)) {
        liked.clear();
        data.mine.forEach((id) => liked.add(id));
        store.set(LIKED_KEY, [...liked].join(","));
      }
    } catch (err) {
      console.warn("いいねの件数を取得できませんでした。", err);
      state.likes = null;
    }
    refreshLikes();
  };

  // 盃が2つ寄って乾杯する、小さなアニメーション（ボタンの近くに出す）
  const CHEERS_MS = 1900;
  const playCheers = (button) => {
    $$(".cheers").forEach((el) => el.remove());
    const cup = `<path class="cheers__sake" d="M3 7h44l-1.6 7H4.6z"/><path class="cheers__cup" d="M0 0h50l-8 34H8z"/><path class="cheers__cup" d="M14 34h22v5H14z"/>`;
    const el = document.createElement("div");
    el.className = "cheers";
    el.setAttribute("aria-hidden", "true");
    el.innerHTML = `
      <svg viewBox="0 0 180 104">
        <g transform="translate(37 50)"><g class="cheers__left">${cup}</g></g>
        <g transform="translate(93 50)"><g class="cheers__right">${cup}</g></g>
        <g class="cheers__drops"><path d="M90 40V22"/><path d="M78 43L66 29"/><path d="M102 43l12-14"/></g>
      </svg>
      <p><strong>乾杯</strong><span>Kanpai</span></p>`;
    const dlg = dialog();
    (dlg.open ? dlg : document.body).append(el);
    const r = button.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.max(12, Math.min(r.left + r.width / 2 - w / 2, document.documentElement.clientWidth - w - 12));
    const top = r.top - h - 12 >= 12 ? r.top - h - 12 : Math.min(r.bottom + 12, window.innerHeight - h - 12);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    setTimeout(() => el.remove(), CHEERS_MS);
  };

  const sendLike = async (button) => {
    const id = button.dataset.like;
    if (!state.likes || likeSending.has(id)) return;
    playCheers(button);
    if (liked.has(id)) return; // 2回目からは乾杯だけ（件数は増えない）
    if (!likeClient) {
      likeClient = newId();
      store.set(LIKE_CLIENT_KEY, likeClient);
    }
    const setCount = (n) => { if (id === "site") state.likes.site = n; else state.likes.items[id] = n; };
    const before = likeCount(id);
    likeSending.add(id);
    liked.add(id);
    setCount(before + 1);
    refreshLikes(id);
    let failed = false;
    try {
      setCount(Number(await callRpc("add_like", { p_client: likeClient, p_sake: id === "site" ? null : id })) || before + 1);
      store.set(LIKED_KEY, [...liked].join(","));
    } catch (err) {
      console.warn("いいねを送れませんでした。", err);
      liked.delete(id);
      setCount(before);
      failed = true;
    }
    likeSending.delete(id);
    refreshLikes(id);
    if (failed) {
      $$(".cheers").forEach((el) => el.remove());
      $$(`.like[data-like="${id}"] .like__text`).forEach((t) => {
        const original = t.textContent;
        t.textContent = "送れませんでした";
        setTimeout(() => { t.textContent = original; }, 2500);
      });
    }
  };

  // ---------- 検索・絞り込み・並び替え ----------
  const toHira = (s) => s.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const fold = (s) => toHira(String(s ?? "").normalize("NFKC").toLowerCase());

  const matchesFilter = (it) => {
    switch (state.filter) {
      case "high-rating": return it.rating >= 5;
      case "junmai-ginjo": return it.classification.includes("純米吟醸");
      case "tohoku": return TOHOKU.has(it.prefecture);
      case "has-comment": return Boolean(it.comment.trim());
      default: return true;
    }
  };

  const matchesSearch = (it) => {
    const words = fold(state.search).split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const hay = fold([it.name, it.reading, it.classification, it.rice, it.prefecture, it.brewery, it.place, it.comment, formatDate(it.drankOn), starsText(it.rating)].join(" "));
    return words.every((w) => hay.includes(w));
  };

  const prefIndex = (p) => {
    const i = PREFS.indexOf(p);
    return i === -1 ? 99 : i;
  };
  const kanaKey = (it) => fold(it.reading || it.name);
  const newestKey = (it) => it.drankOn || it.createdAt || "";

  const sorters = {
    new: (a, b) => newestKey(b).localeCompare(newestKey(a)) || (b.createdAt || "").localeCompare(a.createdAt || ""),
    rating: (a, b) => b.rating - a.rating || kanaKey(a).localeCompare(kanaKey(b), "ja"),
    pref: (a, b) => prefIndex(a.prefecture) - prefIndex(b.prefecture) || kanaKey(a).localeCompare(kanaKey(b), "ja"),
    kana: (a, b) => kanaKey(a).localeCompare(kanaKey(b), "ja"),
  };

  const visibleItems = () =>
    state.items
      .filter((it) => matchesFilter(it) && matchesSearch(it) && (!state.pref || it.prefecture === state.pref))
      .sort(sorters[state.sort] || sorters.new);

  // ---------- 描画 ----------
  const cardHtml = (it, index) => {
    const img = it.images[0];
    const photo = img
      ? `<img src="${esc(img.url)}" alt="${esc(it.name)}" loading="${index < 4 ? "eager" : "lazy"}" decoding="async" ${focusAttr(img)} />`
      : `<div class="no-photo">No Photo<small>写真未登録</small></div>`;
    return `
      <article class="card" data-key="${esc(it.key)}">
        <button class="card__link" type="button" data-open="${esc(it.key)}" aria-label="${esc(it.name)}の詳細を見る"></button>
        <figure class="card__photo">${photo}${it.images.length > 1 ? `<span class="card__count">${it.images.length} photos</span>` : ""}</figure>
        <div class="card__meta">
          <span class="tag">${esc([it.classification, it.rice].filter(Boolean).join("／") || "特定名称 不明")}</span>
          ${starsHtml(it.rating)}
        </div>
        <h3 class="card__name">${esc(it.name || "名称未設定")}</h3>
        ${it.reading ? `<p class="card__reading">${esc(it.reading)}</p>` : ""}
        <dl class="card__facts">
          <div><dt>県名</dt><dd>${esc(it.prefecture || "不明")}</dd></div>
          <div><dt>酒造名</dt><dd>${esc(it.brewery || "不明")}</dd></div>
          ${it.drankOn ? `<div class="fact-date"><dt>飲んだ日</dt><dd>${esc(formatDate(it.drankOn))}</dd></div>` : ""}
        </dl>
        ${it.comment ? `<p class="card__comment">${esc(it.comment)}</p>` : ""}
        <div class="card__like">${likeHtml(it.id, it.name)}</div>
      </article>`;
  };

  const rowHtml = (it) => `
    <tr data-open="${esc(it.key)}" tabindex="0">
      <td>${esc(it.name || "名称未設定")}</td>
      <td>${it.reading ? esc(it.reading) : `<span class="muted">-</span>`}</td>
      <td>${starsHtml(it.rating)}</td>
      <td>${orUnknown(it.classification)}</td>
      <td>${esc(it.rice)}</td>
      <td>${orUnknown(it.prefecture)}</td>
      <td>${orUnknown(it.brewery)}</td>
      <td>${it.drankOn ? esc(formatDate(it.drankOn)) : `<span class="muted">未設定</span>`}${it.place ? `<span class="cell-place">${esc(it.place)}</span>` : ""}</td>
      <td>${it.comment ? esc(it.comment) : `<span class="muted">-</span>`}</td>
    </tr>`;

  const emptyHtml = () =>
    state.items.length
      ? `<div class="empty"><strong>No Match</strong>条件に一致する記録がありません。<br /><button class="btn btn--ghost" type="button" data-reset>条件をクリア</button></div>`
      : `<div class="empty"><strong>Coming Soon</strong>まだ公開中の記録がありません。</div>`;

  const render = () => {
    const items = visibleItems();
    const grid = $("#cardGrid");
    const tableWrap = $("#tableWrap");
    const body = $("#tableBody");
    const more = $("#moreButton");
    const isTable = state.view === "table";

    grid.hidden = isTable && items.length > 0;
    tableWrap.hidden = !isTable || !items.length;
    $("#listingTitleEn").textContent = isTable ? "Archive" : "Collection";
    $("#listingTitleJa").textContent = isTable ? "日本酒アーカイブ一覧" : "日本酒コレクション";
    $$(".view-switch button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === state.view)));

    if (!items.length) {
      grid.innerHTML = emptyHtml();
      body.innerHTML = "";
      more.hidden = true;
    } else if (isTable) {
      body.innerHTML = items.map(rowHtml).join("");
      grid.innerHTML = "";
      more.hidden = true;
    } else {
      const shown = items.slice(0, state.limit);
      grid.innerHTML = shown.map(cardHtml).join("");
      more.hidden = items.length <= shown.length;
      more.textContent = `もっと見る（残り ${items.length - shown.length} 本）`;
      bindImageFallbacks(grid);
    }
    $("#visibleCount").textContent = items.length === state.items.length ? `${items.length} bottles` : `${items.length} / ${state.items.length} bottles`;
  };

  const bindImageFallbacks = (root) => {
    $$("img", root).forEach((img) => {
      img.addEventListener("error", () => {
        const box = img.parentElement;
        img.remove();
        if (box && !box.querySelector(".no-photo")) box.insertAdjacentHTML("afterbegin", `<div class="no-photo">No Photo<small>写真を読み込めません</small></div>`);
      }, { once: true });
    });
  };

  const renderStats = () => {
    const items = state.items;
    const prefs = new Set(items.map((i) => i.prefecture).filter(Boolean));
    const breweries = new Set(items.map((i) => i.brewery).filter(Boolean));
    const rated = items.map((i) => i.rating).filter((r) => r > 0);
    const avg = rated.length ? rated.reduce((s, r) => s + r, 0) / rated.length : 0;
    $("#totalBottles").textContent = items.length;
    $("#prefectureCount").textContent = prefs.size;
    $("#breweryCount").textContent = breweries.size;
    $("#averageRating").textContent = rated.length ? avg.toFixed(1) : "–";

    const select = $("#prefSelect");
    const counts = {};
    items.forEach((i) => { if (i.prefecture) counts[i.prefecture] = (counts[i.prefecture] || 0) + 1; });
    const options = Object.keys(counts).sort((a, b) => prefIndex(a) - prefIndex(b));
    select.innerHTML = `<option value="">すべて</option>` + options.map((p) => `<option value="${esc(p)}">${esc(p)}（${counts[p]}）</option>`).join("");
    if (state.pref && !counts[state.pref]) state.pref = "";
    select.value = state.pref;
  };

  // トップの写真：管理画面の設定を優先し、使えないとき（未設定・記録が非公開・写真なし）は自動で選ぶ
  const chosenHero = () => {
    const h = state.hero;
    if (!h) return null;
    if (h.mode === "custom" && h.path) {
      return { img: { url: imageUrl(h), focus: h.focus || "center" }, title: h.title || "", note: h.note || "", key: "" };
    }
    if (h.mode === "record") {
      const it = state.items.find((i) => i.id === h.sake_id);
      if (!it || !it.images.length) return null;
      const url = imageUrl(h);
      const img = it.images.find((i) => i.url === url);
      return heroFromItem(it, img ? { url, focus: h.focus || "center" } : it.images[0]);
    }
    return null;
  };

  const heroFromItem = (it, img) => ({ img, title: it.name, note: [it.prefecture, it.brewery].filter(Boolean).join(" / "), key: it.key });

  const autoHero = () => {
    const withPhoto = state.items.filter((i) => i.images.length).sort(sorters.new);
    const it = withPhoto.find((i) => i.rating >= 5) || withPhoto[0];
    return it ? heroFromItem(it, it.images[0]) : null;
  };

  const renderHero = () => {
    const fig = $("#heroPhoto");
    const frame = $(".hero__frame", fig);
    const caption = $(".hero__caption", fig);
    frame.classList.remove("is-loading");
    const chosen = chosenHero();
    const pick = chosen || autoHero();
    if (!pick) {
      frame.innerHTML = `<div class="no-photo">Sake Cellar</div>`;
      caption.innerHTML = "";
      return;
    }
    const title = pick.title ? `<strong>${esc(pick.title)}</strong>` : "";
    frame.innerHTML = `<img src="${esc(pick.img.url)}" alt="${esc(pick.title || "トップの写真")}" ${focusAttr(pick.img)} />`;
    caption.innerHTML = (pick.key ? `<button type="button" data-open="${esc(pick.key)}">${title}</button>` : title) + (pick.note ? `<span>${esc(pick.note)}</span>` : "");
    if (chosen) {
      // 選んだ写真が読み込めないときは自動に戻す
      $("img", frame).addEventListener("error", () => { state.hero = null; renderHero(); }, { once: true });
    } else {
      bindImageFallbacks(frame);
    }
  };

  const renderSkeleton = () => {
    $("#cardGrid").innerHTML = Array.from({ length: 8 }, () => `
      <div class="card skeleton-card" aria-hidden="true">
        <div class="card__photo skeleton"></div>
        <div class="skeleton-line short"></div>
        <div class="skeleton-line"></div>
        <div class="skeleton-line short"></div>
      </div>`).join("");
  };

  // ---------- URL と状態 ----------
  const readUrl = () => {
    const p = new URLSearchParams(location.search);
    state.search = p.get("q") || "";
    state.filter = p.get("f") || "all";
    state.pref = p.get("pref") || "";
    state.sort = sorters[p.get("sort")] ? p.get("sort") : "new";
    state.view = p.get("view") === "table" ? "table" : "cards";
  };

  const writeUrl = () => {
    const p = new URLSearchParams(location.search);
    const set = (k, v, def) => (v && v !== def ? p.set(k, v) : p.delete(k));
    set("q", state.search.trim(), "");
    set("f", state.filter, "all");
    set("pref", state.pref, "");
    set("sort", state.sort, "new");
    set("view", state.view, "cards");
    p.delete("admin");
    const qs = p.toString();
    history.replaceState(history.state, "", `${location.pathname}${qs ? `?${qs}` : ""}${location.hash}`);
  };

  const syncControls = () => {
    $("#searchInput").value = state.search;
    $("#sortSelect").value = state.sort;
    $("#prefSelect").value = state.pref;
    $$(".chip[data-filter]").forEach((c) => {
      const on = c.dataset.filter === state.filter;
      c.classList.toggle("is-selected", on);
      c.setAttribute("aria-pressed", String(on));
    });
  };

  const update = (patch, { resetLimit = true } = {}) => {
    Object.assign(state, patch);
    if (resetLimit) state.limit = PAGE_SIZE;
    writeUrl();
    render();
  };

  const bindControls = () => {
    let timer;
    $("#searchInput").addEventListener("input", (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => update({ search: e.target.value }), 120);
    });
    $("#sortSelect").addEventListener("change", (e) => update({ sort: e.target.value }));
    $("#prefSelect").addEventListener("change", (e) => update({ pref: e.target.value }));
    $$(".chip[data-filter]").forEach((chip) =>
      chip.addEventListener("click", () => {
        update({ filter: chip.dataset.filter || "all" });
        syncControls();
      })
    );
    $$(".view-switch button").forEach((b) => b.addEventListener("click", () => update({ view: b.dataset.view }, { resetLimit: false })));
    $$("[data-view-link]").forEach((a) => a.addEventListener("click", () => update({ view: a.dataset.viewLink }, { resetLimit: false })));
    $("#moreButton").addEventListener("click", () => update({ limit: state.limit + PAGE_SIZE }, { resetLimit: false }));

    document.addEventListener("click", (e) => {
      const like = e.target.closest("[data-like]");
      if (like) {
        sendLike(like);
        return;
      }
      const reset = e.target.closest("[data-reset]");
      if (reset) {
        update({ search: "", filter: "all", pref: "" });
        syncControls();
        return;
      }
      const opener = e.target.closest("[data-open]");
      if (opener) openDetail(opener.dataset.open);
    });
    $("#tableBody").addEventListener("keydown", (e) => {
      const row = e.target.closest("tr[data-open]");
      if (row && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        openDetail(row.dataset.open);
      }
    });
  };

  // ---------- 詳細ダイアログ ----------
  const detail = { list: [], index: 0, photo: 0 };
  const dialog = () => $("#detailDialog");

  const renderDetailPhoto = () => {
    const it = detail.list[detail.index];
    if (!it) return;
    const stage = $("#detailStage");
    const img = it.images[detail.photo];
    stage.innerHTML = img
      ? `<img src="${esc(img.url)}" alt="${esc(it.name)}（${detail.photo + 1}/${it.images.length}）" />`
      : `<div class="no-photo">No Photo<small>写真未登録</small></div>`;
    bindImageFallbacks(stage);
    const many = it.images.length > 1;
    $("#detailPrev").hidden = !many;
    $("#detailNext").hidden = !many;
    $$("#detailThumbs button").forEach((b, i) => b.classList.toggle("is-active", i === detail.photo));
  };

  const renderDetail = () => {
    const it = detail.list[detail.index];
    if (!it) return;
    detail.photo = 0;
    $("#detailThumbs").innerHTML = it.images.length > 1
      ? it.images.map((img, i) => `<button type="button" data-photo="${i}" aria-label="写真${i + 1}"><img src="${esc(img.url)}" alt="" loading="lazy" ${focusAttr(img)} /></button>`).join("")
      : "";
    const prev = detail.list[detail.index - 1];
    const next = detail.list[detail.index + 1];
    $("#detailBody").innerHTML = `
      ${it.classification ? `<span class="tag">${esc(it.classification)}</span>` : ""}
      <h2 class="detail__name" id="detailName">${esc(it.name || "名称未設定")}</h2>
      ${it.reading ? `<p class="detail__reading">${esc(it.reading)}</p>` : ""}
      <div class="detail__rating">${starsHtml(it.rating)}${it.rating ? `<small>${it.rating} / 6</small>` : ""}</div>
      <div class="detail__like">${likeHtml(it.id, it.name)}</div>
      <dl class="detail__facts">
        <div><dt>県名</dt><dd>${orUnknown(it.prefecture)}</dd></div>
        <div><dt>酒造名</dt><dd>${orUnknown(it.brewery)}</dd></div>
        <div><dt>特定名称</dt><dd>${orUnknown(it.classification)}</dd></div>
        ${it.rice ? `<div><dt>酒米</dt><dd>${esc(it.rice)}</dd></div>` : ""}
        <div><dt>飲んだ日</dt><dd>${it.drankOn ? esc(formatDate(it.drankOn)) : `<span class="muted">未設定</span>`}</dd></div>
        ${it.place ? `<div><dt>飲んだ場所</dt><dd>${esc(it.place)}</dd></div>` : ""}
      </dl>
      <section class="detail__comment">
        <h3>Comment</h3>
        <p>${it.comment ? esc(it.comment) : `<span class="muted">コメント未設定</span>`}</p>
      </section>
      <div class="detail__pager">
        <button class="arrow-link arrow-link--prev" type="button" data-step="-1" ${prev ? "" : "disabled"}>Prev</button>
        <button class="arrow-link arrow-link--next" type="button" data-step="1" ${next ? "" : "disabled"}>Next</button>
      </div>`;
    renderDetailPhoto();
  };

  const openDetail = (key, { push = true } = {}) => {
    const list = visibleItems();
    let index = list.findIndex((i) => i.key === key);
    detail.list = list;
    if (index === -1) {
      detail.list = state.items.slice().sort(sorters[state.sort]);
      index = detail.list.findIndex((i) => i.key === key);
    }
    if (index === -1) return;
    detail.index = index;
    renderDetail();
    const dlg = dialog();
    if (!dlg.open) {
      if (typeof dlg.showModal === "function") dlg.showModal();
      else dlg.setAttribute("open", "");
    }
    if (push) history.pushState({ detail: key }, "", `${location.pathname}${location.search}#item=${encodeURIComponent(key)}`);
    else history.replaceState({ detail: key }, "", `${location.pathname}${location.search}#item=${encodeURIComponent(key)}`);
  };

  const closeDetail = ({ fromHistory = false } = {}) => {
    const dlg = dialog();
    if (dlg.open) dlg.close();
    if (!fromHistory && location.hash.startsWith("#item=")) {
      if (history.state && history.state.detail) history.back();
      else history.replaceState(null, "", `${location.pathname}${location.search}`);
    }
  };

  const stepPhoto = (delta) => {
    const it = detail.list[detail.index];
    if (!it || it.images.length < 2) return;
    detail.photo = (detail.photo + delta + it.images.length) % it.images.length;
    renderDetailPhoto();
  };

  const stepItem = (delta) => {
    const next = detail.list[detail.index + delta];
    if (!next) return;
    detail.index += delta;
    renderDetail();
    history.replaceState({ detail: next.key }, "", `${location.pathname}${location.search}#item=${encodeURIComponent(next.key)}`);
  };

  const bindDetail = () => {
    const dlg = dialog();
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg || e.target.closest("[data-close]")) closeDetail();
      const thumb = e.target.closest("[data-photo]");
      if (thumb) { detail.photo = Number(thumb.dataset.photo); renderDetailPhoto(); }
      const step = e.target.closest("[data-step]");
      if (step && !step.disabled) stepItem(Number(step.dataset.step));
    });
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); closeDetail(); });
    $("#detailPrev").addEventListener("click", () => stepPhoto(-1));
    $("#detailNext").addEventListener("click", () => stepPhoto(1));
    dlg.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") stepPhoto(-1);
      if (e.key === "ArrowRight") stepPhoto(1);
    });
    // スワイプ
    let startX = null;
    let startY = null;
    const stage = $("#detailStage");
    stage.addEventListener("touchstart", (e) => { startX = e.touches[0].clientX; startY = e.touches[0].clientY; }, { passive: true });
    stage.addEventListener("touchend", (e) => {
      if (startX === null) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) stepPhoto(dx < 0 ? 1 : -1);
      startX = null;
    });
    window.addEventListener("popstate", () => {
      const m = /^#item=(.+)$/.exec(location.hash);
      if (m) openDetail(decodeURIComponent(m[1]), { push: false });
      else closeDetail({ fromHistory: true });
    });
  };

  // ---------- データ取得 ----------
  const withTimeout = (promise, ms) =>
    Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);

  const fetchLive = async () => {
    if (!CONFIG.supabaseUrl || !CONFIG.publishableKey) throw new Error("not configured");
    const select = "id,legacy_id,name,reading,rating,classification,rice,prefecture,brewery,drank_on,place,comment,created_at,sake_images(sort_order,source,path,focus)";
    const url = `${CONFIG.supabaseUrl}/rest/v1/sakes?select=${select}&is_published=eq.true&order=created_at.desc`;
    const res = await withTimeout(fetch(url, { headers: { apikey: CONFIG.publishableKey, Accept: "application/json" } }), 8000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error("unexpected response");
    return data;
  };

  // 設定が取れなくてもページは表示する（自動で選んだ写真になる）
  const fetchHero = async () => {
    try {
      const url = `${CONFIG.supabaseUrl}/rest/v1/site_hero?select=mode,sake_id,source,path,focus,title,note&id=eq.1`;
      const res = await withTimeout(fetch(url, { headers: { apikey: CONFIG.publishableKey, Accept: "application/json" } }), 4000);
      if (!res.ok) return null;
      const rows = await res.json();
      return (Array.isArray(rows) && rows[0]) || null;
    } catch {
      return null;
    }
  };

  const fetchSnapshot = async () => {
    const res = await fetch(`al-data.json?v=${CONFIG.version || "1"}`, { cache: "no-cache" });
    if (!res.ok) throw new Error(`snapshot HTTP ${res.status}`);
    const data = await res.json();
    return Array.isArray(data) ? data : data.items || [];
  };

  const showNotice = (text) => {
    const el = $("#dataNotice");
    el.textContent = text;
    el.hidden = !text;
  };

  const load = async () => {
    renderSkeleton();
    let raw;
    const heroRequest = fetchHero();
    const likesRequest = loadLikes();
    try {
      raw = await fetchLive();
      state.source = "live";
    } catch (liveError) {
      console.warn("Supabase から取得できませんでした。保存済みデータを表示します。", liveError);
      try {
        raw = await fetchSnapshot();
        state.source = "snapshot";
        likesRequest.then(() => { state.likes = null; refreshLikes(); }); // 保存済みデータの表示中は、いいねを出さない
        showNotice("最新のデータを取得できなかったため、保存済みのデータを表示しています。しばらくしてから再読み込みしてください。");
      } catch (snapError) {
        console.error(snapError);
        $("#cardGrid").innerHTML = `<div class="empty"><strong>Unavailable</strong>データを読み込めませんでした。時間をおいて再読み込みしてください。</div>`;
        $(".hero__frame").classList.remove("is-loading");
        return;
      }
    }
    state.items = raw.map(normalize).filter((i) => i.name);
    state.hero = await heroRequest;
    renderStats();
    syncControls();
    $("#siteLike").innerHTML = likeHtml("site");
    renderHero();
    render();
    const m = /^#item=(.+)$/.exec(location.hash);
    if (m) openDetail(decodeURIComponent(m[1]), { push: false });
  };

  // ---------- GoatCounter ----------
  const isAdminVisitor = () => {
    const key = CONFIG.adminStorageKey || "sake-cellar-admin-visitor";
    const param = new URLSearchParams(location.search).get("admin");
    try {
      if (param === "1") localStorage.setItem(key, "1");
      if (param === "0") localStorage.removeItem(key);
      return localStorage.getItem(key) === "1";
    } catch {
      return param === "1";
    }
  };

  const setVisitor = (count, status, isAdmin) => {
    const badge = $("#visitorBadge");
    if (!badge) return;
    badge.classList.toggle("is-admin", Boolean(isAdmin));
    $("#visitorCount").textContent = count;
    $("#visitorStatus").textContent = status;
  };

  const initVisitorCounter = () => {
    const admin = isAdminVisitor();
    const code = String(CONFIG.goatCounterCode || "").trim();
    if (!code) return setVisitor("--", "計測サービス未設定", admin);
    const base = `https://${code}.goatcounter.com`;
    window.goatcounter = { no_onload: true };
    const script = document.createElement("script");
    script.src = "https://gc.zgo.at/count.js";
    script.async = true;
    script.dataset.goatcounter = `${base}/count`;
    script.addEventListener("load", () => {
      if (!admin && window.goatcounter && window.goatcounter.count) window.goatcounter.count({});
      fetch(`${base}/counter/TOTAL.json`)
        .then((r) => (r.ok ? r.json() : Promise.reject(r)))
        .then((d) => setVisitor(d.count || "--", admin ? "管理者除外中" : "累計訪問", admin))
        .catch(() => setVisitor("--", admin ? "管理者除外中" : "集計反映待ち", admin));
    });
    script.addEventListener("error", () => setVisitor("--", admin ? "管理者除外中" : "集計読込不可", admin));
    document.head.appendChild(script);
  };

  // ---------- 起動 ----------
  readUrl();
  syncControls();
  bindControls();
  bindDetail();
  load();
  initVisitorCounter();
})();
