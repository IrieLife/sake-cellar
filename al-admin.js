/* al-admin.js — 管理画面（本人のみ）
   ログイン（メールのリンク）→ 一覧 → 追加・編集（複数写真の縮小アップロード・並び替え・表示位置）
   保存は save_sake 関数で「記録＋写真」を1回でまとめて保存する（途中失敗で中途半端に残らない）。 */
(() => {
  "use strict";

  const CONFIG = window.AL_CONFIG || {};
  const BUCKET = CONFIG.bucket || "photos";
  const MAX_EDGE = 1600;
  const QUALITY = 0.82;
  const DRAFT_KEY = "al-admin-draft-v1";
  const PREFS = ["北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県", "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"];
  const COMMON_PLACES = ["自宅", "帰省先"];
  const COMMON_RICE = ["山田錦", "雄町", "五百万石", "美山錦", "出羽燦々", "愛山"];
  const FOCUS_LABEL = { left: "左", center: "中", right: "右" };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) => String(v ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  }));
  const fold = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/\s+/g, "");

  // ブラウザに残った古い管理画面が表示されたときは、最新版に読み直す（GitHub Pages は最大10分ほど古い画面が残る）
  const ownVersion = /\bv=([\w-]+)/.exec(document.currentScript?.src || "")?.[1];
  const refreshIfOld = async () => {
    if (!ownVersion || /access_token|error_description/.test(location.hash)) return;
    try {
      const res = await fetch(location.pathname, { cache: "no-store" });
      if (!res.ok) return;
      const latest = /al-admin\.js\?v=([\w-]+)/.exec(await res.text())?.[1];
      if (!latest || latest === ownVersion || state.dirty) return;
      // 読み直した直後にまた古い画面なら、繰り返さない（開き直したときは再び確認する）
      if (Date.now() - Number(sessionStorage.getItem("al-admin-refreshed-at")) < 15000) return;
      sessionStorage.setItem("al-admin-refreshed-at", String(Date.now()));
      location.reload();
    } catch { /* 確認できないときはそのまま使う */ }
  };

  if (!window.supabase || !CONFIG.supabaseUrl) {
    document.body.insertAdjacentHTML("beforeend", `<p class="notice" style="margin:40px">設定または通信ライブラリを読み込めませんでした。再読み込みしてください。</p>`);
    return;
  }

  const sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "implicit" },
  });

  const state = {
    user: null,
    records: [],
    status: "all",
    search: "",
    edit: null, // { id, isNew, original, images: [...], removedStorage: Set }
    hero: null, // トップの写真の編集中の内容 { mode, record, custom, ... }
    likes: null, // いいねの件数 { site, items }
    dirty: false,
    saving: false,
  };

  // ---------- 共通 UI ----------
  const views = ["loginView", "deniedView", "listView", "editView", "heroView", "likesView"];
  const show = (id) => {
    views.forEach((v) => { $(`#${v}`).hidden = v !== id; });
    window.scrollTo(0, 0);
  };

  let toastTimer;
  const toast = (text) => {
    const el = $("#toast");
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  };

  const confirmBox = (text, okLabel = "実行する") =>
    new Promise((resolve) => {
      const dlg = $("#confirmDialog");
      $("#confirmText").textContent = text;
      $("#confirmOk").textContent = okLabel;
      dlg.returnValue = "";
      dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok"), { once: true });
      dlg.showModal();
    });

  const setMessage = (el, text, kind = "") => {
    el.textContent = text;
    el.classList.toggle("is-error", kind === "error");
    el.classList.toggle("is-ok", kind === "ok");
  };

  const errorText = (error) => {
    const msg = String(error?.message || error || "");
    if (/Failed to fetch|NetworkError|network/i.test(msg)) return "通信できませんでした。電波の良い場所で、もう一度お試しください。";
    if (/JWT|expired|not allowed|42501|permission/i.test(msg)) return "権限がないか、ログインの期限が切れています。ログインし直してください。";
    if (/paused|503|502/.test(msg)) return "データベースが一時停止している可能性があります。Supabase の管理画面で再開してください。";
    return `保存できませんでした（${msg}）`;
  };

  const photoUrl = (img) => {
    if (img.previewUrl) return img.previewUrl;
    if (img.source === "storage") return `${CONFIG.supabaseUrl}/storage/v1/object/public/${BUCKET}/${img.path.split("/").map(encodeURIComponent).join("/")}`;
    return img.path;
  };

  // ---------- 認証 ----------
  const handleSession = async (session) => {
    state.user = session?.user || null;
    $("#logoutButton").hidden = !state.user;
    $("#userLabel").hidden = !state.user;
    $("#userLabel").textContent = state.user?.email || "";
    if (!state.user) {
      show("loginView");
      return;
    }
    const { data: isAdmin, error } = await sb.rpc("is_admin");
    if (error || !isAdmin) {
      show("deniedView");
      return;
    }
    await loadRecords();
    route();
  };

  const bindAuth = () => {
    $("#loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = $("#loginEmail").value.trim();
      const msg = $("#loginMessage");
      if (!email) return;
      $("#loginSubmit").disabled = true;
      setMessage(msg, "送信しています…");
      const redirect = `${location.origin}${location.pathname}`;
      const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: redirect } });
      $("#loginSubmit").disabled = false;
      if (error) {
        const m = String(error.message || "");
        setMessage(msg, /rate|seconds/i.test(m) ? "短時間に何度も送信されました。少し待ってからお試しください。" : /not allowed|signups|not found/i.test(m) ? "このメールアドレスは登録されていません。" : `送信できませんでした（${m}）`, "error");
        return;
      }
      setMessage(msg, "メールを送りました。届いたメールのリンクを開いてください（迷惑メールフォルダもご確認ください）。", "ok");
    });
    const logout = async () => {
      if (state.dirty && !(await confirmBox("保存していない変更があります。ログアウトしますか？", "ログアウト"))) return;
      await sb.auth.signOut();
      state.dirty = false;
      location.hash = "";
    };
    $("#logoutButton").addEventListener("click", logout);
    $$("[data-logout]").forEach((b) => b.addEventListener("click", logout));
    sb.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") handleSession(null);
    });
  };

  // ---------- 一覧 ----------
  const loadRecords = async () => {
    const { data, error } = await sb
      .from("sakes")
      .select("id,legacy_id,name,reading,rating,classification,rice,prefecture,brewery,drank_on,place,comment,is_published,created_at,updated_at,sake_images(id,sort_order,source,path,focus)")
      .order("created_at", { ascending: false });
    const notice = $("#listNotice");
    if (error) {
      notice.textContent = errorText(error);
      notice.hidden = false;
      return;
    }
    notice.hidden = true;
    state.records = (data || []).map((r) => ({ ...r, sake_images: (r.sake_images || []).sort((a, b) => a.sort_order - b.sort_order) }));
    renderList();
    renderBreweryList();
  };

  const renderList = () => {
    const words = fold(state.search);
    const list = state.records.filter((r) => {
      if (state.status === "published" && !r.is_published) return false;
      if (state.status === "draft" && r.is_published) return false;
      if (!words) return true;
      return fold([r.name, r.reading, r.prefecture, r.brewery, r.classification, r.rice, r.place, r.comment].join(" ")).includes(words);
    });
    const pub = state.records.filter((r) => r.is_published).length;
    $("#recordCount").textContent = `${state.records.length}件（公開 ${pub}・下書き ${state.records.length - pub}）`;
    $("#recordList").innerHTML = list.length
      ? list.map((r) => {
          const img = r.sake_images[0];
          const thumb = img ? `<img src="${esc(photoUrl(img))}" alt="" loading="lazy" ${img.focus === "left" || img.focus === "right" ? `class="f-${img.focus}"` : ""} />` : `<span class="no-photo">No Photo</span>`;
          const stars = r.rating ? `<span class="stars">${"★".repeat(r.rating)}<span class="off">${"★".repeat(6 - r.rating)}</span></span>` : `<span class="stars is-none">未評価</span>`;
          return `<li class="record" tabindex="0" data-id="${esc(r.id)}">
            <span class="record__thumb">${thumb}</span>
            <span>
              <p class="record__name">${esc(r.name)}</p>
              <p class="record__sub">${esc([r.prefecture, r.brewery].filter(Boolean).join(" / ") || "県名・酒造名 未入力")}${r.sake_images.length ? `・写真${r.sake_images.length}枚` : "・写真なし"}</p>
            </span>
            <span class="record__side"><span class="badge ${r.is_published ? "badge--pub" : ""}">${r.is_published ? "公開" : "下書き"}</span>${stars}</span>
          </li>`;
        }).join("")
      : `<li class="empty">該当する記録がありません。</li>`;
  };

  const renderBreweryList = () => {
    const names = [...new Set(state.records.map((r) => r.brewery).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
    $("#breweryList").innerHTML = names.map((n) => `<option value="${esc(n)}"></option>`).join("");
    // 酒米の候補：よく使われるもの＋これまでに入力したもの
    const rices = [...new Set([...COMMON_RICE, ...state.records.map((r) => r.rice).filter(Boolean)])];
    $("#riceList").innerHTML = rices.map((n) => `<option value="${esc(n)}"></option>`).join("");
    // 飲んだ場所の候補：自宅など＋これまでに入力したもの
    const places = [...new Set([...COMMON_PLACES, ...state.records.map((r) => r.place).filter(Boolean)])];
    $("#placeList").innerHTML = places.map((n) => `<option value="${esc(n)}"></option>`).join("");
  };

  const bindList = () => {
    $("#adminSearch").addEventListener("input", (e) => { state.search = e.target.value; renderList(); });
    $$(".segmented button").forEach((b) => b.addEventListener("click", () => {
      state.status = b.dataset.status;
      $$(".segmented button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      renderList();
    }));
    const open = (el) => { if (el) location.hash = `edit=${el.dataset.id}`; };
    $("#recordList").addEventListener("click", (e) => open(e.target.closest(".record")));
    $("#recordList").addEventListener("keydown", (e) => { if (e.key === "Enter") open(e.target.closest(".record")); });
    $("#newButton").addEventListener("click", () => { location.hash = "new"; });
    $("#orphanScan").addEventListener("click", scanOrphans);
  };

  // ---------- 編集フォーム ----------
  const fields = {
    name: () => $("#fName"),
    reading: () => $("#fReading"),
    classification: () => $("#fClass"),
    rice: () => $("#fRice"),
    prefecture: () => $("#fPref"),
    brewery: () => $("#fBrewery"),
    drank_on: () => $("#fDate"),
    place: () => $("#fPlace"),
    comment: () => $("#fComment"),
  };

  const buildStaticInputs = () => {
    $("#ratingInput").innerHTML =
      `<label class="is-none"><input type="radio" name="rating" value="" /><span>未評価</span></label>` +
      [1, 2, 3, 4, 5, 6].map((n) => `<label><input type="radio" name="rating" value="${n}" /><span aria-label="${n}">${"★".repeat(n)}</span></label>`).join("");
  };

  const fillPrefOptions = (current) => {
    const opts = [`<option value="">未選択・不明</option>`, ...PREFS.map((p) => `<option value="${p}">${p}</option>`)];
    if (current && !PREFS.includes(current)) opts.push(`<option value="${esc(current)}">${esc(current)}</option>`);
    $("#fPref").innerHTML = opts.join("");
    $("#fPref").value = current || "";
  };

  const formValues = () => ({
    name: fields.name().value.trim(),
    reading: fields.reading().value.trim(),
    rating: ($("input[name=rating]:checked") || {}).value || "",
    classification: fields.classification().value.trim(),
    rice: fields.rice().value.trim(),
    prefecture: fields.prefecture().value,
    brewery: fields.brewery().value.trim(),
    drank_on: fields.drank_on().value,
    place: fields.place().value.trim(),
    comment: fields.comment().value.trim(),
    is_published: $("#fPublished").checked,
  });

  const setFormValues = (v) => {
    fields.name().value = v.name || "";
    fields.reading().value = v.reading || "";
    fields.classification().value = v.classification || "";
    fields.rice().value = v.rice || "";
    fillPrefOptions(v.prefecture || "");
    fields.brewery().value = v.brewery || "";
    fields.drank_on().value = v.drank_on || "";
    fields.place().value = v.place || "";
    fields.comment().value = v.comment || "";
    $$("input[name=rating]").forEach((r) => { r.checked = String(r.value) === String(v.rating || ""); });
    $("#fPublished").checked = Boolean(v.is_published);
    updatePublishedText();
    checkDuplicate();
  };

  const updatePublishedText = () => {
    $("#publishedText").textContent = $("#fPublished").checked ? "公開（公開ページに表示します）" : "下書き（公開ページには表示しません）";
  };

  const openEditor = (id) => {
    const rec = id ? state.records.find((r) => r.id === id) : null;
    if (id && !rec) {
      toast("記録が見つかりませんでした。");
      location.hash = "";
      return;
    }
    state.edit = {
      id: rec ? rec.id : uuid(),
      isNew: !rec,
      images: rec ? rec.sake_images.map((i) => ({ key: uuid(), source: i.source, path: i.path, focus: i.focus || "center", status: "saved" })) : [],
      originalStorage: new Set(rec ? rec.sake_images.filter((i) => i.source === "storage").map((i) => i.path) : []),
      uploadedThisSession: new Set(),
    };
    $("#editTitle").textContent = rec ? `${rec.name} を編集` : "新しい記録";
    $("#deleteButton").hidden = !rec;
    setMessage($("#saveMessage"), "");
    setFormValues(rec || { is_published: true });
    renderPhotos();
    state.dirty = false;
    offerDraft();
    show("editView");
    if (!rec) setTimeout(() => fields.name().focus(), 50);
  };

  // ---------- 一時保存（下書き） ----------
  const draftKeyFor = () => (state.edit ? (state.edit.isNew ? "new" : state.edit.id) : null);

  const saveDraft = () => {
    if (!state.edit) return;
    try {
      const data = {
        target: draftKeyFor(),
        id: state.edit.id,
        at: new Date().toISOString(),
        values: formValues(),
        images: state.edit.images.filter((i) => i.status === "saved" || i.status === "uploaded").map(({ source, path, focus }) => ({ source, path, focus })),
      };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(data));
    } catch { /* 容量不足などは無視 */ }
  };

  const readDraft = () => {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || "null"); } catch { return null; }
  };
  const clearDraft = () => { try { localStorage.removeItem(DRAFT_KEY); } catch { /* noop */ } };

  const offerDraft = () => {
    const box = $("#draftNotice");
    const d = readDraft();
    if (!d || d.target !== draftKeyFor()) { box.hidden = true; return; }
    const when = new Date(d.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    box.innerHTML = `${esc(when)} に入力途中だった内容があります。 <button class="mini-btn" type="button" data-draft="restore">復元する</button> <button class="mini-btn" type="button" data-draft="discard">破棄する</button>`;
    box.hidden = false;
    box.onclick = (e) => {
      const act = e.target.closest("[data-draft]")?.dataset.draft;
      if (act === "restore") {
        if (state.edit.isNew) state.edit.id = d.id;
        setFormValues(d.values);
        state.edit.images = d.images.map((i) => ({ ...i, key: uuid(), status: "uploaded" }));
        state.edit.images.forEach((i) => { if (i.source === "storage" && !state.edit.originalStorage.has(i.path)) state.edit.uploadedThisSession.add(i.path); });
        renderPhotos();
        state.dirty = true;
        box.hidden = true;
        toast("入力途中の内容を復元しました。");
      }
      if (act === "discard") { clearDraft(); box.hidden = true; }
    };
  };

  // ---------- 重複チェック ----------
  const checkDuplicate = () => {
    const el = $("#dupWarning");
    const name = fold(fields.name().value);
    if (!name || !state.edit) { el.hidden = true; return; }
    const same = state.records.filter((r) => r.id !== state.edit.id && fold(r.name) === name);
    if (!same.length) { el.hidden = true; return; }
    el.textContent = `同じ銘柄の記録が${same.length}件あります（${same.map((r) => [r.prefecture, r.brewery].filter(Boolean).join(" / ") || "詳細未入力").join("、")}）。別の記録として保存しても問題ありません。`;
    el.hidden = false;
  };

  // ---------- 写真 ----------
  const renderPhotos = () => {
    const imgs = state.edit.images;
    $("#photoList").innerHTML = imgs.map((img, i) => {
      const status = img.status === "uploading" ? `<span class="photo__status">アップロード中…</span>`
        : img.status === "error" ? `<span class="photo__status is-error">失敗しました。<br />削除して追加し直してください</span>`
        : img.status === "processing" ? `<span class="photo__status">縮小中…</span>` : "";
      return `<li class="photo" draggable="true" data-key="${img.key}">
        <div class="photo__img">
          <img src="${esc(photoUrl(img))}" alt="写真${i + 1}" ${img.focus === "left" || img.focus === "right" ? `class="f-${img.focus}"` : ""} draggable="false" />
          ${i === 0 ? `<span class="photo__badge">MAIN</span>` : ""}
          ${status}
        </div>
        <div class="photo__controls">
          <button type="button" data-move="-1" aria-label="前へ" ${i === 0 ? "disabled" : ""}>←</button>
          <button type="button" data-move="1" aria-label="後ろへ" ${i === imgs.length - 1 ? "disabled" : ""}>→</button>
          <button type="button" class="photo__remove" data-remove aria-label="この写真を外す">×</button>
        </div>
        <div class="photo__focus" role="group" aria-label="カードでの表示位置">
          <span>表示位置</span>
          ${["left", "center", "right"].map((f) => `<button type="button" data-focus="${f}" aria-pressed="${img.focus === f}">${FOCUS_LABEL[f]}</button>`).join("")}
        </div>
      </li>`;
    }).join("");
  };

  const findImage = (el) => {
    const li = el.closest(".photo");
    return li ? state.edit.images.findIndex((i) => i.key === li.dataset.key) : -1;
  };

  const markDirty = () => { state.dirty = true; saveDraft(); };

  const removeImage = async (index) => {
    const [img] = state.edit.images.splice(index, 1);
    renderPhotos();
    markDirty();
    if (img.previewUrl) URL.revokeObjectURL(img.previewUrl);
    // このセッションで新しく上げた写真は、すぐにストレージからも消す（元から保存されていた写真は、保存が成功した後に消す）
    if (img.source === "storage" && state.edit.uploadedThisSession.has(img.path)) {
      state.edit.uploadedThisSession.delete(img.path);
      await sb.storage.from(BUCKET).remove([img.path]);
    }
  };

  const bindPhotos = () => {
    const list = $("#photoList");
    list.addEventListener("click", (e) => {
      const i = findImage(e.target);
      if (i < 0) return;
      const move = e.target.closest("[data-move]");
      if (move) {
        const j = i + Number(move.dataset.move);
        const imgs = state.edit.images;
        if (j < 0 || j >= imgs.length) return;
        [imgs[i], imgs[j]] = [imgs[j], imgs[i]];
        renderPhotos();
        markDirty();
        return;
      }
      if (e.target.closest("[data-remove]")) { removeImage(i); return; }
      const focus = e.target.closest("[data-focus]");
      if (focus) {
        state.edit.images[i].focus = focus.dataset.focus;
        renderPhotos();
        markDirty();
      }
    });

    // ドラッグで並び替え（PC）
    let dragKey = null;
    list.addEventListener("dragstart", (e) => {
      const li = e.target.closest(".photo");
      if (!li) return;
      dragKey = li.dataset.key;
      li.classList.add("is-dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", dragKey);
    });
    list.addEventListener("dragover", (e) => {
      if (!dragKey) return;
      e.preventDefault();
      $$(".photo", list).forEach((li) => li.classList.toggle("is-over", li === e.target.closest(".photo") && li.dataset.key !== dragKey));
    });
    list.addEventListener("drop", (e) => {
      if (!dragKey) return;
      e.preventDefault();
      const target = e.target.closest(".photo");
      const imgs = state.edit.images;
      const from = imgs.findIndex((i) => i.key === dragKey);
      const to = target ? imgs.findIndex((i) => i.key === target.dataset.key) : imgs.length - 1;
      if (from >= 0 && to >= 0 && from !== to) {
        const [m] = imgs.splice(from, 1);
        imgs.splice(to, 0, m);
        markDirty();
      }
      dragKey = null;
      renderPhotos();
    });
    list.addEventListener("dragend", () => { dragKey = null; renderPhotos(); });

    // 追加
    const input = $("#photoInput");
    input.addEventListener("change", () => { addFiles(Array.from(input.files || [])); input.value = ""; });
    const drop = $("#photoDrop");
    ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { if (!dragKey) { e.preventDefault(); drop.classList.add("is-over"); } }));
    ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, () => drop.classList.remove("is-over")));
    drop.addEventListener("drop", (e) => {
      if (dragKey) return;
      e.preventDefault();
      addFiles(Array.from(e.dataTransfer.files || []).filter((f) => f.type.startsWith("image/")));
    });
  };

  const loadBitmap = async (file) => {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { /* 下の方法で再試行 */ }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.decoding = "async";
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const toBlob = (canvas, type, q) => new Promise((res) => canvas.toBlob(res, type, q));

  const shrink = async (file) => {
    const bmp = await loadBitmap(file);
    const w = bmp.width;
    const h = bmp.height;
    const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    if (bmp.close) bmp.close();
    let blob = await toBlob(canvas, "image/webp", QUALITY);
    if (!blob || blob.type !== "image/webp") blob = await toBlob(canvas, "image/jpeg", QUALITY);
    if (!blob) throw new Error("画像を変換できませんでした");
    return blob;
  };

  const addFiles = async (files) => {
    if (!files.length || !state.edit) return;
    const edit = state.edit;
    const items = files.map((file) => ({ key: uuid(), source: "storage", path: "", focus: "center", status: "processing", previewUrl: URL.createObjectURL(file), file }));
    edit.images.push(...items);
    renderPhotos();
    markDirty();
    for (const item of items) {
      if (state.edit !== edit) return;
      try {
        const blob = await shrink(item.file);
        const ext = blob.type === "image/webp" ? "webp" : "jpg";
        item.path = `items/${edit.id}/${uuid()}.${ext}`;
        item.status = "uploading";
        renderPhotos();
        const { error } = await sb.storage.from(BUCKET).upload(item.path, blob, { contentType: blob.type, cacheControl: "31536000", upsert: false });
        if (error) throw error;
        edit.uploadedThisSession.add(item.path);
        item.status = "uploaded";
        delete item.file;
      } catch (err) {
        console.error(err);
        item.status = "error";
        item.error = String(err?.message || err);
        toast(/decode|変換|source image/i.test(item.error) ? "この形式の画像は読み込めませんでした（HEIC は JPEG に変換してから追加してください）。" : "写真のアップロードに失敗しました。");
      }
      if (state.edit === edit) { renderPhotos(); saveDraft(); }
    }
  };

  // ---------- 保存・削除 ----------
  const waitForUploads = async () => {
    const pending = () => state.edit.images.some((i) => i.status === "processing" || i.status === "uploading");
    let waited = 0;
    while (pending() && waited < 120000) {
      await new Promise((r) => setTimeout(r, 300));
      waited += 300;
    }
    return !pending();
  };

  const save = async (e) => {
    e.preventDefault();
    if (state.saving) return;
    const msg = $("#saveMessage");
    const v = formValues();
    const nameField = fields.name().closest(".field");
    if (!v.name) {
      nameField.classList.add("is-invalid");
      setMessage(msg, "銘柄を入力してください。", "error");
      fields.name().focus();
      return;
    }
    nameField.classList.remove("is-invalid");
    if (state.edit.images.some((i) => i.status === "error")) {
      setMessage(msg, "失敗した写真があります。× で外してから保存してください。", "error");
      return;
    }
    state.saving = true;
    $("#saveButton").disabled = true;
    try {
      if (!(await waitForUploads())) throw new Error("写真のアップロードが終わりませんでした");
      setMessage(msg, "保存しています…");
      const images = state.edit.images.map(({ source, path, focus }) => ({ source, path, focus }));
      const payload = { id: state.edit.id, ...v, rating: v.rating ? Number(v.rating) : null, images };
      const { error } = await sb.rpc("save_sake", { payload });
      if (error) throw error;

      // 保存に成功してから、外した写真をストレージから消す（ほかの記録で使っていないものだけ）
      const kept = new Set(images.filter((i) => i.source === "storage").map((i) => i.path));
      const removed = [...state.edit.originalStorage].filter((p) => !kept.has(p));
      if (removed.length) {
        const { data: still } = await sb.from("sake_images").select("path").in("path", removed);
        const used = new Set((still || []).map((r) => r.path));
        const del = removed.filter((p) => !used.has(p));
        if (del.length) await sb.storage.from(BUCKET).remove(del);
      }
      clearDraft();
      state.dirty = false;
      await loadRecords();
      toast(v.is_published ? "保存しました（公開中）。" : "下書きとして保存しました。");
      location.hash = "";
    } catch (err) {
      console.error(err);
      setMessage(msg, `${errorText(err)} 入力内容はこの端末に一時保存されています。`, "error");
      saveDraft();
    } finally {
      state.saving = false;
      $("#saveButton").disabled = false;
    }
  };

  const removeRecord = async () => {
    const rec = state.records.find((r) => r.id === state.edit.id);
    if (!rec) return;
    if (!(await confirmBox(`「${rec.name}」を完全に削除します。元に戻せません。\n公開をやめるだけなら、公開設定を「下書き」にして保存してください。`, "完全に削除する"))) return;
    try {
      const storagePaths = state.edit.images.filter((i) => i.source === "storage" && i.path).map((i) => i.path).concat([...state.edit.originalStorage]);
      const { error } = await sb.from("sakes").delete().eq("id", rec.id);
      if (error) throw error;
      const unique = [...new Set(storagePaths)];
      if (unique.length) {
        const { data: still } = await sb.from("sake_images").select("path").in("path", unique);
        const used = new Set((still || []).map((r) => r.path));
        const del = unique.filter((p) => !used.has(p));
        if (del.length) await sb.storage.from(BUCKET).remove(del);
      }
      clearDraft();
      state.dirty = false;
      await loadRecords();
      toast("削除しました。");
      location.hash = "";
    } catch (err) {
      setMessage($("#saveMessage"), errorText(err), "error");
    }
  };

  const cancelEdit = async () => {
    if (state.dirty && !(await confirmBox("保存していない変更を破棄して一覧に戻りますか？", "破棄して戻る"))) return;
    const fresh = [...(state.edit?.uploadedThisSession || [])];
    if (fresh.length) await sb.storage.from(BUCKET).remove(fresh);
    clearDraft();
    state.dirty = false;
    location.hash = "";
  };

  const bindEditor = () => {
    $("#editForm").addEventListener("submit", save);
    $("#editForm").addEventListener("input", (e) => {
      if (e.target.id === "fName") checkDuplicate();
      if (e.target.id === "fPublished") updatePublishedText();
      markDirty();
    });
    $("#editForm").addEventListener("change", (e) => {
      if (e.target.id === "fPublished") updatePublishedText();
      markDirty();
    });
    $("#todayButton").addEventListener("click", () => {
      const d = new Date();
      fields.drank_on().value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      markDirty();
    });
    $("#clearDateButton").addEventListener("click", () => { fields.drank_on().value = ""; markDirty(); });
    $("#cancelButton").addEventListener("click", cancelEdit);
    $("#backButton").addEventListener("click", cancelEdit);
    $("#deleteButton").addEventListener("click", removeRecord);
    window.addEventListener("beforeunload", (e) => {
      if (state.dirty || state.edit?.images.some((i) => i.status === "uploading" || i.status === "processing")) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  };

  // ---------- トップの写真 ----------
  const HERO_PAGE = 24;
  const HERO_DEFAULT = { mode: "auto", sake_id: null, source: null, path: null, focus: "center", title: "", note: "" };

  const heroSources = () => state.records.filter((r) => r.is_published && r.sake_images.length);
  const newestFirst = (a, b) => (b.drank_on || b.created_at || "").localeCompare(a.drank_on || a.created_at || "") || (b.created_at || "").localeCompare(a.created_at || "");

  // 公開ページ（al-app.js の autoHero）と同じ選び方
  const autoHeroRecord = () => {
    const list = heroSources().sort(newestFirst);
    return list.find((r) => r.rating >= 5) || list[0] || null;
  };

  const openHero = async () => {
    const { data, error } = await sb.from("site_hero").select("mode,sake_id,source,path,focus,title,note").eq("id", 1).maybeSingle();
    if (location.hash !== "#hero") return;
    if (error) {
      toast(errorText(error).replace("保存できませんでした", "設定を読み込めませんでした"));
      location.hash = "";
      return;
    }
    const cur = { ...HERO_DEFAULT, ...(data || {}) };
    const custom = cur.mode === "custom";
    const rec = cur.mode === "record" ? heroSources().find((r) => r.id === cur.sake_id) : null;
    const recImg = rec && (rec.sake_images.find((i) => i.path === cur.path) || rec.sake_images[0]);
    state.edit = null;
    state.hero = {
      mode: cur.mode === "record" && !rec ? "auto" : cur.mode,
      record: rec ? { sake_id: rec.id, source: recImg.source, path: recImg.path, focus: cur.focus } : null,
      custom: custom ? { source: "storage", path: cur.path, focus: cur.focus } : null,
      savedCustomPath: custom ? cur.path : null,
      limit: HERO_PAGE,
      busy: false,
    };
    state.dirty = false;
    $("#heroSearch").value = "";
    $("#heroTitleText").value = custom ? cur.title || "" : "";
    $("#heroNoteText").value = custom ? cur.note || "" : "";
    setMessage($("#heroMessage"), cur.mode === "record" && !rec ? "選んでいたお酒が非公開か削除されたため、いまは自動で表示しています。" : "");
    renderHeroEditor();
    show("heroView");
  };

  const heroSelection = () => (state.hero.mode === "auto" ? null : state.hero[state.hero.mode]);

  const renderHeroGrid = () => {
    const words = fold($("#heroSearch").value);
    const all = heroSources().sort(newestFirst)
      .filter((r) => !words || fold([r.name, r.reading, r.prefecture, r.brewery, r.classification, r.rice].join(" ")).includes(words))
      .flatMap((r) => r.sake_images.map((img) => ({ r, img })));
    const sel = state.hero.record;
    $("#heroCount").textContent = all.length ? `${all.length}枚の写真` : "該当する写真がありません。";
    $("#heroGrid").innerHTML = all.slice(0, state.hero.limit).map(({ r, img }) => `
      <button type="button" class="hero-pick" data-sake="${esc(r.id)}" data-path="${esc(img.path)}" aria-pressed="${Boolean(sel && sel.sake_id === r.id && sel.path === img.path)}">
        <span class="hero-pick__img"><img src="${esc(photoUrl(img))}" alt="" loading="lazy" decoding="async" ${focusClass(img.focus)} /></span>
        <span class="hero-pick__name">${esc(r.name)}</span>
      </button>`).join("");
    $("#heroMore").hidden = all.length <= state.hero.limit;
  };

  const focusClass = (focus) => (focus === "left" || focus === "right" ? `class="f-${focus}"` : "");

  const renderHeroPreview = () => {
    const h = state.hero;
    let img = heroSelection();
    let title = "";
    let note = "";
    const rec = h.mode === "auto" ? autoHeroRecord() : h.mode === "record" && img ? state.records.find((r) => r.id === img.sake_id) : null;
    if (h.mode === "auto" && rec) img = rec.sake_images[0];
    if (rec) {
      title = rec.name;
      note = [rec.prefecture, rec.brewery].filter(Boolean).join(" / ");
    } else if (h.mode === "custom") {
      title = $("#heroTitleText").value.trim();
      note = $("#heroNoteText").value.trim();
    }
    $("#heroPreview").innerHTML = img ? `<img src="${esc(photoUrl(img))}" alt="選んでいる写真" ${focusClass(img.focus)} />` : `<span class="no-photo">未選択</span>`;
    $("#heroPreviewCaption").innerHTML = `<strong>${esc(title)}</strong><span>${esc(note)}</span>`;
    $("#heroFocus").hidden = h.mode === "auto" || !img;
    $$("#heroFocus button").forEach((b) => b.setAttribute("aria-pressed", String(Boolean(img) && b.dataset.focus === (img.focus || "center"))));
  };

  const renderHeroEditor = () => {
    const h = state.hero;
    $$("input[name=heroMode]").forEach((r) => { r.checked = r.value === h.mode; });
    $("#heroAuto").hidden = h.mode !== "auto";
    $("#heroRecord").hidden = h.mode !== "record";
    $("#heroCustom").hidden = h.mode !== "custom";
    $("#heroFileLabel").textContent = h.custom ? "別の写真に変える" : "写真を選ぶ";
    if (h.mode === "record") renderHeroGrid();
    renderHeroPreview();
  };

  const setHeroFile = async (file) => {
    const h = state.hero;
    if (!file || !h || h.busy) return;
    const msg = $("#heroMessage");
    h.busy = true;
    $("#heroSave").disabled = true;
    setMessage(msg, "写真を縮小しています…");
    try {
      const blob = await shrink(file);
      if (state.hero !== h) return;
      if (h.custom?.previewUrl) URL.revokeObjectURL(h.custom.previewUrl);
      // アップロードは「保存する」を押したときに行う（途中でやめても写真が残らない）
      h.custom = { source: "storage", path: "", focus: "center", blob, previewUrl: URL.createObjectURL(blob) };
      state.dirty = true;
      setMessage(msg, "");
      renderHeroEditor();
    } catch (err) {
      console.error(err);
      if (state.hero === h) setMessage(msg, "この写真は読み込めませんでした（HEIC は JPEG に変換してから選んでください）。", "error");
    } finally {
      h.busy = false;
      $("#heroSave").disabled = false;
    }
  };

  const saveHero = async (e) => {
    e.preventDefault();
    const h = state.hero;
    if (!h || h.busy) return;
    const msg = $("#heroMessage");
    const sel = heroSelection();
    if (h.mode !== "auto" && !sel) {
      setMessage(msg, "写真を選んでください。", "error");
      return;
    }
    h.busy = true;
    $("#heroSave").disabled = true;
    setMessage(msg, "保存しています…");
    let uploaded = null;
    try {
      const row = { id: 1, ...HERO_DEFAULT, title: null, note: null, mode: h.mode };
      if (h.mode === "record") Object.assign(row, { sake_id: sel.sake_id, source: sel.source, path: sel.path, focus: sel.focus });
      if (h.mode === "custom") {
        let path = sel.path;
        if (sel.blob) {
          path = `hero/${uuid()}.${sel.blob.type === "image/webp" ? "webp" : "jpg"}`;
          const { error } = await sb.storage.from(BUCKET).upload(path, sel.blob, { contentType: sel.blob.type, cacheControl: "31536000", upsert: false });
          if (error) throw error;
          uploaded = path;
        }
        Object.assign(row, { source: "storage", path, focus: sel.focus, title: $("#heroTitleText").value.trim() || null, note: $("#heroNoteText").value.trim() || null });
      }
      const { error } = await sb.from("site_hero").upsert(row);
      if (error) throw error;
      // 保存に成功してから、使わなくなった専用の写真を消す
      if (h.savedCustomPath && h.savedCustomPath !== row.path) await sb.storage.from(BUCKET).remove([h.savedCustomPath]);
      state.dirty = false;
      toast("トップの写真を保存しました。");
      location.hash = "";
    } catch (err) {
      console.error(err);
      if (uploaded) await sb.storage.from(BUCKET).remove([uploaded]);
      setMessage(msg, errorText(err), "error");
    } finally {
      h.busy = false;
      $("#heroSave").disabled = false;
    }
  };

  const bindHero = () => {
    $("#heroButton").addEventListener("click", () => { location.hash = "hero"; });
    // 変更があるときの確認は hashchange 側でまとめて行う
    const back = () => { location.hash = ""; };
    $("#heroBack").addEventListener("click", back);
    $("#heroCancel").addEventListener("click", back);
    $("#heroForm").addEventListener("submit", saveHero);
    $$("input[name=heroMode]").forEach((r) => r.addEventListener("change", () => {
      state.hero.mode = r.value;
      state.dirty = true;
      setMessage($("#heroMessage"), "");
      renderHeroEditor();
    }));
    $("#heroSearch").addEventListener("input", () => { state.hero.limit = HERO_PAGE; renderHeroGrid(); });
    $("#heroSearch").addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });
    $("#heroMore").addEventListener("click", () => { state.hero.limit += HERO_PAGE; renderHeroGrid(); });
    $("#heroGrid").addEventListener("click", (e) => {
      const b = e.target.closest(".hero-pick");
      if (!b) return;
      const img = state.records.find((r) => r.id === b.dataset.sake)?.sake_images.find((i) => i.path === b.dataset.path);
      if (!img) return;
      state.hero.record = { sake_id: b.dataset.sake, source: img.source, path: img.path, focus: img.focus || "center" };
      state.dirty = true;
      setMessage($("#heroMessage"), "");
      $$(".hero-pick").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      renderHeroPreview();
    });
    $("#heroFocus").addEventListener("click", (e) => {
      const b = e.target.closest("[data-focus]");
      const sel = b && heroSelection();
      if (!sel) return;
      sel.focus = b.dataset.focus;
      state.dirty = true;
      renderHeroPreview();
    });
    ["heroTitleText", "heroNoteText"].forEach((id) => $(`#${id}`).addEventListener("input", () => { state.dirty = true; renderHeroPreview(); }));
    const input = $("#heroFile");
    input.addEventListener("change", () => { setHeroFile(input.files[0]); input.value = ""; });
    const drop = $("#heroDrop");
    ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("is-over"); }));
    ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, () => drop.classList.remove("is-over")));
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      setHeroFile(Array.from(e.dataTransfer.files || []).find((f) => f.type.startsWith("image/")));
    });
  };

  // ---------- いいね ----------
  // 公開ページ（al-app.js）と同じブラウザで押した分を見分けるための番号
  const likeClient = () => { try { return localStorage.getItem("al-like-client"); } catch { return null; } };
  const likesError = (error) => errorText(error).replace("保存できませんでした", "いいねを更新できませんでした");

  const renderLikes = () => {
    const { site, items } = state.likes;
    const rows = state.records.filter((r) => Number(items[r.id]) > 0)
      .sort((a, b) => items[b.id] - items[a.id] || a.name.localeCompare(b.name, "ja"));
    const total = Number(site) + rows.reduce((n, r) => n + Number(items[r.id]), 0);
    $("#likesTotal").textContent = `合計 ${total}件`;
    const row = (id, name, sub, thumb, n) => `
      <li class="record record--like" data-like-id="${esc(id)}" data-like-name="${esc(name)}">
        <span class="record__thumb">${thumb}</span>
        <div>
          <p class="record__name">${esc(name)}</p>
          <p class="record__sub">${esc(sub)}</p>
        </div>
        <p class="like-num"><strong>${n}</strong>件</p>
        <div class="like-actions">
          <button class="mini-btn" type="button" data-like-act="one" aria-label="${esc(name)}のいいねを1件減らす" ${n ? "" : "disabled"}>1件減らす</button>
          <button class="mini-btn mini-btn--danger" type="button" data-like-act="all" aria-label="${esc(name)}のいいねを0件に戻す" ${n ? "" : "disabled"}>0件に戻す</button>
        </div>
      </li>`;
    $("#likesList").innerHTML = row("site", "サイト全体", "トップの「このサイトにいいね」", `<span class="no-photo">Site</span>`, Number(site)) +
      rows.map((r) => {
        const img = r.sake_images[0];
        const thumb = img ? `<img src="${esc(photoUrl(img))}" alt="" loading="lazy" ${img.focus === "left" || img.focus === "right" ? `class="f-${img.focus}"` : ""} />` : `<span class="no-photo">No Photo</span>`;
        return row(r.id, r.name, [r.classification, r.is_published ? "" : "下書き"].filter(Boolean).join("・"), thumb, Number(items[r.id]));
      }).join("") +
      (rows.length ? "" : `<li class="empty">いいねが付いているお酒は、まだありません。</li>`);
  };

  const openLikes = async () => {
    const { data, error } = await sb.rpc("like_counts");
    if (location.hash !== "#likes") return;
    if (error) {
      toast(errorText(error).replace("保存できませんでした", "いいねを読み込めませんでした"));
      location.hash = "";
      return;
    }
    state.likes = { site: Number(data.site) || 0, items: data.items || {} };
    renderLikes();
    show("likesView");
  };

  const removeLikes = async (button) => {
    const { likeId: id, likeName: name } = button.closest("[data-like-id]").dataset;
    const all = button.dataset.likeAct === "all";
    const n = Number(id === "site" ? state.likes.site : state.likes.items[id]) || 0;
    if (all && !(await confirmBox(`「${name}」のいいね ${n}件をすべて消して、0件に戻します。元に戻せません。`, "0件に戻す"))) return;
    $$("#likesList button").forEach((b) => { b.disabled = true; });
    const { data, error } = await sb.rpc("remove_likes", { p_sake: id === "site" ? null : id, p_all: all, p_client: likeClient() });
    if (error) toast(likesError(error));
    else {
      if (id === "site") state.likes.site = Number(data) || 0;
      else state.likes.items[id] = Number(data) || 0;
      toast(all ? `「${name}」のいいねを0件に戻しました。` : `「${name}」のいいねを1件減らしました（残り ${Number(data) || 0}件）。`);
    }
    renderLikes();
  };

  const bindLikes = () => {
    $("#likesButton").addEventListener("click", () => { location.hash = "likes"; });
    $("#likesBack").addEventListener("click", () => { location.hash = ""; });
    $("#likesList").addEventListener("click", (e) => {
      const b = e.target.closest("[data-like-act]");
      if (b) removeLikes(b);
    });
  };

  // ---------- 使われていない写真の掃除 ----------
  const listAll = async (prefix) => {
    const out = [];
    const { data, error } = await sb.storage.from(BUCKET).list(prefix, { limit: 1000 });
    if (error) throw error;
    for (const entry of data || []) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.id === null) out.push(...(await listAll(path)));
      else out.push(path);
    }
    return out;
  };

  const scanOrphans = async () => {
    const msg = $("#orphanMessage");
    setMessage(msg, "確認しています…");
    try {
      const files = await listAll("items");
      const { data, error } = await sb.from("sake_images").select("path").eq("source", "storage");
      if (error) throw error;
      const used = new Set((data || []).map((r) => r.path));
      const draft = readDraft();
      (draft?.images || []).forEach((i) => used.add(i.path));
      const orphans = files.filter((f) => !used.has(f));
      if (!orphans.length) { setMessage(msg, `使われていない写真はありません（保存済みの写真 ${files.length} 枚）。`, "ok"); return; }
      if (!(await confirmBox(`使われていない写真が ${orphans.length} 枚あります。削除しますか？（元に戻せません）`, "削除する"))) { setMessage(msg, ""); return; }
      const { error: delErr } = await sb.storage.from(BUCKET).remove(orphans);
      if (delErr) throw delErr;
      setMessage(msg, `${orphans.length} 枚を削除しました。`, "ok");
    } catch (err) {
      setMessage(msg, errorText(err), "error");
    }
  };

  // ---------- 画面の切り替え（#new / #edit=ID / #hero / #likes / 一覧） ----------
  let lastHash = location.hash;
  const route = async () => {
    if (!state.user) return;
    const h = location.hash.replace(/^#/, "");
    if (h !== "hero") state.hero = null;
    if (h === "hero") await openHero();
    else if (h === "likes") await openLikes();
    else if (h === "new") openEditor(null);
    else if (h.startsWith("edit=")) openEditor(decodeURIComponent(h.slice(5)));
    else { state.edit = null; renderList(); show("listView"); }
    lastHash = location.hash;
  };
  window.addEventListener("hashchange", async () => {
    if (/access_token|error_description/.test(location.hash)) return;
    if (state.dirty && state.hero && location.hash !== "#hero") {
      if (!(await confirmBox("トップの写真の変更を保存していません。破棄して移動しますか？", "破棄して移動"))) { history.replaceState(null, "", "#hero"); return; }
      state.dirty = false;
    }
    if (state.dirty && state.edit && !location.hash.startsWith(`#edit=${state.edit.id}`)) {
      const ok = await confirmBox("保存していない変更があります。破棄して移動しますか？（入力内容は一時保存から復元できます）", "移動する");
      if (!ok) { history.replaceState(null, "", lastHash || "#"); return; }
      state.dirty = false;
    }
    route();
  });

  // ---------- 起動 ----------
  refreshIfOld();
  buildStaticInputs();
  bindAuth();
  bindList();
  bindPhotos();
  bindEditor();
  bindHero();
  bindLikes();
  const linkError = /error_description=([^&]+)/.exec(location.hash);
  sb.auth.getSession().then(({ data }) => {
    if (/access_token|error_description/.test(location.hash)) history.replaceState(null, "", location.pathname);
    handleSession(data.session).then(() => {
      if (linkError && !data.session) setMessage($("#loginMessage"), "ログイン用リンクの期限が切れているか、すでに使われています。もう一度リンクを送ってください。", "error");
    });
  });
})();
