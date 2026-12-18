"""Deterministic synthetic world for SpareSetu (contract section 6).

Everything is drawn from a single random.Random(SEED) instance, so the same
seed always produces identical output. All names, part descriptions and phone
numbers are synthetic. Phone numbers use the block 98555xxxxx, which is used
only for fake records here.
"""
from __future__ import annotations

import random
import unicodedata
from datetime import datetime, timedelta, timezone

SEED = 42
NOW = datetime(2026, 12, 18, 9, 0, 0, tzinfo=timezone.utc)

N_FACTORIES = 60
N_SUPPLIERS = 35
N_PARTS = 200
N_STOCK = 4200
N_REQUESTS = 800
N_WEB_REQUESTS = 300
N_DUPLICATES = 180
N_COUNTERFEIT = 4
N_UNREADABLE_DATES = 90  # stock rows whose observed/expiry text cannot be parsed as a date
SUPPLIER_KINDS = ["dealer"] * 14 + ["repair_shop"] * 11 + ["factory"] * 10  # sums to N_SUPPLIERS

CLUSTERS = [
    {"id": "C-001", "name": "MIDC Chakan", "city": "Pune", "lat": 18.7600, "lng": 73.8600},
    {"id": "C-002", "name": "MIDC Bhosari", "city": "Pune", "lat": 18.6400, "lng": 73.8400},
    {"id": "C-003", "name": "MIHAN Nagpur", "city": "Nagpur", "lat": 21.0600, "lng": 79.0600},
]

FACTORY_PREFIXES = ["Bhima", "Pravara", "Godavari", "Sahyadri", "Tapti", "Vindhya", "Narmada", "Konkan",
                    "Deccan", "Vidarbha", "Kaveri", "Meghdoot", "Yamuna", "Saptashringi", "Nilgiri",
                    "Wardha", "Tungabhadra", "Ashoka"]
FACTORY_SUFFIXES = ["Auto Components", "Precision Engineering", "Pumps and Motors", "Metal Fabricators",
                    "Castings Works", "Hydraulics", "Packaging Machines", "Plastics Moulding",
                    "Textile Machinery", "Gear Works", "Tool Room", "Conveyor Systems", "Steel Rolling",
                    "Pneumatics", "Food Machinery"]
NIC_CODES = ["25930", "28150", "27100", "28920", "29300", "29100", "25999", "24100", "22200", "28410"]

SUPPLIER_PREFIXES = ["Ashwini", "Kailas", "Triveni", "Sagar", "Jyoti", "Parvati", "Ratnagiri", "Ajanta",
                     "Vasudha", "Nandini", "Siddhi", "Shubham", "Mauli", "Vighnaharta", "Yashraj",
                     "Chaitanya", "Sanjivani", "Samarth", "Pranav", "Anand", "Hari Om", "Mahalaxmi"]
SUPPLIER_TAILS = {
    "dealer": ["Bearing House", "Belt Traders", "Industrial Stores", "Motion Supplies", "Fluid Power Traders"],
    "repair_shop": ["Motor Rewinding Works", "Gearbox Repair Centre", "Automation Service", "Pump Service Point"],
    "factory": ["Spares Unit", "Components Limited", "Engineering Stores"],
}

FAMILIES = {
    "bearing": {"en": "bearing", "abbr": "DGBB", "hi": "बेयरिंग", "mr": "बेअरिंग", "unit": "nos"},
    "belt": {"en": "v belt", "abbr": "VB", "hi": "वी बेल्ट", "mr": "व्ही बेल्ट", "unit": "nos"},
    "sensor": {"en": "proximity sensor", "abbr": "prox", "hi": "प्रॉक्सिमिटी सेंसर",
               "mr": "प्रॉक्सिमिटी सेन्सर", "unit": "pcs"},
    "valve": {"en": "solenoid valve", "abbr": "sol vlv", "hi": "सोलेनॉइड वाल्व", "mr": "सोलेनॉइड व्हॉल्व्ह",
              "unit": "nos"},
    "motor": {"en": "motor", "abbr": "mtr", "hi": "मोटर", "mr": "मोटार", "unit": "nos"},
    "gearbox": {"en": "gearbox", "abbr": "gbox", "hi": "गियरबॉक्स", "mr": "गिअरबॉक्स", "unit": "nos"},
    "seal": {"en": "seal", "abbr": "sl", "hi": "सील", "mr": "सील", "unit": "pcs"},
    "other": {"en": "spare", "abbr": "spr", "hi": "स्पेयर", "mr": "स्पेअर", "unit": "pcs"},
}

# (designation, bore, od, width) for deep groove ball bearings
DGBB = [
    ("6000", 10, 26, 8), ("6001", 12, 28, 8), ("6002", 15, 32, 9), ("6003", 17, 35, 10),
    ("6004", 20, 42, 12), ("6005", 25, 47, 12), ("6200", 10, 30, 9), ("6201", 12, 32, 10),
    ("6202", 15, 35, 11), ("6203", 17, 40, 12), ("6204", 20, 47, 14), ("6205", 25, 52, 15),
    ("6206", 30, 62, 16), ("6207", 35, 72, 17), ("6208", 40, 80, 18), ("6209", 45, 85, 19),
    ("6210", 50, 90, 20), ("6211", 55, 100, 21), ("6212", 60, 110, 22), ("6300", 10, 35, 11),
    ("6301", 12, 37, 12), ("6302", 15, 42, 13), ("6303", 17, 47, 14), ("6304", 20, 52, 15),
    ("6305", 25, 62, 17), ("6306", 30, 72, 19), ("6307", 35, 80, 21), ("6308", 40, 90, 23),
    ("6309", 45, 100, 25), ("6310", 50, 110, 27), ("6008", 40, 68, 15), ("6010", 50, 80, 16),
    ("6012", 60, 95, 18),
]
DGBB_DIM = {d: (b, o, w) for d, b, o, w in DGBB}
SEALED_DGBB = [("6205-2RS", "6205"), ("6204-2RS", "6204"), ("6206-2RS", "6206"), ("6305-2RS", "6305"),
               ("6306-2RS", "6306"), ("6207-2RS", "6207"), ("6203-2RS", "6203"), ("6202-2RS", "6202"),
               ("6205-ZZ", "6205"), ("6304-ZZ", "6304")]

BELT_SECTIONS = [("A", [660, 813, 1016, 1219, 1372]), ("B", [1016, 1346, 1651, 2032, 2540]),
                 ("SPZ", [1000, 1250, 1400, 1600, 1800, 2000]), ("SPA", [1000, 1250, 1600, 2000, 2240]),
                 ("SPB", [1400, 1800, 2240, 2800]), ("C", [1600, 2000, 2500, 3150])]

OCR_CONFUSE = {"0": "O", "1": "I", "5": "S", "8": "B", "6": "G", "2": "Z", "3": "8"}

