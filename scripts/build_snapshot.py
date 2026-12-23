"""公開中の記録を Supabase から取得し、静的スナップショットと SEO 情報を書き出す。

- al-data.json      : Supabase 停止・通信エラー時に公開ページが代わりに表示するデータ
- index.html        : <!-- AL:JSONLD:... --> と <!-- AL:NOSCRIPT:... --> の間（構造化データ・JS なしの一覧）
- sitemap.xml       : 最終更新日と、読み物（notes/ の HTML）の一覧。ページを足せば自動で載る

GitHub Actions（.github/workflows/snapshot.yml）から毎日実行する。手元でも実行できる:
  python scripts/build_snapshot.py
外部ライブラリは使わない（Python 3.9 以上の標準ライブラリだけ）。
取得に失敗したときは何も書き換えずに終了コード 1 で終わる（壊れたデータで上書きしない）。
"""
from __future__ import annotations

import html
import json
import re
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE_URL = "https://irielife.github.io/sake-cellar/"
JST = timezone(timedelta(hours=9))
SELECT = (
    "id,legacy_id,name,reading,rating,classification,rice,prefecture,brewery,drank_on,place,comment,"
    "created_at,updated_at,sake_images(sort_order,source,path,focus)"
)


def read_config() -> dict:
    text = (ROOT / "al-config.js").read_text(encoding="utf-8")
    def pick(key):
        m = re.search(rf'{key}:\s*"([^"]+)"', text)
        if not m:
            raise SystemExit(f"al-config.js に {key} がありません")
        return m.group(1)
    return {"url": pick("supabaseUrl"), "key": pick("publishableKey"), "bucket": pick("bucket")}


def fetch_items(cfg: dict) -> list:
    query = urllib.parse.urlencode(
        {"select": SELECT, "is_published": "eq.true", "order": "created_at.desc"}, safe=",()"
    )
    req = urllib.request.Request(
        f"{cfg['url']}/rest/v1/sakes?{query}",
        headers={"apikey": cfg["key"], "Accept": "application/json", "User-Agent": "al-snapshot"},
    )
    with urllib.request.urlopen(req, timeout=60) as res:
        data = json.loads(res.read().decode("utf-8"))
    if not isinstance(data, list):
        raise ValueError("想定外の応答です")
    for item in data:
        item["sake_images"] = sorted(item.get("sake_images") or [], key=lambda i: i.get("sort_order", 0))
    return data


def image_url(cfg: dict, img: dict) -> str:
    if img.get("source") == "storage":
        path = "/".join(urllib.parse.quote(p) for p in img["path"].split("/"))
        return f"{cfg['url']}/storage/v1/object/public/{cfg['bucket']}/{path}"
    return SITE_URL + img["path"].lstrip("/")


def stars(rating) -> str:
    return "★" * rating + "☆" * (6 - rating) if rating else "未評価"


def build_jsonld(cfg: dict, items: list) -> str:
    description = (
        "飲んだ日本酒の銘柄、読み方、県名、酒造名、特定名称、評価、写真、コメントをまとめた個人アーカイブ。"
        "全国の日本酒との出会いを美しくたどる記録サイトです。"
    )
    elements = []
    for pos, it in enumerate(items, start=1):
        props = [
            {"@type": "PropertyValue", "name": "県名", "value": it.get("prefecture") or "不明"},
            {"@type": "PropertyValue", "name": "酒造名", "value": it.get("brewery") or "不明"},
            {"@type": "PropertyValue", "name": "特定名称", "value": it.get("classification") or "不明"},
            {"@type": "PropertyValue", "name": "評価", "value": stars(it.get("rating"))},
            {"@type": "PropertyValue", "name": "飲んだ日", "value": it.get("drank_on") or "未設定"},
        ]
        thing = {"@type": "Thing", "name": it["name"]}
        if it.get("reading"):
            thing["alternateName"] = it["reading"]
        if it.get("comment"):
            thing["description"] = it["comment"]
        if it["sake_images"]:
            thing["image"] = image_url(cfg, it["sake_images"][0])
        if it.get("rice"):
            props.insert(3, {"@type": "PropertyValue", "name": "酒米", "value": it["rice"]})
        if it.get("place"):
            props.append({"@type": "PropertyValue", "name": "飲んだ場所", "value": it["place"]})
        thing["additionalProperty"] = props
        elements.append({"@type": "ListItem", "position": pos, "item": thing})

    graph = {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "WebSite",
                "@id": f"{SITE_URL}#website",
                "url": SITE_URL,
                "name": "Sake Cellar",
                "inLanguage": "ja",
                "description": description,
            },
            {
                "@type": "CollectionPage",
                "@id": f"{SITE_URL}#webpage",
                "url": SITE_URL,
                "name": "Sake Cellar | 日本酒アーカイブ・銘柄レビュー記録",
                "description": description,
                "inLanguage": "ja",
                "isPartOf": {"@id": f"{SITE_URL}#website"},
                "about": ["日本酒", "地酒", "酒造", "日本酒レビュー", "日本酒記録"],
                "mainEntity": {"@id": f"{SITE_URL}#list"},
            },
            {
                "@type": "ItemList",
                "@id": f"{SITE_URL}#list",
                "name": "日本酒アーカイブ一覧",
                "numberOfItems": len(items),
                "itemListElement": elements,
            },
        ],
    }
    body = json.dumps(graph, ensure_ascii=False, indent=2).replace("</", "<\\/")
    return f'<script type="application/ld+json">\n{body}\n</script>'


