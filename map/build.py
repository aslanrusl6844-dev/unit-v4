#!/usr/bin/env python3
"""
Бесплатная карта My Market: OpenStreetMap (.pbf) → map.db (SQLite).
  python3 build.py kazakhstan.osm.pbf map.db
cell(z,x,y,data) — кусочки карты: z=14 подробные (дома, все дороги), z=9 обзорные (главные дороги, вода, города).
area — города, районы, микрорайоны: по ним узнаём район метки.
Координаты — целые в «мировых» единицах: весь мир 2^27 (меньше 0,3 м на единицу в Алматы).
"""
import json, math, os, re, sqlite3, sys, time, zlib
import osmium, shapely
from shapely.geometry import LineString, Polygon, MultiPolygon

SRC, DST = sys.argv[1], sys.argv[2]
W = 1 << 27
DZ, OZ = 14, 9
DS, OS = W >> DZ, W >> OZ
MAIN = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary'}
ROADS = MAIN | {'unclassified', 'residential', 'living_street', 'service', 'pedestrian', 'track', 'footway', 'path', 'steps', 'cycleway', 'road'}
GREEN = {'park', 'garden', 'nature_reserve', 'golf_course'}
PLAY = {'pitch', 'playground', 'stadium', 'sports_centre', 'track'}
SKIP_B = {'no', 'garage', 'garages', 'shed', 'roof', 'carport', 'hut', 'greenhouse', 'construction'}