SOURCE_WEIGHTS = [("app", 0.25), ("sheet", 0.45), ("sms", 0.20), ("photo", 0.10)]
BASE_CONF = {"app": 0.92, "sheet": 0.75, "sms": 0.65, "photo": 0.55}
STYLE_WEIGHTS = {
    "app": [("canonical", .35), ("en_pn", .30), ("pn_only", .10), ("hi_pn", .10), ("mr_pn", .10),
            ("spec_name", .05)],
    "sheet": [("abbr_pn", .25), ("en_pn", .20), ("pn_only", .15), ("pn_compact", .10), ("hi_pn", .07),
              ("mr_pn", .05), ("spec_name", .08), ("canonical", .10)],
    "sms": [("pn_only", .35), ("abbr_pn", .25), ("hi_pn", .20), ("pn_compact", .20)],
    "photo": [("pn_only", .40), ("en_pn", .30), ("canonical", .30)],
}
STATUS_WEIGHTS = [("closed", .65), ("delivered", .10), ("dispatched", .05), ("held", .05),
                  ("matched", .05), ("cancelled", .10)]
URGENCY_WEIGHTS = [("line_down", .50), ("critical", .30), ("planned", .20)]

JUNK_QUERIES = ["gear oil 90 EP", "hydraulic hose 1/2 inch", "air compressor filter", "wire rope 10 mm",
                "emergency light 12V", "grease EP2 5 kg", "cutting insert CNMG", "canteen tables"]
AMBIGUOUS_QUERIES = ["bearing", "belt", "sensor", "valve", "motor", "seal", "spare part"]


# ---------------------------------------------------------------- helpers

def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def mask_phone(phone: str) -> str:
    """Hide all but the last two digits (contract section 4)."""
    return "XXXXXXXX" + phone[-2:]


def _wchoice(rng: random.Random, pairs):
    total = sum(w for _, w in pairs)
    r = rng.random() * total
    acc = 0.0
    for val, w in pairs:
        acc += w
        if r < acc:
            return val
    return pairs[-1][0]


def _fmt(n) -> str:
    return str(n)


def _ocr(rng: random.Random, text: str):
    idxs = [i for i, ch in enumerate(text) if ch in OCR_CONFUSE]
    if not idxs:
        return text, False
    i = rng.choice(idxs)
    return text[:i] + OCR_CONFUSE[text[i]] + text[i + 1:], True


def _typo(rng: random.Random, text: str) -> str:
    idxs = [i for i in range(len(text) - 1)
            if text[i].isascii() and text[i].isalpha() and text[i + 1].isascii() and text[i + 1].isalpha()]
    if not idxs:
        return text
    i = rng.choice(idxs)
    return text[:i] + text[i + 1] + text[i] + text[i + 2:]


def _mangle_case(rng: random.Random, text: str) -> str:
    return rng.choice([text.lower(), text.upper(), text.title(), text.replace(" ", "  ", 1)])


# ---------------------------------------------------------------- catalogue

def _spec_phrase(part) -> str:
    s = part["spec"]
    cat = part["category"]
    if cat == "bearing" and "bore_mm" in s:
        bits = [f"bore {s['bore_mm']}"]
        if "od_mm" in s:
            bits.append(f"od {s['od_mm']}")
        if "width_mm" in s:
            bits.append(f"w {s['width_mm']}")
        return " ".join(bits)
    if cat == "belt" and "length_mm" in s:
        return f"{s['section']} {s['length_mm']}"
    if cat == "sensor" and "sensing_mm" in s:
        return f"{s['thread']} {s['sensing_mm']}mm {s['output']}"
    if cat == "motor" and "power_hp" in s:
        return f"{_fmt(s['power_hp'])}hp {s['poles']}p"
    if cat == "gearbox" and "ratio" in s:
        return f"1:{s['ratio']}"
    if cat == "seal" and "shaft_mm" in s:
        if "bore_mm" in s:
            return f"shaft {s['shaft_mm']} bore {s['bore_mm']} w {s['width_mm']}"
        return f"shaft {s['shaft_mm']}"
    if cat == "valve" and "ways" in s:
        return f"{s['ways']} {s['port']}"
    return ""


