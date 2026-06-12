#!/usr/bin/env python3
"""构建内置豆瓣评分库。

数据来源：Hugging Face 数据集 `qundao/data-douban-movies`（豆瓣电影/剧集快照）。
处理逻辑：
  1. 读取 parquet，保留有有效评分（score > 0）的条目；
  2. 从 name_list 提取干净的中英文别名，并生成去掉「第 X 季 / Season N」的变体；
  3. 合并仓库里手工维护的补充条目（仅补缺，不覆盖第三方真实数据）；
  4. 输出紧凑的 data/douban-ratings.json，供扩展异步加载。

用法：
  python3 scripts/build-douban-dataset.py \
      --parquet /tmp/douban.parquet \
      --handwritten /tmp/handwritten.json \
      --out data/douban-ratings.json
"""

import argparse
import json
import os
import re

import pyarrow.parquet as pq

# 用于清洗的不可见字符（LRM/RLM 等方向控制符）
INVISIBLE = "".join(["\u200e", "\u200f", "\u200b", "\u202a", "\u202b", "\u202c", "\ufeff"])
INVISIBLE_RE = re.compile(f"[{INVISIBLE}]")
SPACE_RE = re.compile(r"\s+")
SEASON_RE = re.compile(
    r"\s*(第\s*[0-9一二三四五六七八九十百零]+\s*季|season\s*\d+|series\s*\d+|part\s*\d+)\s*",
    re.IGNORECASE,
)
NORM_RE = re.compile(r"[^a-z0-9\u4e00-\u9fa5]+")


def clean(text):
    if not text:
        return ""
    text = INVISIBLE_RE.sub("", str(text))
    text = SPACE_RE.sub(" ", text).strip()
    return text


def strip_season(text):
    return SPACE_RE.sub(" ", SEASON_RE.sub(" ", text)).strip()


def normalize_key(text):
    text = clean(text).lower().replace("’", "").replace("'", "").replace("&", "and")
    return SPACE_RE.sub(" ", NORM_RE.sub(" ", text)).strip()


def collect_aliases(name_list):
    """从 name_list 提取去重后的别名（含去季变体）。"""
    aliases = []
    seen = set()

    def add(value):
        value = clean(value)
        if not value:
            return
        key = normalize_key(value)
        if not key or key in seen:
            return
        seen.add(key)
        aliases.append(value)

    for raw in name_list or []:
        for part in str(raw).split("/"):
            part = clean(part)
            if not part:
                continue
            add(part)
            stripped = strip_season(part)
            if stripped and stripped != part:
                add(stripped)

    return aliases


def build_from_parquet(parquet_path):
    table = pq.read_table(
        parquet_path,
        columns=["douban_id", "name_list", "name", "year", "score", "vote", "url"],
    )
    rows = table.to_pylist()

    entries = []
    for row in rows:
        score = row.get("score")
        if not isinstance(score, (int, float)) or score <= 0:
            continue

        aliases = collect_aliases(row.get("name_list"))
        # 兜底：name_list 为空时退回 name 字段（去掉尾部年份）
        if not aliases:
            fallback = clean(row.get("name"))
            fallback = re.sub(r"\s*\(\d{4}\)\s*$", "", fallback)
            if fallback:
                aliases = [fallback]
        if not aliases:
            continue

        title = aliases[0]
        rest = aliases[1:]

        vote = row.get("vote")
        votes = int(vote) if isinstance(vote, (int, float)) and vote > 0 else None

        year = row.get("year")
        year = int(year) if isinstance(year, (int, float)) and year else None

        url = clean(row.get("url"))
        if not url and row.get("douban_id"):
            url = f"https://movie.douban.com/subject/{row['douban_id']}/"

        entries.append(
            {
                "title": title,
                "score": round(float(score), 1),
                "votes": votes,
                "year": year,
                "doubanUrl": url,
                "aliases": rest,
            }
        )

    return entries


def index_keys(entry):
    keys = set()
    for name in [entry.get("title"), *(entry.get("aliases") or [])]:
        key = normalize_key(name)
        if key:
            keys.add(key)
            stripped = normalize_key(strip_season(name))
            if stripped:
                keys.add(stripped)
    return keys


def merge_handwritten(entries, handwritten):
    """合并手工补充库：

    - 命中第三方真实条目时，仅把手写库里多出来的别名（通常是英文 Netflix 标题）
      补进去，保留第三方的真实评分；
    - 第三方完全没收录的标题，则整条新增。
    """
    key_to_entry = {}
    for entry in entries:
        for key in index_keys(entry):
            key_to_entry.setdefault(key, entry)

    added = 0
    enriched = 0
    for hw in handwritten:
        if not isinstance(hw.get("score"), (int, float)):
            continue
        title = clean(hw.get("title"))
        if not title:
            continue
        hw_names = [title, *[clean(a) for a in (hw.get("aliases") or []) if clean(a)]]

        matched = None
        for name in hw_names:
            for key in (normalize_key(name), normalize_key(strip_season(name))):
                if key and key in key_to_entry:
                    matched = key_to_entry[key]
                    break
            if matched:
                break

        if matched:
            existing_keys = index_keys(matched)
            changed = False
            for name in hw_names:
                key = normalize_key(name)
                if key and key not in existing_keys and name != matched["title"]:
                    matched.setdefault("aliases", []).append(name)
                    existing_keys |= index_keys({"title": name, "aliases": []})
                    key_to_entry.setdefault(key, matched)
                    changed = True
            if changed:
                enriched += 1
        else:
            normalized = {
                "title": title,
                "score": round(float(hw["score"]), 1),
                "votes": hw.get("votes"),
                "year": hw.get("year"),
                "doubanUrl": hw.get("doubanUrl") or hw.get("url") or "",
                "aliases": [clean(a) for a in (hw.get("aliases") or []) if clean(a)],
            }
            entries.append(normalized)
            for key in index_keys(normalized):
                key_to_entry.setdefault(key, normalized)
            added += 1

    return added, enriched


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--parquet", default="/tmp/douban.parquet")
    parser.add_argument("--handwritten", default="/tmp/handwritten.json")
    parser.add_argument("--out", default="data/douban-ratings.json")
    parser.add_argument(
        "--min-votes",
        type=int,
        default=0,
        help="仅保留投票数 >= 该值的条目（0 表示全部保留）",
    )
    args = parser.parse_args()

    entries = build_from_parquet(args.parquet)
    print(f"parquet 有效评分条目: {len(entries)}")

    if args.min_votes > 0:
        before = len(entries)
        entries = [e for e in entries if (e["votes"] or 0) >= args.min_votes]
        print(f"按 min-votes>={args.min_votes} 过滤: {before} -> {len(entries)}")

    if os.path.exists(args.handwritten):
        with open(args.handwritten, encoding="utf-8") as f:
            handwritten = json.load(f)
        added, enriched = merge_handwritten(entries, handwritten)
        print(
            f"合并手写库: 新增 {added} 条, 补充别名 {enriched} 条"
            f"（共 {len(handwritten)} 条候选）"
        )

    entries.sort(key=lambda e: (e["votes"] or 0), reverse=True)

    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(entries, f, ensure_ascii=False, separators=(",", ":"))

    size_mb = os.path.getsize(args.out) / (1024 * 1024)
    print(f"输出 {args.out}: {len(entries)} 条, {size_mb:.1f} MB")


if __name__ == "__main__":
    main()