def pt(lon, lat):
    s = math.sin(math.radians(max(-85, min(85, lat))))
    return round((lon + 180) / 360 * W), round((0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * W)


def ring(r):
    return [pt(n.lon, n.lat) for n in r if n.location.valid()]


def flat(g, x0, y0):
    return [v for x, y in g for v in (round(x) - x0, round(y) - y0)]


TYPES = r'(улица|проспект|переулок|шоссе|проезд|тупик|бульвар|микрорайон|трасса|набережная|площадь|квартал|посёлок|поселок|мкр|көшесі|даңғылы|ықшам|тұйық|жилой массив|шағын)'


def nice(s, place=False):
    """«Абая проспект» → «проспект Абая», «Аксай 4-й микрорайон» → «мкр. Аксай-4»."""
    s = re.sub(r'\s+', ' ', (s or '').strip())
    if not s:
        return ''
    m = re.match(r'^(.+?)[\s-]+(\d+)-?[йи]? микрорайон$', s, re.I)
    if m:
        return f'мкр. {m[1]}-{m[2]}'
    m = re.match(r'^(.+?) (улица|проспект|переулок|шоссе|проезд|тупик|бульвар|набережная|площадь)$', s, re.I)
    if m:
        return f'{m[2].lower()} {m[1]}'
    m = re.match(r'^(?:микрорайон|мкр\.?) (.+)$', s, re.I) or re.match(r'^(.+?) микрорайон$', s, re.I)
    if m:
        return ('мкр. ' + m[1]) if not re.match(r'^\d+-?[йи]?$', m[1]) else f'{m[1]} микрорайон'
    if place and not re.search(TYPES, s, re.I):
        return 'мкр. ' + s
    return s


tmp = DST + '.new'
if os.path.exists(tmp):
    os.remove(tmp)
db = sqlite3.connect(tmp)
db.executescript('PRAGMA journal_mode=OFF;PRAGMA synchronous=OFF;PRAGMA temp_store=FILE;'
                 'CREATE TABLE f(z INT,x INT,y INT,k TEXT,j TEXT);'
                 'CREATE TABLE area(id INTEGER PRIMARY KEY,kind TEXT,ru TEXT,kk TEXT,x0 INT,y0 INT,x1 INT,y1 INT,size REAL,geom BLOB);')
buf, stat = [], {}
t0 = time.time()


def put(z, x, y, k, v):
    buf.append((z, x, y, k, json.dumps(v, ensure_ascii=False, separators=(',', ':'))))
    if len(buf) > 50000:
        db.executemany('INSERT INTO f VALUES(?,?,?,?,?)', buf)
        buf.clear()


def poly(z, k, p, extra):
    """Многоугольник во все кусочки, которых он касается; большой — обрезаем по кусочку."""
    s = W >> z
    x0, y0, x1, y1 = p.bounds
    cx0, cy0, cx1, cy1 = (int(v) // s for v in (x0, y0, x1, y1))
    many = (cx1 - cx0 + 1) * (cy1 - cy0 + 1)
    if many > 4:
        shapely.prepare(p)
    pad = s // 64
    for cx in range(cx0, cx1 + 1):
        for cy in range(cy0, cy1 + 1):
            q = p
            if many > 4:
                box = shapely.box(cx * s, cy * s, (cx + 1) * s, (cy + 1) * s)
                if not p.intersects(box):
                    continue
                q = shapely.clip_by_rect(p, cx * s - pad, cy * s - pad, (cx + 1) * s + pad, (cy + 1) * s + pad)
            for one in (q.geoms if hasattr(q, 'geoms') else [q]):
                if one.geom_type != 'Polygon' or one.is_empty:
                    continue
                rings = [flat(one.exterior.coords, cx * s, cy * s)] + [flat(h.coords, cx * s, cy * s) for h in one.interiors]
                put(z, cx, cy, k, [rings] + extra)


def line(z, k, g, extra, tol):
    s = W >> z
    ls = LineString(g)
    if tol:
        ls = ls.simplify(tol, preserve_topology=False)
    x0, y0, x1, y1 = ls.bounds
    cells = [(cx, cy) for cx in range(int(x0) // s, int(x1) // s + 1) for cy in range(int(y0) // s, int(y1) // s + 1)]
    for cx, cy in cells:
        if len(cells) > 2 and not ls.intersects(shapely.box(cx * s, cy * s, (cx + 1) * s, (cy + 1) * s)):
            continue
        put(z, cx, cy, k, [flat(ls.coords, cx * s, cy * s)] + extra)


# Казахское название улицы → русское: в адресах домов встречаются оба.
RU = {}
for o in osmium.FileProcessor(SRC, osmium.osm.WAY).with_filter(osmium.filter.KeyFilter('highway')):
    a, b = o.tags.get('name'), o.tags.get('name:ru')
    if a and b and a != b:
        RU[a] = b
name = lambda t: nice(t.get('name:ru') or RU.get(t.get('name'), t.get('name')))


def street(t):
    s = t.get('addr:street')
    if s:
        return nice(RU.get(s, s))
    p = t.get('addr:place') or t.get('addr:suburb') or t.get('addr:neighbourhood')
    return nice(RU.get(p, p), True) if p else ''


def add(k, n=1):
    stat[k] = stat.get(k, 0) + n


fp = osmium.FileProcessor(SRC).with_areas(osmium.filter.KeyFilter('building', 'leisure', 'landuse', 'natural', 'waterway', 'amenity', 'place', 'boundary')).with_locations('flex_mem')
for o in fp:
    t = o.tags
    if o.is_node():
        if t.get('place') in ('city', 'town', 'village', 'suburb', 'quarter', 'neighbourhood', 'hamlet') and t.get('name'):
            x, y = pt(o.lon, o.lat)
            v = [t['place'], t.get('name:ru') or t['name']]
            for z in ((OZ, DZ) if v[0] in ('city', 'town', 'village') else (DZ,)):
                s = W >> z
                put(z, x // s, y // s, 'P', [x % s, y % s] + v)
            add('подписи')
        continue
    if o.is_way():
        hw, rw, ww = t.get('highway'), t.get('railway'), t.get('waterway')
        if not (hw or rw in ('rail', 'subway') or ww in ('river', 'canal', 'stream')):
            continue
        g = ring(o.nodes)
        if len(g) < 2:
            continue
        if hw:
            c = hw.replace('_link', '')
            if c not in ROADS or t.get('area') == 'yes':
                continue
            n = name(t)
            line(DZ, 'R', g, [c, n, 1 if t.get('tunnel') == 'yes' else 0], 0)
            if c in MAIN:
                line(OZ, 'R', g, [c, n, 0], 40)
            add('дороги')
        elif rw == 'rail':
            line(DZ, 'T', g, [], 0); line(OZ, 'T', g, [], 40)
        elif ww and t.get('tunnel') not in ('yes', 'culvert'):
            line(DZ, 'L', g, [{'river': 9, 'canal': 5}.get(ww, 2)], 0)
            if ww != 'stream':
                line(OZ, 'L', g, [1], 40)
        continue
    if not o.is_area():
        continue
    try:
        ps = []
        for r in o.outer_rings():
            g = ring(r)
            if len(g) > 3:
                ps.append(Polygon(g, [h for h in (ring(i) for i in o.inner_rings(r)) if len(h) > 3]))
    except (osmium.InvalidLocationError, ValueError):
        continue
    if not ps:
        continue
    b, le, lu, na, am, pl = (t.get(k) for k in ('building', 'leisure', 'landuse', 'natural', 'amenity', 'place'))
    kind = 'district' if t.get('boundary') == 'administrative' and t.get('admin_level') == '6' else \
        'city' if t.get('boundary') == 'administrative' and (pl in ('city', 'town', 'village') or t.get('admin_level') in ('8', '10')) else \
        'city' if pl in ('city', 'town', 'village') else 'micro' if pl in ('suburb', 'quarter', 'neighbourhood', 'city_block') else ''
    if kind and t.get('name'):
        mp = MultiPolygon([p.buffer(0) for p in ps if p.buffer(0).geom_type == 'Polygon']).simplify(6)
        if not mp.is_empty:
            x0, y0, x1, y1 = (int(v) for v in mp.bounds)
            gs = [[flat(p.exterior.coords, x0, y0)] + [flat(h.coords, x0, y0) for h in p.interiors] for p in (mp.geoms if hasattr(mp, 'geoms') else [mp])]
            rank = pl or ('city' if t.get('admin_level') == '4' else 'village')
            db.execute('INSERT INTO area(kind,ru,kk,x0,y0,x1,y1,size,geom) VALUES(?,?,?,?,?,?,?,?,?)',
                       (kind, t.get('name:ru') or t['name'], t.get('name:kk') or t['name'], x0, y0, x1, y1, mp.area,
                        zlib.compress(json.dumps({'r': rank, 'g': gs}, separators=(',', ':')).encode())))
            add(kind)
    if b and b != 'no':
        num = t.get('addr:housenumber', '')
        lv = t.get('building:levels', '')
        ex = [street(t) if num else '', num, t.get('name:ru') or t.get('name') or '', int(lv) if lv.isdigit() else 0, 1 if b in SKIP_B else 0]
        for p in ps:
            poly(DZ, 'B', p, ex)
        add('дома')
        if num:
            add('дома с номером')
        continue
    k = ex = None
    if na == 'water' or t.get('waterway') == 'riverbank' or lu in ('reservoir', 'basin'):
        k, ex = 'W', []
    elif le in GREEN or lu in ('grass', 'forest', 'recreation_ground', 'cemetery', 'village_green', 'meadow', 'orchard') or na in ('wood', 'scrub', 'grassland'):
        k, ex = 'G', [0]
    elif le in PLAY:
        k, ex = 'G', [1]
    elif am in ('school', 'kindergarten', 'university', 'college', 'hospital', 'clinic'):
        k, ex = 'K', [0, t.get('name:ru') or t.get('name') or '']
    elif am == 'parking':
        k, ex = 'K', [1, '']
    elif lu in ('industrial', 'commercial', 'retail', 'railway'):
        k, ex = 'K', [2, '']
    elif lu == 'residential':
        k, ex = 'K', [3, '']
    if not k:
        continue
    for p in ps:
        poly(DZ, k, p, ex)
        if p.area > OS * OS / 60000 and (k in 'WG' or ex[0] == 3) and ex[:1] != [1]:
            q = p.simplify(60)
            if q.is_valid and not q.is_empty:
                poly(OZ, k, q, ex)
db.executemany('INSERT INTO f VALUES(?,?,?,?,?)', buf)
print('прочитано', stat, f'{time.time() - t0:.0f} c', flush=True)

db.executescript('CREATE INDEX fi ON f(z,x,y);CREATE TABLE cell(z INT,x INT,y INT,data BLOB,PRIMARY KEY(z,x,y)) WITHOUT ROWID;')
cur, d, n = None, {}, 0


def flush():
    if cur:
        body = '{' + ','.join(f'"{k}":[{",".join(v)}]' for k, v in d.items()) + '}'
        db.execute('INSERT INTO cell VALUES(?,?,?,?)', (*cur, zlib.compress(body.encode(), 6)))


for z, x, y, k, j in db.cursor().execute('SELECT z,x,y,k,j FROM f ORDER BY z,x,y'):
    if (z, x, y) != cur:
        flush()
        cur, d, n = (z, x, y), {}, n + 1
    d.setdefault(k, []).append(j)
flush()
db.executescript('DROP TABLE f;CREATE INDEX ai ON area(kind,x0,x1);')
db.commit()
db.execute('VACUUM')
db.close()
os.replace(tmp, DST)
print('кусочков', n, 'файл', os.path.getsize(DST) // 1048576, 'МБ', f'{time.time() - t0:.0f} c')