def _build_catalogue():
    raw = []  # (category, part_number, canonical_name, spec, en_override)

    for desig, bore, od, w in DGBB:
        raw.append(("bearing", desig, f"Deep groove ball bearing {desig}",
                    {"bore_mm": bore, "od_mm": od, "width_mm": w}, None))
    for pn, base in SEALED_DGBB:
        bore, od, w = DGBB_DIM[base]
        raw.append(("bearing", pn, f"Deep groove ball bearing {pn}",
                    {"bore_mm": bore, "od_mm": od, "width_mm": w, "shield": pn.split("-")[1]}, None))
    for pn, bore, od, w, name in [
        ("30205", 25, 52, 16.25, "Tapered roller bearing"),
        ("30206", 30, 62, 17.25, "Tapered roller bearing"),
        ("30207", 35, 72, 18.25, "Tapered roller bearing"),
        ("1205", 25, 52, 15, "Self aligning ball bearing"),
        ("UCP205", 25, None, None, "Pillow block bearing unit"),
        ("NU205", 25, 52, 15, "Cylindrical roller bearing"),
        ("7205", 25, 52, 15, "Angular contact bearing"),
    ]:
        spec = {k: v for k, v in {"bore_mm": bore, "od_mm": od, "width_mm": w}.items() if v is not None}
        raw.append(("bearing", pn, f"{name} {pn}", spec, None))

    for sec, lengths in BELT_SECTIONS:
        for length in lengths:
            raw.append(("belt", f"{sec}-{length}", f"V-belt {sec} section {length} mm",
                        {"section": sec, "length_mm": length}, None))
    raw.append(("belt", "HTD-8M-1200", "Timing belt HTD 8M 1200 mm",
                {"section": "HTD", "pitch": "8M", "length_mm": 1200}, "timing belt"))

    for thread, dist in [("M8", 2), ("M12", 4), ("M18", 8), ("M30", 15)]:
        for out in ("PNP", "NPN"):
            for contact in ("NO", "NC"):
                raw.append(("sensor", f"PROX-{thread}-{out}-{contact}-{dist}MM",
                            f"Proximity sensor {thread} {out} {contact} {dist} mm",
                            {"thread": thread, "sensing_mm": dist, "output": out, "contact": contact}, None))
    raw += [
        ("sensor", "PHOTO-DIFF-500MM", "Photoelectric sensor diffuse 500 mm",
         {"type": "diffuse", "range_mm": 500}, None),
        ("sensor", "PHOTO-THRU-10M", "Photoelectric sensor through-beam 10 m",
         {"type": "through_beam", "range_mm": 10000}, None),
        ("sensor", "PHOTO-RETRO-4M", "Photoelectric sensor retro-reflective 4 m",
         {"type": "retro", "range_mm": 4000}, None),
        ("sensor", "MAG-CYL-D-A93", "Cylinder magnetic reed switch D-A93",
         {"type": "reed_magnetic", "fits": "cylinder"}, "cylinder sensor"),
        ("sensor", "MAG-CYL-D-C73", "Cylinder magnetic reed switch D-C73",
         {"type": "reed_magnetic", "fits": "cylinder"}, "cylinder sensor"),
        ("sensor", "MAG-CYL-REED-M5", "Cylinder magnetic reed switch M5",
         {"type": "reed_magnetic", "fits": "cylinder", "thread": "M5"}, "cylinder sensor"),
        ("sensor", "CAP-M18-PNP-10MM", "Capacitive sensor M18 PNP 10 mm",
         {"thread": "M18", "sensing_mm": 10, "output": "PNP"}, "capacitive sensor"),
        ("sensor", "CAP-M30-PNP-15MM", "Capacitive sensor M30 PNP 15 mm",
         {"thread": "M30", "sensing_mm": 15, "output": "PNP"}, "capacitive sensor"),
        ("sensor", "CAP-M12-NPN-4MM", "Capacitive sensor M12 NPN 4 mm",
         {"thread": "M12", "sensing_mm": 4, "output": "NPN"}, "capacitive sensor"),
    ]

    for ways in ("3/2", "5/2"):
        for port in ("G1/8", "G1/4", "G3/8", "G1/2"):
            for volt in ("24VDC", "220VAC"):
                raw.append(("valve", f"SV-{ways}-{port}-{volt}", f"Solenoid valve {ways} {port} {volt}",
                            {"ways": ways, "port": port, "voltage": volt}, None))
    for port in ("G1/4", "G1/2"):
        for volt in ("24VDC", "220VAC", "110VAC"):
            raw.append(("valve", f"SV-2/2-NC-{port}-{volt}", f"Solenoid valve 2/2 NC {port} {volt}",
                        {"ways": "2/2", "port": port, "voltage": volt, "normal": "NC"}, None))
    for port in ("G1/4", "G3/8", "G1/2"):
        raw.append(("valve", f"SV-5/3-CC-{port}-24VDC", f"Solenoid valve 5/3 closed centre {port} 24VDC",
                    {"ways": "5/3", "port": port, "voltage": "24VDC"}, None))

    for hp in (0.5, 1, 2, 3, 5, 7.5, 10):
        for poles in (2, 4):
            raw.append(("motor", f"IM-{_fmt(hp)}HP-{poles}P", f"Three phase motor {_fmt(hp)} HP {poles} pole",
                        {"power_hp": hp, "poles": poles, "phase": 3}, "motor"))
    for hp in (0.25, 0.5, 1, 2):
        raw.append(("motor", f"SPM-{_fmt(hp)}HP-2P", f"Single phase motor {_fmt(hp)} HP 2 pole",
                    {"power_hp": hp, "poles": 2, "phase": 1}, "motor"))
    for w in (400, 750):
        raw.append(("motor", f"SRV-{w}W", f"Servo motor {w} W", {"power_w": w}, "servo motor"))

    for ratio in (10, 20, 40, 60):
        for frame in (100, 150):
            raw.append(("gearbox", f"GB-HX-{frame}-1:{ratio}", f"Helical gear reducer 1:{ratio} frame {frame}",
                        {"ratio": ratio, "frame_mm": frame}, None))
    for ratio in (10, 20, 30, 40, 60):
        raw.append(("gearbox", f"GB-WM-40-1:{ratio}", f"Worm gear reducer 1:{ratio} frame 40",
                    {"ratio": ratio, "frame_mm": 40}, None))
    for ratio in (5, 10):
        raw.append(("gearbox", f"GB-PL-1:{ratio}", f"Planetary gearbox 1:{ratio}", {"ratio": ratio}, None))

    for shaft, bore, width in [(20, 35, 7), (25, 40, 7), (25, 47, 7), (30, 47, 7), (30, 52, 7), (35, 52, 7),
                               (35, 62, 8), (40, 62, 8), (40, 68, 8), (50, 72, 8), (50, 80, 10), (60, 85, 10)]:
        raw.append(("seal", f"TC-{shaft}X{bore}X{width}", f"Oil seal TC {shaft} x {bore} x {width}",
                    {"shaft_mm": shaft, "bore_mm": bore, "width_mm": width}, "oil seal"))
    for idm, cs in [(25, "2.5"), (30, "3"), (40, "3"), (50, "3.5"), (60, "4"), (80, "5"), (100, "5"), (20, "2")]:
        raw.append(("seal", f"OR-{idm}X{cs}", f"O-ring {idm} x {cs}", {"id_mm": idm, "cs_mm": float(cs)}, "o-ring"))
    for d in (25, 32, 40, 50):
        raw.append(("seal", f"MS-{d}", f"Mechanical seal {d} mm", {"shaft_mm": d}, "mechanical seal"))
    raw.append(("seal", "LSK-40", "Lip seal kit 40 mm", {"shaft_mm": 40}, "lip seal kit"))

    raw += [
        ("other", "CPL-ALU-25", "Flexible coupling aluminium 25 mm", {"bore_mm": 25}, "flexible coupling"),
        ("other", "CPL-JAW-30", "Jaw coupling 30 mm", {"bore_mm": 30}, "jaw coupling"),
        ("other", "FUSE-10A-GG", "Fuse 10 A gG", {"rating_a": 10}, "fuse"),
        ("other", "CONT-9A-24DC", "Contactor 9 A 24 VDC coil", {"rating_a": 9, "coil_v": 24}, "contactor"),
        ("other", "GAUGE-0-10BAR", "Pressure gauge 0 to 10 bar", {"range_bar": 10}, "pressure gauge"),
        ("other", "TMR-RLY-24DC", "Timer relay 24 VDC", {"coil_v": 24}, "timer relay"),
        ("other", "FRL-G1/4", "FRL unit G1/4", {"port": "G1/4"}, "FRL unit"),
        ("other", "PULLEY-HTD-8M-30T", "Timing pulley HTD 8M 30 teeth", {"teeth": 30}, "timing pulley"),
        ("other", "CHAIN-08B-1M", "Roller chain 08B 1 m", {"pitch": "08B", "length_m": 1}, "roller chain"),
        ("other", "OLR-4A", "Thermal overload relay 4 A", {"range_a": 4}, "overload relay"),
    ]
    return raw


def _aliases(cat: str, pn: str, en: str):
    fam = FAMILIES[cat]
    cands = [f"{en} {pn}", pn.replace("-", " ").lower(), f"{fam['hi']} {pn}", f"{fam['mr']} {pn}"]
    if cat != "other":
        cands.append(f"{fam['abbr']} {pn}")
    out = []
    for c in cands:
        if c not in out:
            out.append(c)
    return out


def build_parts():
    parts = []
    for i, (cat, pn, canonical, spec, en_override) in enumerate(_build_catalogue(), start=1):
        en = en_override or FAMILIES[cat]["en"]
        parts.append({
            "id": f"P-{i:03d}",
            "canonical_name": canonical,
            "category": cat,
            "part_number": pn,
            "aliases": _aliases(cat, pn, en),
            "spec": spec,
            "unit": FAMILIES[cat]["unit"],
            "en_name": en,
        })
    assert len(parts) == N_PARTS, len(parts)
    return parts


