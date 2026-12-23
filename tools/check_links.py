#!/usr/bin/env python3
"""Check that every local reference in the ww2-winn site resolves to a file in the repo.
Also checks jsDelivr URLs for papiwinn/ww2-winn@main against local files, and flags
references to papiwinn/willwinn, absolute willwinn.xyz/letters|manuscript links, and genealogy links."""
import os, re, sys, posixpath
from urllib.parse import unquote, urlsplit
from html.parser import HTMLParser

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else ".")
ATTRS = {"href", "src", "srcset", "action", "poster", "data-src"}

class P(HTMLParser):
    def __init__(self):
        super().__init__(); self.refs = []
    def handle_starttag(self, tag, attrs):
        for k, v in attrs:
            if k in ATTRS and v is not None:
                if k == "srcset":
                    for part in v.split(","):
                        u = part.strip().split(" ")[0]
                        if u: self.refs.append((k, u))
                else:
                    self.refs.append((k, v))

def exists(path):
    full = os.path.join(ROOT, path.lstrip("/"))
    if os.path.isfile(full): return True
    if os.path.isdir(full):
        return os.path.isfile(os.path.join(full, "index.html")) or path.endswith("/") or path in ("", "/")
    if os.path.isfile(full.rstrip("/") + ".html"): return True
    return False

checked = 0; missing = []; flags = []; external = 0; jsd = 0
files = []
for dp, dn, fn in os.walk(ROOT):
    if ".git" in dp.split(os.sep): continue
    for f in fn: files.append(os.path.relpath(os.path.join(dp, f), ROOT))

for rel in sorted(files):
    ext = os.path.splitext(rel)[1].lower()
    if ext not in (".html", ".css", ".js"): continue
    text = open(os.path.join(ROOT, rel), encoding="utf-8", errors="replace").read()
    refs = []
    if ext == ".html":
        p = P(); p.feed(text); refs = [u for _, u in p.refs]
        refs += re.findall(r"url\(\s*['\"]?([^'\")]+)['\"]?\s*\)", text)
    elif ext == ".css":
        refs = re.findall(r"url\(\s*['\"]?([^'\")]+)['\"]?\s*\)", text)
    else:
        refs = re.findall(r"""['"]((?:\.\./|\./|/)[^'"]+\.(?:html|css|js|json|txt|jpe?g|png))['"]""", text)
    base = posixpath.dirname(rel)
    for u in refs:
        u = u.strip()
        if not u or u.startswith(("#", "mailto:", "tel:", "javascript:", "data:")): continue
        sp = urlsplit(u)
        if sp.scheme in ("http", "https"):
            if "genealogy" in u: flags.append((rel, u, "genealogy link"))
            m = re.match(r"https://cdn\.jsdelivr\.net/gh/papiwinn/([^@/]+)@[^/]+/(.+)$", u)
            if m:
                jsd += 1
                if m.group(1) != "ww2-winn": flags.append((rel, u, "jsDelivr points at " + m.group(1)))
                elif not exists(unquote(m.group(2))): missing.append((rel, u, "jsDelivr target missing locally"))
                else: checked += 1
                continue
            if re.search(r"willwinn\.xyz/(letters|manuscript)", u) or "papiwinn/willwinn" in u or "github.io/willwinn" in u:
                flags.append((rel, u, "points at old willwinn location"))
            external += 1
            continue
        path = unquote(sp.path)
        if not path: continue
        target = path.lstrip("/") if path.startswith("/") else posixpath.normpath(posixpath.join(base, path))
        if "genealogy" in target: flags.append((rel, u, "genealogy link"))
        checked += 1
        if not exists(target):
            missing.append((rel, u, target))

for rel in files:
    if rel.endswith(".html"):
        t = open(os.path.join(ROOT, rel), encoding="utf-8").read()
        if "chapter_" in t and "fetch(" in t:
            d = posixpath.dirname(rel)
            n = len([f for f in os.listdir(os.path.join(ROOT, d)) if re.match(r"chapter_\d+\.txt$", f)])
            print("dynamic fetch in %s: chapter_N.txt files present: %d" % (rel, n))
        for m in re.finditer(r"""fetch\(\s*[`'"]([^'"$]+)""", t):
            print("fetch in %s: %s" % (rel, m.group(1)))

print("files scanned: %d; local/jsDelivr references checked: %d (jsDelivr: %d); external links skipped: %d" % (len(files), checked, jsd, external))
print("missing: %d" % len(missing))
for m in missing: print("  MISSING", *m)
print("flags: %d" % len(flags))
for f in flags: print("  FLAG", *f)
