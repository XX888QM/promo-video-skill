import fcntl
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import unicodedata


ROOT = Path(__file__).resolve().parent.parent
PRIVATE = re.compile(
    r"(?:https?://|www\.|[/\\]|@|[<>`|#]|(?<![a-z0-9])(?:token|bearer|password|secret|api[_ -]?key|authorization|cookie)(?![a-z0-9])"
    r"|令牌|密钥|密码|私钥|验证码|身份证|银行卡|联系方式|客户姓名|车牌号[:：]|手机号[:：]"
    r"|(?:\d[ .·()-]*){7}|[a-z0-9_-]{28,}|(?:sk|gh[pousr])[-_][a-z0-9_-]{8,}"
    r"|[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领][ -]?[A-Z][ ·.-]?[A-Z0-9]{5,6})", re.I)


def clean(value, limit=150):
    if not isinstance(value, str) or any(c in '\n\r' or unicodedata.category(c)[0] == 'C' for c in value):
        raise ValueError("只接受单行摘要")
    value = " ".join(value.split())
    normalized = unicodedata.normalize("NFKC", value)
    if not key(value) or len(value) > limit or PRIVATE.search(normalized) or "｜" in value:
        raise ValueError("请检查空项、长度、隐私或格式，脱敏后重试")
    return value


def key(text):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text).lower()).strip("。.!！,，;；")


def fields(data, required, optional=()):
    if not isinstance(data, dict) or set(required) - data.keys() or data.keys() - set(required) - set(optional):
        raise ValueError("复盘字段不完整或有多余内容")


def parse(data, feedback):
    fields(data, ["项目", "版本"], ["关键词", "经验", "返修"] + (["标杆"] if feedback else []))
    project, version = clean(data["项目"], 48), clean(data["版本"], 32)
    if "·" in project + version:
        raise ValueError("项目名和版本不能含分隔符")
    tags, tips, fixes = (data.get(k, []) for k in ("关键词", "经验", "返修"))
    if not all(isinstance(v, list) and len(v) <= 12 for v in (tags, tips, fixes)):
        raise ValueError("关键词、经验、返修分别使用不超过十二项的数组")
    tags = [clean(tag, 24) for tag in tags]
    if any("、" in tag for tag in tags):
        raise ValueError("关键词请分项填写")
    lines = []
    for item in tips:
        fields(item, ["做法", "依据"])
        action, evidence = clean(item["做法"]), clean(item["依据"])
        lines.append((action, f"- 做法：{action} ｜ 依据：{evidence}"))
    for item in fixes:
        fields(item, ["改前", "改后", "复核"])
        before, after, result = (clean(item[k]) for k in ("改前", "改后", "复核"))
        if key(before) == key(after):
            raise ValueError("改前和改后相同，请核对返修内容")
        change = f"{before} → {after}"
        lines.append((change, f"- 返修：{change} ｜ 复核：{result}"))
    benchmark = None
    if "标杆" in data:
        value = data["标杆"]
        fields(value, ["明确认可", "范围"])
        if not isinstance(value["明确认可"], bool):
            raise ValueError("认可状态必须是布尔值")
        if value["明确认可"] and not tags:
            raise ValueError("登记标杆需要检索关键词")
        scope = clean(value["范围"])
        benchmark = ("- 认可范围：" if value["明确认可"] else "- 已撤销：") + scope
    return f"## 复盘 · {project} · {version}", tags, lines, benchmark


def merge(text, record):
    title, tags, lines, benchmark = record
    rows = text.splitlines(keepends=True)
    positions = [i for i, line in enumerate(rows) if line.rstrip() == title]
    if len(positions) > 1:
        raise ValueError("有多条同版本记录，需先核实")
    start = positions[0] if positions else None
    end = next((i for i, line in enumerate(rows) if start is not None and i > start and line.startswith("## ")), len(rows))
    section = rows[start + 1:end] if start is not None else []
    known = set()
    for line in rows:
        part = re.sub(r"^\s*[-*]?\s*(?:做法：|返修：|好用的：|下次怎么做：)?", "", line)
        known.add(key(part.split(" ｜ ", 1)[0]))
    added = []
    for action, line in lines:
        if key(action) not in known:
            known.add(key(action))
            added.append(line)
    status = [line for line in section if line.startswith(("- 认可范围：", "- 已撤销："))
              and benchmark and key(line.split("：", 1)[1]) == key(benchmark.split("：", 1)[1])]
    changed = benchmark and (not status or key(status[-1]) != key(benchmark))
    if changed and benchmark.startswith("- 已撤销：") and not any(x.startswith("- 认可范围：") for x in status):
        raise ValueError("未找到该版本的标杆，不能撤销")
    if not added and not changed:
        return text, "无新增"
    if start is None:
        start = next((i for i, line in enumerate(rows) if line.strip() == "---"), None)
        if start is None:
            raise ValueError("未找到经验区，保留原文")
        start += 1
        rows.insert(start, "\n" + title + "\n")
        end = start + 1
    tag_line = next((i for i in range(start + 1, end) if rows[i].startswith("- 关键词：")), None)
    existing = rows[tag_line].strip().split("：", 1)[1].split("、") if tag_line is not None else []
    merged = {key(t): t for t in tags + existing}
    if merged:
        value = "- 关键词：" + "、".join(merged.values()) + "\n"
        if tag_line is None:
            rows.insert(start + 1, value)
            end += 1
        else:
            rows[tag_line] = value
    while end > start + 1 and not rows[end - 1].strip():
        end -= 1
    if not rows[end - 1].endswith("\n"):
        rows[end - 1] += "\n"
    if changed:
        added.append(benchmark)
    rows[end:end] = [line + "\n" for line in added]
    return "".join(rows), f"新增 {len(added)} 项" + ("，已更新标杆" if changed else "")


def save(record):
    path = ROOT / "经验记录.md"
    lock = os.open(ROOT, os.O_RDONLY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if path.is_symlink() or not path.is_file():
            raise ValueError("经验文件不可用")
        mode = stat.S_IMODE(path.stat().st_mode)
        raw = path.read_bytes()
        text = raw.decode("utf-8")
        updated, message = merge(text, record)
        if updated != text:
            content = updated.encode("utf-8")
            temp = None
            try:
                with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as tmp:
                    temp = Path(tmp.name)
                    tmp.write(content)
                    tmp.flush()
                    os.fchmod(tmp.fileno(), mode)
                    os.fsync(tmp.fileno())
                if path.is_symlink() or path.read_bytes() != raw:
                    raise ValueError("原文发生变化，请重读后重试")
                os.replace(temp, path)
                if path.read_bytes() != content:
                    raise ValueError("写后核验未通过，请核对后再试")
            finally:
                if temp is not None:
                    temp.unlink(missing_ok=True)
        return message
    finally:
        os.close(lock)


if __name__ == "__main__":
    if sys.argv[1:] not in (["finish"], ["feedback"]):
        sys.exit("请选择 finish 或 feedback，通过标准输入提供脱敏复盘")
    try:
        payload = sys.stdin.buffer.read(32769)
        if len(payload) > 32768:
            raise ValueError("复盘过长，请只保留有变化的要点")
        data = json.loads(payload)
        print("经验写回：" + save(parse(data, sys.argv[1] == "feedback")))
    except (OSError, UnicodeError, json.JSONDecodeError, RecursionError):
        sys.exit("经验写回未完成，请检查输入和主库读写权限")
    except ValueError as error:
        sys.exit("经验写回未完成：" + str(error))