# ---------------------------------------------------------------- world

def build_world(rng: random.Random):
    clusters = [dict(c) for c in CLUSTERS]
    combos = [(p, s) for p in FACTORY_PREFIXES for s in FACTORY_SUFFIXES]
    chosen = rng.sample(combos, N_FACTORIES)
    factories = []
    for i, (p, s) in enumerate(chosen, start=1):
        cl = clusters[(i - 1) % 3]
        factories.append({
            "id": f"F-{i:03d}",
            "name": f"{p} {s}",
            "cluster_id": cl["id"],
            "lat": round(cl["lat"] + rng.uniform(-0.025, 0.025), 5),
            "lng": round(cl["lng"] + rng.uniform(-0.025, 0.025), 5),
            "nic_code": rng.choice(NIC_CODES),
            "contact_phone": f"98555" + "1" + f"{i:04d}",
            "downtime_cost_per_hour_inr": rng.randrange(25000, 600001, 1000),
            "consent_given": True,
            "synthetic": True,
        })

    kinds = list(SUPPLIER_KINDS)
    rng.shuffle(kinds)
    sup_combos = [(p, t) for p in SUPPLIER_PREFIXES for k in SUPPLIER_TAILS for t in SUPPLIER_TAILS[k]]
    sup_names = rng.sample(sup_combos, N_SUPPLIERS)
    counterfeit_idx = set(rng.sample(range(N_SUPPLIERS), N_COUNTERFEIT))
    suppliers = []
    for i in range(1, N_SUPPLIERS + 1):
        kind = kinds[i - 1]
        # keep the tail consistent with the kind
        p, _ = sup_names[i - 1]
        tail = rng.choice(SUPPLIER_TAILS[kind])
        cl = clusters[(i - 1) % 3]
        counterfeit = (i - 1) in counterfeit_idx
        if counterfeit:
            reliability = round(rng.uniform(0.15, 0.40), 2)
            verified = False
        else:
            reliability = round(rng.uniform(0.55, 0.98), 2)
            verified = rng.random() < 0.8
        dispatch = {"dealer": (4, 24), "repair_shop": (2, 12), "factory": (6, 48)}[kind]
        suppliers.append({
            "id": f"S-{i:03d}",
            "name": f"{p} {tail}",
            "kind": kind,
            "cluster_id": cl["id"],
            "lat": round(cl["lat"] + rng.uniform(-0.03, 0.03), 5),
            "lng": round(cl["lng"] + rng.uniform(-0.03, 0.03), 5),
            "verified": verified,
            "reliability_score": reliability,
            "avg_dispatch_hours": rng.randint(*dispatch),
            "contact_phone": f"98555" + "2" + f"{i:04d}",
            "counterfeit_flagged": counterfeit,
            "synthetic": True,
        })
    parts = build_parts()
    return {"clusters": clusters, "factories": factories, "suppliers": suppliers, "parts": parts}


# ---------------------------------------------------------------- stock

def _qty(rng: random.Random, part):
    unit = FAMILIES[part["category"]]["unit"]
    r = rng.random()
    if r < 0.04:
        return {"qty": None, "qty_raw": "", "unit_raw": "", "outcome": "needs_qty_confirmation",
                "qty_norm": None, "tags": ["blank_qty"]}
    if r < 0.07:
        a = rng.randint(2, 20)
        b = a + rng.randint(1, 3)
        return {"qty": None, "qty_raw": f"{a}-{b}", "unit_raw": unit, "outcome": "needs_qty_confirmation",
                "qty_norm": None, "tags": ["range_qty"]}
    if r < 0.075:
        return {"qty": 0, "qty_raw": "0", "unit_raw": unit, "outcome": "out_of_stock", "qty_norm": 0,
                "tags": ["zero_qty"]}
    if r < 0.08:
        return {"qty": None, "qty_raw": "-3", "unit_raw": unit, "outcome": "needs_qty_confirmation",
                "qty_norm": None, "tags": ["negative_qty"]}
    if r < 0.10:
        n = rng.choice([2, 4, 6])
        return {"qty": n, "qty_raw": f"{n} pair", "unit_raw": "pair", "outcome": "needs_unit_confirmation",
                "qty_norm": None, "tags": ["unit_mixup"]}
    if r < 0.115:
        return {"qty": 12, "qty_raw": "1 doz", "unit_raw": "nos", "outcome": "match", "qty_norm": 12,
                "tags": ["unit_mixup"]}
    if r < 0.13:
        return {"qty": 10, "qty_raw": "1 box of 10", "unit_raw": "box", "outcome": "match", "qty_norm": 10,
                "tags": ["unit_mixup"]}
    n = rng.randint(1, 60)
    fmt = rng.choice([str(n), f"{n} {unit}", f"{n}{unit[:2]}", f"x{n}", f"{n} avl"])
    return {"qty": n, "qty_raw": fmt, "unit_raw": unit, "outcome": "match", "qty_norm": n, "tags": []}


def _name_variants(part):
    fam = FAMILIES[part["category"]]
    en = part["en_name"]
    pn = part["part_number"]
    return {
        "canonical": part["canonical_name"],
        "en_pn": f"{en} {pn}",
        "pn_only": pn.replace("-", " ").lower(),
        "pn_compact": pn.replace("-", ""),
        "abbr_pn": f"{fam['abbr']} {pn}",
        "hi_pn": f"{fam['hi']} {pn}",
        "mr_pn": f"{fam['mr']} {pn}",
        "spec_name": f"{en} {_spec_phrase(part)}".strip(),
    }


