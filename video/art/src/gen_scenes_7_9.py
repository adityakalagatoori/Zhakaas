# Generates scene_7_under_the_hood.html, scene_8_tech.html, scene_9_numbers.html
# in the same inline-SVG style as the existing scene_*.html files.
import os
from html import escape

HERE = os.path.dirname(os.path.abspath(__file__))
INK = "#1d1433"; VIO = "#7c3aed"; LIGHT = "#ede9fe"; MID = "#c4b5fd"; DEEP = "#4c1d95"

def t(x, y, s, size, weight=700, fill=DEEP, anchor="middle"):
    return f'<text x="{x}" y="{y}" font-size="{size}" font-weight="{weight}" fill="{fill}" text-anchor="{anchor}">{escape(s)}</text>'

def pill(label, width):
    return (f'<rect x="60" y="46" width="{width}" height="80" rx="40" fill="{VIO}" stroke="{INK}" stroke-width="6"/>'
            + t(60 + width / 2, 102, label, 46, 900, "#ffffff"))

def page(title, body):
    return f'''<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>SpareSetu - {escape(title)}</title>
<style>html,body{{margin:0;padding:0;background:#ffffff;width:1920px;height:1080px;overflow:hidden}}svg{{display:block}}text{{font-family:Arial,Helvetica,sans-serif}}</style>
</head><body>
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
<defs>
<radialGradient id="bg" cx="50%" cy="45%" r="75%"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#ede9fe"/></radialGradient>
<pattern id="dots" width="40" height="40" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="2.2" fill="#c4b5fd" opacity="0.55"/></pattern>
<marker id="ah" markerWidth="14" markerHeight="14" refX="11" refY="7" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L14,7 L0,14 z" fill="{INK}"/></marker>
</defs>
<rect width="1920" height="1080" fill="url(#bg)"/>
<rect width="1920" height="1080" fill="url(#dots)"/>
{body}
</svg></body></html>
'''