def build_noscript(items: list) -> str:
    rows = []
    for it in items:
        place = " / ".join(x for x in [it.get("prefecture"), it.get("brewery")] if x) or "不明"
        rows.append(f"              <li>{html.escape(it['name'])} - {html.escape(place)}</li>")
    return (
        "        <noscript>\n"
        '          <section class="seo-fallback" aria-label="登録されている日本酒">\n'
        "            <h2>登録されている日本酒</h2>\n"
        "            <ul>\n" + "\n".join(rows) + "\n            </ul>\n"
        "          </section>\n"
        "        </noscript>"
    )


def replace_block(text: str, name: str, content: str) -> str:
    pattern = re.compile(rf"(<!-- AL:{name}:START -->)(.*?)(<!-- AL:{name}:END -->)", re.S)
    if not pattern.search(text):
        raise SystemExit(f"index.html に AL:{name} の目印がありません")
    return pattern.sub(lambda m: f"{m.group(1)}\n{content}\n{m.group(3)}", text)


def build_sitemap(lastmod: str) -> str:
    """トップと読み物のページ一覧。読み物の更新日は各ページの article:modified_time から読む。"""
    pages = [(SITE_URL, lastmod, "weekly", "1.0")]
    for path in sorted((ROOT / "notes").glob("*.html")):
        m = re.search(r'article:modified_time" content="(\d{4}-\d{2}-\d{2})', path.read_text(encoding="utf-8"))
        name = "" if path.name == "index.html" else path.name
        pages.append((f"{SITE_URL}notes/{name}", m.group(1) if m else lastmod, "monthly", "0.6"))
    rows = "".join(
        f"  <url>\n    <loc>{loc}</loc>\n    <lastmod>{mod}</lastmod>\n"
        f"    <changefreq>{freq}</changefreq>\n    <priority>{prio}</priority>\n  </url>\n"
        for loc, mod, freq, prio in pages
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + rows + "</urlset>\n"
    )


def write_if_changed(path: Path, text: str) -> bool:
    old = path.read_text(encoding="utf-8") if path.exists() else None
    if old == text:
        return False
    path.write_text(text, encoding="utf-8", newline="\n")
    return True


def main() -> int:
    cfg = read_config()
    try:
        items = fetch_items(cfg)
    except Exception as exc:  # noqa: BLE001
        print(f"取得に失敗したため、何も変更しません: {exc}", file=sys.stderr)
        return 1

    changed = []
    snapshot = json.dumps(items, ensure_ascii=False, indent=2) + "\n"
    if write_if_changed(ROOT / "al-data.json", snapshot):
        changed.append("al-data.json")

    index_path = ROOT / "index.html"
    index = index_path.read_text(encoding="utf-8")
    index = replace_block(index, "JSONLD", build_jsonld(cfg, items))
    index = replace_block(index, "NOSCRIPT", build_noscript(items))
    if write_if_changed(index_path, index):
        changed.append("index.html")

    dates = [it.get("updated_at") or it.get("created_at") or "" for it in items]
    latest = max(dates) if any(dates) else ""
    lastmod = latest[:10] if latest else datetime.now(JST).strftime("%Y-%m-%d")
    if write_if_changed(ROOT / "sitemap.xml", build_sitemap(lastmod)):
        changed.append("sitemap.xml")

    print(f"公開中 {len(items)} 件。更新: {', '.join(changed) if changed else 'なし'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
