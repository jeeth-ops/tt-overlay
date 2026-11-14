#!/usr/bin/env python3
"""Builds gallery/AllSportsLive-graphics-gallery.html — the design gallery as ONE
file with everything embedded (screenshots, fonts, footage and the live
prototypes), so it opens anywhere without a server. PREVIEW ONLY.

    python3 allsportslive-graphics-preview/tools/build_standalone.py
Run tools/render.js first (it writes renders/ and renders/manifest.json)."""
import base64, io, json, os, re
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
R = lambda *p: os.path.join(ROOT, *p)
read = lambda p: open(R(p), encoding='utf-8').read()

def b64(data, mime):
    return 'data:%s;base64,%s' % (mime, base64.b64encode(data).decode('ascii'))

def jpeg(path, width, quality=84):
    im = Image.open(R(path)).convert('RGB')
    if im.width > width:
        im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    buf = io.BytesIO(); im.save(buf, 'JPEG', quality=quality, optimize=True, progressive=True)
    return b64(buf.getvalue(), 'image/jpeg')

def fonts_css(only=None):
    css = read('src/fonts.css')
    def sub(m):
        name = m.group(1)
        return "url('%s')" % b64(open(R('assets/fonts', name), 'rb').read(), 'font/woff2')
    rules = re.findall(r'@font-face\{[^}]*\}', css)
    if only: rules = [r for r in rules if any("'%s'" % f in r for f in only)]
    return '\n'.join(re.sub(r"url\('\.\./assets/fonts/([^']+)'\)", sub, r) for r in rules)

def script_safe(s):
    return s.replace('</', '<\\/')

M = json.load(open(R('renders/manifest.json')))

# ---- the live stage, self-contained (fonts, CSS, data, footage, logo) ----
stage = read('stage.html')
assets = {'assets/brand/allsportslive-logo.png': b64(open(R('assets/brand/allsportslive-logo.png'), 'rb').read(), 'image/png')}
for f in sorted(os.listdir(R('assets/footage'))):
    if f.endswith('.jpg'):
        assets['assets/footage/' + f] = jpeg('assets/footage/' + f, 1920, 82)
css = fonts_css() + '\n' + '\n'.join(read('src/' + f) for f in ('base.css', 'concept-a.css', 'concept-b.css'))
stage = re.sub(r'<link rel="stylesheet" href="src/fonts.css">\s*<link rel="stylesheet" href="src/base.css">\s*<link rel="stylesheet" href="src/concept-a.css">\s*<link rel="stylesheet" href="src/concept-b.css">',
               lambda m: '<style>\n' + css + '\n</style>', stage)
js = 'window.ASSET_URL = %s;\n' % json.dumps(assets) + '\n'.join(read('src/' + f) for f in ('demo-data.js', 'parts.js', 'graphics.js'))
stage = re.sub(r'<script src="src/demo-data.js"></script>\s*<script src="src/parts.js"></script>\s*<script src="src/graphics.js"></script>',
               lambda m: '<!--STAGE_PARAMS-->\n<script>\n' + script_safe(js) + '\n</script>', stage)
assert '<!--STAGE_PARAMS-->' in stage and 'src/' not in re.sub(r'<script>[\s\S]*?</script>', '', stage).replace('<!--', ''), 'stage still references files'

# ---- screenshots ----
img = {}
for g in M['graphics']:
    img[g['file']] = jpeg('renders/' + g['file'], 1600, 84)
for c in M['controls']:
    img[c['file']] = jpeg('renders/' + c['file'], 1600 if c['sheet'] else 600, 85)

embed = {'img': img, 'logo': assets['assets/brand/allsportslive-logo.png'], 'stage': stage}
page = read('gallery/index.html')
page = page.replace('<link rel="stylesheet" href="../src/fonts.css">', '<style>\n' + fonts_css(['Inter', 'Barlow Condensed']) + '\n</style>')
page = page.replace('<link rel="stylesheet" href="gallery.css">', '<style>\n' + read('gallery/gallery.css') + '\n</style>')
page = page.replace('<script src="../renders/manifest.js"></script>',
                    '<script>window.MANIFEST = %s;\nwindow.GALLERY_EMBED = %s;</script>' % (script_safe(json.dumps(M)), script_safe(json.dumps(embed))))
page = page.replace('<script src="gallery.js"></script>', '<script>\n' + script_safe(read('gallery/gallery.js')) + '\n</script>')
page = page.replace('<title>AllSportsLive cricket graphics — design gallery (preview)</title>', '<title>AllSportsLive cricket graphics — design gallery (preview, standalone)</title>')
out = R('gallery/AllSportsLive-graphics-gallery.html')
open(out, 'w', encoding='utf-8').write(page)
print('wrote', os.path.relpath(out, os.path.dirname(ROOT)), '%.1f MB' % (os.path.getsize(out) / 1e6), '· stage %.1f MB' % (len(stage) / 1e6))