def arrow(x1, y1, x2, y2, dashed=False):
    dash = ' stroke-dasharray="16 12"' if dashed else ''
    return f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{INK}" stroke-width="6" stroke-linecap="round"{dash} marker-end="url(#ah)"/>'

# ---------- Scene 7: UNDER THE HOOD ----------
b = []
b.append(pill("07 UNDER THE HOOD", 580))
b.append(t(960, 190, "One request, four hops", 60, 900, DEEP))
# cartoon factory worker above box 1
b.append(f'<circle cx="330" cy="262" r="30" fill="{MID}" stroke="{INK}" stroke-width="5"/>'
         f'<circle cx="320" cy="256" r="4" fill="{INK}"/><circle cx="340" cy="256" r="4" fill="{INK}"/>'
         f'<path d="M318 272 Q330 282 342 272" fill="none" stroke="{INK}" stroke-width="4" stroke-linecap="round"/>'
         f'<rect x="298" y="226" width="64" height="12" rx="6" fill="{VIO}" stroke="{INK}" stroke-width="3"/>')
boxes = [
    (160, "Factory or Supplier", "browser on phone or laptop", None),
    (580, "Vercel CDN", "serves the React app", "static files, fast"),
    (1000, "/api/* FastAPI", "Python serverless function", None),
    (1420, "JSON store", "/tmp on Vercel", "local JSON on dev"),
]
for x, title, l1, l2 in boxes:
    b.append(f'<rect x="{x}" y="300" width="340" height="200" rx="20" fill="{LIGHT}" stroke="{INK}" stroke-width="6"/>')
    b.append(t(x + 170, 356, title, 28, 900, DEEP))
    b.append(t(x + 170, 404, l1, 22, 700, INK))
    if l2:
        b.append(t(x + 170, 440, l2, 22, 700, INK))
for x1 in (500, 920, 1340):
    b.append(arrow(x1 + 5, 400, x1 + 75, 400))
# DynamoDB option, dashed, below JSON store
b.append(f'<rect x="1420" y="530" width="340" height="70" rx="20" fill="#ffffff" stroke="{VIO}" stroke-width="6" stroke-dasharray="14 10"/>')
b.append(t(1590, 574, "DynamoDB option", 26, 900, DEEP))
b.append(arrow(1590, 500, 1590, 528, dashed=True))
# deploy path from FastAPI down to the AWS block
b.append(arrow(1170, 500, 1170, 648, dashed=True))
b.append(t(1200, 580, "deploy path", 22, 700, VIO, "start"))
# AWS block (separate, dashed)
b.append(f'<rect x="160" y="650" width="1600" height="290" rx="24" fill="#ffffff" stroke="{VIO}" stroke-width="6" stroke-dasharray="18 10"/>')
b.append(t(190, 706, "Ready to deploy: SAM template for API Gateway, Lambda, SQS and Step Functions", 30, 900, DEEP, "start"))
chips = ["API Gateway", "Lambda", "SQS", "Step Functions", "DynamoDB"]
cx = 190
for c in chips:
    w = 260
    b.append(f'<rect x="{cx}" y="750" width="{w}" height="90" rx="16" fill="{LIGHT}" stroke="{INK}" stroke-width="5"/>')
    b.append(t(cx + w / 2, 806, c, 26, 900, DEEP))
    cx += w + 40
b.append(t(960, 898, "Same code runs on Vercel today and on AWS when we deploy", 28, 700, INK))
open(os.path.join(HERE, "scene_7_under_the_hood.html"), "w", encoding="utf-8").write(
    page("07 UNDER THE HOOD", "\n".join(b)))

# ---------- Scene 8: TECH THAT MATTERS ----------
cards = [
    ("React + Vite", "FRONTEND", "Ops dashboard and map UI"),
    ("GSAP ScrollTrigger", "FRONTEND", "Scroll-linked scene reveals"),
    ("Three.js", "FRONTEND", "3D factory visuals in browser"),
    ("FastAPI + Pydantic", "BACKEND", "Phones masked on write"),
    ("Mangum (Lambda adapter)", "BACKEND", "Same API code runs on Lambda"),
    ("Python 3.12", "BACKEND", "Matching: 0.8 confidence threshold"),
    ("pytest", "QUALITY", "State machine: 10 statuses"),
    ("Vercel", "HOSTING", "Site and API on one domain"),
    ("AWS SAM", "INFRA", "Ready-to-deploy template"),
]
b = [pill("08 TECH THAT MATTERS", 660)]
xs = [170, 710, 1250]; ys = [190, 450, 710]
for i, (name, tag, line) in enumerate(cards):
    x = xs[i % 3]; y = ys[i // 3]
    b.append(f'<rect x="{x}" y="{y}" width="500" height="230" rx="22" fill="#ffffff" stroke="{INK}" stroke-width="6"/>')
    b.append(f'<rect x="{x+24}" y="{y+22}" width="150" height="40" rx="20" fill="{LIGHT}" stroke="{INK}" stroke-width="3"/>')
    b.append(t(x + 99, y + 49, tag, 20, 900, DEEP))
    b.append(t(x + 28, y + 120, name, 29, 900, DEEP, "start"))
    b.append(f'<line x1="{x+28}" y1="{y+145}" x2="{x+472}" y2="{y+145}" stroke="{MID}" stroke-width="4" stroke-linecap="round"/>')
    b.append(f'<circle cx="{x+38}" cy="{y+186}" r="7" fill="{VIO}"/>')
    b.append(t(x + 56, y + 194, line, 24, 700, INK, "start"))
b.append(t(960, 1010, "Nine tools, each with one clear job", 30, 900, DEEP))
open(os.path.join(HERE, "scene_8_tech.html"), "w", encoding="utf-8").write(
    page("08 TECH THAT MATTERS", "\n".join(b)))

# ---------- Scene 9: DASHBOARDS AND NUMBERS ----------
tiles = [
    ("1616", "tests passing", "last full run, 1 skipped"),
    ("60", "factories", "and 35 suppliers"),
    ("200", "parts", "and 4,200 stock rows"),
    ("800", "requests", "and 1,823 offers"),
]
b = [pill("09 DASHBOARDS AND NUMBERS", 940)]
b.append(t(960, 200, "What we built, in numbers", 60, 900, DEEP))
for i, (num, lab, sub) in enumerate(tiles):
    x = 140 + i * 420
    y = 260
    b.append(f'<rect x="{x}" y="{y}" width="380" height="360" rx="30" fill="#ffffff" stroke="{INK}" stroke-width="8"/>')
    b.append(f'<rect x="{x+20}" y="{y+20}" width="340" height="12" rx="6" fill="{MID}"/>')
    b.append(t(x + 190, y + 190, num, 104, 900, VIO))
    b.append(t(x + 190, y + 250, lab, 32, 900, DEEP))
    b.append(t(x + 190, y + 300, sub, 24, 700, INK))
b.append(f'<rect x="300" y="680" width="1320" height="80" rx="40" fill="{DEEP}" stroke="{INK}" stroke-width="6"/>')
b.append(t(960, 732, "Ops dashboard and map: live from the API", 34, 900, "#ffffff"))
# cartoon factory character, bottom-left
b.append(f'<rect x="200" y="830" width="200" height="130" rx="10" fill="{MID}" stroke="{INK}" stroke-width="6"/>'
         f'<rect x="250" y="770" width="34" height="70" fill="{MID}" stroke="{INK}" stroke-width="6"/>'
         f'<rect x="270" y="700" width="22" height="20" fill="{VIO}" stroke="{INK}" stroke-width="4"/>'
         f'<circle cx="250" cy="880" r="7" fill="{INK}"/><circle cx="350" cy="880" r="7" fill="{INK}"/>'
         f'<path d="M262 918 Q300 940 338 918" fill="none" stroke="{INK}" stroke-width="5" stroke-linecap="round"/>')
b.append(f'<rect x="1480" y="960" width="320" height="60" rx="30" fill="{LIGHT}" stroke="{INK}" stroke-width="5"/>')
b.append(t(1640, 999, "Demo dataset", 26, 900, DEEP))
open(os.path.join(HERE, "scene_9_numbers.html"), "w", encoding="utf-8").write(
    page("09 DASHBOARDS AND NUMBERS", "\n".join(b)))
print("ok")