def build_stock(rng: random.Random, world):
    parts = world["parts"]
    suppliers = world["suppliers"]
    bores = sorted({p["spec"]["bore_mm"] for p in parts
                    if p["category"] == "bearing" and "bore_mm" in p["spec"]})

    items = []  # dicts: {"row": {...}, "truth": {...}, "orig": None|item}
    n_base = N_STOCK - N_DUPLICATES
    unreadable_idx = set(rng.sample(range(n_base), N_UNREADABLE_DATES))
    for i in range(n_base):
        part = rng.choice(parts)
        # every supplier gets at least one listing (the first pass is round-robin), the rest are random
        sup = suppliers[i] if i < len(suppliers) else rng.choice(suppliers)
        src = _wchoice(rng, SOURCE_WEIGHTS)
        style = _wchoice(rng, STYLE_WEIGHTS[src])
        variants = _name_variants(part)
        raw_name = variants[style]
        pn = part["part_number"]
        tags = []
        if style == "en_pn" and rng.random() < 0.12:
            raw_name = _typo(rng, raw_name)
            tags.append("typo")
        if rng.random() < 0.10:
            raw_name = _mangle_case(rng, raw_name)
            tags.append("case_noise")
        if src == "sheet" and rng.random() < 0.03:
            raw_name = f"{raw_name} (ledger p.{rng.randint(1, 240)} r.{rng.randint(1, 30)})"
            tags.append("paper_ledger")

        r = rng.random()
        if r < 0.65:
            pn_raw = pn
        elif r < 0.85:
            pn_raw = ""
        else:
            pn_raw = pn.replace("-", " ")

        ocr = False
        if rng.random() < 0.02:
            target = pn_raw or pn
            corrupted, ok = _ocr(rng, target)
            if ok:
                if pn in raw_name:
                    raw_name = raw_name.replace(pn, corrupted)
                pn_raw = corrupted
                ocr = True
                tags.append("ocr_digit")

        spec_mismatch = False
        spec_raw = _spec_phrase(part) if rng.random() < 0.5 else ""
        if part["category"] == "bearing" and "bore_mm" in part["spec"] and rng.random() < 0.03:
            wrong = rng.choice([b for b in bores if b != part["spec"]["bore_mm"]])
            spec_raw = f"bore {wrong}"
            spec_mismatch = True
            tags.append("wrong_bore")

        q = _qty(rng, part)
        tags += q["tags"]
        if q["outcome"] == "needs_unit_confirmation":
            tags.append("unit_conflict")

        if rng.random() < 0.12:
            observed = NOW - timedelta(days=rng.randint(60, 400), minutes=rng.randint(0, 1400))
            expires = observed + timedelta(days=30)
        else:
            observed = NOW - timedelta(days=rng.randint(0, 40), minutes=rng.randint(0, 1400))
            expires = observed + timedelta(days=rng.choice([45, 60]))
        unreadable = i in unreadable_idx
        if unreadable:
            # The timestamps are kept as the raw text the supplier typed; the parsed fields are null.
            date_raw = _unreadable_date_text(rng, observed)
            observed_field, expires_field = None, None
            tags.append("unreadable_date")
            stale = False
        else:
            date_raw = None
            observed_field, expires_field = iso(observed), iso(expires)
            stale = expires < NOW
        if stale:
            tags.append("stale")

        conf = BASE_CONF[src] + rng.uniform(-0.12, 0.12)
        if sup["counterfeit_flagged"]:
            conf *= 0.5
        if ocr:
            conf -= 0.1
        conf = round(min(max(conf, 0.0), 1.0), 2)

        if sup["counterfeit_flagged"]:
            tags.append("counterfeit_supplier")
        outcome = _final_outcome(sup["counterfeit_flagged"], stale, False, spec_mismatch,
                                 q["outcome"], unreadable=unreadable)
        row = {
            "supplier_id": sup["id"],
            "raw_name": raw_name,
            "part_id": None,
            "part_number_raw": pn_raw,
            "spec_raw": spec_raw,
            "qty": q["qty"],
            "qty_raw": q["qty_raw"],
            "unit_raw": q["unit_raw"],
            "source": src,
            "observed_at": observed_field,
            "expires_at": expires_field,
            "confidence": conf,
        }
        if date_raw is not None:
            row["date_raw"] = date_raw
        items.append({
            "row": row,
            "truth": {
                "intended_part_id": part["id"],
                "true_part_id": None if spec_mismatch else part["id"],
                "expected_outcome": outcome,
                "qty_normalized": q["qty_norm"],
                "duplicate_of": None,
                "ocr_corrupted": ocr,
                "stale": stale,
                "counterfeit_risk": sup["counterfeit_flagged"],
                "spec_mismatch": spec_mismatch,
                "tags": tags,
            },
            "orig": None,
        })

    matchable = [it for it in items if it["truth"]["expected_outcome"] == "match"]
    dups = []
    for _ in range(N_DUPLICATES):
        orig = rng.choice(matchable)
        row = dict(orig["row"])
        truth = dict(orig["truth"])
        truth["expected_outcome"] = "duplicate"
        truth["tags"] = list(truth["tags"]) + ["duplicate"]
        dups.append({"row": row, "truth": truth, "orig": orig})

    allitems = items + dups
    rng.shuffle(allitems)
    stock, truth_map = [], {}
    for idx, it in enumerate(allitems, start=1):
        sid = f"ST-{idx:05d}"
        it["id"] = sid
    for it in allitems:
        if it["orig"] is not None:
            it["truth"]["duplicate_of"] = it["orig"]["id"]
        stock.append({"id": it["id"], **it["row"]})
        truth_map[it["id"]] = it["truth"]
    return stock, truth_map


def _unreadable_date_text(rng: random.Random, observed: datetime) -> str:
    """Date text a supplier might type that no parser can read (wrong day, month, or junk)."""
    d = observed.astimezone(timezone.utc)
    day, month, year = d.day, d.month, d.year
    return rng.choice([
        f"{day + 20:02d}/{month:02d}/{year % 100:02d}",        # day out of range
        f"{day:02d}/{month + 9:02d}/{year}",                    # month out of range
        f"{day:02d}-{month:02d}-{year % 100:02d} morning",      # trailing words
        f"{day:02d} {month:02d} {year} ??",
        "next week",
        "31/02/2026",                                           # impossible calendar date
    ])


def _final_outcome(counterfeit, stale, dup, spec_mismatch, qty_outcome, unreadable=False):
    if counterfeit:
        return "quarantine"
    if unreadable:
        return "needs_date_confirmation"
    if stale:
        return "stale"
    if dup:
        return "duplicate"
    if spec_mismatch:
        return "spec_mismatch"
    return qty_outcome


# ---------------------------------------------------------------- requests

def _factory_query(rng: random.Random, part) -> str:
    """What a factory types. Every option carries the English family word (bearing, valve, ...) so that
    free-text category keyword rules can classify the request; the Hindi, Marathi and abbreviation forms
    are mixed in on top of that, as in real factory requests."""
    fam = FAMILIES[part["category"]]
    en = part["en_name"]
    pn = part["part_number"]
    canonical = part["canonical_name"]
    if en.lower() not in canonical.lower():
        canonical = f"{en} {canonical}"
    opts = [f"{en} {pn}", pn, f"{fam['hi']} {pn} चाहिए", f"{en} {fam['mr']} {pn} पाहिजे",
            f"need {en} {fam['abbr']} {pn} urgent", f"{en} {pn.replace('-', ' ').lower()}",
            canonical.lower()]
    q = rng.choice(opts)
    if rng.random() < 0.10:
        q = _typo(rng, q)
    return q


_HISTORY_ACTOR = {
    ("open", "matched"): "system", ("matched", "held"): "system", ("held", "matched"): "system",
    ("held", "accepted"): "supplier", ("accepted", "dispatched"): "supplier",
    ("dispatched", "delivered"): "factory", ("delivered", "closed"): "system",
    ("matched", "cancelled"): "factory", ("open", "no_match"): "system",
}
_HISTORY_NOTE = {
    ("open", "matched"): "supplier shortlisted from stock",
    ("matched", "held"): "supplier put a 30 minute hold",
    ("held", "matched"): "hold expired, next supplier offered",
    ("held", "accepted"): "supplier accepted",
    ("accepted", "dispatched"): "dispatched with courier",
    ("dispatched", "delivered"): "delivery confirmed at factory gate",
    ("delivered", "closed"): "invoice and GRN closed",
    ("matched", "cancelled"): "line recovered, request cancelled",
    ("open", "no_match"): "no supplier within radius",
}


