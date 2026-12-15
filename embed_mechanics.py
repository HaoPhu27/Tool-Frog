"""Refresh the validator and Unity mechanic sprites in the offline editor."""

import base64
import io
import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent
START = '// BEGIN GENERATED MECHANIC DATA\n'
END = '// END GENERATED MECHANIC DATA\n'
SPRITES = (
    'barrel', 'bigBox', 'bombWall', 'bombWallBomb', 'connect', 'curtain',
    'elevator', 'expandBox', 'glassPipe', 'hidden', 'ice', 'key', 'lock',
    'pipe', 'rocket',
)


def main():
    art = {}
    for name in SPRITES:
        with Image.open(ROOT / '.mechanic-sprites' / f'{name}.png') as image:
            output = io.BytesIO()
            image.save(output, 'WEBP', quality=92, method=3)
        art[name] = 'data:image/webp;base64,' + base64.b64encode(output.getvalue()).decode('ascii')
    # Emit aliases after the image strings so duplicate assets aren't embedded twice.
    aliases = {'FrogHidden': 'hidden', 'FoodHidden': 'hidden', 'frogHidden': 'hidden',
               'foodHidden': 'hidden', 'bigbox': 'bigBox', 'bombGroup': 'bombWallBomb',
               'keyNormal': 'key'}
    block = START + 'window.UNITY_MECHANIC_ART = ' + json.dumps(art, indent=2) + ';\n'
    block += 'for (const [alias, key] of Object.entries(' + json.dumps(aliases) + ')) {\n'
    block += '  window.UNITY_MECHANIC_ART[alias] = window.UNITY_MECHANIC_ART[key];\n}\n'
    block += (ROOT / 'validate_mechanics.js').read_text(encoding='utf-8').rstrip() + '\n' + END
    path = ROOT / 'HungryFrog_VisualEditor.html'
    html = path.read_text(encoding='utf-8')
    if START in html:
        start = html.index(START)
        end = html.index(END, start) + len(END)
        html = html[:start] + block + html[end:]
    else:
        html = html.replace('<script>\n', '<script>\n' + block, 1)
    path.write_text(html, encoding='utf-8')


if __name__ == '__main__':
    main()