def _steps(status: str, reassigned: bool):
    if status == "open":
        return []
    if status == "no_match":
        return [("open", "no_match")]
    if status == "cancelled":
        return [("open", "matched"), ("matched", "cancelled")]
    if status == "matched":
        return [("open", "matched")]
    steps = [("open", "matched"), ("matched", "held")]
    if status == "held":
        return steps
    if reassigned:
        steps += [("held", "matched"), ("matched", "held")]
    steps += [("held", "accepted"), ("accepted", "dispatched")]
    if status == "dispatched":
        return steps
    steps += [("dispatched", "delivered")]
    if status == "delivered":
        return steps
    steps += [("delivered", "closed")]
    return steps


def build_requests(rng: random.Random, world, stock, truth_map):
    factories = world["factories"]
    parts = world["parts"]
    cands = {}
    for r in stock:
        t = truth_map[r["id"]]
        if t["expected_outcome"] == "match" and t["true_part_id"]:
            cands.setdefault(t["true_part_id"], []).append(r)

    reqs = []
    order = list(factories)
    rng.shuffle(order)
    for i in range(1, N_REQUESTS + 1):
        # cycle through a shuffled factory list so every factory raises requests, including the web snapshot
        fac = order[(i - 1) % len(order)]
        urgency = _wchoice(rng, URGENCY_WEIGHTS)
        roll = rng.random()
        part_id = None
        if roll < 0.08:
            query, kind = rng.choice(JUNK_QUERIES), "junk"
        elif roll < 0.12:
            query, kind = rng.choice(AMBIGUOUS_QUERIES), "ambiguous"
        else:
            part = rng.choice(parts)
            query, kind = _factory_query(rng, part), "part"
            part_id = part["id"]

        status = "open"
        sup_id = None
        expected_outcome = "needs_clarification"
        expected_part = None
        reassigned = False
        if kind == "junk":
            status = "no_match"
            expected_outcome = "no_match"
        elif kind == "part":
            if part_id not in cands:
                status = "no_match"
                expected_outcome = "no_match"
                expected_part = part_id
            else:
                status = _wchoice(rng, STATUS_WEIGHTS)
                expected_outcome = "matched"
                expected_part = part_id
                sup_id = rng.choice(cands[part_id])["supplier_id"]
                reassigned = status == "closed" and rng.random() < 0.2

        recent = status in ("held", "matched", "dispatched")
        if recent:
            created = NOW - timedelta(minutes=rng.randint(5, 600))
            gap = (1, 5)
        else:
            created = NOW - timedelta(minutes=rng.randint(10, 90 * 24 * 60))
            gap = (3, 240)

        history = [{"at": iso(created), "from": None, "to": "open",
                    "actor": f"factory:{fac['id']}", "note": "request created"}]
        t = created
        hold = None
        for frm, to in _steps(status, reassigned):
            t = min(t + timedelta(minutes=rng.randint(*gap)), NOW)
            if to == "held":
                hold = t + timedelta(minutes=30)
            elif frm == "held":
                hold = None
            if (frm, to) in ((("matched", "cancelled"), )):
                actor = f"factory:{fac['id']}"
            else:
                actor = _HISTORY_ACTOR[(frm, to)]
                if actor == "supplier":
                    actor = f"supplier:{sup_id}"
                elif actor == "factory":
                    actor = f"factory:{fac['id']}"
            history.append({"at": iso(t), "from": frm, "to": to, "actor": actor,
                            "note": _HISTORY_NOTE[(frm, to)]})
        if status != "held":
            hold = None if status != "held" else hold
        else:
            hold = hold

        reqs.append({
            "id": f"R-{i:04d}",
            "factory_id": fac["id"],
            "part_query": query,
            "part_id": expected_part if expected_outcome != "needs_clarification" else None,
            "qty_needed": rng.randint(1, 10),
            "urgency": urgency,
            "status": status,
            "created_at": iso(created),
            "updated_at": iso(t),
            "idempotency_key": f"idem-{rng.getrandbits(64):016x}",
            "hold_expires_at": iso(hold) if (hold and status == "held") else None,
            "assigned_supplier_id": sup_id if status not in ("open", "no_match") else None,
            "history": history,
            "downtime_hours_at_request": round(rng.uniform(0.5, 120.0), 1),
            "expected_part_id": expected_part,
            "expected_outcome": expected_outcome,
        })
    return reqs


# ---------------------------------------------------------------- edge cases

def build_edge_cases(world, stock, truth_map):
    parts = world["parts"]
    P = {p["part_number"]: p["id"] for p in parts}
    suppliers = world["suppliers"]
    cf = next(s for s in suppliers if s["counterfeit_flagged"])
    ok_sup = next(s for s in suppliers if not s["counterfeit_flagged"])
    near = world["factories"][0]
    cases = []

    def add(category, inp, expected, reason):
        cases.append({"id": f"EC-{len(cases) + 1:03d}", "category": category, "input": inp,
                      "expected": expected, "reason": reason})

    def m(pn):
        return {"outcome": "match", "part_id": P[pn]}

    NM = {"outcome": "no_match", "part_id": None}
    NC = {"outcome": "needs_clarification", "part_id": None}
    REJ = lambda field, code="validation_error": {"outcome": "rejected", "http_status": 400,
                                                   "code": code, "fields": [field]}

    # --- part matching (free text) ---
    add("match_exact", {"text": "6205-2RS"}, m("6205-2RS"), "exact part number with suffix")
    add("match_normalisation", {"text": "6205 2rs"}, m("6205-2RS"), "lower case and hyphen removed")
    add("match_normalisation", {"text": "62052RS"}, m("6205-2RS"),
        "digits and letters joined; must not be read as the number 62052")
    add("match_open_vs_sealed", {"text": "6205"}, m("6205"),
        "bare designation means the open bearing; sealed variant is a lower scored alternative")
    add("match_open_vs_sealed", {"text": "6205 2RS"}, m("6205-2RS"), "explicit shield suffix selects sealed part")
    add("match_ambiguous", {"text": "bearing"}, NC, "category word alone cannot identify a part")
    add("match_ambiguous", {"text": "gearbox 1:20"}, NC,
        "three gearboxes share ratio 1:20 (two frames and worm type)")
    add("match_hindi", {"text": "बेयरिंग 6205"}, m("6205"), "Hindi family name plus designation")
    add("match_marathi", {"text": "बेअरिंग 6205-2RS"}, m("6205-2RS"), "Marathi family name plus sealed designation")
    add("match_hindi_belt", {"text": "वी बेल्ट A-1016"}, m("A-1016"), "Hindi V-belt name with section and length")
    add("match_marathi_motor", {"text": "मोटार IM-1HP-4P"}, m("IM-1HP-4P"), "Marathi motor name with part number")
    add("match_typo", {"text": "bearng 6205"}, m("6205"), "dropped letter in family name")
    add("match_typo", {"text": "solenod valve 5/2 G1/4 24VDC"}, m("SV-5/2-G1/4-24VDC"),
        "dropped letter in valve name with full spec")
    add("match_spec_mismatch", {"text": "bearing 6205 bore 30"}, {"outcome": "spec_mismatch", "part_id": None},
        "bore 30 contradicts 6205 (bore 25); must not silently pick 6206")
    add("match_ocr_digit", {"text": "62O5-2RS"}, m("6205-2RS"), "letter O read for digit 0 by OCR; corrected")
    add("match_ocr_digit", {"text": "6Z05 2R5"}, m("6205-2RS"), "two OCR confusions (Z for 2, 5 for S)")
    add("no_match", {"text": "gear oil 90 EP"}, NM, "consumable that is not in the catalogue")
    add("no_match", {"text": "hydraulic hose 1/2 inch"}, NM, "not in catalogue")
    add("empty_input", {"text": ""}, REJ("text"), "empty text")
    add("empty_input", {"text": "   "}, REJ("text"), "whitespace only")
    add("too_long", {"text": "bearing " * 100}, REJ("text"), "800 characters exceeds the 200 character limit")
    add("injection", {"text": "<script>alert(1)</script> 6205"}, m("6205"),
        "markup stripped and not executed; designation still matched")
    add("injection", {"text": "'; DROP TABLE parts; --"}, NM,
        "SQL-like text is treated as plain text and matches nothing")
    add("emoji", {"text": "🔩 bearing 6205"}, m("6205"), "emoji ignored during matching")
    add("unicode_nfd", {"text": unicodedata.normalize("NFD", "बेयरिंग 6205")}, m("6205"),
        "decomposed Devanagari (NFD) must match composed form")
    add("devanagari_digits", {"text": "बेयरिंग ६२०५"}, m("6205"), "Devanagari digits normalised to ASCII")
    add("hinglish_qty", {"text": "6205 bearing chahiye 2 pcs"}, m("6205"),
        "Hinglish request; quantity 2 is extracted as qty_needed, not part of the name")
    add("unicode_multiply", {"text": "V-belt A-1016 ×2"}, m("A-1016"), "multiplication sign treated as quantity marker")
    add("pii_phone", {"text": "call 9855512345 bearing 6205"}, REJ("text", "pii_detected"),
        "phone number in free text is rejected")
    add("pii_aadhaar", {"text": "1234 5678 9012 bearing"}, REJ("text", "pii_detected"),
        "12 digit Aadhaar-shaped number is rejected")
    add("pii_pan", {"text": "ABCDE1234F"}, REJ("text", "pii_detected"), "PAN-shaped identifier is rejected")
    add("pii_bank", {"text": "account 123456789012345 6205"}, REJ("text", "pii_detected"),
        "15 digit bank account number is rejected")
    add("match_sensor", {"text": "M18 proximity PNP NO 8mm"}, m("PROX-M18-PNP-NO-8MM"), "sensor spec in free text")
    add("match_motor", {"text": "motor 1HP 4 pole"}, m("IM-1HP-4P"), "motor power and poles")
    add("match_valve", {"text": "solenoid 5/2 G1/4 24V"}, m("SV-5/2-G1/4-24VDC"), "24V treated as 24VDC")
    add("match_seal", {"text": "TC 25x40x7 oil seal"}, m("TC-25X40X7"), "oil seal dimensions in x notation")

    # --- request validation ---
    add("request_qty_zero", {"text": "6205 bearing", "qty_needed": 0}, REJ("qty_needed"),
        "quantity must be at least 1")
    add("request_qty_absurd", {"text": "6205", "qty_needed": 100000}, REJ("qty_needed"),
        "quantity above the per request maximum of 1000 is rejected")

    # --- stock rows ---
    add("stock_range", {"raw_name": "6205 2RS", "qty_raw": "5-6", "source": "sheet"},
        {"outcome": "needs_qty_confirmation", "qty": None}, "range cannot be turned into a single quantity")
    add("stock_blank_qty", {"raw_name": "6205 2RS", "qty_raw": "", "source": "sheet"},
        {"outcome": "needs_qty_confirmation", "qty": None}, "blank quantity is unknown, not zero")
    add("stock_unit_mixup", {"raw_name": "6205 2RS", "qty_raw": "2 pair", "source": "sheet"},
        {"outcome": "needs_unit_confirmation", "qty": 2, "unit": "pair"},
        "pair and nos are not interchangeable for bearings; do not convert silently")
    add("stock_dozen", {"raw_name": "A-1016 v belt", "qty_raw": "1 doz"}, {"outcome": "match", "qty": 12},
        "dozen converts to 12 nos")
    add("stock_box", {"raw_name": "6205 2RS", "qty_raw": "1 box of 10"}, {"outcome": "match", "qty": 10},
        "box of 10 converts to 10 nos")
    add("stock_thousands", {"raw_name": "chain 08B 1m", "qty_raw": "1,200"}, {"outcome": "match", "qty": 1200},
        "comma as thousands separator")
    add("stock_negative", {"raw_name": "6205 2RS", "qty_raw": "-3"},
        {"outcome": "needs_qty_confirmation", "qty": None}, "negative stock is invalid and is not stored as -3")
    add("stock_zero", {"raw_name": "6205 2RS", "qty_raw": "0"}, {"outcome": "out_of_stock", "qty": 0},
        "zero is recorded but never offered")
    add("stock_approx", {"raw_name": "6205 2RS", "qty_raw": "~5"}, {"outcome": "match", "qty": 5,
                                                                  "confidence_penalty": True},
        "approximate quantity accepted with lower confidence")
    add("stock_lower_bound", {"raw_name": "6205 2RS", "qty_raw": "10+"},
        {"outcome": "needs_qty_confirmation", "qty": None}, "open ended quantity needs confirmation")
    add("stock_words", {"raw_name": "6205 2RS", "qty_raw": "four"},
        {"outcome": "needs_qty_confirmation", "qty": None}, "quantity written as a word is not parsed")
    add("stock_devanagari_digit", {"raw_name": "6205 2RS", "qty_raw": "४"}, {"outcome": "match", "qty": 4},
        "Devanagari digit 4")
    add("stock_stale", {"raw_name": "6205 2RS", "qty_raw": "4", "expires_at": "2025-01-31T00:00:00Z"},
        {"outcome": "stale"}, "listing expired before today; excluded from offers")
    add("stock_bad_dates", {"raw_name": "6205 2RS", "observed_at": "2026-12-01T00:00:00Z",
                            "expires_at": "2026-11-01T00:00:00Z"}, REJ("expires_at", "invalid_dates"),
        "expiry before observation")
    add("stock_future_observed", {"raw_name": "6205 2RS", "observed_at": "2027-02-01T00:00:00Z"},
        REJ("observed_at", "invalid_dates"), "observation time in the future")
    add("stock_duplicate", {"description": "two identical rows: same supplier, name, qty and time"},
        {"outcome": "duplicate"}, "second copy is flagged as duplicate, quantity counted once")
    add("stock_counterfeit_supplier", {"supplier_id": cf["id"], "raw_name": "6205 2RS", "qty_raw": "4"},
        {"outcome": "quarantine"}, "supplier flagged for counterfeit risk; listing is quarantined")
    add("stock_spec_mismatch", {"raw_name": "6205 2RS", "spec_raw": "bore 30 od 62 w 16"},
        {"outcome": "spec_mismatch", "part_id": None},
        "spec describes a 30 mm bore but name says 6205 (25 mm bore)")
    add("stock_sms", {"raw_name": "6205 2rs 4 pc avl", "source": "sms"},
        {"outcome": "match", "part_id": P["6205-2RS"], "qty": 4}, "SMS shorthand")
    add("stock_photo_ocr", {"raw_name": "6205 2R5", "source": "photo", "qty_raw": "3"},
        {"outcome": "match", "part_id": P["6205-2RS"], "qty": 3}, "photo OCR error S read as 5")
    add("stock_ledger", {"raw_name": "6205 2RS (ledger p.12 r.7)", "qty_raw": "4 nos"},
        {"outcome": "match", "part_id": P["6205-2RS"], "qty": 4}, "paper ledger reference is stripped")
    add("stock_blank_row", {}, REJ("raw_name", "empty_row"), "completely blank row")
    add("stock_no_name", {"raw_name": "", "part_number_raw": "", "qty_raw": "4"}, REJ("raw_name", "empty_row"),
        "quantity without any name or part number")
    add("stock_long_name", {"raw_name": "x" * 600}, REJ("raw_name"), "name longer than 200 characters")
    add("stock_conflict_same_supplier", {"description": "same supplier, same part, qty 4 and qty 9 at same time"},
        {"outcome": "needs_review"}, "conflicting quantities from one supplier are not silently merged")

    # --- API behaviour ---
    add("api_idempotency_missing", {"method": "POST", "path": "/api/v1/requests", "headers": {}},
        REJ("Idempotency-Key", "missing_idempotency_key"), "POST /requests needs Idempotency-Key")
    add("api_idempotency_replay", {"method": "POST", "headers": {"Idempotency-Key": "same"}, "times": 2},
        {"outcome": "ok", "http_status": 200, "same_request_id": True},
        "replay with same key returns the original request, never a duplicate")
    add("api_idempotency_conflict", {"method": "POST", "headers": {"Idempotency-Key": "same"},
                                     "body_changed": True}, {"http_status": 409, "code": "idempotency_conflict"},
        "same key with a different body is a conflict")
    add("api_illegal_transition", {"from": "open", "to": "delivered"},
        {"http_status": 409, "code": "conflict"}, "open cannot jump to delivered")
    add("api_unknown_state", {"from": "open", "to": "shipped"}, {"http_status": 400, "code": "validation_error"},
        "state name not in the state machine")
    add("api_transition_from_cancelled", {"from": "cancelled", "to": "matched"},
        {"http_status": 409, "code": "conflict"}, "cancelled is terminal")
    add("api_hold_expiry", {"from": "held", "event": "hold_expired"}, {"to": "matched"},
        "held returns to matched after hold_expires_at and the next supplier is offered")
    add("api_dispatch_failed", {"from": "dispatched", "event": "dispatch_failed"},
        {"to": "matched", "excluded_supplier": True}, "failed supplier is excluded from the next offer")
    add("api_unknown_factory", {"factory_id": "F-999"}, {"http_status": 404, "code": "not_found"},
        "factory does not exist")
    add("api_unknown_request", {"path": "/api/v1/requests/R-9999"}, {"http_status": 404, "code": "not_found"},
        "request does not exist")
    add("api_unknown_field", {"body": {"text": "6205", "admin": True}}, REJ("admin", "unknown_field"),
        "unknown fields are rejected, not ignored")
    add("api_body_too_large", {"body_bytes": 70000}, {"http_status": 413, "code": "payload_too_large"},
        "body over 64 KB")
    add("api_rate_limit", {"requests_per_minute_same_ip": 101}, {"http_status": 429, "code": "rate_limited"},
        "more than 100 requests per minute from one IP")
    add("api_missing_actor", {"to": "matched"}, REJ("actor"), "transition needs an actor")
    add("api_consent_missing", {"factory": {"consent": False}}, REJ("consent", "consent_required"),
        "factory profile needs consent")
    add("api_phone_invalid", {"contact_phone": "+91 1234"}, REJ("contact_phone"),
        "phone number must be 10 digits")
    add("api_phone_masked", {"contact_phone": near["contact_phone"]},
        {"response_contact_phone": mask_phone(near["contact_phone"])},
        "responses show only the last two digits")

    # --- ranking ---
    add("ranking_distance", {"suppliers": [{"km": 2}, {"km": 15}]}, {"first_km": 2},
        "closer supplier ranks first when all else is equal")
    add("ranking_urgency", {"urgency": "line_down", "suppliers": [{"eta_h": 6}, {"eta_h": 2, "km": 40}]},
        {"prefers": "fastest_eta"}, "line-down requests weight ETA above distance")
    add("ranking_unverified", {"suppliers": [{"verified": False, "reliability": 0.99}, {"verified": True,
                                                                                      "reliability": 0.6}]},
        {"first_verified": True}, "unverified suppliers rank after verified ones, even when more reliable")
    add("ranking_counterfeit_excluded", {"supplier_id": cf["id"]}, {"offered": False},
        "counterfeit-flagged supplier is never offered")
    add("ranking_radius", {"supplier_km_from_factory": 300}, {"outcome": "no_match"},
        "supplier outside the cluster radius is not offered")
    add("ranking_zero_dispatch", {"avg_dispatch_hours": 0, "eta_only": True},
        {"no_division_error": True}, "zero dispatch time does not break ETA maths")
    add("ranking_ok_supplier", {"supplier_id": ok_sup["id"]}, {"offered": True},
        "verified, non-counterfeit supplier in the same cluster is eligible")

    # --- stock-level truth from the generated world (for spot checks) ---
    for r in stock[:3]:
        t = truth_map[r["id"]]
        add("generated_row_spot_check", {"stock_id": r["id"], "raw_name": r["raw_name"], "qty_raw": r["qty_raw"]},
            {"outcome": t["expected_outcome"], "part_id": t["true_part_id"], "qty": t["qty_normalized"]},
            "expected result recorded by the generator for this stock row")
    return cases


# ---------------------------------------------------------------- entry

def generate(seed: int = SEED):
    rng = random.Random(seed)
    world = build_world(rng)
    stock, truth_map = build_stock(rng, world)
    requests = build_requests(rng, world, stock, truth_map)
    edge = build_edge_cases(world, stock, truth_map)
    return {"world": world, "stock": stock, "stock_truth": truth_map, "requests": requests,
            "edge_cases": edge}
